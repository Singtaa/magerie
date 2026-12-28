// Keyed clips (drag a limb in the Animate view, keys on the timeline;
// docs/design/3d-animation.md sections 2 and 7; src/core/mesh/anim/Keys.h).
// A clip on the skeleton made of keys on its joints and controls: New Clip
// keys the kept pose at frame 0 on every joint and every control but the FK
// ones, so every later change keys at the playhead. Between keys a value
// moves by the earlier key's ease. The clip of the same name is the keys'
// bake, what every player plays and the export writes; it is never saved,
// and made again on read and after a joint edit. Each op is one undo step.
// In the Skeleton editor's Animate view, the timeline at the bottom shows
// the open clip's keys by limb; a drag on a control keys it at the playhead
// as one step, and play runs the clip on the body.

import React from "react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, flushAll, getRect, getText, elementExists, expectElement, auditLayout, click, pressKey, primaryModifier, doubleClick, pointerSequence, advanceFrames, type, clearInput, getElement, pixelAt } from "./framework"
import { registerUiIcons } from "../src/components"
import type { MeshKeyedClip, MeshOp, MeshViewState } from "../src/magerie"
import { createGraphNode } from "../src/node-graph"
import { sceneForNode, releaseAllScenes } from "../src/scene"
import { peekMeshForNode, releaseAllMeshes, skeletonForNode, listSkeletonTemplates, wearSkeleton } from "../src/mesh"
import { MESH_VIEW, Host, host, state, settle, finishMotion, openMenu, pickRow, findHandle, clickIn } from "./mesh-editor-harness"
import { bodyOps } from "./made-body"
import { TITLEBAR_PILLS_BOTTOM } from "../src/panels"

type P = [number, number, number]
type Q = [number, number, number, number]

const SKELETON_NODE = "s1"
const WEARER = "m1"
const SCENE_NODE = "sc1"
const JOINTS = [
    { name: "root", at: [0, 0, 0] as P },
    { name: "mid", parent: "root", at: [0, 0.5, 0] as P },
    { name: "tip", parent: "mid", at: [0, 1, 0] as P },
]
const aboutZ = (angle: number): Q => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]
const ring = (y: number): P[] => [[0.12, y, 0.12], [0.12, y, -0.12], [-0.12, y, -0.12], [-0.12, y, 0.12]]
const near = (a: ArrayLike<number>, b: ArrayLike<number>, e = 1e-4) => a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) < e)
const place = (world: ArrayLike<number>, joint: number): P => [world[joint * 16 + 12], world[joint * 16 + 13], world[joint * 16 + 14]]
const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

const made: string[] = []
function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function op(id: string, o: MeshOp) {
    const out = magerie.mesh!.apply(id, o)
    if (!out) throw new Error(magerie.mesh!.lastError())
    return out
}

const snaps: string[] = []

function cleanup(): void {
    mountTestHarness(null)
    magerie.mesh!.setLivePose("", SKELETON_NODE, null)
    for (const id of made.splice(0)) magerie.mesh!.release(id)
    host.left = null
    for (const id of snaps.splice(0)) magerie.mesh!.releaseSnapshot(id)
    releaseAllScenes()
    releaseAllMeshes()
}

/** A three-joint skeleton up y. */
function stick(): string {
    const id = engine()
    op(id, { op: "skeleton", joints: JOINTS })
    return id
}

const keyed = (id: string): MeshKeyedClip[] => magerie.mesh!.keyedClips(id) ?? []
const clipNames = (id: string) => (magerie.mesh!.info(id)!.clips ?? []).map(c => c.name)
/** The tip's place in the keyed clip at `frame`. */
const tipAt = (id: string, clip: string, frame: number): P => place(magerie.mesh!.keyedPose(id, clip, frame)!, 2)
/** The tip's place as a player plays the bake at `frame`. */
const tipPlayed = (id: string, clip: string, frame: number): P => place(magerie.mesh!.poseLayers(id, [{ clip, time: frame / 30 }])!.joints, 2)

describe("keyed clips (engine)", () => {
    afterEach(cleanup)

    test("newClip keys the kept pose at frame 0 on every joint; clip1, then clip2; one undo step; its bake is a clip of the same name, 61 frames", () => {
        const s = stick()
        op(s, { op: "pose", set: [{ joint: "mid", turn: aboutZ(0.5) }] })
        const out = op(s, { op: "newClip" })
        expect(`${out.edit} ${out.label}`).toBe("true New Clip clip1")
        const [clip] = keyed(s)
        expect(`${clip.name} ${clip.fps} ${clip.frames} ${clip.loop}`).toBe("clip1 30 61 false")
        expect(clip.joints.map(j => `${j.name} ${j.frames.join(",")}`)).toEqual(["root 0", "mid 0", "tip 0"])
        expect(clip.joints[0].eases).toEqual([1])
        // The pose is keyed: the clip holds it at every frame.
        const kept = place(magerie.mesh!.keptPose(s)!, 2)
        expect(near(tipAt(s, "clip1", 0), kept) && near(tipAt(s, "clip1", 40), kept)).toBe(true)
        expect(clipNames(s)).toEqual(["clip1"])
        expect(magerie.mesh!.info(s)!.clips![0].frames).toBe(61)
        expect(near(tipPlayed(s, "clip1", 20), kept)).toBe(true)
        op(s, { op: "newClip" })
        expect(keyed(s).map(c => c.name)).toEqual(["clip1", "clip2"])
        expect(magerie.mesh!.undo(s)).toBe(true)
        expect(keyed(s).map(c => c.name)).toEqual(["clip1"])
        expect(clipNames(s)).toEqual(["clip1"])
    })

    test("a key at frame 30 on the mid joint: the clip moves there from frame 0, Smooth by default (slow out), Linear and Hold when asked; the bake plays the same", () => {
        const s = stick()
        op(s, { op: "newClip", name: "Bend" })
        const out = op(s, { op: "key", clip: "Bend", at: 30, set: [{ joint: "mid", turn: aboutZ(Math.PI / 2) }] })
        expect(`${out.edit} ${out.label}`).toBe("true Key Mid")
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0, 30])
        expect(near(tipAt(s, "Bend", 0), [0, 1, 0])).toBe(true)
        expect(near(tipAt(s, "Bend", 30), [-0.5, 0.5, 0])).toBe(true)
        expect(near(tipAt(s, "Bend", 60), [-0.5, 0.5, 0])).toBe(true)
        // A third of the way in time, Smooth has turned less than a third.
        const angleAt = (frame: number) => Math.atan2(-tipAt(s, "Bend", frame)[0], tipAt(s, "Bend", frame)[1] - 0.5)
        expect(angleAt(10)).toBeLessThan((Math.PI / 2) / 3 - 0.05)
        expect(angleAt(10)).toBeGreaterThan(0.05)
        for (const f of [0, 10, 15, 30, 45]) expect(near(tipPlayed(s, "Bend", f), tipAt(s, "Bend", f), 1e-3)).toBe(true)
        // The key at 0 made Linear: a third of the turn at a third of the time.
        op(s, { op: "key", clip: "Bend", at: 0, set: [{ joint: "mid" }], ease: "linear" })
        expect(Math.abs(angleAt(10) - (Math.PI / 2) / 3)).toBeLessThan(1e-3)
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.eases).toEqual([0, 1])
        op(s, { op: "key", clip: "Bend", at: 0, set: [{ joint: "mid" }], ease: "hold" })
        expect(near(tipAt(s, "Bend", 29), [0, 1, 0])).toBe(true)
        // A key replaced at its frame keeps its ease.
        op(s, { op: "key", clip: "Bend", at: 0, set: [{ joint: "mid", turn: aboutZ(0.1) }] })
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.eases).toEqual([2, 1])
    })

    test("keys retimed and deleted, each one step; refused: a baked clip, a frame past the end, an unknown joint; clip remove takes the keys and the bake", () => {
        const s = stick()
        op(s, { op: "newClip", name: "Wave", frames: 31 })
        op(s, { op: "key", clip: "Wave", at: 10, set: [{ joint: "mid", turn: aboutZ(1) }] })
        const moved = op(s, { op: "key", clip: "Wave", move: [{ joint: "mid", from: 10, to: 20 }] })
        expect(moved.label).toBe("Move a key")
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0, 20])
        expect(near(tipAt(s, "Wave", 20), tipAt(s, "Wave", 30))).toBe(true)
        expect(near(tipAt(s, "Wave", 10), tipAt(s, "Wave", 20))).toBe(false)
        const gone = op(s, { op: "key", clip: "Wave", at: 20, remove: ["mid"] })
        expect(gone.label).toBe("Delete the key of Mid")
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0])
        expect(magerie.mesh!.undo(s)).toBe(true)
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0, 20])

        op(s, { op: "clip", name: "baked", fps: 30, rotations: { mid: [aboutZ(0), aboutZ(1)] } })
        expect(magerie.mesh!.apply(s, { op: "key", clip: "baked", at: 1, set: [{ joint: "mid" }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("key: baked is a baked clip (a key a frame); key a clip made with newClip")
        expect(magerie.mesh!.apply(s, { op: "key", clip: "Wave", at: 31, set: [{ joint: "mid" }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("key: at is a frame from 0 to 30")
        expect(magerie.mesh!.apply(s, { op: "key", clip: "Wave", at: 3, set: [{ joint: "nope" }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("key: no joint nope in this skeleton")
        expect(magerie.mesh!.apply(s, { op: "clip", name: "Wave", fps: 30, rotations: { mid: [aboutZ(0)] } })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("clip: Wave is a keyed clip; key it with the key op, or remove it first")
        op(s, { op: "clip", name: "Wave", remove: true })
        expect(keyed(s)).toEqual([])
        expect(clipNames(s)).toEqual(["baked"])
    })

    test("ease: keys at their own frames made Hold, Linear or Smooth, one step, values kept; saved and read back; the .glb plays the hold; refused with no ease or no key there", () => {
        const s = stick()
        op(s, { op: "loft", rings: [ring(0), ring(0.25), ring(0.5), ring(0.75), ring(1)], caps: "both", weights: [[["root", 1]], [["root", 1]], [["mid", 1]], [["tip", 1]], [["tip", 1]]] })
        op(s, { op: "newClip", name: "Bend" })
        op(s, { op: "key", clip: "Bend", at: 30, set: [{ joint: "mid", turn: aboutZ(Math.PI / 2) }] })
        const eases = () => keyed(s)[0].joints.find(j => j.name === "mid")!.eases
        expect(eases()).toEqual([1, 1])
        const hold = op(s, { op: "key", clip: "Bend", ease: "hold", keys: [{ joint: "mid", at: 0 }] })
        expect(`${hold.edit} ${hold.label}`).toBe("true Make a key Hold")
        expect(eases()).toEqual([2, 1])
        // Held to frame 29, then the turn at 30; the keys' values as they were.
        expect(near(tipAt(s, "Bend", 29), [0, 1, 0])).toBe(true)
        expect(near(tipAt(s, "Bend", 30), [-0.5, 0.5, 0])).toBe(true)
        expect(near(tipPlayed(s, "Bend", 29), [0, 1, 0], 1e-3)).toBe(true)
        // Saved and read back.
        const back = engine()
        expect(magerie.mesh!.load(back, magerie.mesh!.toBytes(s)!)).toBe(true)
        expect(keyed(back)[0].joints.find(j => j.name === "mid")!.eases).toEqual([2, 1])
        // The .glb carries the bake, not the eases: the hold plays to frame 29 there too.
        const glb = engine()
        op(glb, { op: "import", data: magerie.crypto.base64Encode(magerie.mesh!.toGlb(s, "Bend")!.bytes) })
        const glbTip = (frame: number): P => place(magerie.mesh!.poseLayers(glb, [{ clip: "Bend", time: frame / 30 }])!.joints, 2)
        expect(near(glbTip(29), [0, 1, 0], 1e-3)).toBe(true)
        expect(near(glbTip(30), [-0.5, 0.5, 0], 1e-3)).toBe(true)
        // Two keys made Linear; a key already Linear is no step.
        const both = op(s, { op: "key", clip: "Bend", ease: "linear", keys: [{ joint: "mid", at: 0 }, { joint: "root", at: 0 }] })
        expect(both.label).toBe("Make 2 keys Linear")
        expect(op(s, { op: "key", clip: "Bend", ease: "linear", keys: [{ joint: "mid", at: 0 }] }).edit).toBe(false)
        expect(magerie.mesh!.undo(s)).toBe(true)
        expect(eases()).toEqual([2, 1])
        expect(magerie.mesh!.apply(s, { op: "key", clip: "Bend", keys: [{ joint: "mid", at: 0 }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("key: keys takes ease: \"linear\", \"smooth\" or \"hold\"")
        expect(magerie.mesh!.apply(s, { op: "key", clip: "Bend", ease: "hold", keys: [{ joint: "mid", at: 12 }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("key: Mid has no key at frame 12")
    })

    test("saved and read back: the keys and eases as they were, the bake made again and written once; the keys are content (the hash moves)", () => {
        const s = stick()
        op(s, { op: "newClip", name: "Nod", loop: true })
        op(s, { op: "key", clip: "Nod", at: 12, set: [{ joint: "mid", turn: aboutZ(0.8), move: [0.02, 0, 0] }], ease: "hold" })
        const back = engine()
        expect(magerie.mesh!.load(back, magerie.mesh!.toBytes(s)!)).toBe(true)
        expect(keyed(back)).toEqual(keyed(s))
        expect(clipNames(back)).toEqual(["Nod"])
        expect(magerie.mesh!.info(back)!.clips![0].loop).toBe(true)
        for (const f of [0, 6, 12, 40]) expect(near(tipPlayed(back, "Nod", f), tipPlayed(s, "Nod", f))).toBe(true)
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(s)!.hash)
        const before = magerie.mesh!.info(s)!.hash
        op(s, { op: "key", clip: "Nod", at: 12, set: [{ joint: "mid" }], ease: "linear" })
        expect(magerie.mesh!.info(s)!.hash === before).toBe(false)
    })

    test("a joint edit keeps the keys by id and bakes again; a removed joint's keys go", () => {
        const s = stick()
        op(s, { op: "newClip" })
        op(s, { op: "key", clip: "clip1", at: 20, set: [{ joint: "mid", turn: aboutZ(Math.PI / 2) }] })
        const tip = magerie.mesh!.info(s)!.skeleton!.find(j => j.name === "tip")!.id
        op(s, { op: "renameJoint", joint: tip, name: "end" })
        expect(keyed(s)[0].joints.map(j => j.name)).toEqual(["root", "mid", "end"])
        // The tip moved up at rest: the bake carries the bend from its new place.
        op(s, { op: "moveJoints", joints: [tip], to: [0, 1.5, 0] })
        expect(near(tipPlayed(s, "clip1", 20), [-1, 0.5, 0], 1e-3)).toBe(true)
        op(s, { op: "removeJoints", joints: [tip] })
        expect(keyed(s)[0].joints.map(j => j.name)).toEqual(["root", "mid"])
        expect(clipNames(s)).toEqual(["clip1"])
    })

    test("the humanoid's IK: a hand's square keyed at frame 10 carries the hand there; the elbow solves between; the bake plays it", () => {
        const id = engine()
        const t = listSkeletonTemplates().find(x => x.id === "humanoid")!
        op(id, { op: "skeletonTemplate", joints: t.joints, height: 1.7, orient: t.orient, rotateOrder: t.rotateOrder, controls: t.controls })
        op(id, { op: "pose", ikfk: { control: "hand.L.ik", to: "ik" } })
        op(id, { op: "newClip", name: "Reach" })
        const clip = keyed(id)[0]
        expect(clip.controls.map(c => c.control)).toContain("hand.L.ik")
        expect(clip.controls.map(c => c.control)).toContain("elbow.L.pole")
        const hand = magerie.mesh!.info(id)!.skeleton!.findIndex(j => j.name === "hand.L")
        const at0 = place(magerie.mesh!.keyedPose(id, "Reach", 0)!, hand)
        op(id, { op: "key", clip: "Reach", at: 10, set: [{ control: "hand.L.ik", move: [0, 0.3, 0.2] }] })
        const at10 = place(magerie.mesh!.keyedPose(id, "Reach", 10)!, hand)
        expect(dist(at10, at0)).toBeGreaterThan(0.25)
        const at5 = place(magerie.mesh!.keyedPose(id, "Reach", 5)!, hand)
        expect(dist(at5, at0)).toBeGreaterThan(0.02)
        expect(dist(at5, at10)).toBeGreaterThan(0.02)
        const played = place(magerie.mesh!.poseLayers(id, [{ clip: "Reach", time: 10 / 30 }])!.joints, hand)
        expect(dist(played, at10)).toBeLessThan(2e-3)
        // The control's keys: 0 and 10; the arm's FK joints keep their one key.
        expect(keyed(id)[0].controls.find(c => c.control === "hand.L.ik")!.frames).toEqual([0, 10])
    })

    test("a body wearing the skeleton plays its keyed clip's bake; the body's own bytes carry no keys", () => {
        const s = stick()
        const body = engine()
        op(body, { op: "skeleton", joints: JOINTS })
        op(body, { op: "loft", rings: [ring(0), ring(0.25), ring(0.5), ring(0.75), ring(1)], caps: "both", weights: [[["root", 1]], [["root", 1]], [["mid", 1]], [["tip", 1]], [["tip", 1]]] })
        if (!magerie.mesh!.wear(body, s, SKELETON_NODE)) throw new Error(magerie.mesh!.lastError())
        op(s, { op: "newClip", name: "Bow" })
        op(s, { op: "key", clip: "Bow", at: 15, set: [{ joint: "mid", turn: aboutZ(1) }] })
        if (!magerie.mesh!.wear(body, s, SKELETON_NODE)) throw new Error(magerie.mesh!.lastError())
        expect(clipNames(body)).toContain("Bow")
        const back = engine()
        expect(magerie.mesh!.load(back, magerie.mesh!.toBytes(body)!)).toBe(true)
        expect(keyed(back)).toEqual([])
        expect(magerie.mesh!.apply(body, { op: "key", clip: "Bow", at: 3, set: [{ joint: "mid" }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("key: this body wears a Skeleton node; key the Skeleton node")
    })

    test("reset keys rest at the frame (a limb keeps its IK or FK); remove takes keys at their own frames; clipSettings renames, shortens and retimes, one step each", () => {
        const s = stick()
        op(s, { op: "newClip" })
        op(s, { op: "key", clip: "clip1", at: 20, set: [{ joint: "mid", turn: aboutZ(Math.PI / 2) }] })
        op(s, { op: "key", clip: "clip1", at: 40, set: [{ joint: "mid", turn: aboutZ(-Math.PI / 2) }] })
        const rest = tipAt(s, "clip1", 0)
        // Reset of one joint at 20: a rest key there, the others kept.
        const r = op(s, { op: "key", clip: "clip1", at: 20, reset: ["mid"] })
        expect(`${r.edit} ${r.label}`).toBe("true Reset Mid")
        expect(near(tipAt(s, "clip1", 20), rest)).toBe(true)
        expect(near(tipAt(s, "clip1", 40), rest)).toBe(false)
        // Back to Rest Pose at 40: every keyed channel.
        expect(op(s, { op: "key", clip: "clip1", at: 40, reset: true }).label).toBe("Back to Rest Pose")
        expect(near(tipAt(s, "clip1", 40), rest)).toBe(true)
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0, 20, 40])
        // Delete two keys at their own frames, one step.
        const d = op(s, { op: "key", clip: "clip1", remove: [{ joint: "mid", at: 20 }, { joint: "mid", at: 40 }] })
        expect(`${d.edit} ${d.label}`).toBe("true Delete the key of 2 keys")
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0])
        magerie.mesh!.undo(s)
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0, 20, 40])
        expect(magerie.mesh!.apply(s, { op: "key", clip: "clip1", remove: [{ joint: "mid", at: 99 }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("key: at is a frame from 0 to 60")
        // Rename: the bake follows the name; the old name is gone.
        expect(op(s, { op: "clipSettings", clip: "clip1", name: "wave" }).label).toBe("Rename clip1 to wave")
        expect(keyed(s).map(c => c.name)).toEqual(["wave"])
        expect(clipNames(s)).toEqual(["wave"])
        // Frame rate 30 to 60: the keys keep their seconds, the clip its 2 s.
        expect(op(s, { op: "clipSettings", clip: "wave", fps: 60 }).label).toBe("Frame Rate of wave")
        expect(`${keyed(s)[0].fps} ${keyed(s)[0].frames}`).toBe("60 121")
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0, 40, 80])
        // Shorter: the key past the end goes; an undo brings it back.
        expect(op(s, { op: "clipSettings", clip: "wave", frames: 61 }).label).toBe("Length of wave")
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0, 40])
        magerie.mesh!.undo(s)
        expect(keyed(s)[0].joints.find(j => j.name === "mid")!.frames).toEqual([0, 40, 80])
        expect(magerie.mesh!.apply(s, { op: "clipSettings", clip: "wave", name: "has space" })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("clipSettings: name is 1 to 64 of A-Z a-z 0-9 _ - .")
        // Delete Clip: the clip op's remove takes the keys and the bake.
        op(s, { op: "clip", name: "wave", remove: true })
        expect(keyed(s)).toEqual([])
        expect(clipNames(s)).toEqual([])
    })
})

describeIf(MESH_VIEW, "keyed clips - the Skeleton editor's Animate view and its timeline", () => {
    afterEach(cleanup)

    /** The board: a made body wired into a Skeleton node; the editor opened,
     *  the humanoid added and bound (rig-pose.test.tsx's posable). */
    function posable(withScene = false): void {
        const nodes = [
            createGraphNode({ type: "skeleton", x: 80, y: 80, id: SKELETON_NODE, label: "Rig" }),
            createGraphNode({ type: "mesh", x: 420, y: 80, id: WEARER, label: "Body" }),
            ...(withScene ? [createGraphNode({ type: "scene", x: 80, y: 420, id: SCENE_NODE, label: "Scene" })] : []),
        ]
        const connections = [
            { id: "c1", fromNodeId: WEARER, fromPortId: `${WEARER}-out-mesh`, toNodeId: SKELETON_NODE, toPortId: `${SKELETON_NODE}-in-mesh-1` },
            ...(withScene ? [{ id: "c2", fromNodeId: SKELETON_NODE, fromPortId: `${SKELETON_NODE}-out-skeleton`, toNodeId: SCENE_NODE, toPortId: `${SCENE_NODE}-in-object-1` }] : []),
        ]
        registerUiIcons()
        mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
        flushAll()
        const scratch = magerie.mesh!.create()!
        for (const o of bodyOps()) if (!magerie.mesh!.apply(scratch, o)) throw new Error(magerie.mesh!.lastError())
        magerie.mesh!.apply(scratch, { op: "skeleton", joints: [] })
        magerie.mesh!.load(peekMeshForNode(WEARER)!, magerie.mesh!.toBytes(scratch)!)
        magerie.mesh!.release(scratch)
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
        pressKey("`", "Backquote", 0, { expectTaken: true })
        pressKey("1", "Digit1", 0, { expectTaken: true })
        settle()
    }

    const skeletonId = () => skeletonForNode(SKELETON_NODE)!
    const jointId = (name: string) => {
        const j = (magerie.mesh!.info(skeletonId())!.skeleton ?? []).find(x => x.name === name)
        if (!j) throw new Error(`no joint ${name}`)
        return j.id
    }
    const undoSteps = () => host.log!.getState().undoCount
    const viewport = () => getRect("mesh-editor-viewport")
    const controls = (): NonNullable<NonNullable<MeshViewState["joints"]>["controls"]> => state().joints!.controls ?? []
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
    /** The frame on the timeline's playhead. */
    const frameShown = () => Number(getText("skeleton-timeline-playhead-frame"))
    /** Scrubs the timeline's ruler to `frame` (the ruler maps frames inside an 8 pt pad, as the band does). */
    function scrubTo(frame: number, length = keyedNow()[0].frames - 1): void {
        const ruler = getRect("skeleton-timeline-ruler")
        const pad = 8
        const x = ruler.x + pad + (frame / length) * (ruler.width - 2 * pad)
        const y = ruler.y + ruler.height / 2
        pointerSequence([{ type: "down", x, y, button: 0, buttons: 1 }, { type: "up", x, y, button: 0, buttons: 0 }])
        settle()
    }
    const keyedNow = () => magerie.mesh!.keyedClips(skeletonId()) ?? []
    const handFrames = () => keyedNow()[0]?.controls.find(c => c.control === "hand.L.ik")?.frames ?? []

    test("Animate shows the timeline with New Clip; New Clip keys the pose at frame 0, one step; the timeline names the clip and holds a row a limb", () => {
        posable()
        animate()
        expectElement("skeleton-timeline").toBeVisible()
        expectElement("skeleton-timeline-new-clip").toBeVisible()
        expectElement("skeleton-timeline").toBeInsideOf("mesh-editor")
        expect(keyedNow()).toEqual([])
        // Animate opens framed between the title bar and its New Clip pill;
        // a clip opening (the timeline grows) frames again, as A does.
        const framedBetweenBars = (bottom: number) => {
            for (const c of ["foot.L.ik", "foot.R.ik"]) expect(onControl(c).y, `${c} clear of the dock`).toBeLessThan(bottom - 8)
            expect(onControl("head").y, "the head clear of the title bar").toBeGreaterThan(viewport().y + TITLEBAR_PILLS_BOTTOM + 8)
        }
        framedBetweenBars(getRect("skeleton-timeline-new-clip").y)
        const steps = undoSteps()
        click("skeleton-timeline-new-clip")
        settle()
        framedBetweenBars(getRect("skeleton-timeline").y)
        // One step on the board (the skeleton and its wearer wearing it again):
        // one undo takes the clip away, one redo brings it back.
        expect(undoSteps()).toBe(steps + 2)
        host.log!.undo()
        settle()
        expect(keyedNow()).toEqual([])
        host.log!.redo()
        settle()
        expect(keyedNow().map(c => c.name)).toEqual(["clip1"])
        expect(getText("skeleton-timeline-clip")).toBe("clip1")
        expectElement("skeleton-timeline-clip").toMeetWCAG("AA")
        expect(frameShown()).toBe(0)
        // A row a limb, its keys under it.
        expectElement("skeleton-timeline-row-arms.L").toBeVisible()
        expectElement("skeleton-timeline-row-legs.L").toBeVisible()
        expect(auditLayout("skeleton-timeline").filter(i => i.severity === "error")).toHaveLength(0)
        // The card stands over the timeline, not under it.
        expectElement("skeleton-editor-card").toBeVisible()
        expect(getRect("skeleton-editor-card").y + getRect("skeleton-editor-card").height).toBeLessThan(getRect("skeleton-timeline").y)
        expectElement("skeleton-timeline-label-arms.L").toMeetWCAG("AA")
        // The ruler's end label reads inside the band, not cut at its edge.
        const ruler = getRect("skeleton-timeline-ruler"), end = getRect("skeleton-timeline-tick-60")
        expect(end.x + end.width).toBeLessThanOrEqual(ruler.x + ruler.width)
        for (let f = 50; f < 60; f++) {
            if (!elementExists(`skeleton-timeline-tick-${f}`)) continue
            const r = getRect(`skeleton-timeline-tick-${f}`)
            expect(r.x + r.width).toBeLessThan(end.x - 20)
        }
        // The clip's name sits on the header's line, beside its arrow.
        const name = getRect("skeleton-timeline-clip"), arrow = getRect("skeleton-timeline-clip-menu")
        expect(Math.abs(name.y + name.height / 2 - (arrow.y + arrow.height / 2))).toBeLessThan(1.5)
        expect(arrow.x - (name.x + name.width)).toBeLessThan(20)
        // A frames the body between the title bar's pills and the timeline:
        // the feet's squares clear of the one, the head's control of the other.
        pressKey("a", "KeyA", 0, { expectTaken: true })
        settle()
        const top = getRect("skeleton-timeline").y
        for (const c of ["foot.L.ik", "foot.R.ik"]) expect(onControl(c).y).toBeLessThan(top - 8)
        expect(onControl("head").y).toBeGreaterThan(viewport().y + TITLEBAR_PILLS_BOTTOM + 8)
    })

    test("a drag on the hand's square at frame 20 keys it there, one step; the body holds the new place at 20 and the old at 0; play runs between; Cmd+Z takes the key back", () => {
        posable()
        animate()
        // The left arm in IK (its card's switch: the square picked), then a clip.
        clickIn(onControl("forearm.L"))
        settle()
        click("skeleton-editor-ikfk-ik")
        settle()
        click("skeleton-timeline-new-clip")
        settle()
        expect(handFrames()).toEqual([0])
        const keptHand = () => magerie.mesh!.controlPose(skeletonId())!.find(v => v.control === "hand.L.ik")?.move ?? [0, 0, 0]
        const kept = keptHand()
        scrubTo(20)
        expect(frameShown()).toBe(20)
        const hand0 = jointOnScreen("hand.L")
        pressKey("w", "KeyW", 0, { expectTaken: true })
        settle()
        const steps = undoSteps()
        const from = findHandle("y", 60)
        pointerSequence([{ type: "down", x: from.x, y: from.y, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y - 50, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y - 90, button: 0, buttons: 1 }])
        settle()
        expect(jointOnScreen("hand.L").y).toBeLessThan(hand0.y - 50)
        pointerSequence([{ type: "up", x: from.x, y: from.y - 90, button: 0, buttons: 0 }])
        settle()
        // One key op, one step on the board (the wearer wears it again in
        // it): a key at 20, nothing at the kept pose.
        expect(undoSteps()).toBe(steps + 2)
        expect(handFrames()).toEqual([0, 20])
        expect(keptHand()).toEqual(kept)
        // Undo names what the person did, not the wearer's re-wear under it.
        expect(host.log!.getState().undoLabel).toBe("Key Left Hand")
        const hand20 = jointOnScreen("hand.L")
        expect(hand20.y).toBeLessThan(hand0.y - 50)
        // The board and the Scene see it: the live pose is the clip's at 20.
        expect(magerie.mesh!.livePose(SKELETON_NODE) !== null).toBe(true)
        scrubTo(0)
        expect(Math.hypot(jointOnScreen("hand.L").x - hand0.x, jointOnScreen("hand.L").y - hand0.y)).toBeLessThan(1.5)
        // Play: the frame runs on, the hand on its way up between 0 and 20.
        click("skeleton-timeline-transport-play")
        advanceFrames(20)
        settle()
        click("skeleton-timeline-transport-play")
        settle()
        const playedTo = frameShown()
        expect(playedTo).toBeGreaterThan(3)
        if (playedTo < 20) expect(jointOnScreen("hand.L").y).toBeLessThan(hand0.y - 1)
        // Cmd+Z: the key goes in one step.
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(handFrames()).toEqual([0])
    })

    test("an imported clip opens from the clip menu over its edit: the first rotate in the view makes Layer 1 and keys it at the playhead (one step, the clip's own keys untouched); Add Layer adds Layer 2; mute and weight on the layer's row; the Time row's key mark pins the playhead", () => {
        posable()
        const sk = skeletonId()
        // A clip the editor does not key: the left forearm about z, 0 to 0.6 rad over 30 frames.
        if (!magerie.mesh!.apply(sk, { op: "clip", name: "Reach", fps: 30, rotations: { "forearm.L": Array.from({ length: 31 }, (_, f) => aboutZ(f * 0.02)) } })) throw new Error(magerie.mesh!.lastError())
        settle()
        animate()
        expect(getText("skeleton-timeline-empty")).toBe("Pick a clip, or New Clip keys this pose at frame 0.")
        click("skeleton-timeline-clip-menu")
        settle()
        pickRow("Reach")
        expect(getText("skeleton-timeline-clip")).toBe("Reach")
        expectElement("skeleton-timeline-row-time").toBeVisible()
        expect(getText("skeleton-timeline-label-time")).toBe("Time")
        const reach = () => magerie.mesh!.info(sk)!.clips!.find(c => c.name === "Reach")!
        const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)
        // The view shows the clip: the forearm swings between 0 and 30.
        const hand0 = jointOnScreen("hand.L")
        scrubTo(30, 30)
        expect(frameShown()).toBe(30)
        const hand30 = jointOnScreen("hand.L")
        expect(gap(hand30, hand0)).toBeGreaterThan(4)
        // No layer yet: the forearm picks and its gizmo shows all the same.
        clickIn(onControl("forearm.L"))
        settle()
        pressKey("e", "KeyE", 0, { expectTaken: true })
        settle()
        expect(state().joints!.selected).toEqual([jointId("forearm.L")])
        const elbow = jointOnScreen("forearm.L")
        expect(Math.hypot(state().pivot!.x + viewport().x - elbow.x, state().pivot!.y + viewport().y - elbow.y)).toBeLessThan(1.5)
        const rotate = () => {
            const from = findHandle("z", 70)
            pointerSequence([{ type: "down", x: from.x, y: from.y, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y + 20, button: 0, buttons: 1 }, { type: "move", x: from.x, y: from.y + 45, button: 0, buttons: 1 }])
            settle()
            pointerSequence([{ type: "up", x: from.x, y: from.y + 45, button: 0, buttons: 0 }])
            settle()
        }
        expect(reach().edit).toBe(undefined)
        // The first rotate makes "Layer 1" and keys it at 30: one step, the hand moved off the clip's.
        let steps = undoSteps()
        rotate()
        expect(undoSteps()).toBe(steps + 2)
        expect(host.log!.getState().undoLabel).toContain("Layer 1")
        expect(reach().edit!.layers.map(l => l.name)).toEqual(["Layer 1"])
        const keyed = reach().edit!.layers[0].joints
        expect(keyed.map(j => j.name)).toContain("forearm.L")
        expect(keyed.find(j => j.name === "forearm.L")!.frames).toEqual([30])
        const hand30Keyed = jointOnScreen("hand.L")
        expect(gap(hand30Keyed, hand30)).toBeGreaterThan(4)
        // Its row opens with weight and mute on it, the elbow's key under it.
        expectElement("skeleton-timeline-row-layer:Layer 1").toBeVisible()
        expect(getText("skeleton-timeline-label-layer:Layer 1")).toBe("Layer 1")
        expectElement("skeleton-timeline-label-layer:Layer 1").toMeetWCAG("AA")
        expectElement("skeleton-timeline-weight-Layer 1").toBeInsideOf("skeleton-timeline-row-layer:Layer 1")
        expectElement("skeleton-timeline-mute-Layer 1").toBeInsideOf("skeleton-timeline-row-layer:Layer 1")
        expect(getText("skeleton-timeline-weight-Layer 1-text")).toBe("100%")
        expectElement("skeleton-timeline-weight-Layer 1-text").toMeetWCAG("AA")
        expectElement("skeleton-timeline-row-layer:Layer 1:" + jointId("forearm.L")).toBeVisible()
        expect(auditLayout("skeleton-timeline").filter(i => i.severity === "error")).toHaveLength(0)
        // Cmd+Z: the layer and its key go together.
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(reach().edit).toBe(undefined)
        expect(gap(jointOnScreen("hand.L"), hand30)).toBeLessThan(0.5)
        expect(elementExists("skeleton-timeline-row-layer:Layer 1")).toBe(false)
        // The same rotate again, to go on with it.
        rotate()
        expect(reach().edit!.layers.map(l => l.name)).toEqual(["Layer 1"])
        expect(gap(jointOnScreen("hand.L"), hand30Keyed)).toBeLessThan(0.5)
        // Add Layer (the clip menu's): one step, "Layer 2" on top with its row.
        steps = undoSteps()
        click("skeleton-timeline-clip-menu")
        settle()
        pickRow("Add Layer")
        expect(undoSteps()).toBe(steps + 2)
        expect(reach().edit!.layers.map(l => l.name)).toEqual(["Layer 1", "Layer 2"])
        expectElement("skeleton-timeline-row-layer:Layer 2").toBeVisible()
        expect(gap(jointOnScreen("hand.L"), hand30Keyed)).toBeLessThan(0.5)
        // Mute: the clip's own pose again, so its keys were never touched; one step.
        steps = undoSteps()
        click("skeleton-timeline-mute-Layer 1")
        settle()
        expect(undoSteps()).toBe(steps + 2)
        expect(reach().edit!.layers[0].muted).toBe(true)
        expect(gap(jointOnScreen("hand.L"), hand30)).toBeLessThan(0.5)
        click("skeleton-timeline-mute-Layer 1")
        settle()
        expect(gap(jointOnScreen("hand.L"), hand30Keyed)).toBeLessThan(0.5)
        // Weight 50%, typed: the hand halfway, near enough, between the two.
        click("skeleton-timeline-weight-Layer 1")
        clearInput("property-number-edit")
        type("property-number-edit", "50")
        pressKey("Enter", "Enter")
        settle()
        expect(reach().edit!.layers[0].weight).toBeCloseTo(0.5, 4)
        // The field holds the keys after Enter (fieldKeys.tsx); Escape lets go, so Cmd+Z is the board's again.
        pressKey("Escape", "Escape")
        settle()
        const half = jointOnScreen("hand.L")
        expect(gap(half, hand30)).toBeGreaterThan(1)
        expect(gap(half, hand30Keyed)).toBeGreaterThan(1)
        // The Time row's key mark pins the playhead's moment: nothing moves.
        scrubTo(15, 30)
        const hand15 = jointOnScreen("hand.L")
        click("skeleton-timeline-key-time")
        settle()
        expect(reach().edit!.pins).toEqual([{ from: 0.5, to: 0.5 }])
        expect(gap(jointOnScreen("hand.L"), hand15)).toBeLessThan(0.5)
        // Cmd+Z takes the pin back, then the weight.
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(reach().edit!.pins).toEqual([])
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(reach().edit!.layers[0].weight).toBe(1)
    })

    test("Build lets the clip go: the body back in the kept pose, the live pose cleared; Animate again opens the clip at frame 0", () => {
        posable()
        animate()
        click("skeleton-timeline-new-clip")
        settle()
        magerie.mesh!.apply(skeletonId(), { op: "key", clip: "clip1", at: 10, set: [{ joint: "forearm.L", turn: [0, 0, 0.5, 0.866] }] })
        settle()
        scrubTo(10)
        expect(magerie.mesh!.livePose(SKELETON_NODE) !== null).toBe(true)
        pressKey("Tab", "Tab", 0, { expectTaken: true })
        settle()
        expect(state().joints!.view).toBe("build")
        expect(magerie.mesh!.livePose(SKELETON_NODE)).toBe(null)
        expect(elementExists("skeleton-timeline")).toBe(false)
        animate()
        expect(getText("skeleton-timeline-clip")).toBe("clip1")
        expect(frameShown()).toBe(0)
    })

    test("Done in a clip lets it go too: the board's body back in the kept pose, the live pose cleared", () => {
        posable()
        animate()
        click("skeleton-timeline-new-clip")
        settle()
        magerie.mesh!.apply(skeletonId(), { op: "key", clip: "clip1", at: 10, set: [{ joint: "forearm.L", turn: [0, 0, 0.5, 0.866] }] })
        settle()
        scrubTo(10)
        expect(magerie.mesh!.livePose(SKELETON_NODE) !== null).toBe(true)
        click("mesh-editor-done")
        settle()
        finishMotion()
        expect(elementExists("mesh-editor")).toBe(false)
        expect(magerie.mesh!.livePose(SKELETON_NODE)).toBe(null)
    })

    test("Delete takes the selected key, one step; Shift+R in a clip keys rest at the playhead; the clip's menu renames it and sets its length", () => {
        posable()
        animate()
        click("skeleton-timeline-new-clip")
        settle()
        magerie.mesh!.apply(skeletonId(), { op: "key", clip: "clip1", at: 20, set: [{ joint: "forearm.L", turn: [0, 0, 0.5, 0.866] }] })
        click("skeleton-timeline-new-clip")
        settle()
        click("skeleton-timeline-clip-menu")
        settle()
        pickRow("clip1")
        expect(getText("skeleton-timeline-clip")).toBe("clip1")
        const forearm = () => keyedNow().find(c => c.name === "clip1")!.joints.find(j => j.name === "forearm.L")!.frames
        expect(forearm()).toEqual([0, 20])
        // The left arm's key at 20 clicked (its row folded: every key under
        // it at 20, the forearm's), then Delete.
        const row = getRect("skeleton-timeline-row-arms.L")
        const band = getRect("skeleton-timeline-ruler")
        const x = band.x + 8 + (20 / 60) * (band.width - 16)
        pointerSequence([{ type: "down", x, y: row.y + row.height / 2, button: 0, buttons: 1 }, { type: "up", x, y: row.y + row.height / 2, button: 0, buttons: 0 }])
        settle()
        const steps = undoSteps()
        pressKey("Delete", "Delete", 0, { expectTaken: true })
        settle()
        expect(forearm()).toEqual([0])
        expect(undoSteps()).toBeGreaterThan(steps)
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(forearm()).toEqual([0, 20])
        // Shift+R at 20 with the forearm picked: a rest key there.
        scrubTo(20)
        clickIn(onControl("forearm.L"))
        settle()
        pressKey("r", "KeyR", magerie.Modifier.Shift, { expectTaken: true })
        settle()
        const at20 = magerie.mesh!.keyedPose(skeletonId(), "clip1", 20)!
        const at0 = magerie.mesh!.keyedPose(skeletonId(), "clip1", 0)!
        const hand = jointId("hand.L")
        const index = (magerie.mesh!.info(skeletonId())!.skeleton ?? []).findIndex(j => j.id === hand)
        expect(dist(place(at20, index), place(at0, index))).toBeLessThan(1e-3)
        // Rename in place, then Length 3 s.
        click("skeleton-timeline-clip-menu")
        settle()
        pickRow("Rename Clip")
        expectElement("skeleton-timeline-clip-name").toBeVisible()
        clearInput("skeleton-timeline-clip-name")
        type("skeleton-timeline-clip-name", "wave")
        pressKey("Enter", "Enter", 0)
        settle()
        expect(getText("skeleton-timeline-clip")).toBe("wave")
        expect(keyedNow().map(c => c.name).sort()).toEqual(["clip2", "wave"])
        click("skeleton-timeline-clip-menu")
        settle()
        pickRow("Length", "3 s")
        expect(keyedNow().find(c => c.name === "wave")!.frames).toBe(91)
        expect(getText("skeleton-timeline-counter").endsWith("/ 90")).toBe(true)
    })

    test("a right-click on a key mark offers Linear, Smooth and Hold; Hold makes the keys under it Hold, one step, and draws the mark square; Cmd+Z takes it back", () => {
        posable()
        animate()
        click("skeleton-timeline-new-clip")
        settle()
        magerie.mesh!.apply(skeletonId(), { op: "key", clip: "clip1", at: 20, set: [{ joint: "forearm.L", turn: [0, 0, 0.5, 0.866] }] })
        // A second clip and back to clip1: the dock reads the key at 20.
        click("skeleton-timeline-new-clip")
        settle()
        click("skeleton-timeline-clip-menu")
        settle()
        pickRow("clip1")
        const eases = () => keyedNow().find(c => c.name === "clip1")!.joints.find(j => j.name === "forearm.L")!.eases
        expect(eases()).toEqual([1, 1])
        // The left arm's mark at 20 (its row folded: the forearm's key under it).
        const band = getElement("skeleton-timeline-band") as unknown as { getScreenRect(): { x: number; y: number }; frameX(f: number): number; rowCenterY(id: string): number }
        const r = band.getScreenRect()
        const mark = { x: r.x + band.frameX(20), y: r.y + band.rowCenterY("arms.L") }
        expect(band.rowCenterY("arms.L")).toBeGreaterThan(0)
        // Outside a round mark, inside a square one (KeyBandElement Shape).
        const k = Math.min(getRect("skeleton-timeline-row-arms.L").height * 0.28, 6) + 3.5
        const corner = () => pixelAt(Math.round(mark.x + 0.72 * k), Math.round(mark.y + 0.72 * k))
        const bright = (p: { r: number; g: number; b: number }) => Math.max(p.r, p.g, p.b)
        expect(openMenu(mark)).toEqual(["Linear", "Smooth", "Hold"])
        expect(bright(corner()), "a round mark leaves the corner dark").toBeLessThan(90)
        const steps = undoSteps()
        pickRow("Hold")
        expect(eases()).toEqual([1, 2])
        expect(undoSteps()).toBeGreaterThan(steps)
        expect(bright(corner()), "a Hold mark is square").toBeGreaterThan(120)
        // The menu checks the ease the keys have now.
        expect(openMenu(mark)).toEqual(["Linear", "Smooth", "Hold"])
        pickRow("Linear")
        expect(eases()).toEqual([1, 0])
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(eases()).toEqual([1, 2])
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(eases()).toEqual([1, 1])
        expect(bright(corner())).toBeLessThan(90)
        // A right-click off any key opens no menu.
        expect(openMenu({ x: r.x + band.frameX(40), y: mark.y })).toEqual([])
    })

    test("renaming a clip a Scene plays carries to the Scene's block, in the same step; undo and redo take both", () => {
        posable(true)
        animate()
        click("skeleton-timeline-new-clip")
        settle()
        // The Scene holds the Rig's character on its first input and plays clip1 on it.
        const sceneId = sceneForNode(SCENE_NODE)!
        const snap = magerie.mesh!.snapshot(peekMeshForNode(WEARER)!)!
        snaps.push(snap)
        expect(magerie.scene!.setWired(sceneId, [{ port: "in-object-1", name: "Rig", mesh: snap, albedos: [] }])).toBe(true)
        const rows = magerie.scene!.objects(sceneId)!
        expect(rows.length).toBe(1)
        const object = rows[0].id
        expect(magerie.scene!.addClipBlock(sceneId, { object, clip: "clip1", start: 0, length: 1 })).toBeGreaterThan(0)
        const plays = () => (magerie.scene!.clipBlocks(sceneId) ?? []).map(b => b.clip)
        expect(plays()).toEqual(["clip1"])
        click("skeleton-timeline-clip-menu")
        settle()
        pickRow("Rename Clip")
        clearInput("skeleton-timeline-clip-name")
        type("skeleton-timeline-clip-name", "walk")
        pressKey("Enter", "Enter", 0)
        settle()
        expect(keyedNow().map(c => c.name)).toEqual(["walk"])
        expect(plays()).toEqual(["walk"])
        expect(host.log!.getState().undoLabel).toBe("Rename clip1 to walk")
        // One undo takes both back; one redo brings both.
        host.log!.undo()
        settle()
        expect(keyedNow().map(c => c.name)).toEqual(["clip1"])
        expect(plays()).toEqual(["clip1"])
        host.log!.redo()
        settle()
        expect(keyedNow().map(c => c.name)).toEqual(["walk"])
        expect(plays()).toEqual(["walk"])
    })
})
