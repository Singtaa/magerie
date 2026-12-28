// Filter subgraph cache (#20)
//
// executeWithLayers() used to re-run every layer's filter subgraph on every
// image.execute invocation. During playback with a time-dependent upstream
// that's every tick — wasted GPU work when the filter params haven't changed.
//
// The cache key is the input texture id + paintVersion and the filter graph
// BY VALUE (its JSON plus the native child graph id). It was the graph's
// object identity, which never held under the native engine: instance state
// there is JSON, re-parsed on every read (#774, the block at the end).
//
// This test pins the cache by instrumenting a GPU that counts filter calls
// and verifying the second execution doesn't re-run the subgraph.

import { describe, test, expect } from "./framework"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
} from "../src/pipeline"
import { imageNode } from "../src/nodes/io/image"

interface FilterGpuStats {
    invertCalls: string[]
    // Each `context.runChildImageGraph` invocation (one native filter run)
    // records its input texture id. Replaces the old per-invert counter:
    // since AGR P5.1.x (#322) the filter graph runs natively, not through
    // a JS executor, so the cache is pinned at the JS-facing native entry
    // point instead of by counting `gpu.applyInvert`.
    filterRunCalls: string[]
    blendCalls: Array<{ base: string; top: string; mode: number; opacity: number }>
    allocations: string[]
    refcounts: Record<string, number>
}

function createFilterGpu(): { gpu: GPUContext; stats: FilterGpuStats } {
    const stats: FilterGpuStats = {
        invertCalls: [],
        filterRunCalls: [],
        blendCalls: [],
        allocations: [],
        refcounts: {},
    }
    let nextId = 1
    const alloc = (prefix: string): string => {
        const id = `${prefix}-${nextId++}`
        stats.allocations.push(id)
        stats.refcounts[id] = 1
        return id
    }
    const gpu: GPUContext = {
        createBlankTexture: () => alloc("blank"),
        createNoiseTexture: () => alloc("noise"),
        createGradientTexture: () => alloc("gradient"),
        createSolidColorTexture: () => alloc("solid"),
        createSDFShapeTexture: () => alloc("sdf"),
        createTextTexture: () => alloc("text"),
        applyBlur: (id) => alloc(`blur-${id}`),
        applyColorAdjust: (id) => alloc(`ca-${id}`),
        applySharpen: (id) => alloc(`sharpen-${id}`),
        applyLevels: (id) => alloc(`levels-${id}`),
        applyInvert: (id) => {
            stats.invertCalls.push(id)
            return alloc(`invert-${id}`)
        },
        applyThreshold: (id) => alloc(`threshold-${id}`),
        applyTransform: (id) => alloc(`transform-${id}`),
        applyCrop: (id) => alloc(`crop-${id}`),
        applyBlend: () => alloc("blend"),
        applyComposite: (a, b) => alloc(`composite-${a}-${b}`),
        applyMask: () => alloc("mask"),
        applyGradientMap: (id) => alloc(`gm-${id}`),
        applyWarp: (id) => alloc(`warp-${id}`),
        applyTile: (id) => alloc(`tile-${id}`),
        applyHslAdjust: (id) => alloc(`hsl-${id}`),
        blendTextures: (base, top, mode, opacity) => {
            stats.blendCalls.push({ base, top, mode: mode ?? 0, opacity: opacity ?? 0 })
            return alloc(`blend-${base}-${top}`)
        },
        blendTexturesMasked: () => alloc("blendMasked"),
        blendTexturesRegion: () => {},
        compositeLayers: () => alloc("composite"),
        releaseTexture: (id) => {
            const c = stats.refcounts[id] ?? 0
            if (c > 0) stats.refcounts[id] = c - 1
        },
        retainTexture: (id) => {
            stats.refcounts[id] = (stats.refcounts[id] ?? 0) + 1
        },
        hasTexture: (id) => (stats.refcounts[id] ?? 0) > 0,
        getTextureSize: () => ({ width: 256, height: 256 }),
        copyTexture: (id) => alloc(`copy-${id}`),
        loadImageFromFile: () => null,
        exportTexture: () => null,
        readbackTexture: () => null,
        resizeTexture: (id) => alloc(`resized-${id}`),
        compileAndRunShader: () => null,
        applyChannelSplit: () => [alloc("r"), alloc("g"), alloc("b"), alloc("a")],
        applyChannelMerge: () => alloc("merge"),
        applyChannelShuffle: (id) => alloc(`shuffle-${id}`),
        applyPremultiplyAlpha: (id) => alloc(`premul-${id}`),
        applyColorSpaceDecompose: () => [alloc("x"), alloc("y"), alloc("z")],
        applyColorSpaceCompose: () => alloc("compose"),
        applyLuminance: (id) => alloc(`lum-${id}`),
        applyChannelClamp: (id) => alloc(`clamp-${id}`),
        applyChannelMath: () => alloc("math"),
        applyChannelMix: () => alloc("mix"),
        applyDropShadow: (id) => alloc(`shadow-${id}`),
        applyColorPalette: (id) => alloc(`palette-${id}`),
        applyNormalMap: (id) => alloc(`normal-${id}`),
        applyEdgeDetect: (id) => alloc(`edge-${id}`),
        applyCurvature: (id) => alloc(`curv-${id}`),
        applyAmbientOcclusion: (id) => alloc(`ao-${id}`),
        applyCurves: (id) => alloc(`curves-${id}`),
        applyColorBalance: (id) => alloc(`cb-${id}`),
        applyPosterize: (id) => alloc(`post-${id}`),
        applyPixelate: (id) => alloc(`pix-${id}`),
        applyScatter: () => alloc("scatter"),
        applyPattern: () => alloc("pattern"),
    } as unknown as GPUContext
    return { gpu, stats }
}

function makeContext(
    gpu: GPUContext,
    state: Map<string, unknown>,
    stats: FilterGpuStats,
    opts: { jsonState?: boolean } = {},
): ExecutionContext {
    // Per-node state slots backing getNodeState / setNodeState.
    const perNode = new Map<string, Map<string, unknown>>()
    // jsonState: instance state the way NativePipelineEngine holds it, a JSON
    // string per key, parsed on every read (readInstanceState) and
    // stringified on every write (writeInstanceState). Each read returns a
    // FRESH object, so nothing read from state keeps its identity (#774).
    if (opts.jsonState) {
        return {
            ...makeContext(gpu, state, stats),
            getState: <T,>(key: string) => {
                const v = state.get(key)
                return v === undefined ? undefined : JSON.parse(JSON.stringify(v)) as T
            },
            setState: <T,>(key: string, value: T) => {
                if (value === undefined || value === null) state.delete(key)
                else state.set(key, JSON.parse(JSON.stringify(value)))
            },
        }
    }
    return {
        nodeId: "test-img",
        getInput: () => null,
        reportProgress: () => { /* noop */ },
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 256, height: 256 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => {
            if (value === undefined) state.delete(key)
            else state.set(key, value)
        },
        getNodeState: <T,>(otherId: string, key: string) => perNode.get(otherId)?.get(key) as T | undefined,
        setNodeState: <T,>(otherId: string, key: string, value: T) => {
            let m = perNode.get(otherId)
            if (!m) { m = new Map(); perNode.set(otherId, m) }
            m.set(key, value)
        },
        // Native filter run (AGR P5.1.x, #322). Stands in for the C++
        // `runFilterChildGraph`: records the call and returns a freshly
        // allocated texture the caller OWNS (+1 ref) — exactly the
        // refcount contract `executeWithLayers` bookkeeping relies on.
        runChildImageGraph: (_childGraphId, inputTextureId, w, h) => {
            stats.filterRunCalls.push(inputTextureId)
            return gpu.createBlankTexture(w, h, 0, 0, 0, 0)
        },
        gpu,
    }
}

/**
 * Build a filter subgraph that inverts its image input. One exported
 * "image" input primitive, one exported "image" output primitive, and an
 * invert node in between. Matches the shape `executeFilterSubgraph`
 * expects in state under `filterGraph:${layerId}`.
 */
function makeInvertFilterGraph(): unknown {
    return {
        nodes: [
            {
                id: "in",
                type: "image",
                label: "in",
                exported: true,
                params: {},
            },
            {
                id: "invert",
                type: "invert",
                label: "invert",
                params: {},
            },
            {
                id: "out",
                type: "image",
                label: "out",
                exported: true,
                params: {},
            },
        ],
        connections: [
            { fromNodeId: "in", fromPortId: "out-image", toNodeId: "invert", toPortId: "in-image" },
            { fromNodeId: "invert", fromPortId: "out-image", toNodeId: "out", toPortId: "in-image" },
        ],
    }
}

describe("filter subgraph cache (#20)", () => {
    test("second execute with unchanged inputs does not re-run the filter subgraph", async () => {
        const { gpu, stats } = createFilterGpu()
        const state = new Map<string, unknown>()

        // Prime the instance state that the Image node's executeWithLayers path reads
        const layerId = "layer-a"
        const filterGraph = makeInvertFilterGraph()
        state.set(`filterGraph:${layerId}`, filterGraph)
        // The native child-graph id the executor passes to runChildImageGraph.
        state.set(`filterGraphId:${layerId}`, "child-graph-a")
        // Pretend the painting system already registered a paint canvas
        // texture for this layer (so there's a stable input texture id).
        const paintCanvasId = "paint-canvas-1"
        stats.refcounts[paintCanvasId] = 1
        state.set(`paintCanvasTextureId:${layerId}`, paintCanvasId)

        const params = {
            assetRef: "",
            canvasWidth: 256,
            canvasHeight: 256,
            locked: true, // ignore upstream so executeWithLayers runs
            layers: [{
                id: layerId,
                name: "Layer A",
                visible: true,
                opacity: 1,
                blendMode: "normal",
                filterNodeId: "filter-node-1",
            }],
            activeLayerId: layerId,
        }

        const ctx = makeContext(gpu, state, stats)
        await imageNode.execute(params as never, ctx)
        const runsAfterFirst = stats.filterRunCalls.length

        await imageNode.execute(params as never, ctx)
        const runsAfterSecond = stats.filterRunCalls.length

        // First run: filter executed → one native filter run.
        expect(runsAfterFirst).toBeGreaterThan(0)
        // Second run: cache hit → no NEW filter runs.
        expect(runsAfterSecond).toBe(runsAfterFirst)
    })

    test("cache hit is refcount-neutral for the filtered texture (#287 item 18)", async () => {
        // The hit branch used to retain "one ref for this invocation" that
        // nothing ever consumed (composeLayers does not release inputs, and
        // the bookkeeping loop skips release because prev === texId on a
        // hit): +1 refcount per execute - 30/s during playback - and when
        // the filter was later edited, the miss path released exactly once
        // against a refcount of N, orphaning the old texture forever.
        const { gpu, stats } = createFilterGpu()
        const state = new Map<string, unknown>()
        const layerId = "layer-a"
        state.set(`filterGraph:${layerId}`, makeInvertFilterGraph())
        state.set(`filterGraphId:${layerId}`, "child-graph-a")
        const paintCanvasId = "paint-canvas-3"
        stats.refcounts[paintCanvasId] = 1
        state.set(`paintCanvasTextureId:${layerId}`, paintCanvasId)

        const params = {
            assetRef: "",
            canvasWidth: 256,
            canvasHeight: 256,
            locked: true,
            layers: [{
                id: layerId,
                name: "Layer A",
                visible: true,
                opacity: 1,
                blendMode: "normal",
                filterNodeId: "filter-node-1",
            }],
            activeLayerId: layerId,
        }

        const ctx = makeContext(gpu, state, stats)

        // Each execute returns an image output whose handle legitimately
        // holds one ref (the single-layer compose fast path retains its
        // input as the output) - in production that ref is released when
        // the native cache evicts the output. Simulate the eviction so the
        // assertion isolates the HIT branch's own bookkeeping.
        const executeAndEvict = async () => {
            const outputs = await imageNode.execute(params as never, ctx)
            for (const p of outputs) {
                if (p.output.type === "image" && p.output.handle.isGPU) {
                    gpu.releaseTexture(p.output.handle.textureId)
                }
            }
        }

        await executeAndEvict()
        const filteredId = state.get(`filteredTextureId:${layerId}`) as string
        expect(typeof filteredId).toBe("string")
        const refAfterFirst = stats.refcounts[filteredId]

        // Two more executes, both cache hits.
        await executeAndEvict()
        await executeAndEvict()

        const refAfterHits = stats.refcounts[filteredId]
        if (refAfterHits !== refAfterFirst) {
            throw new Error(
                `cache-hit executes must be refcount-neutral for the cached filtered texture: ` +
                `after first=${refAfterFirst}, after two hits=${refAfterHits}`
            )
        }
        expect(refAfterHits).toBe(refAfterFirst)
    })

    test("filter re-runs when a param inside the filter graph changes", async () => {
        const { gpu, stats } = createFilterGpu()
        const state = new Map<string, unknown>()
        const layerId = "layer-a"
        state.set(`filterGraph:${layerId}`, makeInvertFilterGraph())
        state.set(`filterGraphId:${layerId}`, "child-graph-a")
        const paintCanvasId = "paint-canvas-2"
        stats.refcounts[paintCanvasId] = 1
        state.set(`paintCanvasTextureId:${layerId}`, paintCanvasId)

        const params = {
            assetRef: "",
            canvasWidth: 256,
            canvasHeight: 256,
            locked: true,
            layers: [{
                id: layerId,
                name: "Layer A",
                visible: true,
                opacity: 1,
                blendMode: "normal",
                filterNodeId: "filter-node-1",
            }],
            activeLayerId: layerId,
        }

        const ctx = makeContext(gpu, state, stats)
        await imageNode.execute(params as never, ctx)
        const afterFirst = stats.filterRunCalls.length

        // A param edit inside the filter subgraph, as the filter mirror
        // writes it to state.
        const edited = makeInvertFilterGraph() as { nodes: Array<{ id: string; params: Record<string, unknown> }> }
        edited.nodes.find(n => n.id === "invert")!.params = { strength: 0.5 }
        state.set(`filterGraph:${layerId}`, edited)

        await imageNode.execute(params as never, ctx)
        const afterSecond = stats.filterRunCalls.length

        // A different graph → cache miss → the native filter runs again.
        expect(afterSecond).toBeGreaterThan(afterFirst)
    })

    test("filter re-runs when the layer is repainted (paintVersion bump) even though the texture id is stable", async () => {
        // The native canvas mutates a layer's texture IN PLACE on each stroke
        // (stable texture id), so painting more strokes after a filter is
        // applied does NOT change paintCanvasTextureId — only paintVersion
        // bumps. Without paintVersion in the cache key the filter stays frozen
        // at the content present when it first ran (user-reported: re-applying
        // a filter showed only the pre-filter stroke; later strokes vanished).
        const { gpu, stats } = createFilterGpu()
        const state = new Map<string, unknown>()
        const layerId = "layer-a"
        state.set(`filterGraph:${layerId}`, makeInvertFilterGraph())
        state.set(`filterGraphId:${layerId}`, "child-graph-a")
        const paintCanvasId = "paint-canvas-stable"
        stats.refcounts[paintCanvasId] = 1
        state.set(`paintCanvasTextureId:${layerId}`, paintCanvasId)

        const baseParams = {
            assetRef: "",
            canvasWidth: 256,
            canvasHeight: 256,
            locked: true,
            layers: [{
                id: layerId,
                name: "Layer A",
                visible: true,
                opacity: 1,
                blendMode: "normal",
                filterNodeId: "filter-node-1",
            }],
            activeLayerId: layerId,
        }

        const ctx = makeContext(gpu, state, stats)
        await imageNode.execute({ ...baseParams, paintVersion: 1 } as never, ctx)
        const afterFirst = stats.filterRunCalls.length
        expect(afterFirst).toBeGreaterThan(0)

        // Same paintCanvasTextureId (in-place mutation), only paintVersion bumps.
        await imageNode.execute({ ...baseParams, paintVersion: 2 } as never, ctx)
        const afterSecond = stats.filterRunCalls.length

        // The new pixels MUST re-run the filter.
        expect(afterSecond).toBeGreaterThan(afterFirst)
    })

    // #774: under the native pipeline engine every getState is a fresh
    // JSON.parse, so the filter graph read from state never has the identity
    // the cache stored, and the sub-cache never hit: every Image execute re-ran
    // every layer filter (a param drag elsewhere, an upstream re-execute).
    describe("under the native engine's JSON instance state (#774)", () => {
        function setup(paintCanvasId: string) {
            const { gpu, stats } = createFilterGpu()
            const state = new Map<string, unknown>()
            const layerId = "layer-a"
            state.set(`filterGraph:${layerId}`, makeInvertFilterGraph())
            state.set(`filterGraphId:${layerId}`, "child-graph-a")
            stats.refcounts[paintCanvasId] = 1
            state.set(`paintCanvasTextureId:${layerId}`, paintCanvasId)
            const params = {
                assetRef: "", canvasWidth: 256, canvasHeight: 256, locked: true,
                layers: [{ id: layerId, name: "Layer A", visible: true, opacity: 1, blendMode: "normal", filterNodeId: "filter-node-1" }],
                activeLayerId: layerId,
            }
            return { gpu, stats, state, layerId, params, ctx: makeContext(gpu, state, stats, { jsonState: true }) }
        }

        test("an unchanged filter graph hits the sub-cache", async () => {
            const { stats, params, ctx } = setup("paint-canvas-json-1")
            await imageNode.execute(params as never, ctx)
            const afterFirst = stats.filterRunCalls.length
            // Liveness: the first execute ran the filter.
            expect(afterFirst).toBe(1)
            await imageNode.execute(params as never, ctx)
            await imageNode.execute(params as never, ctx)
            expect(stats.filterRunCalls.length).toBe(afterFirst)
        })

        test("a value edit inside the filter graph re-runs it", async () => {
            const { stats, state, layerId, params, ctx } = setup("paint-canvas-json-2")
            await imageNode.execute(params as never, ctx)
            const afterFirst = stats.filterRunCalls.length
            const edited = makeInvertFilterGraph() as { nodes: Array<{ id: string; params: Record<string, unknown> }> }
            edited.nodes.find(n => n.id === "invert")!.params = { strength: 0.5 }
            state.set(`filterGraph:${layerId}`, edited)
            await imageNode.execute(params as never, ctx)
            expect(stats.filterRunCalls.length).toBe(afterFirst + 1)
        })

        test("a new native child graph re-runs it", async () => {
            const { stats, state, layerId, params, ctx } = setup("paint-canvas-json-3")
            await imageNode.execute(params as never, ctx)
            const afterFirst = stats.filterRunCalls.length
            state.set(`filterGraphId:${layerId}`, "child-graph-b")
            await imageNode.execute(params as never, ctx)
            expect(stats.filterRunCalls.length).toBe(afterFirst + 1)
        })

        test("an unpainted filtered layer re-runs it when the canvas size changes", async () => {
            const { stats, state, layerId, params: oneLayer, ctx } = setup("paint-canvas-json-5")
            // Above an unfiltered, painted base layer: the bottom layer is
            // bootstrapped with white pixels, an upper one stays blank.
            state.delete(`paintCanvasTextureId:${layerId}`)
            stats.refcounts["paint-canvas-base"] = 1
            state.set("paintCanvasTextureId:base", "paint-canvas-base")
            const base = { id: "base", name: "Base", visible: true, opacity: 1, blendMode: "normal" }
            const params = { ...oneLayer, layers: [base, ...oneLayer.layers] }
            await imageNode.execute(params as never, ctx)
            const afterFirst = stats.filterRunCalls.length
            // Liveness: the blank layer ran the filter, and hits when unchanged.
            expect(afterFirst).toBe(1)
            await imageNode.execute(params as never, ctx)
            expect(stats.filterRunCalls.length).toBe(afterFirst)
            await imageNode.execute({ ...params, canvasWidth: 128, canvasHeight: 96 } as never, ctx)
            expect(stats.filterRunCalls.length).toBe(afterFirst + 1)
        })

        test("a paintVersion bump re-runs it, and the same version hits again", async () => {
            const { stats, params, ctx } = setup("paint-canvas-json-4")
            await imageNode.execute({ ...params, paintVersion: 1 } as never, ctx)
            const afterFirst = stats.filterRunCalls.length
            await imageNode.execute({ ...params, paintVersion: 2 } as never, ctx)
            expect(stats.filterRunCalls.length).toBe(afterFirst + 1)
            await imageNode.execute({ ...params, paintVersion: 2 } as never, ctx)
            expect(stats.filterRunCalls.length).toBe(afterFirst + 1)
        })
    })
})
