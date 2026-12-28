// The stroke held behind the scrub-confirm dialog is resolved by every path
// that can reach it, exactly once (#767 finding 9).
//
// A stroke finished from a scrubbed-back cursor (redo entries ahead) is held:
// painted, uncommitted natively, its Action not appended, while the board
// asks "keep or undo". Before this, only the dialog's buttons could resolve
// it, so:
//   - a second stroke before the dialog resolved cancelled the first one
//     natively and replaced the dialog's callbacks: the first stroke vanished;
//   - Cmd+Z under the dialog moved the JS undo cursor while native refused;
//   - unmount left the native stroke uncommitted.
// These drive usePainting's real begin / continue / end path.

import React, { useCallback, useRef } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { usePainting, type ScrubConfirmInfo } from "../src/node-graph/hooks"
import { SettingsProvider } from "../src/settings"
import { isGPUAvailable } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import { livePointerCatchup } from "../src/node-graph/hooks/paintLivePointer"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/nodes"

const NODE_ID = "img-held"
const CANVAS = 128

function makeNode(): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: CANVAS, height: CANVAS,
        params: {
            canvasWidth: CANVAS, canvasHeight: CANVAS,
            layers: [{
                id: "L1", name: "L1", visible: true, opacity: 1, blendMode: "normal",
                locked: false, alphaLock: false, clippingMask: false,
            } satisfies Layer],
            activeLayerId: "L1",
        },
    } as unknown as GraphNode
}

interface Api {
    stroke: (y: number) => void
    cancelHeld: () => boolean
    log: ActionLog
    alphaAt: (x: number, y: number) => number
}

let api: Api | null = null
let held: ScrubConfirmInfo | null = null
let resolved = 0

function Harness() {
    const latestNodesRef = useRef<GraphNode[]>([makeNode()])
    const latestConnectionsRef = useRef<Connection[]>([])
    const log = useRef(new ActionLog()).current
    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: useCallback((x: number, y: number) => ({ x, y }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog: log,
        onScrubConfirmRequested: useCallback((info: ScrubConfirmInfo) => { held = info }, []),
        onScrubConfirmResolved: useCallback(() => { resolved++; held = null }, []),
    } as unknown as Parameters<typeof usePainting>[0])
    painting.getOrCreateBrushEngine(NODE_ID, undefined, CANVAS, CANVAS)
    painting.syncNativeLayersForNode(NODE_ID, latestNodesRef.current[0].params!.layers as Layer[], "L1")
    api = {
        stroke: (y) => {
            // A desk cursor 30 px left of the stroke (#735): trusted, it would
            // drop every sample past x = 30. The samples are injected, so it
            // is ignored, and the tests read no real desk cursor.
            livePointerCatchup.setPointerSource(() => ({ x: -30, y, buttons: 0 }))
            try {
                painting.beginStroke(10, y, 1, 1)
                for (let x = 20; x <= 110; x += 10) painting.continueStroke(x, y, 1, undefined, 0, 0, undefined, x, y, true)
                painting.endStroke()
            } finally {
                livePointerCatchup.setPointerSource(null)
            }
            flushAll()
        },
        cancelHeld: () => painting.cancelHeldStroke(),
        log,
        alphaAt: (x, y) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            const px = entry ? magerie.gpu!.readbackTexture(entry.session.compositeTextureId) : null
            if (!px) return -1
            return px.data[(Math.round(y) * px.width + Math.round(x)) * 4 + 3]
        },
    }
    return <View style={{ width: CANVAS, height: CANVAS }} />
}

/** Mount, paint stroke A at y=20, undo it: one redo entry ahead, so the next
 *  stroke (threshold 1) is held. */
function mountScrubbedBack(): Api {
    api = null
    held = null
    resolved = 0
    mountTestHarness(<SettingsProvider><Harness /></SettingsProvider>)
    flushAll()
    if (!api) throw new Error("harness not ready")
    const a = api as Api
    a.stroke(20)
    expect(a.log.getState().undoCount).toBe(1)
    a.log.undo()
    flushAll()
    expect(a.log.getState().redoCount).toBe(1)
    return a
}

describeIf(isGPUAvailable(), "scrub-confirm: the held stroke (#767 finding 9)", () => {
    const withThreshold = (run: () => void) => {
        magerie.settings!.set("scrubConfirmThreshold", JSON.stringify(1))
        try { run() } finally { magerie.settings!.remove("scrubConfirmThreshold") }
    }

    test("a new stroke while one is held keeps the held one, then paints as usual", () => withThreshold(() => {
        const a = mountScrubbedBack()
        a.stroke(60)                                   // B: held
        expect(held).not.toBe(null)                    // liveness: the dialog was asked for
        expect(a.alphaAt(60, 60)).toBeGreaterThan(0)   // B is on screen
        a.stroke(100)                                  // C, before the dialog answered
        expect(resolved).toBe(1)                       // B resolved, the dialog told to close
        expect(held).toBe(null)                        // and C was not held (no redo left)
        const s = a.log.getState()
        expect(s.redoCount).toBe(0)                    // B truncated A's redo
        expect(s.undoCount).toBe(2)                    // B and C
        expect(a.alphaAt(60, 60)).toBeGreaterThan(0)   // B survived
        expect(a.alphaAt(60, 100)).toBeGreaterThan(0)
    }))

    test("undo under the dialog takes the held stroke back and keeps the redo branch", () => withThreshold(() => {
        const a = mountScrubbedBack()
        a.stroke(60)
        expect(held).not.toBe(null)
        expect(a.alphaAt(60, 60)).toBeGreaterThan(0)
        expect(a.cancelHeld()).toBe(true)
        flushAll()
        expect(resolved).toBe(1)
        expect(a.alphaAt(60, 60)).toBe(0)              // B gone
        const s = a.log.getState()
        expect(s.redoCount).toBe(1)                    // A still redoable
        expect(s.undoCount).toBe(0)
        expect(a.cancelHeld()).toBe(false)             // nothing held any more
        a.log.redo()
        flushAll()
        expect(a.alphaAt(60, 20)).toBeGreaterThan(0)   // A came back
    }))

    test("unmount keeps the held stroke", () => withThreshold(() => {
        const a = mountScrubbedBack()
        a.stroke(60)
        expect(held).not.toBe(null)
        mountTestHarness(<View />)
        flushAll()
        expect(resolved).toBe(1)
        expect(a.log.getState().undoCount).toBe(1)     // B appended
        expect(a.log.getState().redoCount).toBe(0)
    }))
})
