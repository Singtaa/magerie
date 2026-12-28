// QuickShape's dwell runs on the HOST's clock, not the wall's (#667).
//
// The dwell decides when a freehand stroke is replaced by a recognized shape,
// and `onSnap` CLEARS the stroke layer before stamping the shape - so a dwell
// that fires when the user did not hold still does not merely add something,
// it destroys what was drawn.
//
// That is fine while the app's clock and the user's are the same clock. A host
// that drives its OWN clock breaks the assumption: the demo-video recorder
// advances a virtual clock and sleeps 8ms a frame, so a real-time hitch during
// a take - a shader compile on the first run after a build - reads as a hand
// holding still. Measured on the stall injector before this landed: a
// five-lobe squiggle recorded as two straight segments, 39% of the ink gone,
// and every other number in the take line still green.
//
// So `NodeGraph`/`usePainting` take a `paintClock`. These pin both halves:
// wall time alone must NOT snap, and the host's own clock MUST.

import React, { useCallback, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { isGPUAvailable } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import { livePointerCatchup } from "../src/node-graph/hooks/paintLivePointer"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/nodes"

const NODE_ID = "img-qs-clock"
const CANVAS = 256
/** usePainting's default when no SettingsProvider supplies one. */
const DWELL_MS = 750

/** The host's clock. The test is the only writer; nothing reads the wall. */
let clockMs = 0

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

interface HarnessAPI {
    begin: (x: number, y: number) => void
    move: (x: number, y: number) => boolean
    end: () => void
    alphaAt: (x: number, y: number) => number
}

let api: HarnessAPI | null = null

function Harness() {
    const [nodes] = useState<GraphNode[]>([makeNode()])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useRef(new ActionLog()).current
    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        paintClock: () => clockMs,
        docContext: null,
        screenToWorld: useCallback((x: number, y: number) => ({ x, y }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog,
    } as unknown as Parameters<typeof usePainting>[0])

    painting.getOrCreateBrushEngine(NODE_ID, undefined, CANVAS, CANVAS)
    painting.syncNativeLayersForNode(NODE_ID, latestNodesRef.current[0].params!.layers as Layer[], "L1")

    api = {
        begin: (x, y) => painting.beginStroke(x, y, 1, 1),
        // raw coords == container coords (identity screenToWorld, zero offset).
        // Injected: no physical pointer is behind these samples, so the
        // live-pointer catch-up must not trust the desk cursor (#735).
        move: (x, y) => painting.continueStroke(x, y, 1, undefined, 0, 0, undefined, x, y, true),
        end: () => painting.endStroke(),
        alphaAt: (x, y) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            if (!entry) throw new Error("no native session")
            const px = magerie.gpu!.readbackTexture(entry.session.currentTextureId)
            if (!px) throw new Error("composite readback failed")
            return px.data[(Math.round(y) * px.width + Math.round(x)) * 4 + 3]
        },
    }
    return <View testID="quickshape-clock-harness" style={{ width: 400, height: 300 }} />
}

/** Burn REAL wall time while driving the rAF stroke frame, which is where the
 *  dwell tick lives. This is what a stalled take looks like from the engine's
 *  side: lots of wall time, no progress on the host's clock. */
const renderForRealMs = (ms: number) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) magerie.forceRender()
}

/** A horizontal line the recognizer reliably calls a line. */
function drawLine(h: HarnessAPI) {
    h.begin(40, 128)
    for (let x = 48; x <= 200; x += 8) {
        h.move(x, 128)
        magerie.forceRender()
    }
}

// (120, 84) is the midpoint of the diagonal (40,128)->(200,40). No freehand
// path in these strokes ever goes near it, so ink there means the stroke was
// replaced by a SHAPE anchored at the start and re-aimed at the live cursor.
const SHAPE_ONLY_X = 120
const SHAPE_ONLY_Y = 84

/** #735: the Mac's live-pointer poll reads the desk cursor wherever it is.
 *  Trusted, a cursor near this line drops the scripted samples away from it
 *  and steers the stroke onto it (measured: the snap misses, or the line is
 *  never drawn). Both tests run with one parked ON the line, the worst place,
 *  so they read no desk cursor and pin that injected samples ignore it. */
function withCursorOnTheLine(fn: () => void) {
    livePointerCatchup.setPointerSource(() => ({ x: 120, y: 128, buttons: 0 }))
    try {
        fn()
    } finally {
        livePointerCatchup.setPointerSource(null)
    }
}

describeIf(isGPUAvailable(), "QuickShape dwell follows the host clock (#667)", () => {
    test("wall time alone does NOT snap when the host clock is frozen", () => withCursorOnTheLine(() => {
        api = null
        clockMs = 0
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness api not ready")
        const h = api as HarnessAPI

        drawLine(h)
        // Liveness: the stroke really happened. Without this, "no snap" is
        // true for free on a stroke that never inked anything.
        expect(h.alphaAt(120, 128)).toBeGreaterThan(0)

        // Twice the dwell in WALL time, with the host clock standing still.
        // This is the #667 stall, reproduced exactly.
        renderForRealMs(DWELL_MS * 2)

        // Drag where a snapped shape would swing its far end.
        h.move(200, 40)
        magerie.forceRender()
        expect(h.alphaAt(SHAPE_ONLY_X, SHAPE_ONLY_Y)).toBe(0)
        // ...and the freehand line is still on the layer, un-cleared.
        expect(h.alphaAt(120, 128)).toBeGreaterThan(0)
        h.end()
    }))

    test("the host's own clock DOES snap, so a shot can still author one", () => withCursorOnTheLine(() => {
        // The fix must not amount to turning QuickShape off: the Handbook has
        // a clip whose whole subject is the snap, and it has to be reachable
        // by holding a paint path still for a dwell's worth of frames.
        api = null
        clockMs = 0
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness api not ready")
        const h = api as HarnessAPI

        drawLine(h)
        const drawn = h.alphaAt(120, 128)

        // Hold still on the HOST's clock, one frame at a time, the way a shot
        // holding a paint path still would.
        let frames = 0
        for (let i = 0; i < 30 && clockMs < DWELL_MS * 2; i++) {
            clockMs += 50
            magerie.forceRender()
            frames++
        }

        h.move(200, 40)
        magerie.forceRender()
        const shape = h.alphaAt(SHAPE_ONLY_X, SHAPE_ONLY_Y)
        // Reported, not asserted: a snap clears the freehand line, so ink left
        // here after the move says the stroke was never replaced.
        const lineAfter = h.alphaAt(120, 128)
        h.end()

        // Say which half failed and what was read: the line never drawn, or
        // drawn and never snapped (#735's two shapes).
        const held = `held ${frames} frames to clock ${clockMs} ms (dwell ${DWELL_MS})`
        const verdict =
            drawn === 0 ? `LINE NOT DRAWN: alpha 0 at (120,128) after drawLine; ${held}; shape alpha ${shape}`
            : shape === 0 ? `NO SNAP: line drawn (alpha ${drawn}), ${held}, then no shape at (${SHAPE_ONLY_X},${SHAPE_ONLY_Y}); freehand line after the move: alpha ${lineAfter}${lineAfter > 0 ? " (stroke never replaced)" : " (layer cleared, shape missing)"}`
            : "line drawn, then snapped"
        expect(verdict).toBe("line drawn, then snapped")
    }))
})
