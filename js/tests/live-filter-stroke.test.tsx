// Live filter during stroke (Option B, #388) — real-GPU verification.
//
// The live filter keeps a layer's filter applied WHILE painting: once per frame
// the stroke loop runs the active layer's filter subgraph on its live (layer ⊕
// stroke) texture via the imperative `runFilterGraph` primitive, sets the result
// as that layer's DISPLAY OVERRIDE on the native canvas, and lets the native
// compositor blend it. This test drives `refreshLiveFilters` directly against a
// REAL invert filter child graph + a REAL native canvas and asserts:
//   (a) the native composite reads back as the live-inverted layer,
//   (b) the displayed composite id is STABLE across frames (the override id
//       churns; the composite does not) and updates in place,
//   (c) a node with no layer filter is a no-op,
//   (d) flush clears the override so the composite reverts to raw.
//
// The full begin→continue→end stroke loop on a mounted NodeGraph is covered by
// live-filter-stroke-e2e.test.tsx; this file pins the controller unit by unit.

import { describe, test, expect, beforeEach, advanceFrames, timerMark, timersLeftSince } from "./framework"
import {
    refreshLiveFilters,
    flushLiveFilterTextures,
    createLiveFilterController,
    type LiveFilterContext,
} from "../src/node-graph/hooks/liveFilterStroke"
import type { PlaybackStore } from "../src/pipeline"
import type { GraphNode } from "../src/node-graph"
import type {
    GraphHandle,
    PipelineHandle,
    GraphNodeData,
    NativeExecuteRequest,
    NativeExecutorResult,
} from "../src/magerie"

const W = 8
const H = 8

function registerImageSchemas(h: GraphHandle): void {
    h.registerNodeType({
        type: "image",
        inputs: [{ id: "in-image", type: "image" }],
        outputs: [{ id: "out-image", type: "image" }],
    })
    h.registerNodeType({
        type: "invert",
        inputs: [{ id: "in-image", type: "image" }],
        outputs: [{ id: "out-image", type: "image" }],
    })
}

function imageNode(id: string, exported: boolean): GraphNodeData {
    return { id, type: "image", x: 0, y: 0, params: { gen: "" }, exported }
}
function invertNode(id: string): GraphNodeData {
    return { id, type: "invert", x: 0, y: 0, params: {}, exported: false }
}

function connect(h: GraphHandle, fromId: string, fromPort: string, toId: string, toPort: string): void {
    const r = h.connect({
        id: `${fromId}:${fromPort}->${toId}:${toPort}`,
        fromNodeId: fromId, fromPortId: fromPort, toNodeId: toId, toPortId: toPort,
    })
    if (!r.success) throw new Error(`connect failed: ${r.reason}`)
}

function makeExecutor(): (req: NativeExecuteRequest) => NativeExecutorResult {
    return (req) => {
        const inSlot = req.inputs.find((i) => i.portId === "in-image")
        const inTex = inSlot ? inSlot.textureId : ""
        if (req.nodeType === "image") {
            return { outputs: [{ portId: "out-image", textureId: inTex, valueJson: "", byteSize: 4 }] }
        }
        if (req.nodeType === "invert") {
            const out = inTex ? (magerie.gpu!.applyInvert(inTex, 0) ?? "") : ""
            return { outputs: [{ portId: "out-image", textureId: out, valueJson: "", byteSize: 4 }] }
        }
        return { outputs: [] }
    }
}

interface FilterHarness {
    childGraphId: string
    pipe: PipelineHandle
    teardown(): void
}

// Build a bound pipeline + an invert filter child graph (f-in → inv → f-out).
function buildFilterHarness(): FilterHarness {
    const root = magerie.graph.create()!
    const child = magerie.graph.create()!
    registerImageSchemas(root)
    registerImageSchemas(child)

    child.addNode(imageNode("f-in", true))
    child.addNode(invertNode("inv"))
    child.addNode(imageNode("f-out", true))
    connect(child, "f-in", "out-image", "inv", "in-image")
    connect(child, "inv", "out-image", "f-out", "in-image")

    const pipe = magerie.pipeline.create({})!
    pipe.bindGraph(root.id)
    pipe.setExecutorCallback(makeExecutor())
    pipe.setNativeSubgraphEnabled(true)

    return {
        childGraphId: child.id,
        pipe,
        teardown() {
            try { pipe.release() } catch { /* best-effort */ }
            try { root.release() } catch { /* best-effort */ }
            try { child.release() } catch { /* best-effort */ }
        },
    }
}

// Real-canvas live-filter context
// Backs the LiveFilterContext with a REAL native canvas + layers so the
// `setLayerDisplayTexture` overrides + `compositeTextureId` reads exercise the
// actual Option-B path (not a JS composite).
interface LayerSpec {
    id: string
    filterNodeId?: string
    fill: [number, number, number, number] // premul RGBA 0-1; the raw layer pixels
}

interface RealCtx {
    ctx: LiveFilterContext
    canvas: ReturnType<NonNullable<typeof magerie.canvas>["create"]>
    nativeByLayer: Map<string, string>
    teardown(): void
}

function fillNativeLayer(canvas: NonNullable<RealCtx["canvas"]>, nativeId: string, [r, g, b, a]: [number, number, number, number]): void {
    const tex = canvas.layerTextureId(nativeId)
    if (!tex) return
    const filled = magerie.gpu!.createBlankTexture(W, H, r, g, b, a)
    magerie.gpu!.blitTexture(tex, filled, 0, 0, 0, 0, W, H, 0, 1.0)
    magerie.gpu!.releaseTexture(filled)
    canvas.markCompositeDirty()
}

function makeRealCtx(opts: {
    harness?: FilterHarness
    layers: LayerSpec[]          // bottom-first
    activeLayerId: string
    cachedFilteredByLayer?: Record<string, string>
}): RealCtx {
    const canvas = magerie.canvas!.create(W, H)!
    const nativeByLayer = new Map<string, string>()
    for (const spec of opts.layers) {
        const nativeId = canvas.addLayer({
            name: spec.id, visible: true, opacity: 1, blendMode: "normal",
            locked: false, alphaLock: false, clippingMask: false,
        })
        nativeByLayer.set(spec.id, nativeId)
        fillNativeLayer(canvas, nativeId, spec.fill)
    }

    const node = {
        id: "img1",
        type: "image",
        params: {
            activeLayerId: opts.activeLayerId,
            layers: opts.layers.map(s => ({
                id: s.id, name: s.id, visible: true, opacity: 1,
                blendMode: "normal", locked: false, alphaLock: false,
                clippingMask: false, filterNodeId: s.filterNodeId,
            })),
        },
    } as unknown as GraphNode

    const store = {
        runFilterGraph: (g: string, t: string, w: number, h: number) =>
            opts.harness ? (opts.harness.pipe.runFilterChildGraph(g, t, w, h) || undefined) : undefined,
    } as unknown as PlaybackStore

    const ctx: LiveFilterContext = {
        activePaintingNodeIds: new Set(["img1"]),
        nodes: [node],
        sessions: new Map([["img1", {
            session: {
                canvasId: canvas.id,
                layerTextureId: (nid: string) => canvas.layerTextureId(nid) || undefined,
            },
            layerMap: nativeByLayer,
        }]]),
        getNodeInstanceState: ((_id: string, key: string) => {
            for (const s of opts.layers) {
                if (key === `filterGraphId:${s.id}` && opts.harness) return opts.harness.childGraphId
                if (key === `filteredTextureId:${s.id}`) return opts.cachedFilteredByLayer?.[s.id]
            }
            return undefined
        }) as LiveFilterContext["getNodeInstanceState"],
        playbackStore: store,
        ownedTextures: new Map<string, string[]>(),
        lastRunMs: new Map<string, number>(),
        overrides: new Map(),
        strokeGen: new Map(),
        getActiveLayer: (n) => {
            const p = (n as unknown as { params: { activeLayerId: string; layers: never[] } }).params
            return { layerId: p.activeLayerId, layers: p.layers }
        },
    }

    return {
        ctx, canvas, nativeByLayer,
        teardown() {
            for (const ids of ctx.ownedTextures.values()) for (const id of ids) magerie.gpu!.releaseTexture(id)
            try { canvas.release?.() } catch { /* best-effort */ }
        },
    }
}

function centerPixel(textureId: string): [number, number, number, number] {
    const rb = magerie.gpu!.readbackTexture(textureId)!
    const idx = ((H >> 1) * rb.width + (W >> 1)) * 4
    return [rb.data[idx], rb.data[idx + 1], rb.data[idx + 2], rb.data[idx + 3]]
}
const isCyan = (r: number, g: number, b: number) => r < 60 && g > 200 && b > 200

describe("live filter during stroke (Option B) — real GPU", () => {
    beforeEach(() => {
        if (!magerie.graph || !magerie.pipeline || !magerie.gpu || !magerie.canvas) {
            throw new Error("native bindings not bound")
        }
    })

    // Pins the native fix: runFilterChildGraph folds a per-call epoch into the
    // injected-input cache key, so a filter re-runs when its input texture is
    // mutated IN PLACE (the native canvas paints a layer in place — the texture
    // id is stable). Before the fix the child-graph cache returned the stale
    // first-run result — which froze both the pipeline filter and the live filter.
    test("runFilterChildGraph re-runs on in-place input mutation (same id, new pixels)", () => {
        const harness = buildFilterHarness() // invert child graph
        const tex = magerie.gpu!.createBlankTexture(W, H, 1, 0, 0, 1)   // red
        const green = magerie.gpu!.createBlankTexture(W, H, 0, 1, 0, 1) // green
        const isCyanT = (t: string) => { const d = magerie.gpu!.readbackTexture(t)!.data; return d[0] < 60 && d[1] > 200 && d[2] > 200 }
        const isMagenta = (t: string) => { const d = magerie.gpu!.readbackTexture(t)!.data; return d[0] > 200 && d[1] < 60 && d[2] > 200 }
        try {
            const out1 = harness.pipe.runFilterChildGraph(harness.childGraphId, tex, W, H)
            expect(isCyanT(out1)).toBe(true) // invert(red) = cyan

            // Mutate the SAME texture id in place: red → green.
            magerie.gpu!.blitTexture(tex, green, 0, 0, 0, 0, W, H, 0, 1.0)

            // Same id, new pixels → MUST re-run → magenta (invert of green).
            const out2 = harness.pipe.runFilterChildGraph(harness.childGraphId, tex, W, H)
            if (!isMagenta(out2)) {
                const d = magerie.gpu!.readbackTexture(out2)!.data
                throw new Error(`STALE child-graph cache: expected magenta (invert of mutated green), got (${d[0]},${d[1]},${d[2]})`)
            }
            for (const t of new Set([out1, out2])) magerie.gpu!.releaseTexture(t)
        } finally {
            magerie.gpu!.releaseTexture(tex)
            magerie.gpu!.releaseTexture(green)
            harness.teardown()
        }
    })

    test("active filtered layer: native composite reads as the live-inverted layer", () => {
        const harness = buildFilterHarness()
        const real = makeRealCtx({
            harness,
            layers: [{ id: "L1", filterNodeId: "f", fill: [1, 0, 0, 1] }], // opaque red
            activeLayerId: "L1",
        })
        try {
            refreshLiveFilters(real.ctx)
            // The active layer got a display-override (the inverted red = cyan),
            // so the native composite reads cyan.
            const composite = real.canvas!.compositeTextureId()
            const [r, g, b, a] = centerPixel(composite)
            if (!(isCyan(r, g, b) && a > 200)) {
                throw new Error(`expected inverted-red (cyan) native composite, got rgba=(${r},${g},${b},${a})`)
            }
            // The controller owns the per-frame runFilterGraph texture.
            expect((real.ctx.ownedTextures.get("img1") ?? []).length).toBeGreaterThan(0)
            // And recorded the override for flush.
            expect(real.ctx.overrides.get("img1")?.nativeLayerIds.length).toBe(1)
        } finally {
            real.teardown()
            harness.teardown()
        }
    })

    test("displayed composite id stays stable across frames; override updates in place", () => {
        const harness = buildFilterHarness()
        const real = makeRealCtx({
            harness,
            layers: [{ id: "L1", filterNodeId: "f", fill: [1, 0, 0, 1] }],
            activeLayerId: "L1",
        })
        try {
            refreshLiveFilters(real.ctx)
            const compA = real.canvas!.compositeTextureId()
            const firstOwned = [...(real.ctx.ownedTextures.get("img1") ?? [])]
            expect(firstOwned.length).toBeGreaterThan(0)

            // Mutate the raw layer (simulate a dab) + age the throttle, refresh again.
            fillNativeLayer(real.canvas!, real.nativeByLayer.get("L1")!, [0, 1, 0, 1]) // green
            real.ctx.lastRunMs.clear()
            refreshLiveFilters(real.ctx)
            const compB = real.canvas!.compositeTextureId()
            const secondOwned = real.ctx.ownedTextures.get("img1") ?? []

            // Displayed composite id is STABLE (the override id churned, not the
            // composite) — the Option-B win.
            expect(compB).toBe(compA)
            // A fresh runFilterGraph texture replaced the prior one.
            expect(secondOwned.some(id => !firstOwned.includes(id))).toBe(true)
            // Composite now reflects the new content: invert(green) = magenta.
            const [r, g, b] = centerPixel(compB)
            expect(r).toBeGreaterThan(200)
            expect(g).toBeLessThan(60)
            expect(b).toBeGreaterThan(200)
        } finally {
            real.teardown()
            harness.teardown()
        }
    })

    test("no layer filter: refreshLiveFilters is a no-op (no override, nothing owned)", () => {
        const real = makeRealCtx({
            layers: [{ id: "L1", fill: [1, 0, 0, 1] }], // no filterNodeId
            activeLayerId: "L1",
        })
        try {
            refreshLiveFilters(real.ctx)
            expect(real.ctx.ownedTextures.size).toBe(0)
            expect(real.ctx.overrides.size).toBe(0)
        } finally {
            real.teardown()
        }
    })

    // Reproduces the user's shape: opaque bottom (bg) + a filtered TOP layer (the
    // stroke), top active. The filtered top must composite OVER the bottom.
    test("two layers: filtered top composites OVER the opaque bottom", () => {
        const harness = buildFilterHarness()
        const real = makeRealCtx({
            harness,
            layers: [
                { id: "L1", fill: [0, 0, 1, 1] },                  // opaque blue bottom
                { id: "L2", filterNodeId: "f", fill: [1, 0, 0, 1] }, // opaque red top (filtered)
            ],
            activeLayerId: "L2",
        })
        try {
            refreshLiveFilters(real.ctx)
            const [r, g, b] = centerPixel(real.canvas!.compositeTextureId())
            // Top (inverted red = cyan) over the bottom → cyan. Blue would mean
            // the bottom covered the filtered top.
            if (!isCyan(r, g, b)) {
                throw new Error(`center should be cyan (filtered top over bottom); got rgb=(${r},${g},${b})`)
            }
        } finally {
            real.teardown()
            harness.teardown()
        }
    })

    // Throttle: a refresh within the canvas-area interval is a no-op; an aged one
    // runs. Guards against a dropped/inverted throttle that would re-filter per move.
    test("throttle gates refreshes within the interval", () => {
        const harness = buildFilterHarness()
        const real = makeRealCtx({
            harness,
            layers: [{ id: "L1", filterNodeId: "f", fill: [1, 0, 0, 1] }],
            activeLayerId: "L1",
        })
        try {
            refreshLiveFilters(real.ctx)                          // first: runs
            const first = real.ctx.ownedTextures.get("img1")
            expect(first).toBeTruthy()
            refreshLiveFilters(real.ctx)                          // immediately again → throttled
            expect(real.ctx.ownedTextures.get("img1")).toBe(first) // same array ref = no refresh
            real.ctx.lastRunMs.set("img1", 0)                     // age the stamp
            refreshLiveFilters(real.ctx)                          // now runs again
            expect(real.ctx.ownedTextures.get("img1")).not.toBe(first)
        } finally {
            real.teardown()
            harness.teardown()
        }
    })

    // A NON-active filtered layer reuses the pipeline's cached filteredTextureId
    // as its override (a background layer with an effect, common).
    test("non-active filtered layer overrides with its pipeline-cached filtered texture", () => {
        // L1 (bottom) is filtered + NON-active; its pipeline cache is "cyan".
        // L2 (top, active) is transparent + unfiltered. The cached cyan shows.
        const cachedCyan = magerie.gpu!.createBlankTexture(W, H, 0, 1, 1, 1)
        const real = makeRealCtx({
            layers: [
                { id: "L1", filterNodeId: "f", fill: [1, 0, 0, 1] }, // raw red (overridden by cache)
                { id: "L2", fill: [0, 0, 0, 0] },                    // transparent active top
            ],
            activeLayerId: "L2",
            cachedFilteredByLayer: { L1: cachedCyan },
        })
        try {
            refreshLiveFilters(real.ctx)
            const [r, g, b] = centerPixel(real.canvas!.compositeTextureId())
            // Transparent top over the cached cyan bottom → cyan.
            if (!isCyan(r, g, b)) {
                throw new Error(`expected the cached filtered bg (cyan) to show, got (${r},${g},${b})`)
            }
            // The non-active layer's override is the pipeline-owned cached tex,
            // NOT controller-owned (must not be released by the controller).
            expect(real.ctx.ownedTextures.get("img1")?.length ?? 0).toBe(0)
        } finally {
            real.teardown()
            magerie.gpu!.releaseTexture(cachedCyan)
        }
    })

    test("flush clears the override so the native composite reverts to the raw layer", async () => {
        const harness = buildFilterHarness()
        const real = makeRealCtx({
            harness,
            layers: [{ id: "L1", filterNodeId: "f", fill: [1, 0, 0, 1] }],
            activeLayerId: "L1",
        })
        try {
            refreshLiveFilters(real.ctx)
            expect(isCyan(...(centerPixel(real.canvas!.compositeTextureId()).slice(0, 3) as [number, number, number]))).toBe(true)

            flushLiveFilterTextures(
                real.ctx.ownedTextures, real.ctx.lastRunMs, real.ctx.overrides, real.ctx.strokeGen,
                "img1", 0,
            )
            // Pump the delayed clear (a setTimeout(0) in liveFilterStroke that
            // magerie.advanceTime fires) under mocked time - no real-timer starve.
            advanceFrames(2); await Promise.resolve()

            real.canvas!.markCompositeDirty()
            const [r, g, b] = centerPixel(real.canvas!.compositeTextureId())
            // Override cleared → composite reverts to the raw red layer.
            if (!(r > 200 && g < 60 && b < 60)) {
                throw new Error(`expected raw red after flush clear, got (${r},${g},${b})`)
            }
        } finally {
            real.teardown()
            harness.teardown()
        }
    })

    // #897: a stroke end's flush waits 400 ms (ImageNode rebinding to the
    // committed output) on a timer. The painting board's unmount disposes
    // the controller: the release it owed runs then, and no timer outlives
    // the board to fire in whatever runs next.
    test("dispose runs a pending flush now and leaves no timer", () => {
        const harness = buildFilterHarness()
        const real = makeRealCtx({
            harness,
            layers: [{ id: "L1", filterNodeId: "f", fill: [1, 0, 0, 1] }],
            activeLayerId: "L1",
        })
        try {
            const { ownedTextures: _o, lastRunMs: _l, overrides: _v, strokeGen: _g, ...base } = real.ctx
            const controller = createLiveFilterController(() => base)
            controller.refresh()
            expect(isCyan(...(centerPixel(real.canvas!.compositeTextureId()).slice(0, 3) as [number, number, number])), "the live filter overrides the layer").toBe(true)
            const mark = timerMark()
            controller.flushNode("img1", 400)
            // Liveness: the flush is waiting on its timer.
            const flushes = timersLeftSince(mark).filter(t => t.dueInMs > 350 && t.dueInMs <= 400)
            expect(`flushes pending: ${flushes.length}`).toBe("flushes pending: 1")
            controller.dispose?.()
            expect(`flushes left after dispose: ${timersLeftSince(mark).filter(t => t.id === flushes[0].id).length}`).toBe("flushes left after dispose: 0")
            // The release it owed ran: the override is cleared, so the
            // composite is the raw red layer again.
            real.canvas!.markCompositeDirty()
            const [r, g, b] = centerPixel(real.canvas!.compositeTextureId())
            expect(`raw red after dispose: ${r > 200 && g < 60 && b < 60} (${r},${g},${b})`).toBe(`raw red after dispose: true (${r},${g},${b})`)
        } finally {
            real.teardown()
            harness.teardown()
        }
    })
})
