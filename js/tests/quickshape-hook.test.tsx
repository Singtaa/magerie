// useQuickShape hook integration tests.
// Mounts the hook in a thin wrapper component, drives the API via a ref,
// and uses an injected clock so dwell timing is deterministic.

import { useEffect, useRef } from "react"
import { View } from "magerie-react"
import { describe, test, expect } from "./framework"
import { mountTestHarness } from "./framework"
import { useQuickShape } from "../src/node-graph/hooks/useQuickShape"
import type { QuickShapeActions, QuickShapeState } from "../src/node-graph/hooks/useQuickShape"
import type { RecognizedShape } from "../src/brush/quickshape"
import type { BrushSettings, Dab } from "../src/brush/types"

interface HarnessHandle {
    actions: QuickShapeActions
    getState: () => QuickShapeState
    setClock: (t: number) => void
    snapEvents: Array<{ shape: RecognizedShape; dabs: Dab[] }>
    clearEvents: string[]
}

interface HarnessOptions {
    enabled?: boolean
    dwellMs?: number
    minConfidence?: number
    settings?: Partial<BrushSettings>
}

function makeSettings(overrides: Partial<BrushSettings>): BrushSettings {
    return {
        size: 10,
        color: { r: 0, g: 0, b: 0 },
        opacity: 1,
        spacing: 0.1,
        blendMode: "normal",
        rotationMode: "fixed",
        rotation: 0,
        ...overrides,
    }
}

function Harness({ options, handle }: { options: HarnessOptions; handle: { current: HarnessHandle | null } }) {
    const clockRef = useRef(0)
    const snapEventsRef = useRef<Array<{ shape: RecognizedShape; dabs: Dab[] }>>([])
    const clearEventsRef = useRef<string[]>([])

    const api = useQuickShape({
        isEnabled: () => options.enabled !== false,
        getDwellMs: () => options.dwellMs ?? 750,
        getMinConfidence: () => options.minConfidence ?? 0.6,
        getSettings: () => makeSettings(options.settings ?? {}),
        now: () => clockRef.current,
        onSnap: (shape, dabs) => { snapEventsRef.current.push({ shape, dabs }) },
        onClear: (reason) => { clearEventsRef.current.push(reason) },
    })

    useEffect(() => {
        handle.current = {
            actions: api.actions,
            getState: api.getState,
            setClock: (t: number) => { clockRef.current = t },
            snapEvents: snapEventsRef.current,
            clearEvents: clearEventsRef.current,
        }
    })

    return <View style={{ width: 1, height: 1 }} />
}

function mount(options: HarnessOptions = {}): HarnessHandle {
    const handle: { current: HarnessHandle | null } = { current: null }
    mountTestHarness(<Harness options={options} handle={handle} />)
    if (!handle.current) throw new Error("Harness did not mount")
    return handle.current
}

// Feed a synthetic stroke (rectangle path) into the hook, advancing the clock
// per sample. Returns the final clock value.
function feedRectangleStroke(h: HarnessHandle, startClock: number, perSampleMs: number = 16): number {
    let t = startClock
    h.setClock(t)
    h.actions.begin()
    const corners = [
        { x: 100, y: 100 }, { x: 200, y: 100 },
        { x: 200, y: 200 }, { x: 100, y: 200 }, { x: 100, y: 100 },
    ]
    for (let s = 0; s < 4; s++) {
        const a = corners[s]
        const b = corners[s + 1]
        for (let i = 0; i < 8; i++) {
            const u = i / 8
            t += perSampleMs
            h.setClock(t)
            const x = a.x + (b.x - a.x) * u
            const y = a.y + (b.y - a.y) * u
            h.actions.addSample(x, y, x, y, 0.5)
        }
    }
    return t
}

function feedLineStroke(h: HarnessHandle, startClock: number, perSampleMs: number = 16): number {
    let t = startClock
    h.setClock(t)
    h.actions.begin()
    for (let i = 0; i < 30; i++) {
        t += perSampleMs
        h.setClock(t)
        const u = i / 29
        const x = 50 + u * 200
        const y = 100
        h.actions.addSample(x, y, x, y, 0.5 + 0.5 * u)
    }
    return t
}

describe("useQuickShape — lifecycle", () => {
    test("idle by default", () => {
        const h = mount()
        expect(h.getState().phase).toBe("idle")
    })
})

describe("useQuickShape — dwell triggers snap", () => {
    test("rectangle stroke snaps to a rect and scales with the cursor", () => {
        const h = mount({ dwellMs: 500 })
        let t = feedRectangleStroke(h, 0, 16)
        for (let i = 0; i < 25; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }
        expect(h.snapEvents.length).toBe(1)
        const initial = h.snapEvents[0].shape
        expect(initial.type).toBe("rect")
        // The drawn rect is the 100x100 square from (100,100) to (200,200).
        if (initial.type === "rect") {
            expect(initial.w).toBeCloseTo(100, -1)
            expect(initial.h).toBeCloseTo(100, -1)
            expect(initial.cx).toBeCloseTo(150, -1)
            expect(initial.cy).toBeCloseTo(150, -1)
        }

        // Scaling is uniform in the cursor's distance from the centre, so
        // doubling that distance doubles the rect — asserted as a ratio
        // rather than an absolute, since d0 depends on where in the loop the
        // dwell sample happened to land.
        const widthAtCursor = (x: number, y: number): number => {
            h.actions.addSample(x, y, x, y, 1)
            h.actions.tick()
            const s = h.snapEvents[h.snapEvents.length - 1].shape
            if (s.type !== "rect") throw new Error(`expected rect, got ${s.type}`)
            expect(s.w / s.h).toBeCloseTo(1, 1)   // stays square while scaling
            return s.w
        }
        const near = widthAtCursor(200, 200)      // 70.7 from centre (150,150)
        const far = widthAtCursor(250, 250)       // 141.4 — exactly twice
        expect(far / near).toBeCloseTo(2, 1)
    })

    test("parallelogram stroke snaps to a quad and scales about its centroid", () => {
        const h = mount({ dwellMs: 500 })
        // Same parallelogram the recognizer suite uses; centroid is (225,175).
        const corners = [
            { x: 100, y: 100 }, { x: 300, y: 100 },
            { x: 350, y: 250 }, { x: 150, y: 250 }, { x: 100, y: 100 },
        ]
        let t = 0
        h.setClock(t)
        h.actions.begin()
        for (let s = 0; s < 4; s++) {
            for (let i = 0; i < 10; i++) {
                const u = i / 10
                t += 16
                h.setClock(t)
                const x = corners[s].x + (corners[s + 1].x - corners[s].x) * u
                const y = corners[s].y + (corners[s + 1].y - corners[s].y) * u
                h.actions.addSample(x, y, x, y, 0.5)
            }
        }
        for (let i = 0; i < 25; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }
        expect(h.snapEvents.length).toBe(1)
        const initial = h.snapEvents[0].shape
        expect(initial.type).toBe("quad")

        // Scaling a quad moves every corner along its ray from the centroid,
        // so the skew survives: opposite edges stay parallel.
        const edgeSlope = (s: RecognizedShape): number => {
            if (s.type !== "quad") throw new Error(`expected quad, got ${s.type}`)
            const c = s.corners
            return (c[1].y - c[0].y) / (c[1].x - c[0].x || 1e-6)
        }
        const slopeBefore = edgeSlope(initial)
        h.actions.addSample(500, 400, 500, 400, 1)
        h.actions.tick()
        const scaled = h.snapEvents[h.snapEvents.length - 1].shape
        expect(scaled.type).toBe("quad")
        expect(edgeSlope(scaled)).toBeCloseTo(slopeBefore, 3)
    })

    test("line stroke + dwell fires onSnap with line", () => {
        const h = mount({ dwellMs: 500 })
        let t = feedLineStroke(h, 0)

        for (let i = 0; i < 25; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }

        expect(h.snapEvents.length).toBe(1)
        expect(h.snapEvents[0].shape.type).toBe("line")
    })

    test("tick before dwell threshold does NOT fire snap", () => {
        const h = mount({ dwellMs: 1000 })
        feedLineStroke(h, 0)
        // Hold for 500ms (less than 1000ms threshold).
        h.setClock(500)
        h.actions.tick()
        h.setClock(900)
        h.actions.tick()
        expect(h.snapEvents.length).toBe(0)
    })

    test("movement during dwell window resets the timer", () => {
        const h = mount({ dwellMs: 500 })
        let t = feedLineStroke(h, 0)

        // First "still" period of 300ms.
        for (let i = 0; i < 9; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
        }
        expect(h.snapEvents.length).toBe(0)

        // Movement event (>3px from last still position) resets stillSince.
        t += 16
        h.setClock(t)
        h.actions.addSample(270, 100, 270, 100, 1)

        // Another 300ms of stillness — still under 500ms from the move.
        for (let i = 0; i < 9; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
        }
        expect(h.snapEvents.length).toBe(0)

        // Now hold past the threshold from the most recent movement.
        for (let i = 0; i < 10; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
        }
        expect(h.snapEvents.length).toBe(1)
    })

    test("scribble stroke (low confidence) does NOT fire snap", () => {
        const h = mount({ dwellMs: 200, minConfidence: 0.7 })
        let t = 0
        h.setClock(t)
        h.actions.begin()
        // Random walk
        let x = 100, y = 100
        for (let i = 0; i < 50; i++) {
            t += 16
            h.setClock(t)
            x += (i * 23 % 17) - 8  // pseudo-random, deterministic
            y += (i * 31 % 13) - 6
            h.actions.addSample(x, y, x, y, 0.5)
        }
        for (let i = 0; i < 25; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
        }
        // High-confidence required — recognizer should refuse.
        expect(h.snapEvents.length).toBe(0)
    })

    test("after snap, further addSamples drive live shape geometry (line)", () => {
        const h = mount({ dwellMs: 200 })
        let t = feedLineStroke(h, 0)
        for (let i = 0; i < 15; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }
        expect(h.snapEvents.length).toBe(1)
        expect(h.snapEvents[0].shape.type).toBe("line")

        // Move cursor + tick — a NEW snap event with updated geometry.
        h.actions.addSample(500, 500, 500, 500, 1)
        h.actions.tick()
        expect(h.snapEvents.length).toBe(2)
        const second = h.snapEvents[1].shape
        expect(second.type).toBe("line")
        if (second.type === "line") {
            // The "live" endpoint should track the cursor.
            expect(second.to.x).toBeCloseTo(500, 0)
            expect(second.to.y).toBeCloseTo(500, 0)
        }

        // Move again — third snap event with the new cursor.
        h.actions.addSample(600, 600, 600, 600, 1)
        h.actions.tick()
        expect(h.snapEvents.length).toBe(3)
        const third = h.snapEvents[2].shape
        if (third.type === "line") {
            expect(third.to.x).toBeCloseTo(600, 0)
            expect(third.to.y).toBeCloseTo(600, 0)
        }
    })

    // REGRESSION: the live-edit re-replay must be coalesced to the frame
    // tick. A stroke turns pointer coalescing off, so samples arrive at
    // device rate (200Hz+); re-walking the shape and re-stamping every
    // dab per sample is what made a held shape trail the cursor in slow
    // motion, worst when moving fast.
    test("live edit re-replays once per tick, not once per sample", () => {
        const h = mount({ dwellMs: 200 })
        let t = feedLineStroke(h, 0)
        for (let i = 0; i < 15; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }
        expect(h.snapEvents.length).toBe(1)

        // A frame's worth of pointer samples: none of them may replay.
        for (let i = 1; i <= 12; i++) {
            h.actions.addSample(300 + i * 10, 200 + i * 5, 300 + i * 10, 200 + i * 5, 1)
        }
        expect(h.snapEvents.length).toBe(1)

        // The tick applies exactly one replay, at the LAST cursor (420, 260).
        h.actions.tick()
        expect(h.snapEvents.length).toBe(2)
        const live = h.snapEvents[1].shape
        expect(live.type).toBe("line")
        if (live.type === "line") {
            expect(live.to.x).toBeCloseTo(420, 0)
            expect(live.to.y).toBeCloseTo(260, 0)
        }

        // Idle frames (no new cursor) must not replay at all.
        h.actions.tick()
        h.actions.tick()
        expect(h.snapEvents.length).toBe(2)
    })

    // The pointer-up sample routinely lands after the last frame tick;
    // committing without it bakes a shape up to a frame stale.
    test("end() flushes the release cursor before committing", () => {
        const h = mount({ dwellMs: 200 })
        let t = feedLineStroke(h, 0)
        for (let i = 0; i < 15; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }
        expect(h.snapEvents.length).toBe(1)

        h.actions.addSample(700, 300, 700, 300, 1)   // no tick before release
        expect(h.actions.end()).toBe(true)
        expect(h.snapEvents.length).toBe(2)
        const committed = h.snapEvents[1].shape
        if (committed.type === "line") {
            expect(committed.to.x).toBeCloseTo(700, 0)
            expect(committed.to.y).toBeCloseTo(300, 0)
        }
        expect(h.clearEvents[h.clearEvents.length - 1]).toBe("endStroke")
    })
})

describe("useQuickShape — disabled / settings", () => {
    test("isEnabled=false makes the hook a no-op", () => {
        const h = mount({ enabled: false, dwellMs: 200 })
        let t = feedLineStroke(h, 0)
        for (let i = 0; i < 25; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
        }
        expect(h.snapEvents.length).toBe(0)
    })

    test("dwellMs option is read live (not captured)", () => {
        // We simulate the user changing settings mid-stroke. Here we test
        // that dwellMs is queried at tick time, not at hook setup.
        const opts = { dwellMs: 1000 }
        const h: { current: HarnessHandle | null } = { current: null }
        mountTestHarness(<Harness options={opts} handle={h} />)

        feedLineStroke(h.current!, 0)
        // 600ms held — would NOT snap with 1000ms threshold.
        let t = 600
        h.current!.setClock(t)
        h.current!.actions.tick()
        expect(h.current!.snapEvents.length).toBe(0)

        // Tighten threshold and tick again — should snap.
        opts.dwellMs = 100
        t = 700
        h.current!.setClock(t)
        h.current!.actions.tick()
        expect(h.current!.snapEvents.length).toBe(1)
    })
})

describe("useQuickShape — live edit (post-snap)", () => {
    // `startAngle` also sets where the loop CLOSES (it runs a full turn), so
    // it controls where the dwell sample sits — the input the old per-axis
    // mapping was fatally sensitive to.
    function feedCircleStroke(h: HarnessHandle, startClock: number, perSampleMs: number = 16, startAngle: number = 0): number {
        let t = startClock
        h.setClock(t)
        h.actions.begin()
        const cx = 200, cy = 200, r = 80
        const n = 50
        for (let i = 0; i < n; i++) {
            t += perSampleMs
            h.setClock(t)
            const a = startAngle + (i / (n - 1)) * 2 * Math.PI
            const x = cx + r * Math.cos(a)
            const y = cy + r * Math.sin(a)
            h.actions.addSample(x, y, x, y, 0.6)
        }
        return t
    }

    // Feed an ELLIPSE (rx != ry) so the aspect-preservation and the Shift
    // round-out have something to preserve / round.
    function feedEllipseStroke(h: HarnessHandle, startClock: number, endAngle: number = 2 * Math.PI): number {
        let t = startClock
        h.setClock(t)
        h.actions.begin()
        const cx = 200, cy = 200, rx = 100, ry = 50
        const n = 50
        for (let i = 0; i < n; i++) {
            t += 16
            h.setClock(t)
            const a = (i / (n - 1)) * endAngle
            const x = cx + rx * Math.cos(a)
            const y = cy + ry * Math.sin(a)
            h.actions.addSample(x, y, x, y, 0.6)
        }
        return t
    }

    function snapAndGet(h: HarnessHandle, t0: number): number {
        let t = t0
        for (let i = 0; i < 15; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }
        expect(h.snapEvents.length).toBe(1)
        return t
    }

    // REGRESSION: the snapped shape must BE the recognized circle. The
    // original mapping took the radii from the cursor's per-axis offset
    // (rx = r·|cos φ|, ry = r·|sin φ|), so a circle closed at φ ≈ 0 — the
    // top/side, where people actually close circles — collapsed to a
    // ~1px-tall sliver through the centre the instant the dwell fired.
    test("circle snap produces the recognized circle, whatever angle the stroke closed at", () => {
        // 0 = closed at the right (old rx = 80, ry = 1), PI/2 = closed at the
        // bottom (old rx = 1, ry = 80), PI = closed at the left.
        for (const startAngle of [0, Math.PI / 2, Math.PI]) {
            const h = mount({ dwellMs: 200 })
            const t = feedCircleStroke(h, 0, 16, startAngle)
            snapAndGet(h, t)
            const initial = h.snapEvents[0].shape
            expect(initial.type).toBe("circle")
            if (initial.type === "circle") expect(initial.r).toBeCloseTo(80, -1)
        }
    })

    test("cursor distance scales the snapped shape uniformly", () => {
        const h = mount({ dwellMs: 200 })
        const t = feedCircleStroke(h, 0)
        snapAndGet(h, t)

        // Dwell sample sits on the circle (d0 ≈ 80). Cursor 200px from the
        // centre → k = 2.5 → r ≈ 200, still round.
        h.actions.addSample(400, 200, 400, 200, 1)
        h.actions.tick()
        const live = h.snapEvents[h.snapEvents.length - 1].shape
        expect(live.type).toBe("circle")
        if (live.type === "circle") expect(live.r).toBeCloseTo(200, -1)
    })

    test("a drawn ellipse keeps its aspect while scaling; Shift rounds it out", () => {
        const h = mount({ dwellMs: 200 })
        const t = feedEllipseStroke(h, 0)
        snapAndGet(h, t)
        const initial = h.snapEvents[0].shape
        expect(initial.type).toBe("ellipse")
        if (initial.type === "ellipse") {
            expect(initial.rx).toBeCloseTo(100, -1)
            expect(initial.ry).toBeCloseTo(50, -1)
        }

        // Cursor at twice the snap distance along the same ray → 2x, and
        // the 2:1 aspect survives.
        h.actions.addSample(400, 200, 400, 200, 1, { shift: false })
        h.actions.tick()
        const scaled = h.snapEvents[h.snapEvents.length - 1].shape
        expect(scaled.type).toBe("ellipse")
        if (scaled.type === "ellipse") {
            expect(scaled.rx / scaled.ry).toBeCloseTo(2, 1)
        }

        // Shift rounds the ellipse out to its major axis.
        h.actions.addSample(400, 200, 400, 200, 1, { shift: true })
        h.actions.tick()
        const shifted = h.snapEvents[h.snapEvents.length - 1].shape
        expect(shifted.type).toBe("circle")
        if (shifted.type === "circle" && scaled.type === "ellipse") {
            expect(shifted.r).toBeCloseTo(scaled.rx, 0)
        }
    })

    test("isSnapped() reports true while in snapped phase", () => {
        const h = mount({ dwellMs: 200 })
        expect(h.actions.isSnapped()).toBe(false)
        let t = feedLineStroke(h, 0)
        expect(h.actions.isSnapped()).toBe(false)  // still drawing
        for (let i = 0; i < 15; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }
        expect(h.actions.isSnapped()).toBe(true)
        h.actions.end()
        expect(h.actions.isSnapped()).toBe(false)
    })
})

describe("useQuickShape — replay payload", () => {
    test("replayed dabs preserve pressure profile from original samples", () => {
        const h = mount({ dwellMs: 200 })
        let t = feedLineStroke(h, 0)  // pressure ramps 0.5 → 1.0
        for (let i = 0; i < 25; i++) {
            t += 33
            h.setClock(t)
            h.actions.tick()
            if (h.snapEvents.length > 0) break
        }
        expect(h.snapEvents.length).toBe(1)
        const dabs = h.snapEvents[0].dabs
        // First dab should track the start of the original pressure (~0.5).
        expect(dabs[0].pressure).toBeLessThan(0.6)
        // Last dab should track the end (~1.0).
        expect(dabs[dabs.length - 1].pressure).toBeGreaterThan(0.9)
    })
})
