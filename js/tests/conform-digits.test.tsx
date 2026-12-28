// Conform fits the fingers to the hand's own skin (the skeleton was not right
// for the hands). The starter body's source rig keeps its two finger joints a
// side 14 to 29 mm off its fingers, and the template's third joint was placed
// by proportion, short of the tips. A made body with that fault pins the fit:
// each finger joint on its finger's middle, a knuckle at the knuckle, the
// last joint (no weight of its own) at the tip; the weights and the clips'
// skin as they were.

import { describe, test, expect, afterEach, beforeEach } from "./framework"
import { checkEveryOpRoundTrips } from "./mesh-round-trip"
import type { MeshOp, MeshWeights } from "../src/magerie"
import { SKIN_DRIFT, conformToTemplate, releaseAllMeshes } from "../src/mesh"
import type { SkeletonMap } from "../src/mesh"

type V = [number, number, number]

const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** The left hand's fingers, hanging down at x 0.31: each a box that bends
 *  toward the palm (-x) at the tip. Knuckle ring at y 0.84, the middle
 *  ring at 0.80, the tip ring at 0.77 and a tip point at 0.758. */
const FINGERS = { index: 0.024, middle: 0.008, ring: -0.008, pinky: -0.024 } as const
const X = 0.31, KNUCKLE = 0.84, MID = 0.8, TIP_RING = 0.77, TIP = 0.758, CURL = 0.006, R = 0.007
const tipOf = (z: number): V => [X - CURL - 0.003, TIP, z]

/** The thumb: forward and down from the side of the hand. */
const THUMB_DIR: V = [0, -0.6, 0.8]
const T0: V = [X, 0.895, 0.035]
const T1: V = [T0[0], T0[1] + 0.03 * THUMB_DIR[1], T0[2] + 0.03 * THUMB_DIR[2]]
const T2: V = [T1[0], T1[1] + 0.022 * THUMB_DIR[1], T1[2] + 0.022 * THUMB_DIR[2]]
const THUMB_TIP: V = [T2[0], T2[1] + 0.008 * THUMB_DIR[1], T2[2] + 0.008 * THUMB_DIR[2]]

/** The source rig's fault: each finger joint 6 mm toward the back of the
 *  hand and 14 mm toward the pinky, the first at the knuckle's height, the
 *  second at the middle ring's. */
const OFF: V = [0.006, 0, -0.014]

function body(): MeshOp[] {
    const joints: Array<[string, string | null, V]> = [
        ["Root", null, [0, 0, 0]], ["Pelvis", "Root", [0, 0.95, 0]], ["Spine", "Pelvis", [0, 1.1, 0]], ["Chest", "Spine", [0, 1.3, 0]],
        ["Neck", "Chest", [0, 1.45, 0]], ["Head", "Neck", [0, 1.55, 0]],
    ]
    for (const [s, x] of [["L", 1], ["R", -1]] as const) {
        const m = (p: V): V => [p[0] * x, p[1], p[2]]
        joints.push([`Shoulder${s}`, "Chest", m([0.05, 1.4, 0])], [`Arm${s}`, `Shoulder${s}`, m([0.17, 1.4, 0])],
            [`Forearm${s}`, `Arm${s}`, m([0.25, 1.15, 0])], [`Hand${s}`, `Forearm${s}`, m([X, 0.92, 0])],
            [`Thigh${s}`, "Pelvis", m([0.1, 0.9, 0])], [`Shin${s}`, `Thigh${s}`, m([0.1, 0.5, 0])],
            [`Foot${s}`, `Shin${s}`, m([0.1, 0.08, 0])], [`Toes${s}`, `Foot${s}`, m([0.1, 0.02, 0.12])])
        joints.push([`Thumb${s}`, `Hand${s}`, m([T0[0] + OFF[0], T0[1], T0[2] - 0.01])], [`ThumbTip${s}`, `Thumb${s}`, m([T1[0] + OFF[0], T1[1], T1[2] - 0.01])])
        for (const [f, z] of Object.entries(FINGERS)) {
            const F = f[0].toUpperCase() + f.slice(1)
            joints.push([`${F}Finger${s}`, `Hand${s}`, m([X + OFF[0], KNUCKLE + 0.005, z + OFF[2]])],
                [`${F}FingerTip${s}`, `${F}Finger${s}`, m([X + OFF[0], MID, z + OFF[2]])])
        }
    }
    const verts: V[] = [], faces: number[][] = [], weights: MeshWeights[] = []
    // A square ring of four about a centre, across two unit directions.
    const ring = (c: V, e1: V, e2: V, r: number, w: MeshWeights) => {
        const first = verts.length
        for (const [a, b] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
            verts.push([0, 1, 2].map(k => c[k] + r * (a * e1[k] + b * e2[k])) as V)
            weights.push(w)
        }
        return first
    }
    const join = (a: number, b: number) => {
        for (let k = 0; k < 4; k++) faces.push([a + k, a + ((k + 1) % 4), b + ((k + 1) % 4), b + k])
    }
    const cap = (a: number, p: V, w: MeshWeights) => {
        const t = verts.length
        verts.push(p)
        weights.push(w)
        for (let k = 0; k < 4; k++) faces.push([a + k, a + ((k + 1) % 4), t])
    }
    const tube = (a: V, b: V, r: number, wa: MeshWeights, wb: MeshWeights) => {
        const d: V = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
        const l = Math.hypot(...d)
        const e1: V = Math.abs(d[1]) / l > 0.7 ? [1, 0, 0] : [0, 1, 0]
        const e2: V = [(d[1] * e1[2] - d[2] * e1[1]) / l, (d[2] * e1[0] - d[0] * e1[2]) / l, (d[0] * e1[1] - d[1] * e1[0]) / l]
        join(ring(a, e1, e2, r, wa), ring(b, e1, e2, r, wb))
    }
    const at = new Map(joints.map(([n, , a]) => [n, a]))
    tube(at.get("Pelvis")!, at.get("Spine")!, 0.1, [["Pelvis", 1]], [["Spine", 1]])
    tube(at.get("Spine")!, at.get("Chest")!, 0.1, [["Spine", 1]], [["Chest", 1]])
    tube(at.get("Chest")!, at.get("Neck")!, 0.08, [["Chest", 1]], [["Neck", 1]])
    tube(at.get("Neck")!, at.get("Head")!, 0.04, [["Neck", 1]], [["Head", 1]])
    tube(at.get("Head")!, [0, 1.7, 0], 0.08, [["Head", 1]], [["Head", 1]])
    for (const [s, x] of [["L", 1], ["R", -1]] as const) {
        const m = (p: V): V => [p[0] * x, p[1], p[2]]
        const mx = (e: V): V => [e[0] * x, e[1], e[2]]
        for (const [a, b] of [["Shoulder", "Arm"], ["Arm", "Forearm"], ["Forearm", "Hand"], ["Thigh", "Shin"], ["Shin", "Foot"], ["Foot", "Toes"]]) {
            tube(at.get(a + s)!, at.get(b + s)!, 0.03, [[a + s, 1]], [[b + s, 1]])
        }
        // The palm: a box from the wrist to just above the knuckles.
        const hand = `Hand${s}`
        join(ring(m([X, 0.92, 0]), [1, 0, 0], [0, 0, 1], 0.012, [[hand, 0.5], [`Forearm${s}`, 0.5]]), ring(m([X, 0.85, 0]), [1, 0, 0], [0, 0, 1], 0.012, [[hand, 1]]))
        // The palm is wider than it is thick: stretch its rings along z.
        for (let v = verts.length - 8; v < verts.length; v++) verts[v][2] *= 3
        for (const [f, z] of Object.entries(FINGERS)) {
            const F = `${f[0].toUpperCase() + f.slice(1)}Finger${s}`, T = `${f[0].toUpperCase() + f.slice(1)}FingerTip${s}`
            const k = ring(m([X, KNUCKLE, z]), [1, 0, 0], [0, 0, 1], R, [[hand, 0.6], [F, 0.4]])
            const mid = ring(m([X, MID, z]), [1, 0, 0], [0, 0, 1], R, [[F, 0.5], [T, 0.5]])
            const tip = ring(m([X - CURL, TIP_RING, z]), [1, 0, 0], [0, 0, 1], R * 0.9, [[T, 1]])
            join(k, mid)
            join(mid, tip)
            cap(tip, m(tipOf(z)), [[T, 1]])
        }
        // The thumb, across its own direction.
        const e1 = mx([1, 0, 0]), e2: V = [0, 0.8, 0.6]
        const k = ring(m(T0), e1, e2, R, [[hand, 0.6], [`Thumb${s}`, 0.4]])
        const mid = ring(m(T1), e1, e2, R, [[`Thumb${s}`, 0.5], [`ThumbTip${s}`, 0.5]])
        const tip = ring(m(T2), e1, e2, R * 0.9, [[`ThumbTip${s}`, 1]])
        join(k, mid)
        join(mid, tip)
        cap(tip, m(THUMB_TIP), [[`ThumbTip${s}`, 1]])
    }
    return [
        { op: "skeleton", joints: joints.map(([n, p, a]) => ({ name: n, parent: p ?? undefined, at: a })) },
        { op: "build", verts, faces, weights },
    ]
}

/** Two source joints a finger, as the starter's map: the third placed by proportion, no weight. */
const MAP: SkeletonMap = {
    id: "two-joint-fingers", name: "Two-joint fingers", description: "test", template: "humanoid",
    joints: {
        root: "Root", pelvis: "Pelvis", spine: "Spine", chest: "Chest", neck: "Neck", head: "Head",
        "shoulder.L": "ShoulderL", "arm.L": "ArmL", "forearm.L": "ForearmL", "hand.L": "HandL",
        "thigh.L": "ThighL", "shin.L": "ShinL", "foot.L": "FootL", "toe.L": "ToesL",
        "thumb1.L": "ThumbL", "thumb2.L": "ThumbTipL", "thumb3.L": null,
        "index1.L": "IndexFingerL", "index2.L": "IndexFingerTipL", "index3.L": null,
        "middle1.L": "MiddleFingerL", "middle2.L": "MiddleFingerTipL", "middle3.L": null,
        "ring1.L": "RingFingerL", "ring2.L": "RingFingerTipL", "ring3.L": null,
        "pinky1.L": "PinkyFingerL", "pinky2.L": "PinkyFingerTipL", "pinky3.L": null,
    },
}

function makeBody(): string {
    const engine = magerie.mesh!
    const id = engine.create()!
    for (const op of body()) if (!engine.apply(id, op)) throw new Error(engine.lastError())
    return id
}

/** Each drawn row's weights by joint name, heaviest first. */
function rowWeights(id: string): string[] {
    const engine = magerie.mesh!
    const names = engine.info(id)!.skeleton!.map(j => j.name)
    const a = engine.arrays(id)!
    const rows: string[] = []
    for (let r = 0; r * 4 < a.joints!.length; r++) {
        const w: string[] = []
        for (let k = 0; k < 4; k++) if (a.weights![r * 4 + k] > 1e-4) w.push(`${names[a.joints![r * 4 + k]]}:${a.weights![r * 4 + k].toFixed(3)}`)
        rows.push(w.join(" "))
    }
    return rows
}

describe("Conform fits the fingers to the hand's own skin", () => {
    let restore = () => {}
    beforeEach(() => { restore = checkEveryOpRoundTrips() })
    afterEach(() => {
        restore()
        releaseAllMeshes()
    })

    test("each finger joint on its finger's middle, knuckles at the knuckles, the last at the tip, both hands", () => {
        const id = makeBody()
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const at = new Map(magerie.mesh!.info(id)!.skeleton!.map(j => [j.name, j.at]))
        const misses: string[] = []
        const near = (joint: string, want: V, mm: number) => {
            const d = dist(at.get(joint)!, want)
            if (d > mm / 1000) misses.push(`${joint} at ${at.get(joint)!.map(v => v.toFixed(4)).join(", ")}, ${(d * 1000).toFixed(1)} mm from ${want.map(v => v.toFixed(4)).join(", ")} (allowed ${mm})`)
        }
        for (const [s, x] of [["L", 1], ["R", -1]] as const) {
            const m = (p: V): V => [p[0] * x, p[1], p[2]]
            for (const [f, z] of Object.entries(FINGERS)) {
                near(`${f}1.${s}`, m([X, KNUCKLE, z]), 2)
                near(`${f}2.${s}`, m([X, MID, z]), 2)
                // At the tip, in the finger's middle: within the tip's own half-width.
                near(`${f}3.${s}`, m(tipOf(z)), 4)
            }
            near(`thumb1.${s}`, m(T0), 2)
            near(`thumb2.${s}`, m(T1), 2)
            near(`thumb3.${s}`, m(THUMB_TIP), 4)
            // Ring and pinky apart: as far as their fingers are.
            const apart = dist(at.get(`ring2.${s}`)!, at.get(`pinky2.${s}`)!)
            if (apart < 0.014) misses.push(`ring2.${s} and pinky2.${s} only ${(apart * 1000).toFixed(1)} mm apart`)
        }
        expect(misses).toEqual([])
        // The report says what it did.
        const d = result.report.fit.digits
        expect(d.chains).toBe(10)
        expect(d.fitted).toBe(10)
        expect(d.tips).toBe(10)
        expect(d.moved).toBe(30)
        expect(d.worst > 0.02 && d.worst < 0.04).toBe(true)
    })

    test("the weights stay as the body had them, and a finger clip plays as it did", () => {
        const id = makeBody()
        const engine = magerie.mesh!
        // A curl of the index and middle, toward the palm.
        const q = (deg: number): [number, number, number, number] => [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)]
        engine.apply(id, { op: "clip", name: "curl", fps: 30, rotations: { IndexFingerL: [q(0), q(40)], IndexFingerTipL: [q(0), q(50)], MiddleFingerL: [q(0), q(30)] } })
        // Each body joint's name as the template joint the map feeds from it.
        const rename = new Map<string, string>()
        for (const [joint, bone] of Object.entries(MAP.joints)) {
            if (typeof bone !== "string") continue
            rename.set(bone, joint)
            if (joint.endsWith(".L")) rename.set(bone.replace(/L$/, "R"), joint.replace(/\.L$/, ".R"))
        }
        const before = rowWeights(id).map(r => r.split(" ").map(w => { const [n, v] = w.split(":"); return `${rename.get(n) ?? n}:${v}` }).join(" "))
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        expect(result.report.fit.digits.moved).toBe(30)
        // The index rows read by their new names; every row keeps its shares.
        const after = rowWeights(id)
        const indexRows = after.filter((r, i) => before[i].includes("index"))
        expect(indexRows.length > 0).toBe(true)
        for (let i = 0; i < after.length; i++) if (before[i].includes("index")) expect(after[i]).toBe(before[i])
        expect(result.report.weights.lost).toBe(0)
        expect(result.report.clips.carried).toBe(1)
        expect(result.report.clips.skinDrift.worst < SKIN_DRIFT).toBe(true)
        expect(result.report.clips.drift.worst < 1e-4).toBe(true)
    })

    test("fitDigits: false leaves the fingers where the map put them", () => {
        const id = makeBody()
        const engine = magerie.mesh!
        const result = conformToTemplate(id, MAP, { fitDigits: false })
        if (!result.ok) throw new Error(result.error)
        expect(result.report.fit.digits.moved).toBe(0)
        const at = new Map(engine.info(id)!.skeleton!.map(j => [j.name, j.at]))
        expect(dist(at.get("index1.L")!, [X + OFF[0], KNUCKLE + 0.005, FINGERS.index + OFF[2]]) < 1e-5).toBe(true)
    })
})
