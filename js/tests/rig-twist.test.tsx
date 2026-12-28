// Twist joints (src/core/mesh/MeshRig.h): a joint that adds a share of
// another joint's turn about its own bone, so a clip keyed on the limb turns
// it too, or (a bend joint) a share of its whole turn. The pose function,
// the .mmesh, the info read and the .glb export all carry it; the export
// bakes it into keys, since a game reads keys.

import { describe, test, expect, afterEach, beforeEach } from "./framework"
import { checkEveryOpRoundTrips } from "./mesh-round-trip"
import type { MeshOp } from "../src/magerie"

const made: string[] = []

function mesh(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function run(id: string, op: MeshOp): void {
    if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
}

/** A limb down -Y: upper, lower, hand, each with a twist joint. A tube of
 *  vertices on the lower bone, weighted half to it and half to its twist. */
function limb(): string {
    const id = mesh()
    run(id, {
        op: "skeleton", joints: [
            { name: "upper", at: [0, 2, 0] },
            { name: "lower", parent: "upper", at: [0, 1, 0] },
            { name: "hand", parent: "lower", at: [0, 0, 0] },
            { name: "upper.twist", parent: "upper", at: [0, 1.75, 0], twist: { from: "upper", share: -0.5 } },
            { name: "lower.twist", parent: "lower", at: [0, 0.25, 0], twist: { from: "hand", share: 0.5 } },
        ],
    })
    const verts: [number, number, number][] = [], faces: number[][] = [], weights: Array<Array<[string, number]>> = []
    for (let i = 0; i <= 4; i++) {
        for (const [x, z] of [[0.1, 0], [0, 0.1], [-0.1, 0], [0, -0.1]]) {
            verts.push([x, 1 - i * 0.25, z])
            weights.push(i < 2 ? [["lower", 1]] : [["lower.twist", 1]])
        }
    }
    for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) {
        const a = i * 4 + k, b = i * 4 + ((k + 1) % 4)
        faces.push([a, b, b + 4, a + 4])
    }
    run(id, { op: "build", verts, faces, weights })
    return id
}

const about = (axis: [number, number, number], degrees: number): [number, number, number, number] => {
    const h = (degrees * Math.PI) / 360
    return [axis[0] * Math.sin(h), axis[1] * Math.sin(h), axis[2] * Math.sin(h), Math.cos(h)]
}

/** A joint's world turn about Y in degrees, from its posed matrix. */
function turnAboutY(id: string, joint: string, clip: string): number {
    const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name)
    const m = magerie.mesh!.posed(id, clip, 1 / 30)!.joints
    const at = names.indexOf(joint) * 16
    return (Math.atan2(-m[at + 2], m[at]) * 180) / Math.PI
}

describe("Twist joints: a share of the limb's turn about the bone", () => {
    let restore = () => {}
    beforeEach(() => { restore = checkEveryOpRoundTrips() })
    afterEach(() => {
        restore()
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a clip keyed on the hand turns the forearm twist half as far; a swing turns it none", () => {
        const id = limb()
        run(id, { op: "clip", name: "wrist", rotations: { hand: [[0, 0, 0, 1], about([0, 1, 0], 90)] } })
        expect(Math.abs(turnAboutY(id, "lower.twist", "wrist") - 45) < 0.01).toBe(true)
        expect(Math.abs(turnAboutY(id, "lower", "wrist")) < 0.01).toBe(true)
        // A bend of the wrist is no turn about the forearm's bone.
        run(id, { op: "clip", name: "bend", rotations: { hand: [[0, 0, 0, 1], about([1, 0, 0], 90)] } })
        const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name)
        const m = magerie.mesh!.posed(id, "bend", 1 / 30)!.joints
        const at = names.indexOf("lower.twist") * 16
        expect(Math.abs(m[at] - 1) < 1e-5 && Math.abs(m[at + 5] - 1) < 1e-5 && Math.abs(m[at + 10] - 1) < 1e-5).toBe(true)
        // The twist's vertices turn with it: the tube's wrist end by 45 degrees.
        run(id, { op: "clip", name: "wrist90", rotations: { hand: [[0, 0, 0, 1], about([0, 1, 0], 90)] } })
        const p = magerie.mesh!.posed(id, "wrist90", 1 / 30)!.positions
        const wrist = 16 * 3  // the first vertex of the ring at y 0
        expect(Math.abs((Math.atan2(-p[wrist + 2], p[wrist]) * 180) / Math.PI - 45) < 0.01).toBe(true)
    })

    test("a twist driven by its own parent takes back its share: the upper arm's top half turns half", () => {
        const id = limb()
        run(id, { op: "clip", name: "roll", rotations: { upper: [[0, 0, 0, 1], about([0, 1, 0], 60)] } })
        expect(Math.abs(turnAboutY(id, "upper", "roll") - 60) < 0.01).toBe(true)
        expect(Math.abs(turnAboutY(id, "upper.twist", "roll") - 30) < 0.01).toBe(true)
        // Past 180 degrees the turn is read the short way, never flipped.
        run(id, { op: "clip", name: "far", rotations: { upper: [[0, 0, 0, 1], about([0, 1, 0], 170)] } })
        expect(Math.abs(turnAboutY(id, "upper.twist", "far") - 85) < 0.01).toBe(true)
    })

    test("info reads the twist; the .mmesh keeps it (version 6), byte-equal and with the same hash", () => {
        const id = limb()
        const twist = magerie.mesh!.info(id)!.skeleton!.find(j => j.name === "lower.twist")!.twist
        expect(twist).toEqual({ from: "hand", share: 0.5 })
        const bytes = magerie.mesh!.toBytes(id)!
        expect(new Uint8Array(bytes)[6]).toBe(6)
        const back = mesh()
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        expect(JSON.stringify(magerie.mesh!.info(back)!.skeleton)).toBe(JSON.stringify(magerie.mesh!.info(id)!.skeleton))
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        expect(new Uint8Array(magerie.mesh!.toBytes(back)!).join(",")).toBe(new Uint8Array(bytes).join(","))
    })

    test("a bad twist is refused with the rule in words", () => {
        const id = mesh()
        const out = magerie.mesh!.apply(id, { op: "skeleton", joints: [{ name: "a", at: [0, 0, 0] }, { name: "b", parent: "a", at: [0, 1, 0], twist: { from: "nobody", share: 0.5 } }] })
        expect(out).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("twist is { from: another joint")
    })

    test("the .glb bakes the twist into keys: the file poses the same with no twist rule", () => {
        const id = limb()
        run(id, { op: "clip", name: "wrist", rotations: { hand: [[0, 0, 0, 1], about([0, 1, 0], 90)], upper: [[0, 0, 0, 1], about([0, 1, 0], 40)] } })
        const glb = magerie.mesh!.toGlb(id, "Limb")!
        const back = mesh()
        run(back, { op: "import", data: magerie.crypto.base64Encode(glb.bytes) })
        const info = magerie.mesh!.info(back)!
        expect(info.skeleton!.some(j => j.twist)).toBe(false)
        expect(info.clips![0].rotations.includes("lower.twist") && info.clips![0].rotations.includes("upper.twist")).toBe(true)
        // Every joint, by name, where the twist rule put it.
        const a = magerie.mesh!.posed(id, "wrist", 1 / 30)!.joints
        const b = magerie.mesh!.posed(back, "wrist", 1 / 30)!.joints
        const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name)
        const backNames = info.skeleton!.map(j => j.name)
        let worst = 0
        for (const [i, name] of names.entries()) {
            const k = backNames.indexOf(name)
            for (let c = 0; c < 16; c++) worst = Math.max(worst, Math.abs(a[i * 16 + c] - b[k * 16 + c]))
        }
        expect(worst < 1e-4).toBe(true)
    })
})

// Bend joints (Joint::bend): the share is of the driver's whole turn, so a
// joint under the elbow's parent holds the crease's ring at half the bend.
/** A hinge down -Y: upper, lower, and lower.bend (under upper, at the
 *  elbow, half of lower's turn). Three rings round the elbow, radius 0.1:
 *  above on upper, at it on `crease`, below on lower. */
function hinge(crease: Array<[string, number]>, bend = true): string {
    const id = mesh()
    run(id, {
        op: "skeleton", joints: [
            { name: "upper", at: [0, 2, 0] },
            { name: "lower", parent: "upper", at: [0, 1, 0] },
            { name: "hand", parent: "lower", at: [0, 0, 0] },
            { name: "lower.bend", parent: "upper", at: [0, 1, 0], twist: { from: "lower", share: 0.5, ...(bend ? { bend } : {}) } },
        ],
    })
    const verts: [number, number, number][] = [], faces: number[][] = [], weights: Array<Array<[string, number]>> = []
    for (const [y, w] of [[1.3, [["upper", 1]]], [1, crease], [0.7, [["lower", 1]]]] as Array<[number, Array<[string, number]>]>) {
        for (const [x, z] of [[0.1, 0], [0, 0.1], [-0.1, 0], [0, -0.1]]) {
            verts.push([x, y, z])
            weights.push(w)
        }
    }
    for (let i = 0; i < 2; i++) for (let k = 0; k < 4; k++) {
        const a = i * 4 + k, b = i * 4 + ((k + 1) % 4)
        faces.push([a, b, b + 4, a + 4])
    }
    run(id, { op: "build", verts, faces, weights })
    return id
}

/** The crease ring's front and back (its points in the bend's plane):
 *  their mean distance from the elbow, posed. */
function creaseRadius(id: string, clip: string): number {
    const p = magerie.mesh!.posed(id, clip, 1 / 30)!.positions
    let sum = 0
    for (const v of [5, 7]) sum += Math.hypot(p[v * 3], p[v * 3 + 1] - 1, p[v * 3 + 2])
    return sum / 2
}

describe("Bend joints: a share of the limb's whole turn", () => {
    let restore = () => {}
    beforeEach(() => { restore = checkEveryOpRoundTrips() })
    afterEach(() => {
        restore()
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a 90 degree elbow turns the bend joint 45 about the same axis; a twist of the forearm turns it half too", () => {
        const id = hinge([["lower.bend", 1]])
        run(id, { op: "clip", name: "bend", rotations: { lower: [[0, 0, 0, 1], about([1, 0, 0], 90)] } })
        const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name)
        const m = magerie.mesh!.posed(id, "bend", 1 / 30)!.joints
        const at = names.indexOf("lower.bend") * 16
        // Its Y axis turned 45 about X: (0, cos 45, sin 45).
        expect([m[at + 4], m[at + 5], m[at + 6]].map(c => Math.round(c * 1e4) / 1e4)).toEqual([0, 0.7071, 0.7071])
        run(id, { op: "clip", name: "roll", rotations: { lower: [[0, 0, 0, 1], about([0, 1, 0], 90)] } })
        expect(Math.abs(turnAboutY(id, "lower.bend", "roll") - 45) < 0.01).toBe(true)
    })

    test("the crease keeps its size at 90: on the bend joint radius 0.1, split half and half between the bones (LBS) 0.0707", () => {
        const turn = { lower: [[0, 0, 0, 1], about([1, 0, 0], 90)] as Array<[number, number, number, number]> }
        const split = hinge([["upper", 0.5], ["lower", 0.5]])
        run(split, { op: "clip", name: "bend", rotations: turn })
        expect(Math.abs(creaseRadius(split, "bend") - 0.1 * Math.SQRT1_2) < 1e-4).toBe(true)
        const held = hinge([["lower.bend", 1]])
        run(held, { op: "clip", name: "bend", rotations: turn })
        expect(Math.abs(creaseRadius(held, "bend") - 0.1) < 1e-4).toBe(true)
    })

    test("info reads the bend; the .mmesh keeps it, byte-equal and with the same hash; a bend that is not true or false is refused", () => {
        const id = hinge([["lower.bend", 1]])
        expect(magerie.mesh!.info(id)!.skeleton!.find(j => j.name === "lower.bend")!.twist).toEqual({ from: "lower", share: 0.5, bend: true })
        const bytes = magerie.mesh!.toBytes(id)!
        const back = mesh()
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        expect(JSON.stringify(magerie.mesh!.info(back)!.skeleton)).toBe(JSON.stringify(magerie.mesh!.info(id)!.skeleton))
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        expect(new Uint8Array(magerie.mesh!.toBytes(back)!).join(",")).toBe(new Uint8Array(bytes).join(","))
        // The bend is in the hash: the same rig as a twist hashes otherwise.
        expect(magerie.mesh!.info(hinge([["lower.bend", 1]], false))!.hash === magerie.mesh!.info(id)!.hash).toBe(false)
        const bad = mesh()
        expect(magerie.mesh!.apply(bad, { op: "skeleton", joints: [{ name: "a", at: [0, 0, 0] }, { name: "b", parent: "a", at: [0, 1, 0] }, { name: "c", parent: "a", at: [0, 1, 0], twist: { from: "b", share: 0.5, bend: "yes" as unknown as boolean } }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("bend is true or false")
    })

    test("the .glb bakes the bend into keys: every joint where the rule put it, with no rule in the file", () => {
        const id = hinge([["lower.bend", 1]])
        run(id, { op: "clip", name: "bend", rotations: { lower: [[0, 0, 0, 1], about([1, 0, 0], 90)] } })
        const back = mesh()
        run(back, { op: "import", data: magerie.crypto.base64Encode(magerie.mesh!.toGlb(id, "Hinge")!.bytes) })
        const info = magerie.mesh!.info(back)!
        expect(info.skeleton!.some(j => j.twist)).toBe(false)
        expect(info.clips![0].rotations.includes("lower.bend")).toBe(true)
        const a = magerie.mesh!.posed(id, "bend", 1 / 30)!.joints, b = magerie.mesh!.posed(back, "bend", 1 / 30)!.joints
        const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name), backNames = info.skeleton!.map(j => j.name)
        let worst = 0
        for (const [i, name] of names.entries()) {
            const k = backNames.indexOf(name)
            for (let c = 0; c < 16; c++) worst = Math.max(worst, Math.abs(a[i * 16 + c] - b[k * 16 + c]))
        }
        expect(worst < 1e-4).toBe(true)
    })
})
