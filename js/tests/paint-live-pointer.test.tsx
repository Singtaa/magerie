// #488 live-pointer catch-up: regression pins.
//
// macOS 26.2+ can replay a stalled pointer backlog PACED at the display
// refresh cap - the app then receives a slow-motion replay of the past
// while the on-screen cursor stays live. The catch-up polls the live
// pointer once per frame and, when it has run ahead of the delivered
// stream, stamps synthesized samples at the live position and drops the
// stale replay.
//
// Pins:
//   1. INERT on healthy strokes: live pointer tracking the event stream
//      -> zero synthesized samples, zero drops (the no-extra-complexity
//      guarantee).
//   2. Catch-up activates on a delivery stall: live pointer moves on
//      while events stop -> synthesized samples ink the live path.
//   3. Stale replay is dropped: late events far behind the live pointer
//      never ink; a sample near the live pointer resumes normal flow.

import React, { useCallback, useRef, useState } from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { livePointerCatchup, LEAD_ACTIVATE_PX, LIFT_CONFIRM_FRAMES, STALE_MS } from "../src/node-graph/hooks/paintLivePointer"
import { isGPUAvailable } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/nodes"

const NODE_ID = "img-live"
const CANVAS = 256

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
    move: (x: number, y: number, ts?: number) => boolean
    end: () => void
    stroking: () => boolean
    canUndo: () => boolean
    compositePixel: (x: number, y: number) => { a: number }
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
        // raw coords == container coords (identity screenToWorld, zero offset)
        move: (x, y, ts) => painting.continueStroke(x, y, 1, undefined, 0, 0, ts, x, y),
        end: () => painting.endStroke(),
        stroking: () => painting.isStroking(),
        canUndo: () => actionLog.canUndo,
        compositePixel: (x, y) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            if (!entry) throw new Error("no native session")
            const pixels = magerie.gpu!.readbackTexture(entry.session.currentTextureId)
            if (!pixels) throw new Error("composite readback failed")
            const idx = (Math.round(y) * pixels.width + Math.round(x)) * 4
            return { a: pixels.data[idx + 3] }
        },
    }
    return <View testID="paint-live-harness" style={{ width: 400, height: 300 }} />
}

// REAL-time wait: the catch-up's staleness gate reads Date.now(), while
// test-host setTimeout runs on mocked ticks - a timer sleep advances the
// wrong clock. A bounded busy-wait is the honest equivalent here.
const waitRealMs = (ms: number) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) { /* spin */ }
}

describeIf(isGPUAvailable(), "paint live-pointer catch-up (#488)", () => {
    let mockLive: { x: number, y: number, buttons?: number } | null = null

    const installMock = () => livePointerCatchup.setPointerSource(() => mockLive)
    const restoreMock = () => livePointerCatchup.setPointerSource(null)

    test("inert on healthy strokes; activates on stall; drops stale replay", () => {
        api = null
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness api not ready")
        const h = api as HarnessAPI
        installMock()
        try {
            // ── Pin 1: healthy flow - live pointer rides the event stream.
            //    Healthy ink ends at x<=86 (last move 80 + radius 6).
            h.begin(40, 128)
            for (let x = 48; x <= 80; x += 8) {
                mockLive = { x, y: 128 }
                h.move(x, 128)
                magerie.forceRender()
            }
            expect(livePointerCatchup.synthesizedCount()).toBe(0)

            // ── Pin 2: delivery stalls (no move events), live pointer
            //    keeps going. After the staleness window, frames must ink
            //    the live path. 16px live-steps under the 24px activation
            //    gate synthesize every other frame (~104,136,168,200,232);
            //    the CR spline holds back only the tip segment, so (150,
            //    128) - untouched by healthy ink - must be inked.
            expect(h.compositePixel(150, 128).a).toBe(0)
            waitRealMs(60)
            for (let x = 96; x <= 232; x += 16) {
                mockLive = { x, y: 128 }
                magerie.forceRender()
            }
            expect(livePointerCatchup.synthesizedCount()).toBeGreaterThan(0)
            expect(h.compositePixel(150, 128).a).toBeGreaterThan(0)

            // ── Pin 3: the stale replay arrives late (positions far
            //    behind the live pointer, off the painted line) - it must
            //    NOT ink. A sample near the live pointer resumes flow.
            expect(h.compositePixel(100, 60).a).toBe(0)
            const accepted = h.move(100, 60)
            expect(accepted).toBe(true)   // handled (dropped), not rejected
            magerie.forceRender()
            expect(h.compositePixel(100, 60).a).toBe(0)
            h.move(230, 128)              // near live -> caught up
            mockLive = { x: 240, y: 128 }
            h.move(240, 128)
            magerie.forceRender()
            h.end()
            flushAll()
            expect(h.compositePixel(100, 60).a).toBe(0)
            expect(h.compositePixel(238, 128).a).toBeGreaterThan(0)

            // ── Pin 4: TRICKLE replay - the reporter's log signature.
            //    Stale samples keep ARRIVING (one per frame, far behind a
            //    leading live pointer). v1 refreshed the freshness clock
            //    on every arrival, so this suppressed activation forever
            //    (field capture: liveLeadMax=365px with synth=0). v2 must
            //    classify them stale at arrival, keep the clock stale,
            //    activate, and never ink the trickle positions.
            h.begin(40, 40)
            for (let x = 48; x <= 72; x += 8) {
                mockLive = { x, y: 40 }
                h.move(x, 40)
                magerie.forceRender()
            }
            expect(livePointerCatchup.synthesizedCount()).toBe(0)
            waitRealMs(60)
            mockLive = { x: 220, y: 40 }
            for (let i = 0; i < 6; i++) {
                h.move(120, 90)           // stale trickle, off the real path
                magerie.forceRender()
            }
            expect(livePointerCatchup.droppedStaleCount()).toBeGreaterThan(0)
            expect(livePointerCatchup.synthesizedCount()).toBeGreaterThan(0)

            // ── Pin 5: NO quantization while engaged (v3). Small live
            //    moves (8px << LEAD_ACTIVATE_PX) on consecutive frames
            //    must EACH synthesize - v2 re-applied the 24px gate per
            //    sample, advancing the tip in ~15Hz jumps (field-reported
            //    as a "stuttery" catch-up).
            const engagedBase = livePointerCatchup.synthesizedCount()
            for (let i = 1; i <= 3; i++) {
                mockLive = { x: 220 + i * 8, y: 40 }
                magerie.forceRender()
            }
            expect(livePointerCatchup.synthesizedCount()).toBe(engagedBase + 3)

            // ── Pin 6: AGE beats geometry (v4). A replay-TAIL sample
            //    lands 2px from the live cursor but carries an OLD event
            //    timestamp - v3's geometric accept disengaged here, the
            //    thrash cycle behind "small portions smooth, mostly
            //    stuttery". It must stay dropped with engagement intact;
            //    a genuinely YOUNG sample then disengages cleanly.
            livePointerCatchup._setUptimeForTests(() => 100)
            const dropsBase = livePointerCatchup.droppedStaleCount()
            h.move(242, 40, 99.5)                 // near live, 500ms old
            expect(livePointerCatchup.droppedStaleCount()).toBe(dropsBase + 1)
            const synthBase6 = livePointerCatchup.synthesizedCount()
            mockLive = { x: 252, y: 40 }
            magerie.forceRender()
            expect(livePointerCatchup.synthesizedCount()).toBe(synthBase6 + 1)  // still engaged
            // Young AND taken after the tip just synthesized at uptime 100
            // (#767: a young sample taken before it lies behind the tip and
            // is dropped; see "leaving live-pointer catch-up").
            livePointerCatchup._setUptimeForTests(() => 100.01)
            h.move(252, 40, 100.005)              // young + near live -> fresh
            mockLive = { x: 260, y: 40 }
            magerie.forceRender()                 // disengaged: 8px < activation
            expect(livePointerCatchup.synthesizedCount()).toBe(synthBase6 + 1)
            livePointerCatchup._setUptimeForTests(null)

            h.end()
            flushAll()
            expect(h.compositePixel(120, 90).a).toBe(0)          // trickle never inked
            expect(h.compositePixel(150, 40).a).toBeGreaterThan(0) // live path inked
        } finally {
            restoreMock()
        }
    })

    test("activation threshold honors the healthy baseline", () => {
        // The 120-stroke field baseline put healthy live-pointer lead at
        // <= 18px; the activation gate must sit above it.
        expect(LEAD_ACTIVATE_PX).toBeGreaterThan(18)
    })

    // #511: the mouse-up EVENT can queue seconds behind a paced backlog
    // (field capture: upAge=1032ms) while the LIVE button state already
    // reads "up" - the stroke must force-end from the live poll instead
    // of painting the hover path until the Up drains.
    test("physical lift force-ends the stroke (#511)", () => {
        api = null
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness api not ready")
        const h = api as HarnessAPI
        installMock()
        try {
            // ── Pin 7a: sawButtonDown gate. A trusted stroke whose press
            //    was never OBSERVED down by the live poll (injected strokes
            //    with the operator's idle mouse resting near the path) must
            //    never force-end, no matter how long the button reads up.
            h.begin(40, 128)
            for (let x = 48; x <= 80; x += 8) {
                mockLive = { x, y: 128, buttons: 0 }
                h.move(x, 128)
                magerie.forceRender()
            }
            expect(h.stroking()).toBe(true)
            h.end()
            flushAll()

            // ── Pin 7b: real-stroke shape. Button observed down while
            //    drawing, then the physical lift with NO Up event ever
            //    delivered: the stroke must end after LIFT_CONFIRM_FRAMES
            //    frames of live button-up.
            h.begin(40, 200)
            for (let x = 48; x <= 80; x += 8) {
                mockLive = { x, y: 200, buttons: 1 }
                h.move(x, 200)
                magerie.forceRender()
            }
            expect(h.stroking()).toBe(true)
            mockLive = { x: 96, y: 200, buttons: 0 }   // physical lift
            for (let i = 1; i < LIFT_CONFIRM_FRAMES; i++) {
                magerie.forceRender()
                expect(h.stroking()).toBe(true)         // debounce holds
            }
            magerie.forceRender()                       // confirm frame
            expect(h.stroking()).toBe(false)            // ended, no Up event
            expect(livePointerCatchup.liftWasForced()).toBe(true)

            // ── Pin 7c: the frame loop is CANCELLED, not just disengaged -
            //    live-pointer movement after the force-end must not ink.
            waitRealMs(60)
            mockLive = { x: 180, y: 200, buttons: 0 }
            magerie.forceRender()
            expect(h.compositePixel(180, 200).a).toBe(0)

            // ── Pin 7d: a single-frame button BLIP resets the debounce -
            //    the stroke survives transient misreads.
            h.begin(40, 60)
            mockLive = { x: 48, y: 60, buttons: 1 }
            h.move(48, 60)
            magerie.forceRender()
            mockLive = { x: 56, y: 60, buttons: 0 }
            magerie.forceRender()                       // blip: 1 < LIFT_CONFIRM_FRAMES
            mockLive = { x: 64, y: 60, buttons: 1 }
            h.move(64, 60)
            magerie.forceRender()                       // counter reset
            mockLive = { x: 72, y: 60, buttons: 0 }
            magerie.forceRender()                       // restarted at 1
            expect(h.stroking()).toBe(true)
            h.end()
            flushAll()

            // ── Pin 7e: buttons ABSENT from the poll (Windows / older
            //    platform binding) leaves the feature fully inert.
            h.begin(40, 20)
            mockLive = { x: 48, y: 20 }
            h.move(48, 20)
            for (let i = 0; i < LIFT_CONFIRM_FRAMES + 2; i++) {
                magerie.forceRender()
            }
            expect(h.stroking()).toBe(true)
            h.end()
            flushAll()
        } finally {
            restoreMock()
        }
    })
})

// #767 finding 7: catch-up painted the tip out to where the live pointer
// was at time T. The next real sample young enough to count as fresh (under
// STALE_AGE_S) can still have been TAKEN before T: it lies behind the tip,
// and painting it drew the stroke back on itself. A real sample older than
// what synthesis already painted is dropped; one taken after it resumes.
describe("leaving live-pointer catch-up (#767)", () => {
    test("a fresh sample taken before the synthesized tip is dropped; a later one resumes", () => {
        let clock = 1000
        let live: { x: number, y: number } = { x: 100, y: 100 }
        livePointerCatchup.setPointerSource(() => live)
        livePointerCatchup._setUptimeForTests(() => clock)
        try {
            livePointerCatchup.beginStroke()
            // Pen-down sample agrees with the live pointer: trusted, fresh.
            expect(livePointerCatchup.realSample(100, 100, 1, 0, 0, 100, 100, clock)).toBe(false)
            // Delivery stalls; the pointer runs ahead; catch-up paints there.
            waitRealMs(STALE_MS + 10)
            clock = 1000.05
            live = { x: 160, y: 100 }
            const synth = livePointerCatchup.frameSample(0)
            expect(synth).not.toBe(null)        // liveness: catch-up engaged
            expect(synth!.containerX).toBe(160)
            // A sample taken at 1000.02 arrives at 1000.06: 40 ms old, fresh
            // by age, but behind the tip painted at 1000.05.
            clock = 1000.06
            live = { x: 166, y: 100 }
            expect(livePointerCatchup.realSample(120, 100, 1, 0, 0, 120, 100, 1000.02)).toBe(true)
            // One taken after the tip is painted as usual.
            expect(livePointerCatchup.realSample(165, 100, 1, 0, 0, 165, 100, 1000.055)).toBe(false)
        } finally {
            livePointerCatchup.setPointerSource(null)
            livePointerCatchup._setUptimeForTests(null)
        }
    })
})

// #767 finding 10: a stroke the board unmounts under (the document closed
// mid-stroke) used to stay open forever: no commit, and pointer coalescing,
// which is process-global, left off for the rest of the session. It ends at
// unmount and keeps what was painted.
describeIf(isGPUAvailable(), "unmount mid-stroke (#767)", () => {
    test("the stroke is committed when the board unmounts under it", () => {
        api = null
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness api not ready")
        const h = api as HarnessAPI
        h.begin(40, 40)
        h.move(80, 40)
        h.move(120, 40)
        magerie.forceRender()
        // Liveness: the stroke is live and nothing is in history yet.
        expect(h.stroking()).toBe(true)
        expect(h.canUndo()).toBe(false)
        mountTestHarness(<View />)
        flushAll()
        expect(h.canUndo()).toBe(true)
    })
})
