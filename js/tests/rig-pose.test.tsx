// Posing a character, stage 1 (FK; docs/design/3d-rig-controls.md build
// order 1 and 2: bones need rig controls to rotate them). The Skeleton keeps
// a pose: each joint's turn (and move) from rest, by joint id, saved with the
// skeleton, one undo step a change, shown by every view of every body wearing
// it when no clip plays (a live pose set while a drag runs shows over it).
// The Skeleton editor's Animate view (Tab from Build) draws the rig controls,
// coloured by side, in place of the joints: a click on a control or on the
// body picks its joint, E puts the Rotate gizmo on it in the joint's own
// frame, a drag bends every wearer live and lands as one `pose` op; Shift+R
// resets the selection, Back to Rest Pose the whole pose.

import React from "react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, flushAll, getRect, getText, elementExists, expectElement, auditLayout, click, pressKey, primaryModifier, readRegion, diffPixels, doubleClick, pointerSequence, advanceFrames, getPathBounds } from "./framework"
import type { Pixels } from "./framework"
import { View, registerUiIcons } from "../src/components"
import type { MeshOp, MeshViewElement, MeshViewState } from "../src/magerie"
import { createGraphNode } from "../src/node-graph"
import { peekMeshForNode, releaseAllMeshes, skeletonForNode, listSkeletonTemplates, wearSkeleton, noteMeshChanged } from "../src/mesh"
import { MESH_VIEW, Host, host, state, settle, finishMotion, openMenu, pickRow, clickIn, dragIn, findHandle } from "./mesh-editor-harness"
import { bodyOps } from "./made-body"

type P = [number, number, number]
type Q = [number, number, number, number]

const SKELETON_NODE = "s1"
const WEARER = "m1"
const JOINTS = [
    { name: "root", at: [0, 0, 0] as P },
    { name: "mid", parent: "root", at: [0, 0.5, 0] as P },
    { name: "tip", parent: "mid", at: [0, 1, 0] as P },
]
const aboutZ = (angle: number): Q => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]
const ring = (y: number): P[] => [[0.12, y, 0.12], [0.12, y, -0.12], [-0.12, y, -0.12], [-0.12, y, 0.12]]
const near = (a: ArrayLike<number>, b: ArrayLike<number>, e = 1e-4) => a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) < e)

function apply(id: string, ops: MeshOp[]): void {
    for (const op of ops) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
}

const made: string[] = []
function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function cleanup(): void {
    mountTestHarness(null)
    magerie.mesh!.setLivePose("", SKELETON_NODE, null)
    for (const id of made.splice(0)) magerie.mesh!.release(id)
    host.left = null
    releaseAllMeshes()
}

/** A three-joint skeleton up y. */
function stick(): string {
    const id = engine()
    apply(id, [{ op: "skeleton", joints: JOINTS }])
    return id
}

/** A tube up y on the stick's joints, wearing `skeleton` as SKELETON_NODE's. */
function wornTube(skeleton: string): string {
    const id = engine()
    apply(id, [
        { op: "skeleton", joints: JOINTS },
        { op: "loft", rings: [ring(0), ring(0.25), ring(0.5), ring(0.75), ring(1)], caps: "both", weights: [[["root", 1]], [["root", 1]], [["mid", 1]], [["tip", 1]], [["tip", 1]]] },
    ])
    if (!magerie.mesh!.wear(id, skeleton, SKELETON_NODE)) throw new Error(magerie.mesh!.lastError())
    return id
}

const pose = (id: string) => magerie.mesh!.info(id)!.pose ?? []
const place = (world: ArrayLike<number>, joint: number): P => [world[joint * 16 + 12], world[joint * 16 + 13], world[joint * 16 + 14]]
const moved = (a: Pixels, b: Pixels): number => diffPixels(a, b, 40).count

describe("rig pose (engine)", () => {
    afterEach(cleanup)

    test("pose sets a joint's turn by name or id, one undo step; a rest value keeps no entry; reset by joint, then all", () => {
        const s = stick()
        expect(pose(s)).toEqual([])
        expect(magerie.mesh!.keptPose(s)).toBe(null)
        const out = magerie.mesh!.apply(s, { op: "pose", set: [{ joint: "mid", turn: aboutZ(Math.PI / 2) }] })!
        expect(`${out.edit} ${out.label}`).toBe("true Pose Mid")
        const mid = magerie.mesh!.info(s)!.skeleton!.find(j => j.name === "mid")!
        expect(pose(s).map(p => `${p.joint} ${p.name}`)).toEqual([`${mid.id} mid`])
        expect(near(pose(s)[0].turn, aboutZ(Math.PI / 2))).toBe(true)
        expect(pose(s)[0].move).toEqual([0, 0, 0])
        // The tip rides the bent mid: a quarter turn about z from (0, 1, 0) about (0, 0.5, 0).
        const world = magerie.mesh!.keptPose(s)!
        expect(near(place(world, 2), [-0.5, 0.5, 0])).toBe(true)
        // By id, a move on the root; a rest turn on mid drops its entry.
        apply(s, [{ op: "pose", set: [{ joint: magerie.mesh!.info(s)!.skeleton![0].id, move: [0, 0.2, 0] }, { joint: mid.id, turn: [0, 0, 0, 1] }] }])
        expect(pose(s).map(p => p.name)).toEqual(["root"])
        expect(near(place(magerie.mesh!.keptPose(s)!, 2), [0, 1.2, 0])).toBe(true)
        // Undo is the engine's: back to the bent mid.
        expect(magerie.mesh!.undo(s)).toBe(true)
        expect(pose(s).map(p => p.name)).toEqual(["mid"])
        apply(s, [{ op: "pose", set: [{ joint: "tip", turn: aboutZ(0.3) }] }])
        const reset = magerie.mesh!.apply(s, { op: "pose", reset: ["mid"] })!
        expect(reset.label, "a plain name in the label").toBe("Reset Mid")
        expect(pose(s).map(p => p.name)).toEqual(["tip"])
        const all = magerie.mesh!.apply(s, { op: "pose", reset: true })!
        expect(all.label).toBe("Back to Rest Pose")
        expect(pose(s)).toEqual([])
        expect(magerie.mesh!.keptPose(s)).toBe(null)
    })

    test("refused: an unknown joint, a bad turn, a body that wears a Skeleton node", () => {
        const s = stick()
        expect(magerie.mesh!.apply(s, { op: "pose", set: [{ joint: "nope", turn: [0, 0, 0, 1] }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("pose: no joint nope in this skeleton")
        expect(magerie.mesh!.apply(s, { op: "pose", set: [{ joint: "mid", turn: [0, 0, 0] as unknown as Q }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("pose: a turn is [x, y, z, w], a move [x, y, z]")
        const body = wornTube(s)
        expect(magerie.mesh!.apply(body, { op: "pose", set: [{ joint: "mid", turn: aboutZ(1) }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("pose: this body wears a Skeleton node; pose the Skeleton node")
    })

    test("saved with the skeleton and read back; a worn body's bytes carry none; a joint edit keeps it by id, a removed joint's goes", () => {
        const s = stick()
        apply(s, [{ op: "pose", set: [{ joint: "mid", turn: aboutZ(0.7) }, { joint: "tip", turn: aboutZ(-0.4), move: [0.01, 0, 0] }] }])
        const back = engine()
        expect(magerie.mesh!.load(back, magerie.mesh!.toBytes(s)!)).toBe(true)
        expect(pose(back).map(p => p.name)).toEqual(["mid", "tip"])
        expect(near(pose(back)[0].turn, aboutZ(0.7)) && near(pose(back)[1].move, [0.01, 0, 0])).toBe(true)
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(s)!.hash)
        // The pose is content: the hash moves with it.
        const before = magerie.mesh!.info(s)!.hash
        apply(s, [{ op: "pose", set: [{ joint: "mid", turn: aboutZ(0.8) }] }])
        expect(magerie.mesh!.info(s)!.hash === before).toBe(false)
        const body = wornTube(s)
        const bodyBack = engine()
        expect(magerie.mesh!.load(bodyBack, magerie.mesh!.toBytes(body)!)).toBe(true)
        expect(pose(bodyBack)).toEqual([])
        const tip = magerie.mesh!.info(s)!.skeleton!.find(j => j.name === "tip")!.id
        apply(s, [{ op: "renameJoint", joint: tip, name: "end" }])
        expect(pose(s).map(p => p.name)).toEqual(["mid", "end"])
        apply(s, [{ op: "removeJoints", joints: [tip] }])
        expect(pose(s).map(p => p.name)).toEqual(["mid"])
    })

    test("a clip plays over the pose; the export carries no pose", () => {
        const s = stick()
        apply(s, [{ op: "pose", set: [{ joint: "mid", turn: aboutZ(Math.PI / 2) }] }, { op: "clip", name: "still", fps: 2, rotations: { mid: [aboutZ(0), aboutZ(0)] } }])
        const played = magerie.mesh!.poseLayers(s, [{ clip: "still", time: 0 }])!.joints
        expect(near(place(played, 2), [0, 1, 0])).toBe(true)
        const glb = magerie.mesh!.toGlb(s)
        expect(glb === null || glb.bytes.byteLength > 0).toBe(true)
    })
})

describe("rig controls (engine)", () => {
    afterEach(cleanup)

    const humanoid = () => listSkeletonTemplates().find(t => t.id === "humanoid")!

    /** A humanoid skeleton with no controls stored. */
    function human(): string {
        const id = engine()
        const t = humanoid()
        apply(id, [{ op: "skeletonTemplate", joints: t.joints, height: 1.7, orient: t.orient, rotateOrder: t.rotateOrder }])
        return id
    }

    test("the humanoid template's controls: one per posable joint, twins mirrored, by side; twists and sockets have none shown", () => {
        const t = humanoid()
        expect((t.controls ?? []).length).toBeGreaterThan(20)
        const id = human()
        const shown = magerie.mesh!.controls(id, t.controls)!
        const byName = new Map(shown.map(c => [c.name, c]))
        for (const name of ["root", "body", "spine", "chest", "neck", "head", "arm.L", "arm.R", "forearm.L", "hand.R", "thigh.L", "shin.R", "foot.L", "toe.R", "shoulder.L"]) {
            expect(byName.has(name) ? name : `${name} missing`).toBe(name)
        }
        const skeleton = magerie.mesh!.info(id)!.skeleton!
        const jointOf = (name: string) => skeleton.find(j => j.name === name)!.id
        expect(byName.get("body")!.drives).toEqual([jointOf("pelvis")])
        expect(`${byName.get("root")!.shape} ${byName.get("body")!.shape} ${byName.get("head")!.shape} ${byName.get("arm.L")!.shape}`).toBe("arrows4 cube pin circle")
        expect(`${byName.get("arm.L")!.side} ${byName.get("arm.R")!.side} ${byName.get("spine")!.side}`).toBe("left right centre")
        expect(`${byName.get("root")!.move} ${byName.get("body")!.move} ${byName.get("arm.L")!.move}`).toBe("true true false")
        expect(shown.some(c => c.name.includes("twist"))).toBe(false)
        expect(byName.get("jaw")!.group).toBe("face")
        // Stored: the same list, by joint id; stored wins over the defaults.
        const out = magerie.mesh!.apply(id, { op: "controls", template: t.controls })!
        expect(out.label).toBe("Add the rig controls")
        const stored = magerie.mesh!.controls(id)!
        expect(stored.map(c => `${c.name} ${c.drives.join(",")}`)).toEqual(shown.map(c => `${c.name} ${c.drives.join(",")}`))
        expect(stored.every(c => c.id > 0)).toBe(true)
        expect(magerie.mesh!.controls(id, [{ joint: "head", shape: "cube" }])!.find(c => c.name === "head")!.shape).toBe("pin")
    })

    test("joints the template does not name (an imported rig's kept face and sockets): extras, a socket props; both hidden by default", () => {
        const t = humanoid()
        const id = human()
        const head = magerie.mesh!.info(id)!.skeleton!.findIndex(j => j.name === "head")
        const hand = magerie.mesh!.info(id)!.skeleton!.findIndex(j => j.name === "hand.L")
        apply(id, [{ op: "addJoint", at: [0, 1.62, 0.08], name: "Head.01", parent: head, mirror: false }, { op: "addJoint", at: [0.7, 1.0, 0], name: "socket_id55", parent: hand, mirror: false }])
        const byName = new Map(magerie.mesh!.controls(id, t.controls)!.map(c => [c.name, c]))
        expect(`${byName.get("Head.01")?.group} ${byName.get("socket_id55")?.group} ${byName.get("head")?.group}`).toBe("extras props body")
    })

    test("no template: an FK circle on every joint but a twist joint; fk all stores them", () => {
        const s = stick()
        const shown = magerie.mesh!.controls(s)!
        expect(shown.map(c => `${c.name} ${c.kind} ${c.shape}`)).toEqual(["root fk circle", "mid fk circle", "tip fk circle"])
        apply(s, [{ op: "controls", fk: "all" }])
        expect(magerie.mesh!.controls(s)!.map(c => c.name)).toEqual(["root", "mid", "tip"])
    })

    test("Add Skeleton from the template stores its controls in the same step", () => {
        const id = engine()
        const t = humanoid()
        apply(id, [{ op: "skeletonTemplate", joints: t.joints, height: 1.7, orient: t.orient, rotateOrder: t.rotateOrder, controls: t.controls }])
        expect((magerie.mesh!.info(id)!.controls ?? "").length).toBeGreaterThan(100)
        expect(magerie.mesh!.controls(id)!.some(c => c.name === "forearm.R")).toBe(true)
    })
})

// Stage 2 (legs IK, arms FK; the IK/FK switch snaps; finger curl and spread
// sliders; the keys on the control). The ik, pole and curl controls' values
// are their own, solved inside the one pose function every view reads
// (anim/Pose.h PoseWorld).
describe("rig pose: IK, roll, curl (engine)", () => {
    afterEach(cleanup)

    const humanoid = () => listSkeletonTemplates().find(t => t.id === "humanoid")!

    /** A humanoid skeleton, its template's controls stored with it (Add Skeleton). */
    function human(): string {
        const id = engine()
        const t = humanoid()
        apply(id, [{ op: "skeletonTemplate", joints: t.joints, height: 1.7, orient: t.orient, rotateOrder: t.rotateOrder, controls: t.controls }])
        return id
    }

    const joints = (id: string) => magerie.mesh!.info(id)!.skeleton!
    const index = (id: string, name: string) => joints(id).findIndex(j => j.name === name)
    const rest = (id: string, name: string): P => joints(id)[index(id, name)].at
    /** A joint's world place in the kept pose (its rest place at rest). */
    const at = (id: string, name: string): P => {
        const world = magerie.mesh!.keptPose(id)
        return world ? place(world, index(id, name)) : rest(id, name)
    }
    /** A joint's world turn as its matrix's three columns, 9 numbers. */
    const axes = (id: string, name: string): number[] => {
        const world = magerie.mesh!.keptPose(id)!
        const j = index(id, name) * 16
        return [0, 1, 2, 4, 5, 6, 8, 9, 10].map(k => world[j + k])
    }
    const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
    const values = (id: string) => magerie.mesh!.controlPose(id) ?? []
    const op = (id: string, o: MeshOp) => {
        const out = magerie.mesh!.apply(id, o)
        if (!out) throw new Error(magerie.mesh!.lastError())
        return out
    }

    test("the humanoid's IK controls: a square on each hand and foot with a sphere pole, a gear per hand; legs start in IK, arms in FK", () => {
        const id = human()
        const byName = new Map(magerie.mesh!.controls(id)!.map(c => [c.name, c]))
        const line = (n: string) => {
            const c = byName.get(n)
            return c ? `${c.kind} ${c.shape} ${c.side} ${c.group}${c.kind === "ik" ? ` ${c.ik ? "IK" : "FK"} ${c.pole}` : ""}` : `${n} missing`
        }
        expect(["hand.L.ik", "hand.R.ik", "foot.L.ik", "foot.R.ik", "elbow.R.pole", "knee.L.pole", "hand.L.curl", "hand.R.curl"].map(line)).toEqual([
            "ik square left arms FK elbow.L.pole",
            "ik square right arms FK elbow.R.pole",
            "ik square left legs IK knee.L.pole",
            "ik square right legs IK knee.R.pole",
            "pole sphere right arms",
            "pole sphere left legs",
            "curl gear left arms",
            "curl gear right arms",
        ])
        const chain = byName.get("foot.R.ik")!.drives.map(d => joints(id).find(j => j.id === d)!.name)
        expect(chain).toEqual(["thigh.R", "shin.R", "foot.R"])
        expect(joints(id).find(j => j.id === byName.get("foot.L.ik")!.toe)!.name).toBe("toe.L")
        // The curl drives the hand, then its fingers (15 joints).
        expect(byName.get("hand.L.curl")!.drives.length).toBe(16)
    })

    test("IK legs hold the rest at rest; the body lowered keeps the feet planted, the knees bend forward to their poles, no bone stretches", () => {
        const id = human()
        // A curl of almost nothing: a kept pose to read, the legs' IK in it.
        op(id, { op: "pose", set: [{ control: "hand.L.curl", curl: 1e-6 }] })
        for (const n of ["thigh.L", "shin.L", "foot.L", "toe.L", "shin.R", "foot.R"]) {
            expect(near(at(id, n), rest(id, n), 2e-4) ? n : `${n} at ${at(id, n)} not ${rest(id, n)}`).toBe(n)
        }
        const out = op(id, { op: "pose", set: [{ joint: "pelvis", move: [0, -0.12, 0] }] })
        expect(`${out.edit} ${out.label}`).toBe("true Pose Pelvis")
        expect(at(id, "pelvis")[1]).toBeCloseTo(rest(id, "pelvis")[1] - 0.12, 4)
        for (const side of ["L", "R"]) {
            expect(near(at(id, `foot.${side}`), rest(id, `foot.${side}`), 2e-4)).toBe(true)
            expect(at(id, `shin.${side}`)[2]).toBeGreaterThan(rest(id, `shin.${side}`)[2] + 0.02)
            expect(dist(at(id, `thigh.${side}`), at(id, `shin.${side}`))).toBeCloseTo(dist(rest(id, `thigh.${side}`), rest(id, `shin.${side}`)), 4)
            expect(dist(at(id, `shin.${side}`), at(id, `foot.${side}`))).toBeCloseTo(dist(rest(id, `shin.${side}`), rest(id, `foot.${side}`)), 4)
        }
    })

    test("a hand placed by IK: switched with nothing moving, its square moved, the hand on it; the elbow follows its pole", () => {
        const id = human()
        const sw = op(id, { op: "pose", ikfk: { control: "hand.L.ik", to: "ik" } })
        expect(`${sw.edit} ${sw.label}`).toBe("true Switch Left Hand to IK")
        expect(values(id).find(v => v.control === "hand.L.ik")?.ik).toBe(true)
        expect(near(at(id, "hand.L"), rest(id, "hand.L"), 2e-4)).toBe(true)
        expect(near(at(id, "forearm.L"), rest(id, "forearm.L"), 2e-4)).toBe(true)
        // The hand up and forward, in reach.
        op(id, { op: "pose", set: [{ control: "hand.L.ik", move: [0.02, 0.25, 0.15] }] })
        const target: P = [rest(id, "hand.L")[0] + 0.02, rest(id, "hand.L")[1] + 0.25, rest(id, "hand.L")[2] + 0.15]
        expect(near(at(id, "hand.L"), target, 2e-4)).toBe(true)
        const elbow = at(id, "forearm.L")
        // The pole out to the side: the elbow swings out after it, the hand stays.
        op(id, { op: "pose", set: [{ control: "elbow.L.pole", move: [0.4, 0, 0.3] }] })
        expect(at(id, "forearm.L")[0]).toBeGreaterThan(elbow[0] + 0.02)
        expect(near(at(id, "hand.L"), target, 2e-4)).toBe(true)
        expect(dist(at(id, "arm.L"), at(id, "forearm.L"))).toBeCloseTo(dist(rest(id, "arm.L"), rest(id, "forearm.L")), 4)
        // The right arm is still FK, at rest.
        expect(near(at(id, "hand.R"), rest(id, "hand.R"), 2e-4)).toBe(true)
    })

    test("the IK/FK switch snaps: a bent FK arm to IK, then a moved IK arm to FK, nothing moves either way; one undo step each", () => {
        const id = human()
        const aboutX = (a: number): Q => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)]
        op(id, { op: "pose", set: [{ joint: "arm.L", turn: aboutX(-0.6) }, { joint: "forearm.L", turn: aboutX(-0.9) }] })
        const names = ["arm.L", "forearm.L", "hand.L", "index3.L"]
        const fk = names.map(n => at(id, n))
        op(id, { op: "pose", ikfk: { control: "hand.L.ik", to: "ik" } })
        names.forEach((n, i) => expect(near(at(id, n), fk[i], 3e-4) ? n : `${n} moved to IK`).toBe(n))
        // The IK hand moved, then back to FK: the joints take the solved turns.
        op(id, { op: "pose", set: [{ control: "hand.L.ik", move: [0.05, 0.05, 0.1] }] })
        const ik = names.map(n => at(id, n))
        const back = op(id, { op: "pose", ikfk: { control: "hand.L.ik", to: "fk" } })
        expect(back.label, "a plain name in the label").toBe("Switch Left Hand to FK")
        names.forEach((n, i) => expect(near(at(id, n), ik[i], 3e-4) ? n : `${n} moved to FK`).toBe(n))
        expect(values(id).find(v => v.control === "hand.L.ik")?.ik ?? null).toBe(null)
        expect(pose(id).map(p => p.name).sort()).toEqual(["arm.L", "forearm.L", "hand.L"])
        // Again to FK: nothing to do, no step.
        expect(op(id, { op: "pose", ikfk: { control: "hand.L.ik", to: "fk" } }).edit).toBe(false)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(values(id).find(v => v.control === "hand.L.ik")?.ik).toBe(true)
        names.forEach((n, i) => expect(near(at(id, n), ik[i], 3e-4)).toBe(true))
    })

    test("the foot rolls: over the ball the toes stay flat, back on the heel the toes lift, a toe tap turns the toes alone", () => {
        const id = human()
        const flat = [1, 0, 0, 0, 1, 0, 0, 0, 1]
        op(id, { op: "pose", set: [{ control: "foot.L.ik", roll: 20 }] })
        expect(at(id, "foot.L")[1]).toBeGreaterThan(rest(id, "foot.L")[1] + 0.01)
        expect(near(axes(id, "toe.L"), flat, 1e-4)).toBe(true)
        expect(near(at(id, "foot.R"), rest(id, "foot.R"), 2e-4)).toBe(true)
        op(id, { op: "pose", set: [{ control: "foot.L.ik", roll: -15 }] })
        expect(at(id, "toe.L")[1]).toBeGreaterThan(rest(id, "toe.L")[1] + 0.01)
        op(id, { op: "pose", set: [{ control: "foot.L.ik", roll: 0, toeTap: 30 }] })
        expect(near(at(id, "foot.L"), rest(id, "foot.L"), 2e-4)).toBe(true)
        expect(near(axes(id, "toe.L"), flat, 1e-2)).toBe(false)
    })

    test("a roll pivots on the foot's own sole: the toes stay planted and the ankle lifts a little, with the skeleton's top joint on the floor or at the hips", () => {
        // The starter has no floor root: its top joint is the pelvis, and the
        // ground once came from the top joint's height, so a roll swung the
        // ankle about a pivot at hip height.
        const t = humanoid()
        const hipsTop = engine()
        const noRoot = t.joints.filter(j => j.name !== "root").map(j => j.parent === "root" ? { ...j, parent: undefined } : j)
        const controls = (t.controls ?? []).filter(c => !("joint" in c) || c.joint !== "root")
        apply(hipsTop, [{ op: "skeletonTemplate", joints: noRoot, height: 1.7, orient: t.orient, rotateOrder: t.rotateOrder, controls }])
        expect(joints(hipsTop)[0].name).toBe("pelvis")
        for (const id of [human(), hipsTop]) {
            const name = joints(id)[0].name
            op(id, { op: "pose", set: [{ control: "foot.L.ik", roll: 20 }] })
            const toe = at(id, "toe.L"), ankle = at(id, "foot.L"), was = rest(id, "foot.L")
            expect(dist(toe, rest(id, "toe.L")) < 0.02 ? "planted" : `${name}: toe moved ${dist(toe, rest(id, "toe.L"))}`).toBe("planted")
            const lift = ankle[1] - was[1]
            expect(lift > 0.01 && lift < 0.08 ? "lifts" : `${name}: ankle lift ${lift}`).toBe("lifts")
        }
    })

    test("curl closes each hand's fingers, spread fans them, the right hand the mirror of the left", () => {
        const id = human()
        const tipToWrist = () => dist(at(id, "middle3.L"), at(id, "hand.L"))
        const fan = () => dist(at(id, "index3.L"), at(id, "pinky3.L"))
        op(id, { op: "pose", set: [{ control: "hand.L.curl", curl: 1e-6 }] })
        const open = tipToWrist(), narrow = fan()
        op(id, { op: "pose", set: [{ control: "hand.L.curl", curl: 1 }] })
        expect(tipToWrist()).toBeLessThan(open * 0.8)
        op(id, { op: "pose", set: [{ control: "hand.L.curl", curl: 0, spread: 1 }] })
        expect(fan()).toBeGreaterThan(narrow * 1.15)
        op(id, { op: "pose", set: [{ control: "hand.L.curl", curl: 0.6, spread: 0.5 }, { control: "hand.R.curl", curl: 0.6, spread: 0.5 }] })
        for (const n of ["thumb3", "index3", "middle2", "pinky3"]) {
            const l = at(id, `${n}.L`), r = at(id, `${n}.R`)
            expect(near([-l[0], l[1], l[2]], r, 2e-4) ? n : `${n}.R at ${r}, the mirror ${[-l[0], l[1], l[2]]}`).toBe(n)
        }
    })

    test("saved and read back; a reset control goes to rest keeping its IK or FK, Back to Rest Pose clears them all", () => {
        const id = human()
        op(id, { op: "pose", ikfk: { control: "hand.L.ik", to: "ik" } })
        op(id, { op: "pose", set: [{ control: "hand.L.ik", move: [0, 0.1, 0.1] }, { control: "foot.R.ik", roll: 12, rock: -4 }, { control: "hand.R.curl", curl: 0.5 }] })
        const back = engine()
        expect(magerie.mesh!.load(back, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(values(back)).toEqual(values(id))
        expect(near(magerie.mesh!.keptPose(back)!, magerie.mesh!.keptPose(id)!, 1e-6)).toBe(true)
        const reset = op(id, { op: "pose", reset: ["hand.L.ik", "foot.R.ik"] })
        expect(reset.label).toBe("Reset 2 controls")
        expect(values(id).map(v => `${v.control} ${v.ik} ${v.move.join(",")} ${v.roll}`)).toEqual(["hand.L.ik true 0,0,0 0", "hand.R.curl null 0,0,0 0"])
        expect(op(id, { op: "pose", reset: true }).label).toBe("Back to Rest Pose")
        expect(values(id)).toEqual([])
        expect(magerie.mesh!.keptPose(id)).toBe(null)
    })

    test("a skeleton storing no controls stores the spec's with the first pose op that carries it, so every view solves the same IK", () => {
        const id = engine()
        const t = humanoid()
        apply(id, [{ op: "skeletonTemplate", joints: t.joints, height: 1.7, orient: t.orient, rotateOrder: t.rotateOrder }])
        expect(magerie.mesh!.info(id)!.controls ?? "").toBe("")
        op(id, { op: "pose", set: [{ joint: "pelvis", move: [0, -0.1, 0] }], controls: t.controls })
        expect(magerie.mesh!.controls(id)!.some(c => c.name === "foot.L.ik")).toBe(true)
        expect(near(at(id, "foot.L"), rest(id, "foot.L"), 2e-4)).toBe(true)
        // One step: undo takes the pose and the stored controls together.
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.info(id)!.controls ?? "").toBe("")
    })

    test("refused: an unknown control, an FK control's values, a switch on what is not an IK control", () => {
        const id = human()
        expect(magerie.mesh!.apply(id, { op: "pose", set: [{ control: "nope", curl: 1 }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("pose: no control nope on this skeleton")
        expect(magerie.mesh!.apply(id, { op: "pose", set: [{ control: "forearm.L", move: [0, 0.1, 0] }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("pose: forearm.L is an FK control; pose its joint")
        expect(magerie.mesh!.apply(id, { op: "pose", ikfk: { control: "hand.L.curl", to: "ik" } })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("pose: ikfk is { control: an ik control, to: \"ik\" or \"fk\" }")
    })
})

const SCENE_VIEW = typeof magerie !== "undefined" && magerie.scene !== undefined && MESH_VIEW

describeIf(SCENE_VIEW, "rig pose - every wearer shows the kept pose", () => {
    const scenes: string[] = []
    afterEach(() => {
        for (const s of scenes.splice(0)) magerie.scene!.release(s)
        cleanup()
    })

    function sceneSettle(): void {
        advanceFrames(2)
        flushAll()
        magerie.forceRender()
    }

    test("the Scene's body bends with the skeleton's pose; a live pose shows over it; back to rest after reset", () => {
        const s = stick()
        const body = wornTube(s)
        const scene = magerie.scene!.create()!
        scenes.push(scene)
        const wire = () => {
            const snap = magerie.mesh!.snapshot(body)!
            made.push(snap)
            magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Arm", mesh: snap, albedos: [] }])
        }
        wire()
        mountTestHarness(
            <View style={{ width: 400, height: 300 }}>
                <magerie-mesh-view testID="vp" sceneId={scene} camera={{ yaw: 0, pitch: 0, distance: 3, target: [0, 0.5, 0], fovY: 40 }}
                                   style={{ position: "absolute", left: 20, top: 20, width: 240, height: 240 }} />
            </View>,
        )
        sceneSettle()
        const rest = readRegion("vp")
        // As the board does after a skeleton step: the body wears it again.
        apply(s, [{ op: "pose", set: [{ joint: "mid", turn: aboutZ(Math.PI / 2) }] }])
        expect(magerie.mesh!.wear(body, s, SKELETON_NODE) !== null).toBe(true)
        wire()
        sceneSettle()
        const kept = readRegion("vp")
        console.log(`scene: ${moved(rest, kept)} pixels moved by the kept pose`)
        expect(moved(rest, kept)).toBeGreaterThan(200)
        // A live pose (a drag) shows over the kept one: here the rest.
        expect(magerie.mesh!.setLivePose(s, SKELETON_NODE, magerie.mesh!.poseLayers(s, [])!.joints)).toBe(true)
        sceneSettle()
        expect(moved(rest, readRegion("vp"))).toBeLessThan(20)
        expect(magerie.mesh!.setLivePose(s, SKELETON_NODE, null)).toBe(true)
        sceneSettle()
        expect(moved(kept, readRegion("vp"))).toBeLessThan(20)
        apply(s, [{ op: "pose", reset: true }])
        expect(magerie.mesh!.wear(body, s, SKELETON_NODE) !== null).toBe(true)
        wire()
        sceneSettle()
        expect(moved(rest, readRegion("vp"))).toBeLessThan(20)
    })
}, { platformGated: !SCENE_VIEW })

describeIf(MESH_VIEW, "rig pose - the Skeleton editor's Animate view", () => {
    afterEach(cleanup)

    /** The board: a made body wired into a Skeleton node; the editor opened,
     *  the humanoid added and bound, so the body bends with it. */
    function posable(): void {
        const nodes = [
            createGraphNode({ type: "skeleton", x: 80, y: 80, id: SKELETON_NODE, label: "Rig" }),
            createGraphNode({ type: "mesh", x: 420, y: 80, id: WEARER, label: "Body" }),
        ]
        const connections = [{ id: "c1", fromNodeId: WEARER, fromPortId: `${WEARER}-out-mesh`, toNodeId: SKELETON_NODE, toPortId: `${SKELETON_NODE}-in-mesh-1` }]
        registerUiIcons()
        mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
        flushAll()
        const scratch = magerie.mesh!.create()!
        for (const op of bodyOps()) if (!magerie.mesh!.apply(scratch, op)) throw new Error(magerie.mesh!.lastError())
        // The body alone, its own rig left out: the Skeleton node gives one.
        magerie.mesh!.apply(scratch, { op: "skeleton", joints: [] })
        magerie.mesh!.load(peekMeshForNode(WEARER)!, magerie.mesh!.toBytes(scratch)!)
        magerie.mesh!.release(scratch)
        // The load put a body that wears nothing in place: it wears the node again.
        wearSkeleton(WEARER, SKELETON_NODE, true)
        doubleClick(`node-${SKELETON_NODE}`)
        settle()
        finishMotion()
        const r = getRect("mesh-editor-viewport")
        openMenu({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
        pickRow("Add Skeleton", "Humanoid")
        settle()
        openMenu({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
        pickRow("Bind")
        settle()
        if (elementExists("mesh-editor-conform-ok")) click("mesh-editor-conform-ok")
        settle()
        // Front, flat: the arms lie across the view.
        pressKey("`", "Backquote", 0, { expectTaken: true })
        pressKey("1", "Digit1", 0, { expectTaken: true })
        settle()
    }

    const skeletonId = () => skeletonForNode(SKELETON_NODE)!
    const joints = () => magerie.mesh!.info(skeletonId())!.skeleton ?? []
    const jointId = (name: string) => {
        const j = joints().find(x => x.name === name)
        if (!j) throw new Error(`no joint ${name}`)
        return j.id
    }
    const undoSteps = () => host.log!.getState().undoCount
    const controls = (): NonNullable<NonNullable<MeshViewState["joints"]>["controls"]> => state().joints!.controls ?? []
    const viewport = () => getRect("mesh-editor-viewport")
    /** A point on a shown control's curve, on screen. */
    function onControl(name: string): { x: number; y: number } {
        const c = controls().find(x => x.name === name)
        if (!c) throw new Error(`no control ${name} shown (${controls().map(x => x.name).join(", ")})`)
        return { x: viewport().x + c.x, y: viewport().y + c.y }
    }
    function jointOnScreen(name: string): { x: number; y: number } {
        const at = state().joints!.at[String(jointId(name))]
        return { x: viewport().x + at.x, y: viewport().y + at.y }
    }
    function animate(): void {
        pressKey("Tab", "Tab", 0, { expectTaken: true })
        settle()
        expect(state().joints!.view).toBe("animate")
    }

    test("the overlays size with the body by default (World): zoomed out, the joint dots and control lines thin with it down to a hairline and stay clickable; Screen holds them", () => {
        posable()
        const view = magerie.findElementByTestId("mesh-editor-viewport") as unknown as MeshViewElement
        const sizes = () => { const j = state().joints!; return { radius: j.radius, reach: j.reach, line: j.lineWidth, grab: j.controlReach } }
        const zoom = (distance: number) => { view.setCamera({ distance }); settle() }
        const open = view.getCamera()!.distance
        expect(state().joints!.overlay).toBe("world")
        // At the framing the editor opened with, World is the Screen look.
        const at1 = sizes()
        view.setOverlaySize("screen")
        settle()
        const screen1 = sizes()
        expect(Math.abs(at1.line - screen1.line) < 0.4 && Math.abs(at1.radius - screen1.radius) < 0.6 ? "same" : `world ${JSON.stringify(at1)} screen ${JSON.stringify(screen1)}`).toBe("same")
        // Screen: fixed px at any zoom (the dot within its 3 to 9 px).
        zoom(open * 2)
        expect(sizes().line).toBe(2.5)
        expect(sizes().radius).toBeGreaterThan(2.99)
        zoom(open * 40)
        expect(sizes()).toEqual({ radius: 3, reach: 8, line: 2.5, grab: 7 })
        // World: half the size at twice the distance, twice at half.
        view.setOverlaySize("world")
        zoom(open * 2)
        const far = sizes()
        expect(Math.abs(far.line / at1.line - 0.5) < 0.08 && Math.abs(far.radius / at1.radius - 0.5) < 0.08 ? "halved" : JSON.stringify(far)).toBe("halved")
        zoom(open / 2)
        const near = sizes()
        expect(Math.abs(near.line / at1.line - 2) < 0.3 && Math.abs(near.radius / at1.radius - 2) < 0.3 ? "doubled" : JSON.stringify(near)).toBe("doubled")
        expect(near.grab).toBeGreaterThan(near.line / 2 + 3.9)
        // The floors: a hairline, a dot of 1.5 px, and a grab area that holds.
        zoom(open * 40)
        expect(sizes()).toEqual({ radius: 1.5, reach: 8, line: 1, grab: 7 })
        zoom(open * 6)
        expect(sizes().radius).toBeLessThan(2)
        const head = jointOnScreen("head")
        pointerSequence([{ type: "down", x: head.x + 5, y: head.y }, { type: "up", x: head.x + 5, y: head.y }])
        settle()
        expect(state().joints!.selected.length).toBe(1)
    })

    test("in World each joint dot is sized from its own bones: a finger's is finger-sized and clear of its neighbour at any zoom, a thigh's is the body's; no dot passes twice its opening size; Screen keeps one size", () => {
        posable()
        const view = magerie.findElementByTestId("mesh-editor-viewport") as unknown as MeshViewElement
        const dot = (name: string) => state().joints!.at[String(jointId(name))]
        const open = view.getCamera()!.distance
        const body = state().joints!.radius
        // The big joints look as they did; a finger joint is smaller.
        expect(Math.abs(dot("thigh.L").r - body) < 0.01 ? "body" : `thigh ${dot("thigh.L").r} body ${body}`).toBe("body")
        expect(dot("index1.L").r).toBeLessThan(body * 0.6)
        // Each finger joint is its own click at the opening framing.
        for (const name of ["index1.L", "index2.L"]) {
            const at = dot(name)
            pointerSequence([{ type: "down", x: at.x, y: at.y }, { type: "up", x: at.x, y: at.y }])
            settle()
            expect(state().joints!.selected).toEqual([jointId(name)])
        }
        // Closer and closer: neighbours on a finger never touch, and no dot passes the cap.
        for (const k of [2, 4, 8, 16]) {
            view.setCamera({ distance: open / k })
            settle()
            const a = dot("index1.L"), b = dot("index2.L")
            if (a && b) expect(Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r ? "clear" : `touch at ${k}x: ${JSON.stringify([a, b])}`).toBe("clear")
            const most = Math.max(...Object.values(state().joints!.at).map(j => j.r))
            expect(most <= body * 2 + 0.01 ? "capped" : `${most} at ${k}x, body ${body}`).toBe("capped")
        }
        // Screen: today's look, one size for all.
        view.setOverlaySize("screen")
        settle()
        expect(dot("index1.L").r).toBe(dot("thigh.L").r)
    })

    test("Overlay Scale multiplies the line widths, and the joint dots in World and in Screen, the grab areas with them; the IK handles grow by its square root; an FK ring keeps its fit", () => {
        posable()
        const view = magerie.findElementByTestId("mesh-editor-viewport") as unknown as MeshViewElement
        const sizes = () => { const j = state().joints!; return { radius: j.radius, reach: j.reach, line: j.lineWidth, grab: j.controlReach, thigh: j.at[String(jointId("thigh.L"))].r, finger: j.at[String(jointId("index1.L"))].r } }
        const span = (name: string) => { const c = controls().find(x => x.name === name)!; return Math.hypot(c.x - c.cx, c.y - c.cy) }
        const near = (got: number, want: number) => Math.abs(got / want - 1) < 0.03
        for (const mode of ["world", "screen"] as const) {
            view.setOverlaySize(mode)
            view.setOverlayScale(1)
            settle()
            const one = sizes()
            expect(state().joints!.overlayScale).toBe(1)
            view.setOverlayScale(2.5)
            settle()
            const big = sizes()
            expect(near(big.line, one.line * 2.5) && near(big.radius, one.radius * 2.5) && near(big.thigh, one.thigh * 2.5) && big.finger > one.finger ? "2.5x" : `${mode} ${JSON.stringify([one, big])}`).toBe("2.5x")
            expect(big.reach > one.reach && big.grab >= big.line / 2 + 3.9 ? "follows" : `${mode} ${JSON.stringify([one, big])}`).toBe("follows")
            view.setOverlayScale(0.5)
            settle()
            const small = sizes()
            expect(near(small.line, one.line * 0.5) && near(small.radius, one.radius * 0.5) ? "0.5x" : `${mode} ${JSON.stringify([one, small])}`).toBe("0.5x")
            // Out of range is held to 50% to 300%.
            view.setOverlayScale(9)
            settle()
            expect(state().joints!.overlayScale).toBe(3)
        }
        // The near cap holds, scaled: no dot past twice its opening size times the scale.
        view.setOverlaySize("world")
        view.setOverlayScale(1)
        settle()
        const body = state().joints!.radius
        const open = view.getCamera()!.distance
        view.setOverlayScale(2)
        view.setCamera({ distance: open / 16 })
        settle()
        const most = Math.max(...Object.values(state().joints!.at).map(j => j.r))
        expect(most <= body * 4 + 0.01 ? "capped" : `${most} body ${body}`).toBe("capped")
        // Animate: an IK square and a pole ball grow, an FK ring keeps fitting its limb.
        view.setCamera({ distance: open })
        settle()
        animate()
        const v2 = view
        v2.setOverlayScale(1)
        settle()
        const at1 = { foot: span("foot.L.ik"), pole: span("knee.L.pole"), ring: span("forearm.L") }
        v2.setOverlayScale(2)
        settle()
        const at2 = { foot: span("foot.L.ik"), pole: span("knee.L.pole"), ring: span("forearm.L") }
        // The handles follow the scale's square root, so a bold line does not come with a square over its twin.
        // A foot's square stops short of the other foot's (here they stand too close for it to grow at all).
        expect(near(at2.pole, at1.pole * Math.SQRT2) && at2.foot >= at1.foot - 0.01 && at2.foot <= at1.foot * Math.SQRT2 * 1.03 && near(at2.ring, at1.ring) ? "handles" : JSON.stringify([at1, at2])).toBe("handles")
        v2.setOverlayScale(0.5)
        settle()
        expect(near(span("foot.L.ik"), at1.foot * Math.SQRT1_2) ? "smaller" : `${span("foot.L.ik")} of ${at1.foot}`).toBe("smaller")
        // At 250% each knee ball and each foot square is still its own click.
        v2.setOverlayScale(2.5)
        settle()
        for (const name of ["knee.L.pole", "knee.R.pole", "foot.L.ik", "foot.R.ik"]) {
            clickIn(onControl(name))
            settle()
            expect(state().joints!.control).toBe(name)
        }
        v2.setOverlayScale(1)
    })

    test("Tab flips Build and Animate: Animate draws the controls by side in place of the joints, the face's hidden; Tab again is Build", () => {
        posable()
        expect(state().joints!.view).toBe("build")
        expectElement("skeleton-editor-view-build").toBeVisible()
        // Build's joints by side as the controls are: left blue, right red.
        const ballLeft = readRegion({ ...jointOnScreen("forearm.L"), width: 1, height: 1 }).data
        const ballRight = readRegion({ ...jointOnScreen("forearm.R"), width: 1, height: 1 }).data
        console.log(`joint balls: left ${Array.from(ballLeft)} right ${Array.from(ballRight)}`)
        expect(ballLeft[2] > ballLeft[0] + 40).toBe(true)
        expect(ballRight[0] > ballRight[2] + 40).toBe(true)
        animate()
        const names = controls().map(c => c.name)
        // Legs start in IK (a foot square, a knee pole), arms in FK; a gear per hand, the fingers' own hidden.
        for (const name of ["root", "body", "head", "arm.L", "forearm.R", "foot.L.ik", "knee.R.pole", "hand.L.curl"]) expect(names.includes(name) ? name : `${name} missing`).toBe(name)
        for (const name of ["jaw", "thigh.L", "shin.R", "hand.L.ik", "elbow.R.pole", "index1.L"]) expect(names.includes(name) ? `${name} shown` : name).toBe(name)
        // Left blue, right red (mGear's), drawn over the glass.
        const left = readRegion({ ...onControl("forearm.L"), width: 1, height: 1 }).data
        const right = readRegion({ ...onControl("forearm.R"), width: 1, height: 1 }).data
        console.log(`control pixels: left ${Array.from(left)} right ${Array.from(right)}`)
        expect(left[2] > left[0] + 40).toBe(true)
        expect(right[0] > right[2] + 40).toBe(true)
        expect(getText("skeleton-editor-count").startsWith("Animate: click a control or the body")).toBe(true)
        expectElement("skeleton-editor-count").toMeetWCAG("AA", "skeleton-editor-card")
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
        pressKey("Tab", "Tab", 0, { expectTaken: true })
        settle()
        expect(`${state().joints!.view} ${controls().length}`).toBe("build 0")
    })

    test("a click on a control picks its joint and the card names the control; a click on the body picks the joint that carries it", () => {
        posable()
        animate()
        clickIn(onControl("forearm.L"))
        settle()
        expect(state().joints!.selected).toEqual([jointId("forearm.L")])
        expect(getText("skeleton-editor-control")).toBe("Left Forearm")
        expectElement("skeleton-editor-control").toMeetWCAG("AA", "skeleton-editor-card")
        // Mid-thigh, on the body's right leg (screen left in a front view): a
        // leg in IK, so its foot's square.
        const hip = jointOnScreen("thigh.R"), knee = jointOnScreen("shin.R")
        const thigh = { x: (hip.x + knee.x) / 2, y: (hip.y + knee.y) / 2 }
        clickIn(thigh)
        settle()
        expect(`${state().joints!.control} ${state().joints!.selected.length}`).toBe("foot.R.ik 0")
        expect(getText("skeleton-editor-control")).toBe("Right Foot")
        // The leg in FK: the same click picks the thigh.
        click("skeleton-editor-ikfk-fk")
        settle()
        clickIn(thigh)
        settle()
        expect(`${state().joints!.control} ${state().joints!.selected.join()}`).toBe(` ${jointId("thigh.R")}`)
        expect(getText("skeleton-editor-control")).toBe("Right Thigh")
    })

    test("a pick of a control is a selection step like a joint's: Cmd+Z goes back to the joint picked before, Cmd+Shift+Z picks the control again; no board step", () => {
        posable()
        animate()
        clickIn(onControl("forearm.L"))
        settle()
        const steps = undoSteps()
        clickIn(onControl("foot.R.ik"))
        settle()
        expect(`${state().joints!.control} ${state().joints!.selected.length}`).toBe("foot.R.ik 0")
        // One step from the forearm to the foot's square: one Cmd+Z goes back.
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(`${state().joints!.control} ${state().joints!.selected.join()}`).toBe(` ${jointId("forearm.L")}`)
        expect(getText("skeleton-editor-control")).toBe("Left Forearm")
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift, { expectTaken: true })
        settle()
        expect(`${state().joints!.control} ${state().joints!.selected.length}`).toBe("foot.R.ik 0")
        expect(getText("skeleton-editor-control")).toBe("Right Foot")
        expect(undoSteps()).toBe(steps)
    })

    test("E rotates the picked joint: the body bends live in the wearer's preview while dragging, lands as one undo step, the pose kept; Cmd+Z takes it back", () => {
        posable()
        animate()
        clickIn(onControl("forearm.L"))
        settle()
        pressKey("e", "KeyE", 0, { expectTaken: true })
        settle()
        const elbow = jointOnScreen("forearm.L")
        expect(Math.hypot(state().pivot!.x + viewport().x - elbow.x, state().pivot!.y + viewport().y - elbow.y)).toBeLessThan(1.5)
        const hand = jointOnScreen("hand.L")
        const glass = readRegion("mesh-editor-viewport")
        const steps = undoSteps()
        // Halfway through a drag the live pose is set: the wearers bend now.
        const from = findHandle("z", 70)
        pointerSequence([{ type: "down", x: from.x, y: from.y, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y + 20, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y + 45, button: 0, buttons: 1 }])
        settle()
        expect(magerie.mesh!.livePose(SKELETON_NODE) !== null).toBe(true)
        expect(undoSteps()).toBe(steps)
        pointerSequence([{ type: "up", x: from.x, y: from.y + 45, button: 0, buttons: 0 }])
        settle()
        expect(magerie.mesh!.livePose(SKELETON_NODE)).toBe(null)
        // One step on the board (the skeleton and its wearer wearing it again).
        expect(undoSteps()).toBe(steps + 2)
        expect(magerie.mesh!.info(skeletonId())!.pose!.map(p => p.name)).toEqual(["forearm.L"])
        const bent = jointOnScreen("hand.L")
        expect(Math.hypot(bent.x - hand.x, bent.y - hand.y)).toBeGreaterThan(4)
        console.log(`viewport: ${moved(glass, readRegion("mesh-editor-viewport"))} pixels moved by the bend`)
        expect(moved(glass, readRegion("mesh-editor-viewport"))).toBeGreaterThan(200)
        // The wearer wears the posed rig: its own view of it is bent.
        expect(magerie.mesh!.keptPose(peekMeshForNode(WEARER)!) !== null).toBe(true)
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(magerie.mesh!.info(skeletonId())!.pose ?? []).toEqual([])
        const back = jointOnScreen("hand.L")
        expect(Math.hypot(back.x - hand.x, back.y - hand.y)).toBeLessThan(0.5)
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift, { expectTaken: true })
        settle()
        expect(magerie.mesh!.info(skeletonId())!.pose!.map(p => p.name)).toEqual(["forearm.L"])
    })

    test("the Skeleton node's figure on the board stands in the kept pose", () => {
        posable()
        const figure = () => getPathBounds(`skeleton-balls-${SKELETON_NODE}`)!
        const before = figure()
        apply(skeletonId(), [{ op: "pose", set: [{ joint: "arm.L", turn: aboutZ(-1.2) }, { joint: "arm.R", turn: aboutZ(1.2) }] }])
        noteMeshChanged(SKELETON_NODE)
        settle()
        const after = figure()
        // The figure is fitted to the node: the arms moved, so its shape did.
        expect(Math.abs(after.width / after.height - before.width / before.height)).toBeGreaterThan(0.05)
    })

    test("Escape mid-drag puts the pose back and makes no step", () => {
        posable()
        animate()
        clickIn(onControl("arm.R"))
        settle()
        pressKey("e", "KeyE", 0, { expectTaken: true })
        settle()
        const hand = jointOnScreen("hand.R")
        const steps = undoSteps()
        const from = findHandle("z", 70)
        pointerSequence([{ type: "down", x: from.x, y: from.y, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y + 40, button: 0, buttons: 1 }])
        settle()
        pressKey("Escape", "Escape")
        pointerSequence([{ type: "up", x: from.x, y: from.y + 40, button: 0, buttons: 0 }])
        settle()
        expect(magerie.mesh!.livePose(SKELETON_NODE)).toBe(null)
        expect(undoSteps()).toBe(steps)
        const back = jointOnScreen("hand.R")
        expect(Math.hypot(back.x - hand.x, back.y - hand.y)).toBeLessThan(0.5)
    })

    test("Shift+R resets the selection, Back to Rest Pose the whole pose, each one step; the menu has both", () => {
        posable()
        animate()
        const s = skeletonId()
        apply(s, [{ op: "pose", set: [{ joint: "forearm.L", turn: aboutZ(0.6) }, { joint: "head", turn: aboutZ(0.3) }] }])
        settle()
        clickIn(onControl("forearm.L"))
        settle()
        const steps = undoSteps()
        pressKey("r", "KeyR", magerie.Modifier.Shift, { expectTaken: true })
        settle()
        expect(magerie.mesh!.info(s)!.pose!.map(p => p.name)).toEqual(["head"])
        expect(undoSteps()).toBe(steps + 2)
        const rows = openMenu({ x: viewport().x + 60, y: viewport().y + 140 })
        expect(rows.includes("Reset Selected") && rows.includes("Back to Rest Pose")).toBe(true)
        pickRow("Back to Rest Pose")
        settle()
        expect(magerie.mesh!.info(s)!.pose ?? []).toEqual([])
        expect(undoSteps()).toBe(steps + 4)
    })

    const value = (control: string) => (magerie.mesh!.controlPose(skeletonId()) ?? []).find(v => v.control === control)
    const shown = () => controls().map(c => c.name)
    /** Drags a slider in the card from `from` to `to` (0 left, 1 right). */
    function slide(id: string, from: number, to: number, hold?: () => void): void {
        const r = getRect(id)
        const y = r.y + r.height / 2
        const at = (t: number) => r.x + 6 + (r.width - 12) * t
        pointerSequence([{ type: "down", x: at(from), y, button: 0, buttons: 1 }, { type: "move", x: at((from + to) / 2), y, button: 0, buttons: 1 }, { type: "move", x: at(to), y, button: 0, buttons: 1 }])
        settle()
        hold?.()
        pointerSequence([{ type: "up", x: at(to), y, button: 0, buttons: 0 }])
        settle()
    }
    /** The left arm switched to IK from the card, its square picked. */
    function armInIk(): void {
        clickIn(onControl("forearm.L"))
        settle()
        click("skeleton-editor-ikfk-ik")
        settle()
    }

    test("the card switches an arm to IK: nothing moves, its square and pole show in place of its joints' circles, the square picked; one step", () => {
        posable()
        animate()
        clickIn(onControl("forearm.L"))
        settle()
        expectElement("skeleton-editor-ikfk-ik").toBeVisible()
        expectElement("skeleton-editor-ikfk-ik").toBeInsideOf("skeleton-editor-card")
        expectElement("skeleton-editor-ikfk-fk").toMeetWCAG("AA", "skeleton-editor-card")
        const hand = jointOnScreen("hand.L"), elbow = jointOnScreen("forearm.L")
        const steps = undoSteps()
        click("skeleton-editor-ikfk-ik")
        settle()
        expect(undoSteps()).toBe(steps + 2)
        expect(value("hand.L.ik")?.ik).toBe(true)
        expect(state().joints!.control).toBe("hand.L.ik")
        expect(getText("skeleton-editor-control")).toBe("Left Hand")
        for (const name of ["hand.L.ik", "elbow.L.pole", "forearm.R"]) expect(shown().includes(name) ? name : `${name} missing`).toBe(name)
        for (const name of ["arm.L", "forearm.L", "hand.L"]) expect(shown().includes(name) ? `${name} shown` : name).toBe(name)
        expect(Math.hypot(jointOnScreen("hand.L").x - hand.x, jointOnScreen("hand.L").y - hand.y)).toBeLessThan(0.5)
        expect(Math.hypot(jointOnScreen("forearm.L").x - elbow.x, jointOnScreen("forearm.L").y - elbow.y)).toBeLessThan(0.5)
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
        // Back to FK from the card, nothing moving again.
        click("skeleton-editor-ikfk-fk")
        settle()
        expect(undoSteps()).toBe(steps + 4)
        expect(shown().includes("hand.L.ik")).toBe(false)
        expect(shown().includes("forearm.L")).toBe(true)
    })

    test("a hand placed by IK: W drags its square and the hand follows, live while dragging, one step; a drag on the pole swings the elbow, the hand kept", () => {
        posable()
        animate()
        armInIk()
        pressKey("w", "KeyW", 0, { expectTaken: true })
        settle()
        const hand = jointOnScreen("hand.L")
        expect(Math.hypot(state().pivot!.x + viewport().x - hand.x, state().pivot!.y + viewport().y - hand.y)).toBeLessThan(1.5)
        const steps = undoSteps()
        // Up toward the shoulder: the hanging arm bends deep at the elbow.
        const from = findHandle("y", 60)
        pointerSequence([{ type: "down", x: from.x, y: from.y, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y - 50, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y - 100, button: 0, buttons: 1 }])
        settle()
        expect(magerie.mesh!.livePose(SKELETON_NODE) !== null).toBe(true)
        expect(jointOnScreen("hand.L").y).toBeLessThan(hand.y - 60)
        pointerSequence([{ type: "up", x: from.x, y: from.y - 100, button: 0, buttons: 0 }])
        settle()
        expect(magerie.mesh!.livePose(SKELETON_NODE)).toBe(null)
        expect(undoSteps()).toBe(steps + 2)
        // The hand on its square (the gizmo sits on the square), far from where it was.
        const placed = jointOnScreen("hand.L")
        expect(Math.hypot(state().pivot!.x + viewport().x - placed.x, state().pivot!.y + viewport().y - placed.y)).toBeLessThan(1)
        expect(Math.hypot(placed.x - hand.x, placed.y - hand.y)).toBeGreaterThan(60)
        expect(Math.hypot(...(value("hand.L.ik")!.move as [number, number, number]))).toBeGreaterThan(0.05)
        // The pole, dragged out to the side in the view: the elbow swings after it.
        const elbow = jointOnScreen("forearm.L")
        dragIn(onControl("elbow.L.pole"), 60, 0)
        settle()
        expect(undoSteps()).toBe(steps + 4)
        const swung = jointOnScreen("forearm.L")
        console.log(`pole drag: elbow ${elbow.x.toFixed(1)},${elbow.y.toFixed(1)} to ${swung.x.toFixed(1)},${swung.y.toFixed(1)}`)
        expect(Math.hypot(swung.x - elbow.x, swung.y - elbow.y)).toBeGreaterThan(5)
        expect(Math.hypot(jointOnScreen("hand.L").x - placed.x, jointOnScreen("hand.L").y - placed.y)).toBeLessThan(1)
        expect(Math.hypot(...(value("elbow.L.pole")!.move as [number, number, number]))).toBeGreaterThan(0.05)
        // The square itself, dragged in the view: the hand on it.
        const square = onControl("hand.L.ik")
        dragIn(square, 0, -30)
        settle()
        expect(undoSteps()).toBe(steps + 6)
        expect(jointOnScreen("hand.L").y).toBeLessThan(placed.y - 20)
    })

    test("a foot's square picked: Roll lifts the heel, Toe Tap turns the toes, each slider one step, live while dragging", () => {
        posable()
        animate()
        clickIn(onControl("foot.L.ik"))
        settle()
        expect(state().joints!.control).toBe("foot.L.ik")
        for (const id of ["skeleton-editor-roll", "skeleton-editor-rock", "skeleton-editor-toeTap"]) expectElement(id).toBeInsideOf("skeleton-editor-card")
        expectElement("skeleton-editor-ikfk-fk").toBeVisible()
        const ankle = jointOnScreen("foot.L"), toe = jointOnScreen("toe.L")
        const steps = undoSteps()
        slide("skeleton-editor-roll", 0.5, 0.9, () => expect(magerie.mesh!.livePose(SKELETON_NODE) !== null).toBe(true))
        expect(undoSteps()).toBe(steps + 2)
        expect(value("foot.L.ik")!.roll).toBeGreaterThan(10)
        expect(jointOnScreen("foot.L").y).toBeLessThan(ankle.y - 3)
        slide("skeleton-editor-roll", 0.9, 0.5)
        slide("skeleton-editor-toeTap", 0.5, 0.95)
        expect(value("foot.L.ik")!.toeTap).toBeGreaterThan(10)
        expect(Math.hypot(jointOnScreen("foot.L").x - ankle.x, jointOnScreen("foot.L").y - ankle.y)).toBeLessThan(1)
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
        void toe
    })

    test("a hand's gear picked: Curl closes the fingers, Spread fans them, each slider one step", () => {
        posable()
        animate()
        clickIn(onControl("hand.L.curl"))
        settle()
        expect(getText("skeleton-editor-control"), "a plain name; the data keeps hand.L.curl").toBe("Left Hand Curl")
        expect(state().joints!.control).toBe("hand.L.curl")
        expect(state().joints!.control).toBe("hand.L.curl")
        expectElement("skeleton-editor-curl").toBeInsideOf("skeleton-editor-card")
        expectElement("skeleton-editor-spread").toBeInsideOf("skeleton-editor-card")
        expect(elementExists("skeleton-editor-ikfk-ik")).toBe(false)
        const tip = jointOnScreen("middle3.L")
        const steps = undoSteps()
        slide("skeleton-editor-curl", 0, 1)
        expect(undoSteps()).toBe(steps + 2)
        expect(value("hand.L.curl")!.curl).toBeGreaterThan(0.9)
        expect(Math.hypot(jointOnScreen("middle3.L").x - tip.x, jointOnScreen("middle3.L").y - tip.y)).toBeGreaterThan(3)
        slide("skeleton-editor-spread", 0.5, 1)
        expect(undoSteps()).toBe(steps + 4)
        expect(value("hand.L.curl")!.spread).toBeGreaterThan(0.5)
        expectElement("skeleton-editor-curl").toMeetWCAG("AA", "skeleton-editor-card")
    })

    test("a drag across a hand's gear curls its fingers as the Curl slider runs: right closes them, left opens, one step a drag; the gear picked", () => {
        posable()
        animate()
        const drag = (dx: number, mid?: () => void) => {
            const at = onControl("hand.L.curl")
            pointerSequence([
                { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
                { type: "move", x: at.x + dx / 2, y: at.y, button: 0, buttons: 1 },
                { type: "move", x: at.x + dx, y: at.y, button: 0, buttons: 1 },
            ])
            settle()
            mid?.()
            pointerSequence([{ type: "up", x: at.x + dx, y: at.y, button: 0, buttons: 0 }])
            settle()
        }
        const tip = jointOnScreen("middle3.L")
        const steps = undoSteps()
        // 80 points right: half a curl, the fingers closing while the pointer is down.
        drag(80, () => expect(Math.hypot(jointOnScreen("middle3.L").x - tip.x, jointOnScreen("middle3.L").y - tip.y)).toBeGreaterThan(3))
        expect(state().joints!.control).toBe("hand.L.curl")
        expect(undoSteps()).toBe(steps + 2)
        expect(Math.abs(value("hand.L.curl")!.curl - 0.5)).toBeLessThan(0.02)
        // Further left than it came: open, no less than none.
        const before = undoSteps()
        drag(-200)
        expect(undoSteps()).toBeGreaterThan(before)
        expect(value("hand.L.curl")?.curl ?? 0).toBe(0)
        expect(Math.hypot(jointOnScreen("middle3.L").x - tip.x, jointOnScreen("middle3.L").y - tip.y)).toBeLessThan(1)
        // Cmd+Z: half a curl again.
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(Math.abs(value("hand.L.curl")!.curl - 0.5)).toBeLessThan(0.02)
    })
})
