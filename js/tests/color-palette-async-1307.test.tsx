// Color Palette never waits on the GPU on the board's passes (#1307).
//
// Every run read its downsample back synchronously (ResizeAndReadTexture),
// and a synchronous read waits for all the GPU work queued ahead of it, so an
// upstream drag paid that wait once a run on the main thread. Now the board's
// passes queue the copy (gpu.extractColorPaletteAsync): it lands on a later
// frame, k-means runs on a worker, and the node waits parked meanwhile. A
// pass run to answer a read that leaves the board (export_image, a picture,
// the Image Exporter: blockingAssetLoads) still reads it at once, so an
// export never carries the palette of an earlier run.

import { describeIf, test, expect, settle } from "./framework"
import { isGPUAvailable, NativePipelineEngine, bringUpToDate } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"

/** Frames until `done`: the copy is collected per App::Update (TickReadbacks). */
async function landed(label: string, done: () => boolean): Promise<void> {
    await settle(label, done, { pump: "frames", budgetMs: 10000 })
}

type Palette = Array<{ r: number; g: number; b: number; a: number; weight: number }>

const SIZE = 96

// Four bands of unequal width, so the palette's order and weights are fixed.
function bandPixels(): Uint8Array {
    const bands = [[200, 30, 40], [30, 160, 60], [40, 60, 200], [230, 210, 60]]
    const edges = [40, 64, 84, SIZE]
    const px = new Uint8Array(SIZE * SIZE * 4)
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const band = bands[edges.findIndex(e => x < e)]
            const i = (y * SIZE + x) * 4
            px[i] = band[0]; px[i + 1] = band[1]; px[i + 2] = band[2]; px[i + 3] = 255
        }
    }
    return px
}

function key(palette: Palette | null | undefined): string {
    if (!palette) return String(palette)
    return palette.map(c => [c.r, c.g, c.b, c.a].map(v => Math.round(v * 255)).join(",") + "@" + c.weight.toFixed(4)).join(" | ")
}

function extractAsync(tex: string, size: number, k: number, sortMode: number): { landed: () => boolean; palette: () => Palette | null } {
    let got: Palette | null | undefined
    magerie.gpu!.extractColorPaletteAsync(tex, size, k, sortMode, 1, p => { got = p })
    return { landed: () => got !== undefined, palette: () => got ?? null }
}

describeIf(isGPUAvailable(), "Color Palette reads its downsample without waiting on the GPU (#1307)", () => {
    test("the async palette is the synchronous one, at every quality and sort", async () => {
        const gpu = magerie.gpu!
        const tex = gpu.createTextureFromRGBA(bandPixels(), SIZE, SIZE)
        try {
            for (const [size, k, sort] of [[32, 4, 0], [64, 4, 0], [128, 6, 1], [64, 3, 2]]) {
                const want = gpu.extractColorPalette(tex, size, k, sort, 1)
                // Liveness: the synchronous palette is a real one.
                expect((want ?? []).length).toBeGreaterThan(0)
                const call = extractAsync(tex, size, k, sort)
                await landed(`palette ${size}/${k}/${sort} landed`, call.landed)
                expect(key(call.palette())).toBe(key(want))
            }
        } finally {
            gpu.releaseTexture(tex)
        }
    })

    test("the call answers on a later frame, not before it returns", async () => {
        const gpu = magerie.gpu!
        const tex = gpu.createTextureFromRGBA(bandPixels(), SIZE, SIZE)
        try {
            const call = extractAsync(tex, 64, 4, 0)
            // Nothing waited: the copy is still on its way when the call returns.
            expect(call.landed()).toBe(false)
            await landed("palette landed", call.landed)
            expect(call.palette()?.length).toBe(4)
        } finally {
            gpu.releaseTexture(tex)
        }
    })

    test("a texture that is gone answers null rather than never", async () => {
        const call = extractAsync("tex_does_not_exist", 64, 4, 0)
        await landed("null answer", call.landed)
        expect(call.palette()).toBe(null)
    })
})

function execNode(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...def.getDefaultParams(), ...params },
    } as unknown as ExecutableNode
}

const WIRE: Connection = { id: "c1", fromNodeId: "src", fromPortId: "out-image", toNodeId: "pal", toPortId: "in-image" }

describeIf(isGPUAvailable(), "Color Palette on the real engine: late on the board, never stale off it (#1307)", () => {
    function setup(color: string): NativePipelineEngine {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph([
            execNode("src", "solidColor", { color, width: 64, height: 64 }),
            execNode("pal", "colorPalette", { outputCount: 1 }),
        ], [WIRE])
        return engine
    }

    function firstColor(engine: NativePipelineEngine): string {
        const out = engine.getNodeOutput("pal", "out-color-1")
        if (!out || out.type !== "color") return `no colour (${out?.type ?? "missing"})`
        return [out.r, out.g, out.b].map(v => Math.round(v * 255)).join(",")
    }

    const idle = (engine: NativePipelineEngine) => () => engine.getState().executingNodes.size === 0

    test("the board's pass parks the node and lands the new palette on a later frame", async () => {
        const engine = setup("#c81e28")
        try {
            await engine.execute()
            await landed("first palette", idle(engine))
            expect(firstColor(engine)).toBe("200,30,40")

            engine.updateNodeParams("src", { color: "#283cc8" })
            await engine.execute()
            // The pass did not wait for the copy: the node is still working.
            expect(engine.getState().executingNodes.has("pal")).toBe(true)
            await landed("second palette", idle(engine))
            expect(firstColor(engine)).toBe("40,60,200")
        } finally {
            engine.dispose()
        }
    })

    test("a read that leaves the board (an export) gets the new palette in its own pass", async () => {
        const engine = setup("#c81e28")
        try {
            await engine.execute()
            await landed("first palette", idle(engine))
            expect(firstColor(engine)).toBe("200,30,40")

            // export_image and the Image Exporter call bringUpToDate and then
            // read the output, on the same line: the palette must be the new
            // colour's, not the red one still on the board.
            engine.updateNodeParams("src", { color: "#283cc8" })
            expect(bringUpToDate(engine, [WIRE], "pal")).toBe(null)
            expect(firstColor(engine)).toBe("40,60,200")
        } finally {
            engine.dispose()
        }
    })
})
