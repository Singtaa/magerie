// Frame States P2 (#538): the schedule + evaluator pins. This is the ONE
// evaluator preview and bake share, so these pins are the bake==Play contract.

import { describe, test, expect } from "./framework"
import { buildStateSchedule, evaluateStates, springSettleDuration, rebasePivot, DEFAULT_STATE_TRANSITION } from "../src/pipeline-core"
import type { FrameState, FrameStateTransition } from "../src/node-types"

function state(id: string, holdSec: number, overrides: FrameState["overrides"] = {}): FrameState {
    return { id, holdSec, overrides }
}

function trans(partial: Partial<FrameStateTransition> = {}): FrameStateTransition {
    return { ...DEFAULT_STATE_TRANSITION, ...partial }
}

const MOVED = {
    transform: {
        pivot: { x: 0, y: 0 },
        translate: { x: 100, y: 50 },
        scale: { x: 1, y: 1 },
        rotation: 0,
    },
}

function near(a: number, b: number, eps = 1e-6) {
    expect(Math.abs(a - b) < eps).toBe(true)
}

describe("frame-state schedule: buildStateSchedule", () => {
    test("holds and transitions alternate; total = holds + settle + stagger", () => {
        const tr = trans({ duration: 0.6, stagger: 0.2 })
        const s = buildStateSchedule([state("a", 0.5), state("b", 1)], [tr])
        expect(s.spans.map(x => x.kind)).toEqual(["hold", "transition", "hold"])
        // Span uses the TRUE settle time (>= perceptual duration), so a
        // bouncy ring is never hard-cut into the hold (#540 field test).
        near(s.total, 0.5 + (springSettleDuration(tr) + 0.2) + 1)
        expect(s.total > 0.5 + 0.6 + 0.2 + 1).toBe(true)
    })

    test("settle time grows with bounce and floors at the perceptual duration", () => {
        const smooth = springSettleDuration({ duration: 0.5, bounce: 0 })
        const wobbly = springSettleDuration({ duration: 0.5, bounce: 0.55 })
        expect(smooth >= 0.5).toBe(true)
        expect(wobbly > smooth).toBe(true)
        expect(wobbly <= 2.0 + 1e-9).toBe(true)   // 4x cap
    })

    test("zero-hold states skip their hold span (except a lone state)", () => {
        const s = buildStateSchedule([state("a", 0), state("b", 0.5)], [trans()])
        expect(s.spans[0].kind).toBe("transition")
        const lone = buildStateSchedule([state("a", 0)])
        expect(lone.spans.length).toBe(1)
        expect(lone.total).toBe(0)
    })
})

describe("frame-state schedule: evaluateStates", () => {
    const states = [state("a", 0.5), state("b", 0.5, { m1: MOVED })]
    const base = { states, transitions: [trans({ duration: 0.4, bounce: 0 })], elementIds: ["m1"] }

    test("hold spans return the exact state's overrides", () => {
        const atStart = evaluateStates({ ...base, t: 0.1 })
        near(atStart.get("m1")!.transform.translate.x, 0)
        const total = buildStateSchedule(base.states, base.transitions).total
        const atEnd = evaluateStates({ ...base, t: total - 0.05 })
        near(atEnd.get("m1")!.transform.translate.x, 100)
        near(atEnd.get("m1")!.transform.translate.y, 50)
    })

    test("mid-transition interpolates strictly between the endpoints", () => {
        const mid = evaluateStates({ ...base, t: 0.5 + 0.2 })
        const x = mid.get("m1")!.transform.translate.x
        expect(x > 5 && x < 95).toBe(true)
        // The y/x ratio matches the endpoints' ratio (component-wise lerp
        // by ONE progress value).
        near(mid.get("m1")!.transform.translate.y / x, 0.5, 1e-9)
    })

    test("pure function of t: identical calls agree; t past end clamps, loop wraps", () => {
        const a = evaluateStates({ ...base, t: 0.63 }).get("m1")!
        const b = evaluateStates({ ...base, t: 0.63 }).get("m1")!
        expect(a.transform.translate.x).toBe(b.transform.translate.x)
        near(evaluateStates({ ...base, t: 99 }).get("m1")!.transform.translate.x, 100)
        // loop: t = total + 0.1 wraps to 0.1 (inside hold a)
        const total = buildStateSchedule(base.states, base.transitions).total
        near(evaluateStates({ ...base, loop: true, t: total + 0.1 }).get("m1")!.transform.translate.x, 0)
    })

    test("stagger spreads starts across elements (amount semantics)", () => {
        const st = [state("a", 0), state("b", 0, { m1: MOVED, m2: MOVED, m3: MOVED })]
        const opts = {
            states: st,
            transitions: [trans({ duration: 0.3, bounce: 0, stagger: 0.4 })],
            elementIds: ["m1", "m2", "m3"],
        }
        // Just after the transition starts: element 0 is moving, element 2
        // (start offset = full 0.4 amount) has not started.
        const early = evaluateStates({ ...opts, t: 0.05 })
        expect(early.get("m1")!.transform.translate.x > 0).toBe(true)
        near(early.get("m3")!.transform.translate.x, 0)
        // Element order drives the offsets: m2 sits between m1 and m3.
        const m2x = early.get("m2")!.transform.translate.x
        expect(m2x >= 0 && m2x < early.get("m1")!.transform.translate.x).toBe(true)
    })

    test("exit runs the enter/exit preset: opacity to 0, slide moves it", () => {
        const st = [state("a", 0.2, { m1: {} }), state("b", 0.2, { m1: { visible: false } })]
        const opts = {
            states: st,
            transitions: [trans({ duration: 0.4, bounce: 0, enterExit: "slideUp" as const })],
            elementIds: ["m1"],
        }
        const mid = evaluateStates({ ...opts, t: 0.2 + 0.2 })
        const r = mid.get("m1")!
        expect(r.visible).toBe(true)                       // still rendering while exiting
        expect(r.opacity > 0.05 && r.opacity < 0.95).toBe(true)
        expect(r.transform.translate.y < 0).toBe(true)     // sliding up
        // After the transition (hold b): fully hidden.
        const after = evaluateStates({ ...opts, t: buildStateSchedule(opts.states, opts.transitions).total - 0.05 })
        expect(after.get("m1")!.visible).toBe(false)
    })

    test("enter is the mirror: starts gone, arrives at the target state", () => {
        const st = [state("a", 0.2, { m1: { visible: false } }), state("b", 0.2, { m1: {} })]
        const opts = {
            states: st,
            transitions: [trans({ duration: 0.4, bounce: 0, enterExit: "fade" as const })],
            elementIds: ["m1"],
        }
        expect(evaluateStates({ ...opts, t: 0.1 }).get("m1")!.visible).toBe(false)   // hold a: hidden...
        const mid = evaluateStates({ ...opts, t: 0.4 })
        expect(mid.get("m1")!.opacity > 0.05 && mid.get("m1")!.opacity < 0.95).toBe(true)
        near(evaluateStates({ ...opts, t: 0.79 }).get("m1")!.opacity, 1, 1e-3)
    })

    test("stateless / empty returns identity for every element", () => {
        const r = evaluateStates({ states: [], elementIds: ["m1"], t: 3 })
        expect(r.get("m1")!.visible).toBe(true)
        near(r.get("m1")!.opacity, 1)
    })
})

describe("frame-state schedule: stagger from-modes (#540)", () => {
    const MOVED_ALL = { m1: MOVED, m2: MOVED, m3: MOVED }
    const st = [state("a", 0), state("b", 0, MOVED_ALL)]
    const ids = ["m1", "m2", "m3"]
    // Spatial pivots: m2 sits at the centroid-most position.
    const pivots = new Map([
        ["m1", { x: 0, y: 0 }],
        ["m2", { x: 50, y: 0 }],
        ["m3", { x: 100, y: 0 }],
    ])
    const early = (from: "start" | "end" | "center" | "edges" | "random", seed = 7) =>
        evaluateStates({
            states: st,
            transitions: [trans({ duration: 0.3, bounce: 0, stagger: 0.4, staggerFrom: from, staggerSeed: seed })],
            elementIds: ids,
            pivots,
            t: 0.05,
        })

    const x = (r: ReturnType<typeof early>, id: string) => r.get(id)!.transform.translate.x

    test("end reverses the order: last element moves first", () => {
        const r = early("end")
        expect(x(r, "m3") > 0).toBe(true)
        near(x(r, "m1"), 0)
    })

    test("center starts the centroid-closest element first; edges the farthest", () => {
        const c = early("center")
        expect(x(c, "m2") > x(c, "m1")).toBe(true)
        expect(x(c, "m2") > x(c, "m3")).toBe(true)
        const e = early("edges")
        expect(x(e, "m2") < x(e, "m1") || x(e, "m2") < x(e, "m3")).toBe(true)
        near(x(e, "m2"), 0)
    })

    test("random is deterministic per seed and differs across seeds", () => {
        const a1 = early("random", 7)
        const a2 = early("random", 7)
        expect(x(a1, "m1")).toBe(x(a2, "m1"))
        expect(x(a1, "m2")).toBe(x(a2, "m2"))
        // Some seed in a small set produces a different first-mover.
        const firstMover = (r: ReturnType<typeof early>) => ids.filter(id => x(r, id) > 0).join(",")
        const base = firstMover(a1)
        let differs = false
        for (let seed = 8; seed < 20 && !differs; seed++) {
            if (firstMover(early("random", seed)) !== base) differs = true
        }
        expect(differs).toBe(true)
    })

    test("amount semantics hold in every mode: exactly one element at offset 0", () => {
        for (const mode of ["start", "end", "center", "edges", "random"] as const) {
            const r = evaluateStates({
                states: st,
                transitions: [trans({ duration: 10, bounce: 0, stagger: 0.4, staggerFrom: mode, staggerSeed: 3 })],
                elementIds: ids,
                pivots,
                t: 0.001,
            })
            const moving = ids.filter(id => x(r, id) > 0)
            expect(moving.length).toBe(1)
        }
    })
})


describe("frame-state schedule: pivot rebasing (#550)", () => {
    const T = (pivot: { x: number; y: number }, scale: number, rotation: number, tx = 0, ty = 0) => ({
        pivot, translate: { x: tx, y: ty }, scale: { x: scale, y: scale }, rotation,
    })
    const apply = (t: ReturnType<typeof T>, p: { x: number; y: number }) => {
        const lx = (p.x - t.pivot.x) * t.scale.x
        const ly = (p.y - t.pivot.y) * t.scale.y
        const cos = Math.cos(t.rotation), sin = Math.sin(t.rotation)
        return {
            x: lx * cos - ly * sin + t.pivot.x + t.translate.x,
            y: lx * sin + ly * cos + t.pivot.y + t.translate.y,
        }
    }

    test("rebasing preserves the mapping exactly (scale + rotate + translate)", () => {
        const t = T({ x: 100, y: 40 }, 2, Math.PI / 5, 13, -7)
        const r = rebasePivot(t, { x: -30, y: 90 })
        for (const p of [{ x: 0, y: 0 }, { x: 100, y: 40 }, { x: 250, y: -60 }]) {
            const a = apply(t, p), b = apply(r, p)
            near(a.x, b.x, 1e-9)
            near(a.y, b.y, 1e-9)
        }
        expect(r.pivot.x).toBe(-30)
    })

    test("mismatched pivots no longer wobble mid-transition", () => {
        // State A: untouched (default pivot 0,0). State B: scaled about the
        // element's center. Without rebasing, the element's own center point
        // drifts away and back during the transition.
        const center = { x: 200, y: 100 }
        const st = [
            state("a", 0),
            state("b", 0, { m1: { transform: T(center, 2, 0) } }),
        ]
        const opts = {
            states: st,
            transitions: [trans({ duration: 0.4, bounce: 0, stagger: 0 })],
            elementIds: ["m1"],
            pivots: new Map([["m1", center]]),
        }
        // The pivot point is a FIXED point of both endpoint transforms, so it
        // must stay put across the whole transition.
        for (const t of [0.05, 0.15, 0.3, 0.39]) {
            const r = evaluateStates({ ...opts, t }).get("m1")!
            const moved = apply(r.transform as ReturnType<typeof T>, center)
            near(moved.x, center.x, 1e-6)
            near(moved.y, center.y, 1e-6)
        }
    })

    test("scale interpolates monotonically from 1 to the target", () => {
        const center = { x: 0, y: 0 }
        const st = [state("a", 0), state("b", 0, { m1: { transform: T(center, 3, 0) } })]
        const opts = {
            states: st,
            transitions: [trans({ duration: 0.4, bounce: 0 })],
            elementIds: ["m1"],
            pivots: new Map([["m1", center]]),
        }
        const early = evaluateStates({ ...opts, t: 0.05 }).get("m1")!.transform.scale.x
        const late = evaluateStates({ ...opts, t: 0.35 }).get("m1")!.transform.scale.x
        expect(early > 1 && early < late && late <= 3).toBe(true)
    })
})
