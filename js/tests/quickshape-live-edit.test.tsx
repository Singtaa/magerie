// QuickShape live edit (post-snap) x live-pointer catch-up (#488).
//
// While a snapped shape is being dragged, the shape OWNS the stroke
// layer. Two regressions the #488 catch-up introduced there:
//
//   1. The snapped branch of continueStroke returned before
//      livePointerCatchup.realSample(), so the freshness clock froze at
//      the pre-snap sample. Every frame then looked like a delivery
//      stall: the catch-up engaged and stamped synthesized FREEHAND
//      dabs through the coordinator, on top of the shape - the
//      field-reported "overlapping artifacts" while dragging the end.
//   2. Those synthesized samples never reached the shape, so a genuinely
//      paced pointer stream moved the shape only as fast as the replay
//      trickle: the shape trailing the cursor in slow motion.
//
// Pins the fixed contract: while snapped, the live pointer drives the
// SHAPE, and the coordinator never inks.

import React, { useCallback, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { livePointerCatchup } from "../src/node-graph/hooks/paintLivePointer"
import { isGPUAvailable } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/nodes"

const NODE_ID = "img-qs"
const CANVAS = 256
// usePainting reads the dwell from user settings; with no SettingsProvider
// the hook default applies and the clock is real wallclock.
const DWELL_MS = 750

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
        move: (x, y) => painting.continueStroke(x, y, 1, undefined, 0, 0, undefined, x, y),
        end: () => painting.endStroke(),
        compositePixel: (x, y) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            if (!entry) throw new Error("no native session")
            const pixels = magerie.gpu!.readbackTexture(entry.session.currentTextureId)
            if (!pixels) throw new Error("composite readback failed")
            const idx = (Math.round(y) * pixels.width + Math.round(x)) * 4
            return { a: pixels.data[idx + 3] }
        },
    }
    return <View testID="quickshape-live-harness" style={{ width: 400, height: 300 }} />
}

// The dwell reads Date.now(), so it can only be satisfied with real
// wallclock. forceRender() drives the rAF stroke frame (where the dwell
// tick lives), and is itself the pacing.
const renderForRealMs = (ms: number) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) magerie.forceRender()
}

describeIf(isGPUAvailable(), "QuickShape live edit under the live-pointer catch-up (#488)", () => {
    test("snapped shape follows the live pointer; the coordinator never inks", () => {
        api = null
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness api not ready")
        const h = api as HarnessAPI
        let mockLive: { x: number, y: number } | null = { x: 40, y: 128 }
        livePointerCatchup.setPointerSource(() => mockLive)
        try {
            // ── Draw a horizontal line, cursor riding the event stream.
            h.begin(40, 128)
            for (let x = 48; x <= 200; x += 8) {
                mockLive = { x, y: 128 }
                h.move(x, 128)
                magerie.forceRender()
            }
            expect(livePointerCatchup.synthesizedCount()).toBe(0)

            // ── Hold still past the dwell -> snap. The recognized line
            //    anchors at (~40,128) with its live end at the cursor.
            renderForRealMs(DWELL_MS + 120)

            // ── Delivery stalls (the paced-replay drought) while the
            //    user drags the end up to (200, 40). The live pointer is
            //    the only truth available.
            const synthBefore = livePointerCatchup.synthesizedCount()
            mockLive = { x: 200, y: 40 }
            for (let i = 0; i < 3; i++) magerie.forceRender()
            expect(livePointerCatchup.synthesizedCount()).toBeGreaterThan(synthBefore)

            // The shape must have followed: (120,84) is the midpoint of
            // the new diagonal (40,128)->(200,40) and is nowhere near any
            // freehand path the stroke ever took.
            expect(h.compositePixel(120, 84).a).toBeGreaterThan(0)
            // ...and (200,84) is ON the freehand path a synthesized
            // coordinator sample would have inked (straight down from the
            // pre-snap tip at (200,128)) but OFF the snapped shape.
            expect(h.compositePixel(200, 84).a).toBe(0)

            // ── Real delivery resumes: the catch-up must go inert again.
            //    (It stayed engaged forever while snapped, because the
            //    snapped branch never fed realSample.)
            const synthEngaged = livePointerCatchup.synthesizedCount()
            for (const p of [{ x: 190, y: 50 }, { x: 175, y: 60 }, { x: 160, y: 70 }]) {
                mockLive = p
                h.move(p.x, p.y)
                magerie.forceRender()
            }
            expect(livePointerCatchup.synthesizedCount()).toBe(synthEngaged)
            expect(h.compositePixel(100, 99).a).toBeGreaterThan(0)   // midpoint of (40,128)->(160,70)

            // ── ONE fast jump: the shape collapses to a stub whose
            //    bounds no longer overlap where it just was. Clearing the
            //    stroke layer must wipe the LIVE COMPOSITE over the ink
            //    it removed — the re-stamp only refreshes its own
            //    footprint, so anything the new shape doesn't cover
            //    lingers as a trail of every frame the drag passed
            //    through. Slow drags hide it (consecutive shapes overlap);
            //    fast ones do not.
            mockLive = { x: 60, y: 128 }
            h.move(60, 128)
            magerie.forceRender()
            expect(h.compositePixel(50, 128).a).toBeGreaterThan(0)   // the stub is drawn
            expect(h.compositePixel(100, 99).a).toBe(0)              // ...and nothing else is
            expect(h.compositePixel(120, 84).a).toBe(0)
            expect(h.compositePixel(200, 84).a).toBe(0)

            // ── Release must not resurrect the abandoned freehand stroke.
            //    `StrokeCoordinator.endStroke` flushes the final Catmull-Rom
            //    segment (the lift-off the live CR pass never drew). Under a
            //    snapped shape those samples are the pre-snap tip, so the
            //    flush inks them ON TOP of the committed shape — invisible in
            //    the live preview, then baked by the commit's full-canvas
            //    recomposite. Sampling before AND after `end()` is what
            //    distinguishes "commit baked it" from "the preview was
            //    already wrong". Both points sit on the abandoned y=128
            //    freehand path and clear of the stub (which ends at x=60).
            const tipBefore = h.compositePixel(198, 128).a
            const midBefore = h.compositePixel(150, 128).a
            h.end()
            flushAll()
            expect(`tip ${tipBefore}->${h.compositePixel(198, 128).a}, mid ${midBefore}->${h.compositePixel(150, 128).a}`)
                .toBe("tip 0->0, mid 0->0")
            expect(h.compositePixel(50, 128).a).toBeGreaterThan(0)
            expect(h.compositePixel(100, 99).a).toBe(0)
        } finally {
            livePointerCatchup.setPointerSource(null)
        }
    })

    // The circle path, at the pixel level. Two reasons it needs its own e2e
    // rather than trusting the line case:
    //   1. A shrinking ring's stale ink sits ON the wipe bbox boundary,
    //      whereas the line stub's lands inside it — this is the geometry
    //      that actually stresses `ClearStrokeLayer`'s bounds math.
    //   2. The snapped circle used to collapse to a sliver (radii were taken
    //      from the cursor's per-axis offset), which no pixel test covered.
    test("a snapped circle stays round, scales with the cursor, and leaves no ring behind", () => {
        api = null
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness api not ready")
        const h = api as HarnessAPI
        const CX = 128, CY = 128, R = 60
        let mockLive: { x: number, y: number } | null = { x: CX + R, y: CY }
        livePointerCatchup.setPointerSource(() => mockLive)
        try {
            // ── Draw a circle, closing where it started (angle 0 — the worst
            //    case for the old mapping, which collapsed ry to the floor).
            const pt = (i: number, n: number) => {
                const a = (i / n) * 2 * Math.PI
                return { x: CX + R * Math.cos(a), y: CY + R * Math.sin(a) }
            }
            const N = 36
            h.begin(CX + R, CY)
            for (let i = 1; i <= N; i++) {
                const p = pt(i, N)
                mockLive = p
                h.move(p.x, p.y)
                magerie.forceRender()
            }

            // ── Dwell → snap. A collapsed sliver would leave the top of the
            //    ring bare; a real circle inks it.
            renderForRealMs(DWELL_MS + 120)
            expect(h.compositePixel(CX, CY - R).a).toBeGreaterThan(0)   // top of the ring
            expect(h.compositePixel(CX, CY).a).toBe(0)                  // ring, not a disc

            // ── One fast shrink: cursor to ~1/3 of the snap distance from the
            //    centre → r ≈ 20. The old ring is now entirely outside the new
            //    shape's bounds, so it only disappears if the clear wipes the
            //    live composite over the ink it removed.
            mockLive = { x: CX + 14, y: CY + 14 }
            h.move(CX + 14, CY + 14)
            magerie.forceRender()
            expect(h.compositePixel(CX + 20, CY).a).toBeGreaterThan(0)  // new ring
            expect(h.compositePixel(CX, CY - R).a).toBe(0)              // old ring gone
            expect(h.compositePixel(CX + R, CY).a).toBe(0)

            // ── Release keeps it: no freehand resurrected, ring still round.
            h.end()
            flushAll()
            expect(h.compositePixel(CX + 20, CY).a).toBeGreaterThan(0)
            expect(h.compositePixel(CX, CY - 20).a).toBeGreaterThan(0)  // round, not a sliver
            expect(h.compositePixel(CX, CY - R).a).toBe(0)
        } finally {
            livePointerCatchup.setPointerSource(null)
        }
    })
})
