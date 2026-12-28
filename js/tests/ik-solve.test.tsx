// The rig controls' solvers (src/core/mesh/anim/Solve.h, the rig controls
// design section 3): two-bone IK with a pole and the foot roll, headless.
// The pure solve on world places first, then SolveLimbs on a rig's pose as
// EvaluatePose runs it, then the foot roll feeding it.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOp } from "../src/magerie"

type V = [number, number, number]
type Q = [number, number, number, number]

const sub = (a: number[], b: number[]): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: number[], b: number[]): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const dot = (a: number[], b: number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: number[], b: number[]): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a: number[]): number => Math.sqrt(dot(a, a))
const dist = (a: number[], b: number[]): number => len(sub(a, b))
const scale = (a: number[], s: number): V => [a[0] * s, a[1] * s, a[2] * s]
const unit = (a: number[]): V => scale(a, 1 / len(a))

function turn(q: number[], v: number[]): V {
    const u = [q[0], q[1], q[2]]
    const t = scale(cross(u, v), 2)
    return add(add(v, scale(t, q[3])), cross(u, t))
}
function mul(a: number[], b: number[]): Q {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}
const conj = (q: number[]): Q => [-q[0], -q[1], -q[2], q[3]]
const about = (axis: V, degrees: number): Q => {
    const h = (degrees * Math.PI) / 360
    const a = unit(axis)
    return [a[0] * Math.sin(h), a[1] * Math.sin(h), a[2] * Math.sin(h), Math.cos(h)]
}
/** The angle of a turn, degrees, 0 to 180. */
const angleOf = (q: number[]): number => (2 * Math.acos(Math.min(1, Math.abs(q[3]))) * 180) / Math.PI
/** A column-major matrix's place and turn. */
const placeOf = (m: ArrayLike<number>, j = 0): V => [m[j * 16 + 12], m[j * 16 + 13], m[j * 16 + 14]]
function turnOf(m: ArrayLike<number>, j = 0): Q {
    const r = (row: number, col: number) => m[j * 16 + col * 4 + row]
    const tr = r(0, 0) + r(1, 1) + r(2, 2)
    if (tr > 0) {
        const s = Math.sqrt(tr + 1) * 2
        return [(r(2, 1) - r(1, 2)) / s, (r(0, 2) - r(2, 0)) / s, (r(1, 0) - r(0, 1)) / s, s / 4]
    }
    if (r(0, 0) > r(1, 1) && r(0, 0) > r(2, 2)) {
        const s = Math.sqrt(1 + r(0, 0) - r(1, 1) - r(2, 2)) * 2
        return [s / 4, (r(0, 1) + r(1, 0)) / s, (r(0, 2) + r(2, 0)) / s, (r(2, 1) - r(1, 2)) / s]
    }
    if (r(1, 1) > r(2, 2)) {
        const s = Math.sqrt(1 + r(1, 1) - r(0, 0) - r(2, 2)) * 2
        return [(r(0, 1) + r(1, 0)) / s, s / 4, (r(1, 2) + r(2, 1)) / s, (r(0, 2) - r(2, 0)) / s]
    }
    const s = Math.sqrt(1 + r(2, 2) - r(0, 0) - r(1, 1)) * 2
    return [(r(0, 2) + r(2, 0)) / s, (r(1, 2) + r(2, 1)) / s, s / 4, (r(1, 0) - r(0, 1)) / s]
}
/** The same turn, either sign. */
function sameTurn(a: number[], b: number[], within: number): boolean {
    const d = Math.abs(dot(a, b) + a[3] * b[3])
    return 1 - d < within
}

const near = (a: number[], b: number[], within: number): void => {
    if (!(dist(a, b) <= within)) throw new Error(`[${a.map(v => v.toFixed(6))}] is ${dist(a, b)} from [${b.map(v => v.toFixed(6))}], over ${within}`)
}

const solve = (chain: { a: V; b: V; c: V; target: V; pole: V }) => {
    const s = magerie.mesh!.solveTwoBone(chain)
    if (!s) throw new Error(magerie.mesh!.lastError())
    return s
}

// An arm along +x, the elbow a little back (-z).
const ARM = { a: [0, 1.4, 0] as V, b: [0.3, 1.4, -0.02] as V, c: [0.55, 1.4, 0] as V }
const UPPER = dist(ARM.a, ARM.b)
const LOWER = dist(ARM.b, ARM.c)

describe("two-bone IK (pure)", () => {
    test("a target in reach puts the end on it within 1e-4; the bones keep their lengths; the turns carry the chain there", () => {
        for (const target of [[0.3, 1.1, 0.25], [0.2, 1.6, -0.1], [0.05, 1.3, 0.3], [0.5, 1.4, 0.05]] as V[]) {
            const s = solve({ ...ARM, target, pole: [0.3, 1.4, -1] })
            expect(s.reached).toBe(true)
            near(s.end, target, 1e-4)
            expect(Math.abs(dist(ARM.a, s.mid) - UPPER)).toBeLessThan(1e-9)
            expect(Math.abs(dist(s.mid, s.end) - LOWER)).toBeLessThan(1e-9)
            // rootTurn about a, then midTurn about the new middle.
            near(add(ARM.a, turn(s.rootTurn, sub(ARM.b, ARM.a))), s.mid, 1e-9)
            const lower = turn(s.midTurn, turn(s.rootTurn, sub(ARM.c, ARM.b)))
            near(add(s.mid, lower), s.end, 1e-9)
        }
    })

    test("out of reach the chain points straight at the target, at full length", () => {
        for (const target of [[2, 1.4, 0], [0.5, 2.5, 0.5], [-1, 0.2, 0.3]] as V[]) {
            const s = solve({ ...ARM, target, pole: [0.3, 1.4, -1] })
            expect(s.reached).toBe(false)
            const aim = unit(sub(target, ARM.a))
            near(s.end, add(ARM.a, scale(aim, UPPER + LOWER)), 1e-9)
            near(s.mid, add(ARM.a, scale(aim, UPPER)), 1e-9)
        }
    })

    test("the elbow plane follows the pole: the middle lies in the plane of root, target and pole, on the pole's side", () => {
        const target: V = [0.35, 1.2, 0.1]
        const aim = unit(sub(target, ARM.a))
        // The pole all the way round the aim, a step at a time.
        const across = unit(cross(aim, [0, 1, 0]))
        const up = cross(across, aim)
        let lastSide: V | null = null
        for (let deg = 0; deg < 360; deg += 30) {
            const r = (deg * Math.PI) / 180
            const dir = add(scale(across, Math.cos(r)), scale(up, Math.sin(r)))
            const pole = add(add(ARM.a, scale(aim, 0.3)), scale(dir, 0.8))
            const s = solve({ ...ARM, target, pole })
            near(s.end, target, 1e-4)
            const normal = unit(cross(sub(target, ARM.a), sub(pole, ARM.a)))
            expect(Math.abs(dot(sub(s.mid, ARM.a), normal))).toBeLessThan(1e-9)
            // The middle's way off the aim line points at the pole's.
            const off = sub(sub(s.mid, ARM.a), scale(aim, dot(sub(s.mid, ARM.a), aim)))
            expect(dot(unit(off), dir)).toBeGreaterThan(1 - 1e-9)
            if (lastSide) expect(dot(unit(off), lastSide)).toBeLessThan(0.9)  // it moved with the pole
            lastSide = unit(off)
        }
    })

    test("a straight chain bends toward the pole; a pole on the aim line keeps the chain's own bend", () => {
        const straight = { a: [0, 0, 0] as V, b: [0, 0.5, 0] as V, c: [0, 1, 0] as V }
        const s = solve({ ...straight, target: [0, 0.8, 0], pole: [0, 0.4, 1] })
        near(s.end, [0, 0.8, 0], 1e-4)
        expect(s.mid[2]).toBeGreaterThan(0.2)
        expect(Math.abs(s.mid[0])).toBeLessThan(1e-9)
        // ARM bends back (-z); a pole right on the aim line keeps that.
        const t: V = [0.4, 1.4, 0]
        const kept = solve({ ...ARM, target: t, pole: [0.2, 1.4, 0] })
        near(kept.end, t, 1e-4)
        expect(kept.mid[2]).toBeLessThan(0)
    })

    test("deterministic: the same chain gives the same numbers, bit for bit", () => {
        const chain = { ...ARM, target: [0.21, 1.17, 0.33] as V, pole: [0.4, 1.9, -0.7] as V }
        const one = solve(chain), two = solve(chain)
        expect(JSON.stringify(two)).toBe(JSON.stringify(one))
    })
})

const made: string[] = []
function rig(ops: MeshOp[]): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    for (const op of ops) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
    return id
}

// A leg facing +z: hip, knee forward, ankle, ball, toe tip, 15 mm short of
// straight so a rolled or rocked ankle stays in reach. The
// skeleton op keeps the list order, so a joint's matrix is at its index.
const LEG = [
    { name: "hip", at: [0.1, 0.95, 0] as V },
    { name: "knee", parent: "hip", at: [0.1, 0.55, 0.08] as V },
    { name: "ankle", parent: "knee", at: [0.1, 0.1, 0] as V },
    { name: "ball", parent: "ankle", at: [0.1, 0, 0.12] as V },
    { name: "toe", parent: "ball", at: [0.1, 0, 0.2] as V },
]
const HIP = 0, KNEE = 1, ANKLE = 2, BALL = 3, TOE = 4
const POLE: V = [0.1, 0.55, 1]

function limbs(id: string, list: Parameters<NonNullable<typeof magerie.mesh>["solveLimbs"]>[3], clip: string | null = null, time = 0) {
    const out = magerie.mesh!.solveLimbs(id, clip, time, list)
    if (!out) throw new Error(magerie.mesh!.lastError())
    return out
}

describe("SolveLimbs (a rig's pose, as EvaluatePose runs it)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("the ankle lands on the target, the knee in the pole's plane, the bones keep their lengths; a clip under it is overridden", () => {
        const id = rig([
            { op: "skeleton", joints: LEG },
            { op: "clip", name: "kick", fps: 2, rotations: { hip: [[0, 0, 0, 1], about([1, 0, 0], -60)], knee: [[0, 0, 0, 1], about([1, 0, 0], 70)] } },
        ])
        for (const clip of [null, "kick"]) {
            for (const target of [[0.1, 0.35, 0.2], [0.25, 0.3, -0.1], [0.1, 0.7, 0.35]] as V[]) {
                const out = limbs(id, [{ root: "hip", mid: "knee", end: "ankle", target, pole: POLE }], clip, 1)
                expect(out.solved).toBe(1)
                const hip = placeOf(out.joints, HIP), knee = placeOf(out.joints, KNEE), ankle = placeOf(out.joints, ANKLE)
                near(ankle, target, 1e-4)
                expect(Math.abs(dist(hip, knee) - dist(LEG[0].at, LEG[1].at))).toBeLessThan(1e-6)
                expect(Math.abs(dist(knee, ankle) - dist(LEG[1].at, LEG[2].at))).toBeLessThan(1e-6)
                const normal = unit(cross(sub(target, hip), sub(POLE, hip)))
                expect(Math.abs(dot(sub(knee, hip), normal))).toBeLessThan(1e-6)
                // The knee goes toward the pole (forward), not back.
                const aim = unit(sub(target, hip))
                const off = sub(sub(knee, hip), scale(aim, dot(sub(knee, hip), aim)))
                expect(dot(off, sub(POLE, hip))).toBeGreaterThan(0)
            }
        }
    })

    test("out of reach the leg points straight at the target", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        const target: V = [0.6, -0.5, 0.5]
        const out = limbs(id, [{ root: "hip", mid: "knee", end: "ankle", target, pole: POLE }])
        const hip = placeOf(out.joints, HIP)
        const aim = unit(sub(target, hip))
        const upper = dist(LEG[0].at, LEG[1].at), lower = dist(LEG[1].at, LEG[2].at)
        near(placeOf(out.joints, KNEE), add(hip, scale(aim, upper)), 1e-6)
        near(placeOf(out.joints, ANKLE), add(hip, scale(aim, upper + lower)), 1e-6)
    })

    test("with an end turn the ankle keeps the control's world turn; without one it rides the shin", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        const endTurn = about([0, 1, 0], 25)
        const target: V = [0.1, 0.35, 0.2]
        const held = limbs(id, [{ root: "hip", mid: "knee", end: "ankle", target, pole: POLE, endTurn }])
        expect(sameTurn(turnOf(held.joints, ANKLE), endTurn, 1e-9)).toBe(true)
        const free = limbs(id, [{ root: "hip", mid: "knee", end: "ankle", target, pole: POLE }])
        expect(sameTurn(turnOf(free.joints, ANKLE), turnOf(free.joints, KNEE), 1e-9)).toBe(true)
    })

    test("limits hold the knee in its orient frame and rotate order: a Z limit stops a knee whose orient turns its bend onto Z", () => {
        // The orient a quarter turn about y: the knee's bend about world x
        // reads on the orient frame's z channel.
        const orient = about([0, 1, 0], 90)
        const joints = LEG.map(j => ({ name: j.name, parent: j.parent, at: j.at, orient, rotateOrder: "ZXY" }))
        const id = rig([{ op: "skeletonTemplate", joints, height: 1 } as MeshOp])
        expect(magerie.mesh!.info(id)!.skeleton![KNEE].rotateOrder).toBe("ZXY")
        near(placeOf(limbs(id, []).joints, ANKLE), LEG[2].at, 1e-6)  // template places as given
        const target: V = [0.1, 0.4, 0.2]
        const free = limbs(id, [{ root: "hip", mid: "knee", end: "ankle", target, pole: POLE }])
        near(placeOf(free.joints, ANKLE), target, 1e-4)
        const bendOf = (j: Float64Array) => angleOf(mul(conj(turnOf(j, HIP)), turnOf(j, KNEE)))
        expect(bendOf(free.joints)).toBeGreaterThan(45)

        const onZ = limbs(id, [{ root: "hip", mid: "knee", end: "ankle", target, pole: POLE, midLimits: { min: [-180, -180, -30], max: [180, 180, 30] } }])
        expect(Math.abs(bendOf(onZ.joints) - 30)).toBeLessThan(1e-6)
        expect(dist(placeOf(onZ.joints, ANKLE), target)).toBeGreaterThan(0.05)  // a limit costs reach
        // The same limit on X misses the bend: the solve stands.
        const onX = limbs(id, [{ root: "hip", mid: "knee", end: "ankle", target, pole: POLE, midLimits: { min: [-30, -180, -180], max: [30, 180, 180] } }])
        near(placeOf(onX.joints, ANKLE), target, 1e-4)
    })

    test("limbs run in order: a second limb sees the first one's solve", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        // The first limb (hip-knee-ankle) moves the ankle; the second
        // (knee-ankle-ball) then aims the ball from where the ankle went.
        const out = limbs(id, [
            { root: "hip", mid: "knee", end: "ankle", target: [0.1, 0.35, 0.2], pole: POLE },
            { root: "knee", mid: "ankle", end: "ball", target: [0.1, 0.2, 0.4], pole: [0.1, 1, 0.3] },
        ])
        expect(out.solved).toBe(2)
        near(placeOf(out.joints, BALL), [0.1, 0.2, 0.4], 1e-4)
    })

    test("a limb that is not a chain is skipped, and nothing moves", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        const out = limbs(id, [{ root: "ankle", mid: "knee", end: "hip", target: [0, 0, 0], pole: POLE }])
        expect(out.solved).toBe(0)
        for (let j = 0; j < LEG.length; ++j) near(placeOf(out.joints, j), LEG[j].at, 1e-6)  // rest places are floats
    })
})

// The foot's pivots in the control's frame: the control sits on the ankle
// with the world's axes (its rest), the ground 0.1 below.
const AT = LEG[2].at
const HEEL: V = [0, -0.1, -0.06]
const BALL_PIVOT: V = sub(LEG[3].at, AT)
const TIP: V = sub(LEG[4].at, AT)
const CONTROL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, AT[0], AT[1], AT[2], 1]

describe("foot roll", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    /** The leg posed by the roll: the ankle target into SolveLimbs with its
     *  turn, then the ball joint's local turn on top. The toe tip's world
     *  place and the ankle target. */
    function rolled(id: string, values: { roll?: number; rock?: number; toeTap?: number }, control = CONTROL) {
        const foot = magerie.mesh!.footRoll(id, { ankle: "ankle", ball: "ball", control, heel: HEEL, ballPivot: BALL_PIVOT, tip: TIP, ...values })
        if (!foot) throw new Error(magerie.mesh!.lastError())
        const target = placeOf(foot.ankle)
        const out = limbs(id, [{ root: "hip", mid: "knee", end: "ankle", target, pole: POLE, endTurn: turnOf(foot.ankle) }])
        near(placeOf(out.joints, ANKLE), target, 1e-4)
        const ballWorld = mul(turnOf(out.joints, ANKLE), foot.ballTurn)
        const ball = placeOf(out.joints, BALL)
        const toe = add(ball, turn(ballWorld, sub(LEG[4].at, LEG[3].at)))
        return { foot, ankle: target, ball, toe, heel: add(target, turn(turnOf(foot.ankle), HEEL)) }
    }

    test("zero is rest: the ankle target is the control's frame, the ball turn none", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        const r = rolled(id, {})
        near(r.ankle, AT, 1e-9)
        expect(sameTurn(r.foot.ballTurn, [0, 0, 0, 1], 1e-12)).toBe(true)
        near(r.toe, LEG[4].at, 1e-4)
    })

    test("rolling over the ball lifts the heel and keeps the toes planted", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        for (const roll of [10, 20, 30]) {
            const r = rolled(id, { roll })
            near(r.ball, LEG[3].at, 1e-4)
            near(r.toe, LEG[4].at, 1e-4)
            expect(r.ankle[1]).toBeGreaterThan(AT[1])
            expect(r.heel[1]).toBeGreaterThan(0.01)
        }
    })

    test("past the ball angle the foot turns on the tip: the tip stays down, the ball comes up", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        const r = rolled(id, { roll: 50 })
        near(r.toe, LEG[4].at, 1e-4)
        expect(r.ball[1]).toBeGreaterThan(0.01)
    })

    test("a negative roll turns back on the heel: the heel stays, the toes come up", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        const r = rolled(id, { roll: -20 })
        near(r.heel, add(AT, HEEL), 1e-9)
        expect(r.toe[1]).toBeGreaterThan(0.02)
    })

    test("toe tap lifts the toes alone; a positive rock lowers the up x forward edge", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        const tap = rolled(id, { toeTap: 30 })
        near(tap.ankle, AT, 1e-9)
        near(tap.ball, LEG[3].at, 1e-4)
        expect(tap.toe[1]).toBeGreaterThan(0.03)
        const rock = rolled(id, { rock: 15 })
        // up x forward is +x for a foot facing +z: that edge goes down,
        // the other comes up.
        const ankleTurn = turnOf(rock.foot.ankle)
        expect(turn(ankleTurn, [1, 0, 0])[1]).toBeLessThan(-0.2)
        expect(turn(ankleTurn, [-1, 0, 0])[1]).toBeGreaterThan(0.2)
    })

    test("the roll rides the control: moved and turned, the toes stay planted where the control put them", () => {
        const id = rig([{ op: "skeleton", joints: LEG }])
        const q = about([0, 1, 0], 20)
        const shift: V = [0.05, 0, 0.1]
        const m = (() => {
            const x = turn(q, [1, 0, 0]), y = turn(q, [0, 1, 0]), z = turn(q, [0, 0, 1])
            const at = add(AT, shift)
            return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, at[0], at[1], at[2], 1]
        })()
        const r = rolled(id, { roll: 25 }, m)
        near(r.toe, add(add(AT, shift), turn(q, TIP)), 1e-4)
    })
})
