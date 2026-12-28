// A transient output is not an answer (#936). The native cache keeps it for
// its readers but never reuses it, an output built from one is transient too,
// and the engine re-runs its node on the shared read-retry waits
// (pipeline/transientRetry.ts). So a read that fails and then succeeds shows
// the success with no graph edit. A deterministic error is still an answer:
// cached, and nothing re-runs.
//
// One proof per site the issue lists (Image: a missing file, a GPU decode;
// videoProxy: a source not there; vectorFrame: a member that would not read),
// plus a Subgraph whose inside reads, where only the inherited mark tells the
// wrapper's entry that it holds a stand-in.

import { describe, describeIf, test, expect, afterEach, settle, wallSleep } from "./framework"
import { NativePipelineEngine, isGPUAvailable, encodeTexturePng, toExecutableNodes } from "../src/pipeline"
import type { ExecutableNode, NodeOutput, NodeResolver, PortOutput } from "../src/pipeline"
import type { FrameMember } from "../src/nodes/io/vectorFrame"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph/types"
import { generateConnectionId } from "../src/document"

/** A dirty mark with no param change, through the native handle. */
function markDirty(engine: NativePipelineEngine, id: string): void {
    (engine as unknown as { handle: { markNodeDirty(id: string): void } }).handle.markNodeDirty(id)
}

/** What native holds for a port: an error on a number port decodes as 0, so
 *  the failure is read here. */
function raw(engine: NativePipelineEngine, id: string, port: string): string {
    const h = (engine as unknown as { handle: { getNodeOutput(id: string, port: string): { valueJson: string } | null } }).handle
    return h.getNodeOutput(id, port)?.valueJson ?? "none"
}

function asNode(id: string, type: string, params: Record<string, unknown> = {}): ExecutableNode {
    return { id, type, x: 0, y: 0, params } as unknown as ExecutableNode
}

/** A node whose read fails while `world.ok` is false. `transient` says how it
 *  reports the failure. */
function readerResolver(world: { ok: boolean; runs: number }, transient: boolean): NodeResolver {
    return {
        getDefinition: (type) => {
            if (type === "reader") return {
                ports: { inputs: [], outputs: [{ id: "out", type: "number" }] },
                execute: async () => {
                    world.runs++
                    if (world.ok) return [{ portId: "out", output: { type: "number", value: 7 } }]
                    const failed: PortOutput = { portId: "out", output: { type: "error", message: "read failed" } }
                    if (transient) failed.transient = true
                    return [failed]
                },
            }
            if (type === "double") return {
                ports: { inputs: [{ id: "in", type: "number" }], outputs: [{ id: "out", type: "number" }] },
                execute: async (_p, ctx) => {
                    const v = ctx.getInput("in")
                    return [{ portId: "out", output: v?.type === "number" ? { type: "number", value: v.value * 2 } : { type: "empty" } }]
                },
            }
            return undefined
        },
    }
}

const value = (out: NodeOutput | null) => out?.type === "number" ? out.value : out?.type ?? "none"

describe("a transient output is asked again (#936)", () => {
    test("a read that fails for now, then succeeds, shows the success with no graph edit", async () => {
        const world = { ok: false, runs: 0 }
        const engine = new NativePipelineEngine({}, readerResolver(world, true))
        try {
            engine.setGraph([asNode("r", "reader"), asNode("d", "double")],
                [{ id: "c", fromNodeId: "r", fromPortId: "out", toNodeId: "d", toPortId: "in" }])
            await engine.execute()
            const first = { r: raw(engine, "r", "out"), runs: world.runs }
            world.ok = true
            await settle("the retry re-runs the reader", () => value(engine.getNodeOutput("d", "out")) === 14, { budgetMs: 4000 })
            expect(JSON.stringify({ first, r: value(engine.getNodeOutput("r", "out")), runs: world.runs }))
                .toBe(JSON.stringify({ first: { r: "{\"error\":\"read failed\"}", runs: 1 }, r: 7, runs: 2 }))
        } finally { engine.dispose() }
    })

    test("a transient entry is never reused: a dirty mark runs it again", async () => {
        const world = { ok: false, runs: 0 }
        const engine = new NativePipelineEngine({ autoExecute: false }, readerResolver(world, true))
        try {
            engine.setGraph([asNode("r", "reader")], [])
            await engine.execute()
            markDirty(engine, "r")
            await engine.execute()
            expect(world.runs).toBe(2)
        } finally { engine.dispose() }
    })

    test("a deterministic error is an answer: cached, and nothing re-runs", async () => {
        const world = { ok: false, runs: 0 }
        const engine = new NativePipelineEngine({}, readerResolver(world, false))
        try {
            engine.setGraph([asNode("r", "reader")], [])
            await engine.execute()
            // Liveness: the node ran and settled its error.
            const settledError = raw(engine, "r", "out")
            // It is the node's error (#1402), on the first run...
            const first = engine.getState()
            const shownFirst = { state: first.nodeStates.get("r"), error: first.errors.get("r") }
            markDirty(engine, "r")
            await engine.execute()
            // Past the first two retry waits (250 ms, 1 s): no nudge came.
            await wallSleep(1400)
            // ...and still, from the cached answer, on the hit that ran nothing.
            const after = engine.getState()
            const shownAfter = { state: after.nodeStates.get("r"), error: after.errors.get("r") }
            const shown = { state: "error", error: "read failed" }
            expect(JSON.stringify({ settledError, runs: world.runs, shownFirst, shownAfter })).toBe(JSON.stringify({ settledError: "{\"error\":\"read failed\"}", runs: 1, shownFirst: shown, shownAfter: shown }))
        } finally { engine.dispose() }
    })
})

describeIf(isGPUAvailable(), "each #936 site heals once its read succeeds", () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
    const dir = magerie.fs?.tempDir ?? ""
    const files: string[] = []
    const textures: string[] = []
    const engines: NativePipelineEngine[] = []

    afterEach(() => {
        for (const e of engines.splice(0)) e.dispose()
        for (const t of textures.splice(0)) magerie.gpu?.releaseTexture(t)
        for (const f of files.splice(0)) magerie.fs!.delete(f)
    })

    const RED = [220, 30, 40, 255]

    /** PNG bytes of a solid red picture. */
    function redPng(w = 16, h = 16): ArrayBuffer {
        const px = new Uint8Array(w * h * 4)
        for (let i = 0; i < px.length; i += 4) px.set(RED, i)
        const tex = magerie.gpu!.createTextureFromRGBA(px, w, h)
        textures.push(tex)
        const bytes = encodeTexturePng(magerie.gpu!, magerie.fs!, tex, "t936")
        if (!bytes) throw new Error("png encode failed")
        return bytes
    }

    function engine(): NativePipelineEngine {
        const e = new NativePipelineEngine({})
        engines.push(e)
        return e
    }

    /** The centre pixel of an image output, or what the output is instead. */
    function centre(out: NodeOutput | null): string {
        if (!out || out.type !== "image") return out?.type ?? "none"
        if (!out.handle.isGPU) return "cpu image"
        const tex = magerie.gpu!.readbackTexture(out.handle.textureId)
        if (!tex) return "unreadable"
        const i = (Math.floor(tex.height / 2) * tex.width + Math.floor(tex.width / 2)) * 4
        return Array.from(tex.data.slice(i, i + 4)).every((v, k) => Math.abs(v - RED[k]) <= 2) ? "red" : `other ${Array.from(tex.data.slice(i, i + 4))}`
    }

    test("Image: a file that is missing, then there, shows", async () => {
        const path = `${dir}/t936-missing-${stamp}.png`
        files.push(path)
        const e = engine()
        e.setGraph([asNode("img", "image", { assetRef: path })], [])
        await e.execute()
        const first = centre(e.getNodeOutput("img", "out-image"))
        const w = magerie.fs!.writeFileBuffer(path, redPng())
        if (!w.ok) throw new Error("write failed")
        await settle("the Image node reads the file once it is there", () => centre(e.getNodeOutput("img", "out-image")) === "red", { budgetMs: 4000 })
        // An error on an image port reads as no image on the board.
        expect(first).toBe("empty")
    })

    test("Image: bytes the GPU will not decode, then bytes it will, show", async () => {
        const good = redPng()
        const world = { ok: false }
        const e = engine()
        e.setAssetReader(() => world.ok ? good : new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer)
        e.setGraph([asNode("img", "image", { assetRef: `assets/t936-decode-${stamp}.png` })], [])
        await e.execute()
        await settle("the first run settles its stand-in", () => centre(e.getNodeOutput("img", "out-image")) !== "none", { budgetMs: 4000 })
        const first = centre(e.getNodeOutput("img", "out-image"))
        world.ok = true
        await settle("the Image node decodes the good bytes", () => centre(e.getNodeOutput("img", "out-image")) === "red", { budgetMs: 4000 })
        // The checkerboard is a CPU image: no texture on the board.
        expect(first).toBe("empty")
    })

    test("videoProxy: a source that is not there, then is, plays", async () => {
        const path = `${dir}/t936-source-${stamp}.mp4`
        files.push(path)
        const e = engine()
        e.setGraph([asNode("vp", "videoProxy", {
            sourcePath: path, sourceGuid: "", duration: 2, fps: 30, width: 64, height: 64, rotation: 0,
            hasAudio: false, codec: "h264", proxyRef: "", proxyEnabled: false, proxyHeight: 540,
        })], [])
        await e.execute()
        const first = e.getNodeOutput("vp", "out-video")?.type ?? "none"
        const w = magerie.fs!.writeFile(path, "not really a video, but it is there")
        if (!w.ok) throw new Error("write failed")
        await settle("the proxy builds its clip once the source is there", () => e.getNodeOutput("vp", "out-video")?.type === "video", { budgetMs: 4000 })
        expect(first).toBe("empty")
    })

    test("vectorFrame: a listed image member that would not read, then does, paints", async () => {
        const good = redPng()
        const world = { ok: false }
        const ref = `assets/t936-member-${stamp}.png`
        const e = engine()
        e.setAssetReader(() => world.ok ? good : null)
        e.setAssetLocator(() => ({ path: `${dir}/t936-doc-${stamp}.mage`, id: ref.slice("assets/".length), hash: "h" }))
        const member: FrameMember = {
            id: "m1", anchors: [], closed: false, style: { fill: "none", stroke: "none", strokeWidth: 0 },
            image: { rect: { x: 0, y: 0, width: 32, height: 32 }, assetRef: ref },
        } as unknown as FrameMember
        e.setGraph([asNode("vf", "vectorFrame", {
            width: 32, height: 32, pixelRatio: 1, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed",
            memberOrder: [], _members: [member],
        })], [])
        await e.execute()
        const first = centre(e.getNodeOutput("vf", "out-image"))
        world.ok = true
        await settle("the frame paints the member once it reads", () => centre(e.getNodeOutput("vf", "out-image")) === "red", { budgetMs: 4000 })
        expect(first.startsWith("other")).toBe(true)
    })

    test("Subgraph: an inside that reads a missing file heals the wrapper", async () => {
        // img > inner (Invert) grouped into S, then after (Invert) outside, so S
        // exports inner's output: the mark reaches S only through inner.
        const path = `${dir}/t936-inside-${stamp}.png`
        files.push(path)
        // The plain file read, as on the board above: no layers, or the
        // defaults give it a layer stack, which reads through another path.
        const img = createGraphNode({ type: "image", id: "img", x: 0, y: 0, params: { assetRef: path, layers: [] } })
        const inner = createGraphNode({ type: "invert", id: "inner", x: 300, y: 0 })
        const after = createGraphNode({ type: "invert", id: "after", x: 600, y: 0 })
        const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
        const flat: Graph = {
            nodes: [img, inner, after],
            connections: [
                { id: generateConnectionId(), fromNodeId: "img", fromPortId: portOf(img, "out-image", true), toNodeId: "inner", toPortId: portOf(inner, "in-image", false) },
                { id: generateConnectionId(), fromNodeId: "inner", fromPortId: portOf(inner, "out-image", true), toNodeId: "after", toPortId: portOf(after, "in-image", false) },
            ],
        }
        const grouped = convertSelectionToSubgraph(flat, new Set(["img", "inner"]))
        if (!grouped) throw new Error("group")
        installChildGraphSyncProvider()
        const e = engine()
        e.setGraph(toExecutableNodes(grouped.graph.nodes), grouped.graph.connections)
        await e.execute()
        const afterPort = portOf(after, "out-image", true)
        const first = centre(e.getNodeOutput("after", afterPort))
        const wid = grouped.wrapperId
        const h = (e as unknown as { handle: { getNodeOutput(id: string, port: string): unknown; getNodeState(id: string): string } }).handle
        const diag = () => JSON.stringify({
            wrapper: (grouped.graph.nodes.find(n => n.id === wid)?.outputs ?? []).map(p => [p.id, h.getNodeOutput(wid, p.id)]),
            afterIn: grouped.graph.connections.filter(c => c.toNodeId === "after").map(c => `${c.fromNodeId}@${c.fromPortId}`), wrapperState: h.getNodeState(wid), afterState: h.getNodeState("after"),
            errors: [...e.getState().errors], after: centre(e.getNodeOutput("after", afterPort)), file: magerie.fs!.exists(path),
        })
        const w = magerie.fs!.writeFileBuffer(path, redPng())
        if (!w.ok) throw new Error("write failed")
        await settle("the wrapper re-runs its inside once the file is there", () => centre(e.getNodeOutput("after", afterPort)) === "red", { budgetMs: 4000, diagnose: diag })
        expect(first === "red").toBe(false)
    })
})
