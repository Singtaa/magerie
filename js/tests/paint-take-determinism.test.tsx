// #672: a recorded take must paint the same picture on every run.
//
// It did not. The take line was byte-identical run to run - same sample
// count, same peak, same lift, same taper, because those are computed from
// the INJECTED positions - while the ink stopped at a different place along
// the path each batch of runs. Two independent process-level seams, both
// outside anything the shot declares:
//
//  S1 - TRUNCATION. The live-pointer catch-up (#488) classifies a sample's
//       age as `systemUptime() - event.timestamp`. A take stamps its samples
//       on the TAKE's clock (seconds from take start, so 0-10); systemUptime
//       is seconds since BOOT. The subtraction is between two epochs, so the
//       age lands in the tens of thousands of seconds and every timestamped
//       sample reads as ancient backlog replay and is DROPPED. The gate in
//       front of it is `trusted`, which trips the moment the OPERATOR'S
//       PHYSICAL MOUSE - polled live from the OS, mid-take - comes within
//       STALE_CLASSIFY_PX of the injected sample. So a take paints until the
//       stroke reaches the parked cursor and then stops dead. Nobody touches
//       the mouse between consecutive runs, so a batch agrees with itself;
//       the next batch is measured after the mouse has moved. That is
//       exactly #672's "stable within a batch, different across batches",
//       and it is why only maxU moved: the cut is a POSITION on the canvas,
//       not a count of trailing samples.
//
//  S2 - WOBBLE. Per-dab randomness (scatter, lateral/linear jitter, random
//       rotation, spacing jitter) is seeded from `generateStrokeId()`, which
//       is `Date.now()` + `Math.random()`. Every run rolls a new seed, so a
//       brush that consumes the RNG covers a slightly different pixel set
//       each take while a brush that consumes none is exact. That is the
//       watercolor measurement: grainy tip frac 0.139 vs 0.146 at identical
//       settings, circle tips identical.
//
// They are SEPARATE. S1 truncates and needs the physical cursor; S2 wobbles
// and reproduces below with the live pointer switched off entirely.
//
// The fix for both is one idea - a take must not read machine state - spelled
// two ways: `setPointerSource` (there is no physical pointer in a take) and
// `setStrokeIdSource` (the take names its own strokes).

import React, { useCallback, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { livePointerCatchup, STALE_CLASSIFY_PX } from "../src/node-graph/hooks/paintLivePointer"
import { generateStrokeId, setStrokeIdSource } from "../src/brush"
import { isGPUAvailable } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { BrushSettings } from "../src/brush"
import type { Layer } from "../src/nodes"

const NODE_ID = "img-take"
const CANVAS = 256
const ROW = 128
const X0 = 40
const X1 = 240

/** Seconds since boot on a machine that has been up ~4.6 days - the scale
 *  `magerie.systemUptime()` actually returns. The take clock it is compared
 *  against runs 0-10. */
const UPTIME_S = 400_000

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

const PLAIN: BrushSettings = {
    size: 6, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal",
}
/** Same brush with the dabs scattered off the centre line - the only
 *  difference is that it CONSUMES the per-stroke PRNG. */
const SCATTERED: BrushSettings = { ...PLAIN, jitterLateral: 0.9, spacingJitter: 0.5 }

interface HarnessAPI {
    begin: (x: number, y: number, ts: number, s: BrushSettings) => void
    move: (x: number, y: number, ts: number) => void
    end: () => void
    /** Rightmost inked column, or -1 when the canvas is blank. */
    inkMaxX: () => number
    /** Inked pixels as a fraction of the canvas. */
    inkFrac: () => number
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

    const readback = () => {
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) throw new Error("no native session")
        const px = magerie.gpu!.readbackTexture(entry.session.currentTextureId)
        if (!px) throw new Error("composite readback failed")
        return px
    }

    api = {
        // pointerType "pen" is the no-policy device class: no synthetic taper,
        // no pressure calibration reshaping the injected samples.
        begin: (x, y, ts, s) => painting.beginStroke(x, y, 1, 1, 0, 0, ts, "pen", s),
        // raw coords == container coords (identity screenToWorld, zero offset),
        // which is what gives the catch-up its offset and lets it compare the
        // live pointer against this sample at all.
        move: (x, y, ts) => { painting.continueStroke(x, y, 1, undefined, 0, 0, ts, x, y) },
        end: () => painting.endStroke(),
        inkMaxX: () => {
            const px = readback()
            for (let x = px.width - 1; x >= 0; x--) {
                for (let y = 0; y < px.height; y++) {
                    if (px.data[(y * px.width + x) * 4 + 3] > 0) return x
                }
            }
            return -1
        },
        inkFrac: () => {
            const px = readback()
            let n = 0
            for (let i = 3; i < px.data.length; i += 4) if (px.data[i] > 0) n++
            return n / (px.width * px.height)
        },
    }
    return <View testID="paint-take-harness" style={{ width: 400, height: 300 }} />
}

/** A fresh canvas: remount, because `NativeStrokeSession` has no per-layer
 *  clear and comparing two runs on an ACCUMULATING canvas passes for free -
 *  the union of a stroke with itself is that stroke. */
function freshHarness(): HarnessAPI {
    api = null
    mountTestHarness(<Harness />)
    flushAll()
    if (!api) throw new Error("harness api not ready")
    return api
}

/** One straight stroke left to right, stamped on the TAKE clock: 0.70s to
 *  1.75s, 60 samples, exactly the shape of a recorder `paint` step. */
function paintTheRidge(h: HarnessAPI, settings: BrushSettings) {
    const N = 60
    h.begin(X0, ROW, 0.70, settings)
    for (let i = 1; i <= N; i++) {
        h.move(X0 + ((X1 - X0) * i) / N, ROW, 0.70 + (1.05 * i) / N)
        magerie.forceRender()
    }
    h.end()
    flushAll()
}

describeIf(isGPUAvailable(), "take determinism (#672)", () => {
    let mockLive: { x: number, y: number, buttons?: number } | null = null

    const install = () => {
        livePointerCatchup.setPointerSource(() => mockLive)
        livePointerCatchup._setUptimeForTests(() => UPTIME_S)
    }
    const restore = () => {
        livePointerCatchup.setPointerSource(null)
        livePointerCatchup._setUptimeForTests(null)
        setStrokeIdSource(null)
    }

    test("S1a: a take-clock timestamp is not a five-day-old sample", () => {
        let h = freshHarness()
        install()
        try {
            setStrokeIdSource(() => "take-fixed")
            // The HEALTHY case, so nothing geometric can be blamed: the live
            // cursor rides the injected pen exactly, which is what a real hand
            // does. The only thing left that can classify a sample is its AGE.
            const N = 60
            mockLive = { x: X0, y: ROW }
            h.begin(X0, ROW, 0.70, PLAIN)
            for (let i = 1; i <= N; i++) {
                const x = X0 + ((X1 - X0) * i) / N
                mockLive = { x, y: ROW }
                h.move(x, ROW, 0.70 + (1.05 * i) / N)
                magerie.forceRender()
            }
            h.end()
            flushAll()

            // LIVENESS: the stroke really ran. Without this the two claims
            // below pass for free on a blank canvas.
            expect(h.inkMaxX()).toBeGreaterThan(X0)

            // A sample stamped 1.2s into a take is 1.2s old, not 399999s old.
            expect(livePointerCatchup.droppedStaleCount()).toBe(0)
            // ...so the ridge reaches its authored end.
            expect(h.inkMaxX()).toBeGreaterThanOrEqual(X1 - 2)
        } finally {
            restore()
        }
    })

    test("S1b: a take must not read the operator's mouse at all", () => {
        let h = freshHarness()
        install()
        try {
            setStrokeIdSource(() => "take-fixed")

            // ── The defect, pinned. With a live pointer source, an injected
            //    stroke is classified against a cursor that is not driving it.
            //    Walking AWAY from a parked cursor reads exactly like backlog
            //    replay walking away from a live pen - correct for a real hand,
            //    and the reason a take stopped painting wherever the mouse was
            //    sitting. Two runs of the same take, differing in nothing the
            //    shot declares:
            mockLive = { x: 120, y: ROW }
            paintTheRidge(h, PLAIN)
            const near = h.inkMaxX()

            h = freshHarness()
            mockLive = { x: 210, y: ROW }
            paintTheRidge(h, PLAIN)
            const far = h.inkMaxX()

            expect(near).toBeGreaterThan(X0)          // liveness: both ran
            expect(far).toBeGreaterThan(X0)
            expect(near).not.toBe(far)                // ...and disagreed
            // The cut tracked the CURSOR, not the path: this is the shape that
            // made a minSpanU measured off one batch wrong for the next.
            expect(Math.abs(near - 120)).toBeLessThan(STALE_CLASSIFY_PX + 8)
            expect(Math.abs(far - 210)).toBeLessThan(STALE_CLASSIFY_PX + 8)

            // ── The seam. A take has no physical pointer, so it says so, and
            //    there is no cursor left for the drawing to depend on.
            h = freshHarness()
            livePointerCatchup.setPointerSource(() => null)
            mockLive = { x: 120, y: ROW }
            paintTheRidge(h, PLAIN)
            const seamNear = h.inkMaxX()

            h = freshHarness()
            livePointerCatchup.setPointerSource(() => null)
            mockLive = { x: 210, y: ROW }
            paintTheRidge(h, PLAIN)
            const seamFar = h.inkMaxX()

            expect(seamNear).toBe(seamFar)
            expect(seamNear).toBeGreaterThanOrEqual(X1 - 2)   // whole, both times
            expect(livePointerCatchup.droppedStaleCount()).toBe(0)
            // Inert, not just harmless: with no pointer there is nothing to
            // catch up to, so nothing is synthesized either.
            expect(livePointerCatchup.synthesizedCount()).toBe(0)
        } finally {
            restore()
        }
    })

    test("S2: a take names its own strokes, so the PRNG replays", () => {
        let h = freshHarness()
        install()
        try {
            // No physical pointer at all: S2 is not S1 wearing a hat.
            mockLive = null

            // What production does per run, and why a take could not repeat:
            // the per-stroke PRNG seed is rolled from the wall clock.
            expect(generateStrokeId()).not.toBe(generateStrokeId())

            // A brush that consumes the PRNG covers a different pixel set for
            // a different stroke id...
            setStrokeIdSource(() => "run-A")
            paintTheRidge(h, SCATTERED)
            const scatterA = h.inkFrac()

            h = freshHarness()
            setStrokeIdSource(() => "run-B")
            paintTheRidge(h, SCATTERED)
            const scatterB = h.inkFrac()
            expect(scatterA).toBeGreaterThan(0)       // liveness: it painted
            expect(scatterA).not.toBe(scatterB)       // the wobble, reproduced

            // ...while a brush that consumes none is exact, which is why the
            // circle tips measured identical and only the grainy one moved.
            h = freshHarness()
            setStrokeIdSource(() => "run-A")
            paintTheRidge(h, PLAIN)
            const plainA = h.inkFrac()

            h = freshHarness()
            setStrokeIdSource(() => "run-B")
            paintTheRidge(h, PLAIN)
            const plainB = h.inkFrac()
            expect(plainA).toBeGreaterThan(0)
            expect(plainA).toBe(plainB)

            // The seam: same id, same coverage, for the brush that wobbled.
            h = freshHarness()
            setStrokeIdSource(() => "take-fixed")
            paintTheRidge(h, SCATTERED)
            const fixed1 = h.inkFrac()

            h = freshHarness()
            setStrokeIdSource(() => "take-fixed")
            paintTheRidge(h, SCATTERED)
            const fixed2 = h.inkFrac()
            expect(fixed1).toBeGreaterThan(0)
            expect(fixed1).toBe(fixed2)
        } finally {
            restore()
        }
    })
})
