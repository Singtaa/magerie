// #770 P1.4: the native dab router (src/core/stroke/DabRouter.h).
//
// The dab-stream oracle holds the router to today's goldens (engine
// 'native-router'). This file covers what the oracle's cases never reach and
// what only the router has:
//
//   - A/B scenes the oracle does not hold: rotated nodes (the router's own
//     cos / sin in the hit test, the rotated AABBs of the solo overlap check),
//     a rotated node alone on the board (the solo fast path through a
//     rotation), a minimal brush node's pad, the wet terms on a rotated,
//     scaled canvas. Each scene runs the same input twice in one process, the
//     JS walk and then the native router, and the two tap streams must agree
//     word for word.
//   - The router's own contract, driven directly with fake hooks: the plan is
//     asked once per node per stroke, a null plan skips the node, the dab the
//     router stamps itself carries the texture transform's exact floats, a
//     session leaving the active set sends the next dab back through the hook,
//     a dab with no brush settings is dropped, and a hook that throws stops
//     the dab and rethrows.

import React, { useCallback, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { usePainting, setNativeDabRouter } from "../src/node-graph/hooks"
import { livePointerCatchup } from "../src/node-graph/hooks/paintLivePointer"
import { setStrokeIdSource, createDefaultBrushDefinition, useBrushSettingsSource } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"
import { isGPUAvailable } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/nodes"
import type { DabRouterHandle, DabRouterHooks, DabRouterNode } from "../src/magerie-stroke-router"
import { tapOn, tapOff, tapMark, firstDivergence, countOp, TapOp } from "./test-helpers"

const hasRouter = () => typeof magerie !== "undefined" && typeof magerie.stroke?.createDabRouter === "function"

// Scenes

const INK = { r: 0.1, g: 0.2, b: 0.7 }
const ROUND: BrushSettings = { size: 8, color: INK, opacity: 1, spacing: 0.1, blendMode: "normal" }
/** A 150 ms width catch-up: dabs re-fire while they cross node edges. */
const TAPERED: BrushSettings = { ...ROUND, taperEndLength: 1, taperSize: 0.8, taperTip: 0.1 }
const WET: BrushSettings = {
    ...ROUND, size: 10, pull: 0.6, wetMixBlur: 0.4, dilution: 0.5, charge: 0.8, renderingMode: "intenseBlending",
}

function image(id: string, x: number, y: number, w: number, h: number, rotation: number, canvas = w): GraphNode {
    const layers: Layer[] = [{
        id: "L1", name: "L1", visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }]
    return {
        id, type: "image", x, y, width: w, height: h, rotation,
        params: { canvasWidth: canvas, canvasHeight: canvas, layers, activeLayerId: "L1" },
    } as unknown as GraphNode
}

type Point = [x: number, y: number, p: number]
interface Scene {
    name: string
    nodes: GraphNode[]
    brush: BrushSettings
    strokes: Point[][]
}

/** n points on the quadratic from (x0, y0) through control (cx, cy) to (x1, y1). */
function curve(n: number, x0: number, y0: number, cx: number, cy: number, x1: number, y1: number): Point[] {
    const pts: Point[] = []
    for (let i = 0; i < n; i++) {
        const u = i / (n - 1)
        const a = (1 - u) * (1 - u)
        const b = 2 * u * (1 - u)
        const c = u * u
        pts.push([a * x0 + b * cx + c * x1, a * y0 + b * cy + c * y1, 0.3 + 0.6 * b])
    }
    return pts
}

const SCENES: Scene[] = [
    {
        // Two rotated nodes that overlap (their rotated AABBs keep the solo
        // path off), an unrotated one past empty board: the walk through
        // rotated hit tests, node edges mid catch-up, a zero-hit stretch.
        name: "rotated-overlapping",
        nodes: [image("A", 0, 0, 200, 200, 0.35, 256), image("B", 150, 40, 180, 180, -0.8), image("C", 420, 0, 160, 160, 0)],
        brush: TAPERED,
        strokes: [curve(72, 40, 100, 260, 260, 500, 80)],
    },
    {
        // A rotated node alone on the board: the second stroke's dabs take
        // the solo fast path, its containment test in the rotated frame.
        name: "rotated-solo",
        nodes: [image("D", 100, 60, 240, 200, 1.2, 300)],
        brush: TAPERED,
        strokes: [curve(48, 160, 120, 220, 260, 280, 160), curve(48, 180, 110, 240, 200, 300, 150)],
    },
    {
        // The wet terms rescaled onto a 2x canvas through a rotated node.
        name: "rotated-wet-2x-canvas",
        nodes: [image("W", 0, 0, 256, 256, -0.5, 512)],
        brush: WET,
        strokes: [curve(48, 60, 80, 128, 240, 200, 120)],
    },
    {
        // A minimal brush node (no header, no padding) under an image node
        // the stroke also crosses: the pad's geometry on the minimal branch.
        name: "minimal-brush-pad",
        nodes: [
            { id: "BR", type: "brush", x: 0, y: 0, width: 240, height: 240, minimal: true,
              params: createDefaultBrushDefinition() } as unknown as GraphNode,
            image("E", 300, 0, 200, 200, 0.2),
        ],
        brush: ROUND,
        strokes: [curve(40, 40, 30, 120, 90, 200, 50)],
    },
]

// The harness (the oracle's, cut down)

const EPOCH_S = 4000
type FrameCb = (t: number) => void
const g = globalThis as unknown as {
    requestAnimationFrame: (cb: FrameCb) => number
    cancelAnimationFrame: (id: number) => void
}
let rafQueue: Array<{ id: number; cb: FrameCb }> = []
let rafSeq = 0
let clockMs = 0
let scene: Scene | null = null
let painting: ReturnType<typeof usePainting> | null = null

function runFrame() {
    const due = rafQueue
    rafQueue = []
    for (const f of due) f.cb(clockMs)
}

function Harness() {
    const s = scene!
    const [nodes] = useState<GraphNode[]>(() => s.nodes)
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useRef(new ActionLog()).current
    const p = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        brushSettings: useBrushSettingsSource(s.brush),
        paintClock: () => clockMs,
        docContext: null,
        screenToWorld: useCallback((x: number, y: number) => ({ x, y }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog,
    } as unknown as Parameters<typeof usePainting>[0])
    for (const node of latestNodesRef.current) {
        if (node.type !== "image") continue
        const params = node.params as { canvasWidth: number; canvasHeight: number; layers: Layer[]; activeLayerId: string }
        p.getOrCreateBrushEngine(node.id, undefined, params.canvasWidth, params.canvasHeight)
        p.syncNativeLayersForNode(node.id, params.layers, params.activeLayerId)
    }
    painting = p
    return <View testID="dab-router-harness" style={{ width: 400, height: 300 }} />
}

/** One scene, start to settle, with the tap on. */
function play(s: Scene, native: boolean): { records: Uint32Array; stats: [number, number] | null } {
    setNativeDabRouter(native)
    scene = s
    painting = null
    clockMs = 1000
    mountTestHarness(<Harness />)
    flushAll()
    const p = painting as ReturnType<typeof usePainting> | null
    if (!p) throw new Error("dab router test: harness not ready")
    const realRaf = g.requestAnimationFrame
    const realCancel = g.cancelAnimationFrame
    rafQueue = []
    g.requestAnimationFrame = (cb: FrameCb) => {
        const id = ++rafSeq
        rafQueue.push({ id, cb })
        return id
    }
    g.cancelAnimationFrame = (id: number) => { rafQueue = rafQueue.filter(f => f.id !== id) }
    livePointerCatchup.setPointerSource(() => null)
    livePointerCatchup._setUptimeForTests(() => EPOCH_S + clockMs / 1000)
    let strokeN = 0
    setStrokeIdSource(() => `${s.name}#${++strokeN}`)
    let tapping = false
    try {
        tapOn()
        tapping = true
        let event = 0
        for (const pts of s.strokes) {
            pts.forEach(([x, y, pressure], i) => {
                tapMark(event++)
                clockMs += 4
                const ts = EPOCH_S + clockMs / 1000
                if (i === 0) p.beginStroke(x, y, pressure, 1, 0, 0, ts, "pen", s.brush)
                else p.continueStroke(x, y, pressure, undefined, 0, 0, ts, x, y, false)
                if (i % 4 === 3) runFrame()
            })
            tapMark(event++)
            clockMs += 4
            p.endStroke()
            for (let drained = 0; rafQueue.length > 0; drained++) {
                if (drained > 600) throw new Error(`dab router test "${s.name}": still scheduling frames`)
                clockMs += 1000 / 60
                runFrame()
            }
            clockMs += 100
        }
        tapping = false
        return { records: tapOff(), stats: p.nativeDabRouterStats() }
    } finally {
        if (tapping) tapOff()
        g.requestAnimationFrame = realRaf
        g.cancelAnimationFrame = realCancel
        rafQueue = []
        livePointerCatchup.setPointerSource(null)
        livePointerCatchup._setUptimeForTests(null)
        setStrokeIdSource(null)
        setNativeDabRouter(false)
    }
}

describeIf(isGPUAvailable() && hasRouter(), "native dab router (#770 P1.4): the JS walk and the router agree", () => {
    for (const s of SCENES) {
        test(`${s.name}: the same tap stream from both routers, most dabs stamped natively`, () => {
            const js = play(s, false)
            const native = play(s, true)
            // Liveness: the scene painted, and the native run went through the router.
            expect(countOp(js.records, TapOp.Dab)).toBeGreaterThan(0)
            expect(js.stats).toBe(null)
            const [stamped, hooked] = native.stats ?? [0, 0]
            expect(hooked).toBeGreaterThan(0)
            expect(stamped).toBeGreaterThan(hooked)
            expect(`${s.name}: ${firstDivergence(js.records, native.records) ?? "identical"}`).toBe(`${s.name}: identical`)
        })
    }
})

// The router's contract, with fake hooks

/** One unrotated 100 x 100 node at (10, 20). */
const NODE: DabRouterNode = { id: "N", brush: false, x: 10, y: 20, w: 100, h: 100, rotation: 0, previewPad: 0, headerOffset: 0 }

/** router.dab with only what the router reads set. */
function dab(router: DabRouterHandle, x: number, y: number) {
    router.dab(x, y, 1, 4, 0.75, 0.3, 1, 0, 0, 0, true)
}

/** The Dab records' float words (worldX, worldY, radius, opacity, rotation). */
function dabFloats(records: Uint32Array): number[][] {
    const f = new Float32Array(records.buffer, records.byteOffset, records.length)
    const out: number[][] = []
    for (let i = 0; i < records.length; i += 12) {
        if (records[i] === TapOp.Dab) out.push([f[i + 4], f[i + 5], f[i + 6], f[i + 7], f[i + 8]])
    }
    return out
}

describeIf(isGPUAvailable() && hasRouter(), "native dab router (#770 P1.4): its contract", () => {
    test("asks the plan once per stroke, stamps the node itself once its session is active, with the transform's exact floats", () => {
        const canvas = magerie.canvas!.create(256, 256)!
        const layer = canvas.addLayer()
        const calls: string[] = []
        const hooks: DabRouterHooks = {
            plan: () => { calls.push("plan"); return [0.5, 5, 5] },
            stampImage: (nodeId, d, texX, texY, texSize) => {
                calls.push(`stamp ${nodeId} ${texX} ${texY} ${texSize}`)
                // What the JS full path does: begin, dab, report the session.
                canvas.beginStroke(layer, brushSettingsToCanvasStrokeOpts(ROUND))
                canvas.dab(texX, texY, texSize, d.dabOpacity, d.rotation, d.final !== false)
                router.engineAdded("N:L1")
                return [canvas.id, "N:L1"]
            },
            stampBrush: () => { throw new Error("no brush node here") },
        }
        const router = magerie.stroke!.createDabRouter(hooks)!
        router.setContext([NODE], true, false, 0)
        tapOn()
        let records: Uint32Array
        try {
            dab(router, 60, 70)       // local (50, 50): first hit, through the hooks
            dab(router, 61, 70)       // the router's own stamp
            router.engineRemoved("N:L1")
            dab(router, 62, 70)       // session left the active set: the hook again
            records = tapOff()
        } finally {
            canvas.cancelStroke()
            canvas.release()
        }
        expect(calls.join(" | ")).toBe("plan | stamp N 90 90 8 | stamp N 94 90 8")
        expect(router.stats().join(",")).toBe("1,2")
        // texX = (localX - offsetX) / scale, radius = size / scale, cast to float.
        const f32 = (v: number) => Math.fround(v)
        expect(JSON.stringify(dabFloats(records))).toBe(JSON.stringify([
            [90, 90, 8, f32(0.75), f32(0.3)],
            [92, 90, 8, f32(0.75), f32(0.3)],
            [94, 90, 8, f32(0.75), f32(0.3)],
        ]))
    })

    test("a null plan skips the node for the stroke; resetStroke asks again", () => {
        let plans = 0
        let stamps = 0
        const router = magerie.stroke!.createDabRouter({
            plan: () => { plans++; return null },
            stampImage: () => { stamps++; return null },
            stampBrush: () => null,
        })!
        router.setContext([NODE], true, false, 0)
        dab(router, 60, 70)
        dab(router, 61, 70)
        expect(`plans ${plans} stamps ${stamps}`).toBe("plans 1 stamps 0")
        router.resetStroke()
        dab(router, 60, 70)
        expect(`plans ${plans} stamps ${stamps}`).toBe("plans 2 stamps 0")
    })

    test("a dab with no brush settings, or off every node, reaches no hook", () => {
        let calls = 0
        const router = magerie.stroke!.createDabRouter({
            plan: () => { calls++; return [1, 0, 0] },
            stampImage: () => { calls++; return null },
            stampBrush: () => { calls++; return null },
        })!
        router.setContext([NODE], false, false, 0)
        dab(router, 60, 70)
        router.setContext([NODE], true, false, 0)
        dab(router, 300, 300)
        expect(calls).toBe(0)
        // Liveness: the same router does reach its hooks on a hit.
        dab(router, 60, 70)
        expect(calls).toBe(2)
    })

    test("a hook that throws stops the dab and rethrows; the plan is not recorded", () => {
        let plans = 0
        const router = magerie.stroke!.createDabRouter({
            plan: () => { plans++; throw new Error("plan hook failed") },
            stampImage: () => null,
            stampBrush: () => null,
        })!
        router.setContext([NODE], true, false, 0)
        expect(() => dab(router, 60, 70)).toThrow("plan hook failed")
        expect(() => dab(router, 60, 70)).toThrow("plan hook failed")
        expect(plans).toBe(2)
    })
})
