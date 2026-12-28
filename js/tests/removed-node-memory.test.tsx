// A removed node gives its pictures back (#1488).
//
// Each Mesh node brought in and removed kept about 53 MB until the document
// closed: its Image node's picture, held by a reference nobody owned, and the
// last output of every removed node, which the output cache's limits never
// reached because it still counted as current. The decode cache then kept up
// to 64 pictures more, whatever their size.
//
// Counted natively: _textureSweepForTests lists the textures made since a
// mark that are still alive. What may stay for the undo is the last 20
// removed nodes' paint (DELETED_NODE_UNDO_DEPTH), and outputs as history
// under the cache's limits.

import { describeIf, test, expect, settle } from "./framework"
import { NativePipelineEngine, createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { ExecutableNode, ExecutionContext, NodeResolver, PortOutput } from "../src/pipeline"
import { imageNode } from "../src/nodes/io/image"

const UNDO_DEPTH = 20
const HISTORY = 4
const SIZE = 32

function mark(): number {
    return magerie._textureMarkForTests!()!
}

function alive(since: number): number {
    return magerie._textureSweepForTests!(since)!.count
}

/** An Image node nobody painted: its bottom layer starts from a white
 *  texture of its own, so each node owns one picture and shows one more. */
function whiteImage(id: string): { node: ExecutableNode; key: string } {
    const params = imageNode.getDefaultParams()
    params.canvasWidth = SIZE
    params.canvasHeight = SIZE
    const node = {
        id, type: "image", x: 0, y: 0, label: id, inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }], params,
    } as unknown as ExecutableNode
    return { node, key: `paintCanvasTextureId:${params.layers![0].id}` }
}

function engineOf(resolver?: NodeResolver): NativePipelineEngine {
    return new NativePipelineEngine({ autoExecute: false, debounceMs: 0, maxCacheEntries: HISTORY }, resolver)
}

async function show(engine: NativePipelineEngine, id: string): Promise<void> {
    await engine.execute()
    await settle(`${id} shows`, () => engine.getNodeOutput(id, "out-image")?.type === "image")
}

describeIf(isGPUAvailable(), "a removed node gives its pictures back (#1488)", () => {
    test("bringing in and removing 40 pictures keeps the undo's 20, not all 40", async () => {
        const engine = engineOf()
        const since = mark()
        try {
            for (let i = 0; i < 40; i++) {
                const { node } = whiteImage(`pic-${i}`)
                engine.addNode(node)
                await show(engine, node.id)
                // Liveness: this round made its pictures.
                expect(alive(since)).toBeGreaterThan(0)
                engine.removeNode(node.id)
            }
            expect(alive(since)).toBeLessThanOrEqual(UNDO_DEPTH + HISTORY)
            // The undo's share is really there, so the limit above is not met by losing it.
            expect(alive(since)).toBeGreaterThanOrEqual(UNDO_DEPTH)
        } finally {
            engine.dispose()
        }
        expect(alive(since)).toBe(0)
    })

    test("a graph set without the node gives them back as a removal does", async () => {
        const engine = engineOf()
        const since = mark()
        try {
            for (let i = 0; i < 40; i++) {
                const { node } = whiteImage(`set-${i}`)
                engine.setGraph([node], [])
                await show(engine, node.id)
            }
            // The last one is still on the board: its paint and its output.
            expect(alive(since)).toBeLessThanOrEqual(UNDO_DEPTH + HISTORY + 1)
        } finally {
            engine.dispose()
        }
        expect(alive(since)).toBe(0)
    })

    test("an undo of the removal brings the same picture back", async () => {
        const engine = engineOf()
        const gpu = createGPUContext()!
        try {
            const { node, key } = whiteImage("undone")
            engine.addNode(node)
            await show(engine, "undone")
            const before = engine.getNodeInstanceState<string>("undone", key)!
            expect(gpu.hasTexture(before)).toBe(true)

            engine.removeNode("undone")
            // Nineteen more removals: the last the undo still reaches.
            for (let i = 0; i < UNDO_DEPTH - 1; i++) {
                const { node: other } = whiteImage(`other-${i}`)
                engine.addNode(other)
                await show(engine, other.id)
                engine.removeNode(other.id)
            }

            engine.addNode(node)
            await show(engine, "undone")
            expect(engine.getNodeInstanceState<string>("undone", key)).toBe(before)
            expect(gpu.hasTexture(before)).toBe(true)
        } finally {
            engine.dispose()
        }
    })

    test("paint put on after the first run replaces the white picture, which goes", async () => {
        const engine = engineOf()
        const gpu = createGPUContext()!
        try {
            const { node, key } = whiteImage("painted")
            engine.addNode(node)
            await show(engine, "painted")
            const white = engine.getNodeInstanceState<string>("painted", key)!
            const paint = gpu.createBlankTexture(SIZE, SIZE, 1, 0, 0, 1)
            engine.setNodeInstanceState("painted", key, paint)
            gpu.releaseTexture(paint)
            // Its output showed the white one: a run shows the paint instead.
            engine.invalidateNodeOutput("painted")
            await engine.execute()
            await settle("the white picture goes", () => !gpu.hasTexture(white))
            expect(gpu.hasTexture(paint)).toBe(true)
        } finally {
            engine.dispose()
        }
    })

    test("a run still out when its node is removed leaves nothing", async () => {
        const gpu = createGPUContext()!
        let land: (() => void) | null = null
        let finished = false
        const resolver: NodeResolver = {
            getDefinition: () => ({
                ports: { inputs: [], outputs: [{ id: "out-image", type: "image" }] },
                execute: async (_p: unknown, context: ExecutionContext): Promise<PortOutput[]> => {
                    await new Promise<void>((resolve) => { land = resolve })
                    const texture = gpu.createBlankTexture(SIZE, SIZE, 1, 1, 1, 1)
                    context.setState("paintCanvasTextureId", texture)
                    const shown = gpu.createBlankTexture(SIZE, SIZE, 1, 1, 1, 1)
                    finished = true
                    return [{
                        portId: "out-image",
                        output: { type: "image", handle: { id: shown, width: SIZE, height: SIZE, refCount: 1, textureId: shown, isGPU: true } },
                    }]
                },
            }) as never,
        }
        const engine = engineOf(resolver)
        const since = mark()
        try {
            engine.addNode({ id: "slow", type: "slow", params: {} } as unknown as ExecutableNode)
            void engine.execute()
            await settle("the run is out", () => land !== null)
            engine.removeNode("slow")
            land!()
            await settle("the run ends", () => finished)
            await settle("its pictures go", () => alive(since) === 0)
            expect(engine.getNodeInstanceState("slow", "paintCanvasTextureId")).toBe(undefined)
        } finally {
            engine.dispose()
        }
    })

    test("decoded pictures nobody shows stay under a limit, the latest ones first", async () => {
        const gpu = createGPUContext()!
        const side = 2048
        const since = mark()
        const loaded: string[] = []
        // Ten of 22 MB each with their mips; the limit is 128 MB, six of them.
        for (let i = 0; i < 10; i++) {
            const flat = gpu.createBlankTexture(side, side, i / 10, 0.5, 0.25, 1)
            const png = gpu.encodeTextureToPng!(flat)!
            gpu.releaseTexture(flat)
            const bytes = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
            const picture = await gpu.loadImageFromBytesAsync!(bytes, `assets/idle-${i}.png`)
            loaded.push(picture!.textureId)
            // The first stays in use throughout.
            if (i > 0) gpu.releaseTexture(picture!.textureId)
        }
        expect(new Set(loaded).size).toBe(10)
        await settle("the idle ones go", () => alive(since) <= 7, { pump: "frames" })
        expect(loaded.map((id) => gpu.hasTexture(id)))
            .toEqual([true, false, false, false, true, true, true, true, true, true])
        gpu.releaseTexture(loaded[0])
        await settle("the first goes too, the oldest of seven", () => !gpu.hasTexture(loaded[0]), { pump: "frames" })
    })
})
