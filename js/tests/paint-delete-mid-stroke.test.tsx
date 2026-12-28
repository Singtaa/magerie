// A node deleted mid-stroke takes no more of the stroke.
//
// Deleting a node is not gated on a stroke in progress (undo and redo are),
// and an agent can delete one while the user paints. The stroke's remaining
// dabs (pending samples, the lift's tail) still reach the deleted Image node:
// its session comes back out of the zombie pool, a new stroke begins on it,
// and the lift commits it with a "Paint stroke" undo entry. Undoing that
// entry walks the deleted node's canvas back one step.
//
// The pin drives two real strokes through usePainting (JS and native dab
// router), deletes the node during the second, and expects the lift to
// append nothing and leave the node's session parked. Two nearby shapes ride
// the same harness: a fill on the node being painted is refused mid-stroke,
// and a flipbook frame switched mid-stroke keeps the stroke on the frame it
// began on, leaving no frame mid-stroke.

import React, { useCallback, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { usePainting, setNativeDabRouter } from "../src/node-graph/hooks"
import { livePointerCatchup } from "../src/node-graph/hooks/paintLivePointer"
import { setStrokeIdSource, useBrushSettingsSource } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import { isGPUAvailable } from "../src/pipeline"
import { ensureFlipbookSessions, activateFlipbookFrame, getFlipbookFrame, releaseFlipbookEntry } from "../src/canvas"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/nodes"

// A delete mid-stroke, through usePainting

const ROUND: BrushSettings = { size: 8, color: { r: 0.1, g: 0.2, b: 0.7 }, opacity: 1, spacing: 0.1, blendMode: "normal" }
const LAYERS: Layer[] = [{
    id: "L1", name: "L1", visible: true, opacity: 1, blendMode: "normal",
    locked: false, alphaLock: false, clippingMask: false,
}]
const NODE_A = {
    id: "A", type: "image", x: 0, y: 0, width: 200, height: 200, rotation: 0,
    params: { canvasWidth: 200, canvasHeight: 200, layers: LAYERS, activeLayerId: "L1" },
} as unknown as GraphNode

const NODE_F = {
    id: "F", type: "flipbook", x: 0, y: 0, width: 200, height: 240, rotation: 0,
    params: { frames: [{ id: "f1" }, { id: "f2" }], activeFrame: 0 },
} as unknown as GraphNode

/** The board's view of a flipbook: its active frame's session under the node
 *  id, as useFlipbookFrames.registerActiveFrame sets it. */
function showFrame(p: ReturnType<typeof usePainting>, frameId: string): void {
    const entry = activateFlipbookFrame("F", frameId)
    if (!entry) throw new Error(`paint-delete-mid-stroke: no flipbook frame ${frameId}`)
    p.nativeSessionsRef.current.set("F", { session: entry.session, layerMap: new Map([["", entry.layerId]]) })
}

interface Scene {
    nodes: GraphNode[]
    setup: (p: ReturnType<typeof usePainting>) => void
}
const IMAGE_SCENE: Scene = {
    nodes: [NODE_A],
    setup: p => {
        p.getOrCreateBrushEngine("A", undefined, 200, 200)
        p.syncNativeLayersForNode("A", LAYERS, "L1")
    },
}
const FLIPBOOK_SCENE: Scene = {
    nodes: [NODE_F],
    setup: p => {
        ensureFlipbookSessions("F", 200, 200)
        showFrame(p, "f1")
    },
}
let scene: Scene = IMAGE_SCENE

const EPOCH_S = 4000
type FrameCb = (t: number) => void
const g = globalThis as unknown as {
    requestAnimationFrame: (cb: FrameCb) => number
    cancelAnimationFrame: (id: number) => void
}
let rafQueue: Array<{ id: number; cb: FrameCb }> = []
let rafSeq = 0
let clockMs = 0
let painting: ReturnType<typeof usePainting> | null = null
let log: ActionLog | null = null
let nodesRef: { current: GraphNode[] } | null = null

/** One display frame. A live stroke reschedules its frame loop every frame,
 *  so mid-stroke the test steps single frames; runFrames drains only after
 *  the lift, when the loop (and any settle) stops. */
function runFrame(): void {
    clockMs += 1000 / 60
    const due = rafQueue
    rafQueue = []
    for (const f of due) f.cb(clockMs)
}

function runFrames(): void {
    for (let drained = 0; rafQueue.length > 0; drained++) {
        if (drained > 600) throw new Error("paint-delete-mid-stroke: still scheduling frames after the lift")
        runFrame()
    }
}

function Harness() {
    const [nodes] = useState<GraphNode[]>(() => scene.nodes)
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useRef(new ActionLog()).current
    const p = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        brushSettings: useBrushSettingsSource(ROUND),
        paintClock: () => clockMs,
        docContext: null,
        screenToWorld: useCallback((x: number, y: number) => ({ x, y }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog,
    } as unknown as Parameters<typeof usePainting>[0])
    painting = p
    log = actionLog
    nodesRef = latestNodesRef
    return <View testID="delete-mid-stroke-harness" style={{ width: 400, height: 300 }} />
}

/** Begin a stroke across A and lay down its dabs; `end` lifts it. */
function stroke(p: ReturnType<typeof usePainting>, end: boolean): void {
    for (let i = 0; i < 12; i++) {
        const x = 40 + i * 10, y = 60 + i * 6
        clockMs += 4
        const ts = EPOCH_S + clockMs / 1000
        if (i === 0) p.beginStroke(x, y, 0.6, 1, 0, 0, ts, "pen", ROUND)
        else p.continueStroke(x, y, 0.6, undefined, 0, 0, ts, x, y, false)
        if (i % 4 === 3) runFrame()
    }
    if (end) {
        p.endStroke()
        runFrames()
    }
}

function withHarness(native: boolean, s: Scene, body: (p: ReturnType<typeof usePainting>) => void): void {
    setNativeDabRouter(native)
    scene = s
    painting = null
    clockMs = 1000
    mountTestHarness(<Harness />)
    flushAll()
    const p = painting as ReturnType<typeof usePainting> | null
    if (!p) throw new Error("paint-delete-mid-stroke: harness not ready")
    s.setup(p)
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
    setStrokeIdSource(() => `delete-mid-stroke#${++strokeN}`)
    try {
        body(p)
    } finally {
        g.requestAnimationFrame = realRaf
        g.cancelAnimationFrame = realCancel
        rafQueue = []
        livePointerCatchup.setPointerSource(null)
        livePointerCatchup._setUptimeForTests(null)
        setStrokeIdSource(null)
        setNativeDabRouter(false)
        releaseFlipbookEntry("F")
    }
}

describeIf(isGPUAvailable(), "a node deleted mid-stroke takes no more of the stroke", () => {
    for (const native of [false, true]) {
        const router = native ? "native router" : "JS router"
        test(`${router}: the lift after the delete appends no paint entry for the deleted node`, () => {
            withHarness(native, IMAGE_SCENE, p => {
                // A first stroke, kept: one undo entry.
                stroke(p, true)
                expect(log!.getState().undoCount).toBe(1)

                // A second stroke, in flight on A's layer when A is deleted.
                stroke(p, false)
                expect(p.nativeSessionsRef.current.get("A")?.session.isActive).toBe(true)
                nodesRef!.current = []
                p.disposeBrushEngines(["A"])

                // The delete drops the node's own entries (the board's delete
                // Action owns them now).
                const afterDelete = log!.getState().undoCount
                expect(p.nativeSessionsRef.current.has("A")).toBe(false)

                p.endStroke()
                runFrames()
                expect({ undo: log!.getState().undoCount, revived: p.nativeSessionsRef.current.has("A") })
                    .toEqual({ undo: afterDelete, revived: false })
            })
        })
    }
})

describeIf(isGPUAvailable(), "nearby shapes: other changes to a node mid-stroke", () => {
    for (const native of [false, true]) {
        const router = native ? "native router" : "JS router"
        test(`${router}: a fill on the node being painted is refused, and the stroke still lands`, () => {
            withHarness(native, IMAGE_SCENE, p => {
                const session = p.nativeSessionsRef.current.get("A")!.session
                const start = session.historyCursor()
                stroke(p, false)
                expect(session.isActive).toBe(true)
                p.handleImageAction("A", { type: "fill", color: { r: 255, g: 0, b: 0 } })
                p.endStroke()
                runFrames()
                // One entry, the stroke's; the fill never ran.
                expect({ undo: log!.getState().undoCount, steps: session.historyCursor() - start, active: session.isActive })
                    .toEqual({ undo: 1, steps: 1, active: false })
            })
        })

        test(`${router}: a flipbook frame switched mid-stroke keeps the stroke on its frame`, () => {
            withHarness(native, FLIPBOOK_SCENE, p => {
                const f1 = getFlipbookFrame("F", "f1")!.session
                const f1Start = f1.historyCursor()
                stroke(p, false)
                expect(f1.isActive).toBe(true)
                showFrame(p, "f2")
                const f2 = getFlipbookFrame("F", "f2")!.session
                const f2Start = f2.historyCursor()
                p.endStroke()
                runFrames()
                // The stroke committed on f1, where it began; f2 is untouched
                // and neither frame is left mid-stroke.
                expect({
                    undo: log!.getState().undoCount,
                    f1Steps: f1.historyCursor() - f1Start, f1Active: f1.isActive,
                    f2Steps: f2.historyCursor() - f2Start, f2Active: f2.isActive,
                }).toEqual({ undo: 1, f1Steps: 1, f1Active: false, f2Steps: 0, f2Active: false })
            })
        })
    }
})
