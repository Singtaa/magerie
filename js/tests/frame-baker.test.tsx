// Frame Baker (imageArray Phase 2) - executor + bake loop + body smoke.
// The PURE executor is pinned with a mock context, and useFrameBake is driven
// directly with a stub engine (upstream descriptor), stubbed gpu
// encode/decode, recorded writes and dispatched params.

import React from "react"
import { skip, describe, test, expect, beforeEach, mountWithProviders, flushAll, settle, missing, expectDialog, pointerSequence, getText } from "./framework"
import { frameBakerNode, makeAddonModelNode, nodeRegistry, signingPortId } from "../src/nodes"
import { useFrameBake } from "../src/app"
import { PlaybackStore } from "../src/pipeline"
import { computeFilterChainHash, computeFilterBakeHash } from "../src/video"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import { addFilterUsageCounts } from "../src/graph-model"
import type { FrameBakerParams } from "../src/node-types"
import type { ImageArrayDesc } from "../src/image-array"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"
import { stagesLikeWrites } from "./test-helpers"

// Late-bound bridge from the bake-loop describe's harness to the A1 describe.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let runBakeWith: (params: Partial<FrameBakerParams>, opts: any) => Promise<any> = () => { throw new Error("harness not initialized") }

// Swappable per-test impl + estimate behind a registered synthetic imageOp
// def ("addon:test-up") — the capability route the loop actually dispatches
// (no injection seam; tests register defs like production does).
type ChainRGBA = { data: Uint8Array; width: number; height: number }
let chainOpImpl: ((nodeType: string, src: ChainRGBA) => Promise<ChainRGBA | null>) | null = null
let chainOpEstimate: { singleRun?: boolean } = {}
// Records ctx.previousResult texture ids per apply call (consistency chaining).
let chainPrevSeen: Array<string | undefined> = []
nodeRegistry.register({
    type: "addon:test-up",
    displayName: "Test Up",
    description: "synthetic imageOp chain entry for tests",
    category: "FILTERS",
    ports: { inputs: [{ id: "in", name: "In", type: "image" }], outputs: [{ id: "out", name: "Out", type: "image" }] },
    parameters: {},
    getDefaultParams: () => ({}),
    execute: async () => [],
    imageOp: {
        apply: async (node: { type: string }, input: { textureId: string }, ctx: { gpu: { readbackTexture?: (t: string) => ChainRGBA | null | undefined; createTextureFromRGBA?: (d: Uint8Array, w: number, h: number) => string | null | undefined }; previousResult?: { textureId: string } }) => {
            chainPrevSeen.push(ctx.previousResult?.textureId)
            const rb = ctx.gpu.readbackTexture?.(input.textureId)
            if (!rb) throw new Error("no readback")
            const impl = chainOpImpl
            if (!impl) return null
            const result = await impl(String(node.type), rb)
            if (!result) return null
            const tex = ctx.gpu.createTextureFromRGBA?.(result.data, result.width, result.height)
            return tex ? { textureId: tex } : null
        },
        estimate: () => chainOpEstimate,
    },
} as never)

// Synthetic BATCH-capable def (sheet-mode barrier): applyBatch runs once
// over all frames when batchActive is true; apply is the per-frame
// fallback (pass-through).
let batchOpCalls: Array<{ textureIds: string[] }> = []
let batchOpActive = true
let batchOpEstimate: { singleRun?: boolean } = {}
let batchOpResultCount: number | null = null   // null = one output per input
nodeRegistry.register({
    type: "addon:test-sheet",
    displayName: "Test Sheet",
    description: "synthetic batch imageOp for tests",
    category: "FILTERS",
    ports: { inputs: [{ id: "in", name: "In", type: "image" }], outputs: [{ id: "out", name: "Out", type: "image" }] },
    parameters: {},
    getDefaultParams: () => ({}),
    execute: async () => [],
    imageOp: {
        apply: async () => null,
        batchActive: () => batchOpActive,
        applyBatch: async (_node: unknown, inputs: Array<{ textureId: string }>, ctx: { gpu: { createTextureFromRGBA?: (d: Uint8Array, w: number, h: number) => string | null | undefined } }) => {
            batchOpCalls.push({ textureIds: inputs.map(i => i.textureId) })
            const count = batchOpResultCount ?? inputs.length
            const ids: string[] = []
            for (let i = 0; i < count; i++) {
                const t = ctx.gpu.createTextureFromRGBA?.(new Uint8Array([1, 2, 3, 4]), 1, 1)
                if (t) ids.push(t)
            }
            return { textureIds: ids }
        },
        estimate: () => batchOpEstimate,
    },
} as never)

function makeContext(): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "fbk-test",
        getInput: () => null,
        reportProgress: () => {},
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 1024, height: 1024 },
        getState: <T,>(key: string): T | undefined => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T): void => { state.set(key, value) },
        getNodeState: () => undefined,
        setNodeState: () => {},
        gpu: undefined as unknown as ExecutionContext["gpu"],
    }
}

function bakerParams(overrides?: Partial<FrameBakerParams>): FrameBakerParams {
    return {
        filters: [], resultRefs: [], resultHolds: [], width: 0, height: 0,
        bakeSourceRevision: 0, bakeUpstreamId: "", bakeGraphHash: "", lastBakeAt: 0, ...overrides,
    }
}

describe("frameBaker executor (imageArray P2)", () => {
    test("un-baked (no resultRefs) -> empty output", async () => {
        const out = await frameBakerNode.execute(bakerParams(), makeContext())
        expect(out.length).toBe(1)
        expect(out[0].portId).toBe("out-frames")
        expect(out[0].output.type).toBe("empty")
    })

    test("baked -> imageArray descriptor over the result assets, holds carried, revision = lastBakeAt", async () => {
        const out = await frameBakerNode.execute(bakerParams({
            resultRefs: ["assets/import-a.png", "assets/import-b.png"],
            resultHolds: [1, 3],
            width: 64, height: 48,
            lastBakeAt: 1234,
        }), makeContext())
        expect(out[0].output.type).toBe("imageArray")
        if (out[0].output.type !== "imageArray") return
        const desc = out[0].output.descriptor
        expect(desc.width).toBe(64)
        expect(desc.height).toBe(48)
        expect(desc.revision).toBe(1234)
        expect(desc.frames.length).toBe(2)
        expect(desc.frames[0].assetRef).toBe("assets/import-a.png")
        expect(desc.frames[0].hold).toBe(undefined)
        expect(desc.frames[1].assetRef).toBe("assets/import-b.png")
        expect(desc.frames[1].hold).toBe(3)
    })

    test("ports: in-frames/out-frames imageArray; category FILTERS; defaults un-baked", () => {
        expect(frameBakerNode.ports.inputs[0].type).toBe("imageArray")
        expect(frameBakerNode.ports.outputs[0].type).toBe("imageArray")
        expect(frameBakerNode.category).toBe("FILTERS")
        const d = frameBakerNode.getDefaultParams!() as FrameBakerParams
        expect(d.filters.length).toBe(0)
        expect(d.resultRefs.length).toBe(0)
        expect(d.lastBakeAt).toBe(0)
    })
})

describe("useFrameBake bake loop (imageArray P2)", () => {
    const SRC_DESC: ImageArrayDesc = {
        width: 32, height: 24, revision: 7,
        frames: [
            { assetRef: "assets/f0.png" },
            { assetRef: "assets/f1.png", hold: 3 },
            { assetRef: "assets/f2.png" },
        ],
    }

    interface GpuRec { encoded: string[]; released: string[]; readbacks: string[] }
    function installGpuStubs(rec: GpuRec): () => void {
        const g = magerie.gpu as unknown as Record<string, unknown>
        const saved = {
            encodeTextureToPng: g.encodeTextureToPng,
            loadImageFromBytes: g.loadImageFromBytes,
            releaseTexture: g.releaseTexture,
            hasTexture: g.hasTexture,
            getTextureSize: g.getTextureSize,
            readbackTexture: g.readbackTexture,
            createTextureFromRGBA: g.createTextureFromRGBA,
        }
        let n = 0
        let up = 0
        g.encodeTextureToPng = (tex: string) => { rec.encoded.push(tex); return new Uint8Array([9, 9, 9]).buffer }
        g.loadImageFromBytes = () => ({ textureId: `img-${n++}`, width: 32, height: 24 })
        g.releaseTexture = (id: string) => { rec.released.push(id) }
        g.hasTexture = () => true
        g.getTextureSize = () => ({ width: 32, height: 24 })
        g.readbackTexture = (tex: string) => { rec.readbacks.push(tex); return { data: new Uint8Array([1, 2, 3, 4]), width: 32, height: 24 } }
        g.createTextureFromRGBA = (_d: Uint8Array, _w: number, _h: number) => `ai-${up++}`
        return () => { Object.assign(g, saved) }
    }

    function makeBakerNode(params: Partial<FrameBakerParams>) {
        return {
            id: "fbk1", type: "frameBaker", x: 0, y: 0, label: "Frame Baker",
            params: { ...bakerParams(params) } as unknown as Record<string, unknown>,
        }
    }

    async function runBake(node: ReturnType<typeof makeBakerNode>, opts: { connected?: boolean; desc?: ImageArrayDesc | null; resolve?: (fid: string) => string | undefined; addonOp?: (nodeType: string, src: { data: Uint8Array; width: number; height: number }) => Promise<{ data: Uint8Array; width: number; height: number } | null> } = {}) {
        const { connected = true } = opts
        const desc = opts.desc === undefined ? SRC_DESC : opts.desc
        const rec: GpuRec = { encoded: [], released: [], readbacks: [] }
        const restoreGpu = installGpuStubs(rec)

        const store = new PlaybackStore()
        const filterCalls: Array<{ cgid: string; inputTex: string }> = []
        store.setRunFilterGraph((cgid, inputTex) => { filterCalls.push({ cgid, inputTex }); return `filt-${filterCalls.length}` })

        const graphRef = {
            current: {
                nodes: [
                    node,
                    { id: "u1", type: "flipbook", x: -100, y: 0, params: {} },
                    // Addon chain entry (A1): type carries the addon prefix.
                    { id: "ad1", type: "addon:test-up", x: 0, y: 200, label: "Upscale", params: {} },
                    // Batch chain entry (sheet mode): barrier over all frames.
                    { id: "sh1", type: "addon:test-sheet", x: 0, y: 400, label: "Sheet", params: {} },
                ],
                connections: connected ? [{ id: "c", fromNodeId: "u1", fromPortId: "u1-out-frames", toNodeId: "fbk1", toPortId: "fbk1-in-frames" }] : [],
            },
        }
        const persisted: Array<{ paramKey?: string; value?: unknown }> = []
        const dispatchGraphActionRef = { current: (a: { paramKey?: string; value?: unknown }) => persisted.push(a) }
        const writes: Array<{ id: string; type: string }> = []
        const reads: string[] = []
        const docHandleRef = {
            current: stagesLikeWrites({
                writeAsset: (id: string, type: string) => { writes.push({ id, type }); return true },
                readAsset: (ref: string) => { reads.push(ref); return new Uint8Array([1]).buffer },
            }) as never,
        }
        const engineCalls: Array<{ nodeId: string; portId: string }> = []
        const stubEngine = {
            getNodeOutput: (nodeId: string, portId: string): NodeOutput | null => {
                engineCalls.push({ nodeId, portId })
                return desc ? { type: "imageArray", descriptor: desc } : { type: "empty" }
            },
        }

        chainOpImpl = opts.addonOp ?? null
        const bakeCompletes: Array<{ nodeId: string; desc: ImageArrayDesc }> = []
        let handler: ((nodeId: string) => void) | null = null
        function Probe() {
            const r = useFrameBake({
                playbackStore: store,
                graphRef: graphRef as never,
                dispatchGraphActionRef: dispatchGraphActionRef as never,
                docHandleRef,
                pipelineEngine: stubEngine,
                resolveFilterGraphId: opts.resolve ?? ((fid: string) => `cg-${fid}`),
                onBakeComplete: (nodeId, d) => bakeCompletes.push({ nodeId, desc: d }),
            })
            handler = r.handleFrameBakeFromNode
            return null
        }
        const progressBefore = new Set(magerie.progress.getSnapshot().map(e => e.id))
        mountWithProviders(<Probe />)
        handler!("fbk1")
        try {
            await settle("the bake's end", () => persisted.some(p => p.paramKey === "lastBakeAt")
                || magerie.progress.getSnapshot().some(e => !progressBefore.has(e.id) && e.status === "failed")
                || !connected || !desc || desc.frames.length === 0, { budgetMs: 2000 })
        } finally {
            restoreGpu()
        }
        const byKey = (k: string) => persisted.find(p => p.paramKey === k)?.value
        return { rec, filterCalls, persisted, writes, reads, engineCalls, byKey, bakeCompletes }
    }
    // Exposed for the A1 addon-chain describe below (same harness, different
    // filters/options).
    runBakeWith = (params, opts) => runBake(makeBakerNode(params), opts)

    test("pass-through bake (no filters): one embed per frame, refs + holds + metadata persisted", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const { rec, filterCalls, writes, reads, engineCalls, byKey, bakeCompletes } = await runBake(makeBakerNode({}))
        // Read the upstream OUTPUT, not params: the engine feed is the wire value.
        expect(engineCalls[0]).toEqual({ nodeId: "u1", portId: "u1-out-frames" })
        // 3 frames materialized from their assets, encoded raw (no filters).
        expect(reads).toEqual(["assets/f0.png", "assets/f1.png", "assets/f2.png"])
        expect(filterCalls.length).toBe(0)
        expect(rec.encoded).toEqual(["img-0", "img-1", "img-2"])
        expect(writes.length).toBe(3)
        expect(writes.every(w => w.type === "importedImage")).toBe(true)
        // Owned decode textures released after encode.
        for (const t of ["img-0", "img-1", "img-2"]) expect(rec.released.includes(t)).toBe(true)

        const refs = byKey("resultRefs") as string[]
        expect(refs.length).toBe(3)
        expect(refs.every(r => r.startsWith("assets/import-") && r.endsWith(".png"))).toBe(true)
        expect(byKey("resultHolds")).toEqual([1, 3, 1])
        expect(byKey("width")).toBe(32)

        // Completion hand-off: the freshly baked descriptor (asset entries +
        // holds) goes to onBakeComplete directly - the engine's cached baker
        // output is still pre-bake at this moment (auto-fill relies on it).
        expect(bakeCompletes.length).toBe(1)
        expect(bakeCompletes[0].nodeId).toBe("fbk1")
        expect(bakeCompletes[0].desc.frames.map(f => f.assetRef)).toEqual(refs)
        expect(bakeCompletes[0].desc.frames.map(f => f.hold)).toEqual([1, 3, 1])
        // The hand-off revision IS the persisted lastBakeAt (and the
        // executor's emitted descriptor revision): an importer's recorded
        // source revision stays in sync until the next bake.
        expect(bakeCompletes[0].desc.revision).toBe(byKey("lastBakeAt") as number)
        expect(byKey("height")).toBe(24)
        expect(byKey("bakeUpstreamId")).toBe("u1")
        expect(byKey("bakeSourceRevision")).toBe(7)
        expect(String(byKey("bakeGraphHash")).length > 0).toBe(true)
        expect((byKey("lastBakeAt") as number) > 0).toBe(true)
    })

    test("filter chain: per-frame chained runFilterGraph, FINAL output encoded, intermediates released", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const { rec, filterCalls } = await runBake(makeBakerNode({ filters: ["subA", "subB"] }))
        // 2 filters x 3 frames, chained: first takes the materialized texture,
        // second takes the first's output.
        expect(filterCalls.length).toBe(6)
        expect(filterCalls[0]).toEqual({ cgid: "cg-subA", inputTex: "img-0" })
        expect(filterCalls[1].cgid).toBe("cg-subB")
        expect(filterCalls[1].inputTex).toBe("filt-1")
        // Encoded the LAST filter output per frame, never the raw materialize.
        expect(rec.encoded.length).toBe(3)
        expect(rec.encoded.every(t => t.startsWith("filt-"))).toBe(true)
        // Every owned texture released: 3 decodes + 6 filter intermediates.
        for (let i = 0; i < 3; i++) expect(rec.released.includes(`img-${i}`)).toBe(true)
        for (let i = 1; i <= 6; i++) expect(rec.released.includes(`filt-${i}`)).toBe(true)
    })

    test("missing filter subgraph -> pass-through (skipped, not fatal)", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const { rec, filterCalls, byKey } = await runBake(makeBakerNode({ filters: ["gone"] }), { resolve: () => undefined })
        expect(filterCalls.length).toBe(0)
        expect(rec.encoded).toEqual(["img-0", "img-1", "img-2"])
        expect((byKey("resultRefs") as string[]).length).toBe(3)
    })

    test("no input connection / empty upstream -> nothing baked, nothing persisted", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        expectDialog({ kind: "alert", title: "Nothing to Bake" })
        const a = await runBake(makeBakerNode({}), { connected: false })
        expect(a.writes.length).toBe(0)
        expect(a.persisted.length).toBe(0)
        expectDialog({ kind: "alert", title: "Nothing to Bake" })
        const b = await runBake(makeBakerNode({}), { desc: null })
        expect(b.writes.length).toBe(0)
        expect(b.persisted.length).toBe(0)
    })
})

describe("Frame Baker body", () => {
    test("renders filter empty state + Bake button, frame-baker testIDs", () => {
        const node = createGraphNode({ type: "frameBaker", id: "fbk-ui", x: 100, y: 100 })
        mountWithProviders(
            <NodeGraphWithProviders initialGraph={{ nodes: [node], connections: [] }} />,
        )
        flushAll()
        expect(!!magerie.findElementByTestId("frame-baker-button-fbk-ui")).toBe(true)
        expect(!!magerie.findElementByTestId("frame-baker-filters-empty-fbk-ui")).toBe(true)
        // Un-baked: no stale dot.
        expect(!magerie.findElementByTestId("frame-baker-stale-dot-fbk-ui")).toBe(true)
    })
})

// A filter Subgraph a Frame Baker uses keeps count, as one an Image layer
// uses does: the tally feeds its link badge (#440).
describe("Frame Baker filter usage counts", () => {
    test("addFilterUsageCounts tallies image-layer and Frame Baker filter refs against the source", () => {
        const nodes = [
            { id: "img1", type: "image", params: { layers: [{ id: "L1", filterNodeId: "sub1" }, { id: "L2" }] } },
            { id: "fb1", type: "frameBaker", params: { filters: ["sub1", "sub2"] } },
            { id: "fb2", type: "frameBaker", params: { filters: ["sub1"] } },
            { id: "noise", type: "noise", params: {} },
        ] as never
        const counts = new Map<string, number>()
        addFilterUsageCounts(nodes, counts)
        // sub1: 1 image layer + 2 Frame Bakers.
        expect([counts.get("sub1"), counts.get("sub2"), counts.get("sub3")]).toEqual([3, 1, undefined])
    })

    test("a Subgraph used only as a Frame Baker filter shows its link badge", async () => {
        const sub = createGraphNode({
            type: "subgraph", id: "sub1", x: 40, y: 40, label: "Tonemap",
            params: {
                portSlots: [
                    { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                    { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
                ],
                assetSlots: [],
            },
        })
        const baker = createGraphNode({ type: "frameBaker", id: "fb1", x: 340, y: 40, params: { filters: ["sub1"] } })
        mountWithProviders(<NodeGraphWithProviders initialGraph={{ nodes: [sub, baker], connections: [] }} />)
        flushAll()
        // Liveness: the Baker lists the Subgraph as its filter, by name.
        expect(getText("frame-baker-filter-label-fb1-0")).toBe("Tonemap")
        await settle("the filter Subgraph's link badge", () => !!magerie.findElementByTestId("node-instance-badge-sub1"), { budgetMs: 3000 })
    })
})

// A1: addon model nodes as Frame Baker chain entries. The bake loop runs
// them directly (await), since a runFilterGraph interior cannot park on
// real async inference (#438 tripwire). Subgraph + addon entries mix in
// chain order; a missing model fails the bake with the actionable message.
describe("useFrameBake addon chain entries (A1)", () => {
    const SRC = {
        width: 32, height: 24, revision: 1,
        frames: [{ assetRef: "assets/a0.png" }, { assetRef: "assets/a1.png" }],
    }

    test("addon entry: per-frame readback -> op -> upload, result encoded and released", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const opCalls: string[] = []
        const addonOp = async (nodeType: string, src: { data: Uint8Array; width: number; height: number }) => {
            opCalls.push(nodeType)
            return { data: src.data, width: src.width * 2, height: src.height * 2 }
        }
        const r = await runBakeWith({ filters: ["ad1"] }, { desc: SRC, addonOp })
        // One inference per frame, fed the materialized frame's readback.
        expect(opCalls).toEqual(["addon:test-up", "addon:test-up"])
        expect(r.rec.readbacks).toEqual(["img-0", "img-1"])
        // The UPLOADED result is what gets encoded, and it's released after.
        expect(r.rec.encoded).toEqual(["ai-0", "ai-1"])
        expect(r.rec.released.includes("ai-0") && r.rec.released.includes("ai-1")).toBe(true)
        expect((r.byKey("resultRefs") as string[]).length).toBe(2)
    })

    test("mixed chain: subgraph filter output feeds the addon entry in order", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const opCalls: Array<{ type: string }> = []
        const addonOp = async (nodeType: string, src: { data: Uint8Array; width: number; height: number }) => {
            opCalls.push({ type: nodeType })
            return { data: src.data, width: src.width, height: src.height }
        }
        const r = await runBakeWith({ filters: ["subA", "ad1"] }, { desc: SRC, addonOp })
        // subA ran first (on the decode), then the addon read the FILTERED
        // texture, not the raw decode.
        expect(r.filterCalls.length).toBe(2)
        expect(r.filterCalls[0].inputTex).toBe("img-0")
        expect(r.rec.readbacks[0]).toBe("filt-1")
        expect(opCalls.length).toBe(2)
    })

    test("missing model: the bake fails with the actionable message, nothing persisted", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const addonOp = async () => { throw new Error("Upscale model not installed. Get it in Settings > Addons.") }
        const r = await runBakeWith({ filters: ["ad1"] }, { desc: SRC, addonOp })
        expect(r.writes.length).toBe(0)
        expect(r.persisted.length).toBe(0)
    })

    test("chain hash is sensitive to addon entries", () => {
        const nodes = [
            { id: "ad1", type: "addon:test-up", params: {} },
            { id: "fbk1", type: "frameBaker", params: {} },
        ]
        const a = computeFilterBakeHash("fbk1", nodes as never, [], ["ad1"], signingPortId)
        const b = computeFilterBakeHash("fbk1", ([{ ...nodes[0], type: "addon:test-bg" }, nodes[1]]) as never, [], ["ad1"], signingPortId)
        expect(a === b).toBe(false)
    })
})

// A1 drop gating: an addon model node alt-drags onto the Frame Baker's
// chain, and a stray drop on empty board mints no instance.
describe("addon node alt-drop onto bakers (A1)", () => {
    function drag(fromId: string, toId: string | null, endX?: number, endY?: number): void {
        const from = magerie.findElementByTestId(fromId)!.getScreenRect()
        const sx = from.x + from.width / 2
        const sy = from.y + from.height / 2
        let tx = endX ?? 0
        let ty = endY ?? 0
        if (toId) {
            const to = magerie.findElementByTestId(toId)!.getScreenRect()
            tx = to.x + to.width / 2
            ty = to.y + to.height / 2
        }
        const alt = { modifiers: magerie.Modifier.Alt }
        pointerSequence([{ type: "down", x: sx, y: sy, ...alt }])
        pointerSequence([{ type: "move", x: sx + 20, y: sy + 8, ...alt }])
        pointerSequence([{ type: "move", x: tx, y: ty, ...alt }])
        pointerSequence([{ type: "up", x: tx, y: ty, ...alt }])
    }

    test("frame baker appends to the chain; empty board is a no-op", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        nodeRegistry.register(makeAddonModelNode({ addonId: "a1test", op: "upscale", displayName: "Up Test", modelPath: "m" }))
        const addon = createGraphNode({ type: "addon:a1test" as never, id: "adX", x: 40, y: 80 })
        const fbk = createGraphNode({ type: "frameBaker", id: "fbkD", x: 380, y: 60 })
        mountWithProviders(<NodeGraphWithProviders initialGraph={{ nodes: [addon, fbk], connections: [] }} />)
        flushAll()

        // Frame baker: the drop appends -> a filter row appears with the label.
        drag("node-adX", "node-fbkD")
        expect(!!magerie.findElementByTestId("frame-baker-filter-row-fbkD-0")).toBe(true)

        // Empty board: addon nodes don't instance -> still exactly one addon node.
        const before = magerie.findElementByTestId("node-adX")!.getScreenRect()
        drag("node-adX", null, before.x + before.width + 260, before.y + 220)
        // Only the original addon node body exists (an instance would add a
        // second node-* whose params mirror adX; cheap proxy: the frame
        // baker's chain still has exactly one row).
        expect(!magerie.findElementByTestId("frame-baker-filter-row-fbkD-1")).toBe(true)
    })
})

// B1: an addon model node is an imageOp node, so it alt-drops onto the Frame
// Baker chain. (Was the AI Image Generator until the cloud-AI removal; the
// addon placeholder is always registered, so the fixture is always available.)
describe("addon model node alt-drop onto Frame Baker (B1)", () => {
    test("drop appends a chain row", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        const gen = createGraphNode({ type: "addon:esrgan-upscale", id: "genX", x: 40, y: 80 })
        const fbk = createGraphNode({ type: "frameBaker", id: "fbkG", x: 420, y: 60 })
        mountWithProviders(<NodeGraphWithProviders initialGraph={{ nodes: [gen, fbk], connections: [] }} />)
        flushAll()
        const from = magerie.findElementByTestId("node-genX")!.getScreenRect()
        const to = magerie.findElementByTestId("node-fbkG")!.getScreenRect()
        const alt = { modifiers: magerie.Modifier.Alt }
        pointerSequence([{ type: "down", x: from.x + from.width / 2, y: from.y + 12, ...alt }])
        pointerSequence([{ type: "move", x: from.x + from.width / 2 + 24, y: from.y + 20, ...alt }])
        pointerSequence([{ type: "move", x: to.x + to.width / 2, y: to.y + to.height / 2, ...alt }])
        pointerSequence([{ type: "up", x: to.x + to.width / 2, y: to.y + to.height / 2, ...alt }])
        expect(!!magerie.findElementByTestId("frame-baker-filter-row-fbkG-0")).toBe(true)
    })
})

// Consistency chaining: each imageOp entry sees ITS OWN previous output as
// ctx.previousResult, held alive across the frame boundary and released on
// replace / bake end.
describe("useFrameBake previousResult threading", () => {
    const SRC = { width: 32, height: 24, revision: 1, frames: [{ assetRef: "assets/a0.png" }, { assetRef: "assets/a1.png" }, { assetRef: "assets/a2.png" }] }

    test("frame N sees frame N-1's result; all held results released by bake end", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        chainPrevSeen = []
        const r = await runBakeWith({ filters: ["ad1"] }, { desc: SRC, addonOp: async (_t: string, src: { data: Uint8Array; width: number; height: number }) => src })
        // Frame 1: no previous. Frames 2-3: the entry's own prior outputs.
        expect(chainPrevSeen).toEqual([undefined, "ai-0", "ai-1"])
        // Lifetime: ai-0/ai-1 released when replaced, ai-2 at bake end.
        for (const t of ["ai-0", "ai-1", "ai-2"]) expect(r.rec.released.includes(t)).toBe(true)
        // And exactly once each (no double release from the owned list).
        for (const t of ["ai-0", "ai-1", "ai-2"]) {
            expect(r.rec.released.filter((x: string) => x === t).length).toBe(1)
        }
    })
})

// Sheet-mode batch barrier: applyBatch entries run ONCE over all frames

describe("useFrameBake batch barrier (sheet mode)", () => {
    const SRC3 = { width: 32, height: 24, revision: 1, frames: [{ assetRef: "assets/b0.png" }, { assetRef: "assets/b1.png" }, { assetRef: "assets/b2.png" }] }

    beforeEach(() => {
        batchOpCalls = []
        batchOpActive = true
        batchOpEstimate = {}
        batchOpResultCount = null
        chainOpEstimate = {}
    })

    test("batch entry runs once with every frame; results encode per frame", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const r = await runBakeWith({ filters: ["sh1"] }, { desc: SRC3 })
        expect(batchOpCalls.length).toBe(1)
        expect(batchOpCalls[0].textureIds.length).toBe(3)
        expect((r.byKey("resultRefs") as string[]).length).toBe(3)
        expect(r.writes.length).toBe(3)
        expect(!!r.bakeCompletes.length).toBe(true)
    })

    test("per-frame entries BEFORE the barrier feed it their outputs", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const addonOp = async (_t: string, src: { data: Uint8Array; width: number; height: number }) => src
        const r = await runBakeWith({ filters: ["ad1", "sh1"] }, { desc: SRC3, addonOp })
        expect(batchOpCalls.length).toBe(1)
        // test-up produced ai-* textures; the barrier must see THOSE, not
        // the raw materialized frames.
        expect(batchOpCalls[0].textureIds.every(t => t.startsWith("ai-"))).toBe(true)
        expect((r.byKey("resultRefs") as string[]).length).toBe(3)
    })

    test("batchActive false -> per-frame path, no barrier call", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        batchOpActive = false
        const r = await runBakeWith({ filters: ["sh1"] }, { desc: SRC3 })
        expect(batchOpCalls.length).toBe(0)
        // apply() returns null -> pass-through: frames bake unchanged.
        expect((r.byKey("resultRefs") as string[]).length).toBe(3)
    })

    test("result-count mismatch fails the bake (no metadata persisted)", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        batchOpResultCount = 2
        const r = await runBakeWith({ filters: ["sh1"] }, { desc: SRC3 })
        expect(r.byKey("lastBakeAt")).toBeUndefined()
        expect(r.bakeCompletes.length).toBe(0)
    })
})

// The chain hash folds each filter Subgraph's INTERIOR in, so editing a
// filter's inside (a Tonemap curve, an animated Time param) stales the bake,
// where filter node ids alone would not.
describe("filter-chain hash (#440)", () => {
    const filterNode = (id: string, interiorParam: unknown) => ({
        id, type: "subgraph", label: "Tonemap",
        subgraph: {
            nodes: [
                { id: "0-in", type: "image", params: {} },
                { id: "0-tone", type: "tonemap", params: { curve: interiorParam } },
                { id: "0-out", type: "image", params: {} },
            ],
            connections: [
                { fromNodeId: "0-in", fromPortId: "out", toNodeId: "0-tone", toPortId: "in" },
                { fromNodeId: "0-tone", fromPortId: "out", toNodeId: "0-out", toPortId: "in" },
            ],
        },
    })

    test("editing a filter's INTERIOR param changes the chain hash", () => {
        const before = computeFilterChainHash(["f1"], [filterNode("f1", 0.5)], signingPortId)
        const after = computeFilterChainHash(["f1"], [filterNode("f1", 0.9)], signingPortId)
        expect(after).not.toBe(before)
    })

    test("reordering the chain changes the hash (filters apply in sequence)", () => {
        const nodes = [filterNode("f1", 0.5), filterNode("f2", 0.5)]
        expect(computeFilterChainHash(["f1", "f2"], nodes, signingPortId)).not.toBe(computeFilterChainHash(["f2", "f1"], nodes, signingPortId))
    })

    test("a subgraph node MOVE (no param change) does NOT change the hash", () => {
        const a = filterNode("f1", 0.5)
        const b = filterNode("f1", 0.5)
        // Simulate a position/label move: fields outside `params`.
        ;(b.subgraph!.nodes[1] as Record<string, unknown>).x = 999
        ;(b.subgraph!.nodes[1] as Record<string, unknown>).label = "moved"
        expect(computeFilterChainHash(["f1"], [b], signingPortId)).toBe(computeFilterChainHash(["f1"], [a], signingPortId))
    })

    test("empty chain hashes to \"\"; a missing filter still yields a stable hash", () => {
        expect(computeFilterChainHash([], [], signingPortId)).toBe("")
        expect(computeFilterChainHash(["gone"], [], signingPortId).length > 0).toBe(true)
    })

    test("computeFilterBakeHash flips when a filter interior edits, even with the SAME feed + filter list", () => {
        const feed = [
            { id: "fl1", type: "flipbook", params: {} },
            { id: "fbk1", type: "frameBaker", params: { filters: ["f1"] } },
        ]
        const conns = [{ fromNodeId: "fl1", fromPortId: "out-frames", toNodeId: "fbk1", toPortId: "in-frames" }]
        const h1 = computeFilterBakeHash("fbk1", [...feed, filterNode("f1", 0.5)] as never, conns, ["f1"], signingPortId)
        const h2 = computeFilterBakeHash("fbk1", [...feed, filterNode("f1", 0.9)] as never, conns, ["f1"], signingPortId)
        expect(h2).not.toBe(h1)
    })
})
