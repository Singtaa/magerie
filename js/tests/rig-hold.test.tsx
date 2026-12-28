// The hold pose (src/core/mesh/MeshRig.h ApplyHold, the hold op in
// anim/Pose.h): joints kept at their own turns over every clip, blend and the
// kept pose, so a hand holding a weapon stays a fist while a clip opens it.
// Saved with the skeleton, one undo step a change, left out of every export
// (a game holds at run time).

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOp } from "../src/magerie"
import { listSkeletonTemplates } from "../src/mesh"
import { inflate } from "../src/lottie"

type P = [number, number, number]
type Q = [number, number, number, number]

const JOINTS = [
    { name: "root", at: [0, 0, 0] as P },
    { name: "mid", parent: "root", at: [0, 0.5, 0] as P },
    { name: "tip", parent: "mid", at: [0, 1, 0] as P },
]
const aboutZ = (angle: number): Q => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]
const ring = (y: number): P[] => [[0.12, y, 0.12], [0.12, y, -0.12], [-0.12, y, -0.12], [-0.12, y, 0.12]]
const near = (a: ArrayLike<number>, b: ArrayLike<number>, e = 1e-4) => a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) < e)
const place = (world: ArrayLike<number>, joint: number): P => [world[joint * 16 + 12], world[joint * 16 + 13], world[joint * 16 + 14]]

const made: string[] = []
function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function apply(id: string, ops: MeshOp[]): void {
    for (const op of ops) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
}

/** A three-joint skeleton up y with a clip bending mid a radian about z. */
function stick(skinned = false): string {
    const id = engine()
    apply(id, [{ op: "skeleton", joints: JOINTS }])
    // A tube on the joints, for the export (no faces, no file).
    if (skinned) apply(id, [{ op: "loft", rings: [ring(0), ring(0.5), ring(1)], caps: "both", weights: [[["root", 1]], [["mid", 1]], [["tip", 1]]] }])
    apply(id, [{ op: "clip", name: "bend", fps: 2, rotations: { mid: [aboutZ(1), aboutZ(1)] } }])
    return id
}

const hold = (id: string) => magerie.mesh!.info(id)!.hold ?? []
// Where the clip's bend puts the tip: a radian about z from (0, 1, 0) about (0, 0.5, 0).
const BENT: P = [-0.5 * Math.sin(1), 0.5 + 0.5 * Math.cos(1), 0]

describe("rig hold (engine)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("hold sets joints' turns by name or id, one undo step; a repeat makes no step; clear by joint, then all", () => {
        const s = stick()
        expect(hold(s)).toEqual([])
        const out = magerie.mesh!.apply(s, { op: "hold", set: [{ joint: "mid", turn: aboutZ(0.3) }] })!
        expect(`${out.edit} ${out.label}`).toBe("true Hold Mid")
        const mid = magerie.mesh!.info(s)!.skeleton!.find(j => j.name === "mid")!
        expect(hold(s).map(h => `${h.joint} ${h.name}`)).toEqual([`${mid.id} mid`])
        expect(near(hold(s)[0].turn, aboutZ(0.3))).toBe(true)
        // A turn given unnormalised and w-negative reads back unit, w positive.
        const tip = magerie.mesh!.info(s)!.skeleton!.find(j => j.name === "tip")!.id
        const two = magerie.mesh!.apply(s, { op: "hold", set: [{ joint: tip, turn: [0, 0, -0.4, -2] }, { joint: "mid", turn: aboutZ(0.3) }] })!
        expect(two.label).toBe("Hold 2 joints")
        const len = Math.hypot(0.4, 2)
        expect(hold(s).map(h => h.name)).toEqual(["mid", "tip"])
        expect(near(hold(s)[1].turn, [0, 0, 0.4 / len, 2 / len])).toBe(true)
        const again = magerie.mesh!.apply(s, { op: "hold", set: [{ joint: "mid", turn: aboutZ(0.3) }] })!
        expect(again.edit, "the same hold again is no step").toBe(false)
        expect(magerie.mesh!.undo(s)).toBe(true)
        expect(hold(s).map(h => h.name)).toEqual(["mid"])
        expect(magerie.mesh!.redo(s)).toBe(true)
        const one = magerie.mesh!.apply(s, { op: "hold", clear: ["mid"] })!
        expect(one.label).toBe("Let go of Mid")
        expect(hold(s).map(h => h.name)).toEqual(["tip"])
        // Each clear is one step: undone, the joints held again as they were; redone, let go again.
        expect(magerie.mesh!.undo(s)).toBe(true)
        expect(hold(s).map(h => h.name)).toEqual(["mid", "tip"])
        expect(near(hold(s)[0].turn, aboutZ(0.3))).toBe(true)
        expect(magerie.mesh!.redo(s)).toBe(true)
        expect(hold(s).map(h => h.name)).toEqual(["tip"])
        const all = magerie.mesh!.apply(s, { op: "hold", clear: true })!
        expect(all.label).toBe("Let Go")
        expect(hold(s)).toEqual([])
        expect(magerie.mesh!.undo(s)).toBe(true)
        expect(hold(s).map(h => h.name)).toEqual(["tip"])
        expect(near(hold(s)[0].turn, [0, 0, 0.4 / len, 2 / len])).toBe(true)
        expect(magerie.mesh!.redo(s)).toBe(true)
        expect(hold(s)).toEqual([])
    })

    test("refused: no skeleton, an unknown joint, a bad turn, neither set nor clear, a body that wears a Skeleton node", () => {
        const bare = engine()
        expect(magerie.mesh!.apply(bare, { op: "hold", clear: true })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("hold: this mesh has no skeleton")
        const s = stick()
        expect(magerie.mesh!.apply(s, { op: "hold", set: [{ joint: "nope", turn: [0, 0, 0, 1] }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("hold: no joint nope in this skeleton")
        expect(magerie.mesh!.apply(s, { op: "hold", set: [{ joint: "mid", turn: [0, 0, 0, 0] }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("hold: a turn is [x, y, z, w], not all zero")
        expect(magerie.mesh!.apply(s, { op: "hold" } as unknown as MeshOp)).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("hold: give set: [{ joint, turn: [x, y, z, w] }, ..] or clear: [joints] or true")
        const body = engine()
        apply(body, [{ op: "skeleton", joints: JOINTS }])
        if (!magerie.mesh!.wear(body, s, "s1")) throw new Error(magerie.mesh!.lastError())
        expect(magerie.mesh!.apply(body, { op: "hold", clear: true })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("hold: this body wears a Skeleton node; hold on the Skeleton node")
        expect(hold(s)).toEqual([])
    })

    test("a held joint keeps its turn over a clip, a blend and the kept pose; let go, the clip moves it again", () => {
        const s = stick()
        expect(near(place(magerie.mesh!.posed(s, "bend", 0)!.joints, 2), BENT)).toBe(true)
        apply(s, [{ op: "hold", set: [{ joint: "mid", turn: [0, 0, 0, 1] }] }])
        expect(near(place(magerie.mesh!.posed(s, "bend", 0)!.joints, 2), [0, 1, 0]), "posed").toBe(true)
        expect(near(place(magerie.mesh!.posed(s, "bend", 0.5)!.joints, 2), [0, 1, 0]), "posed, a later frame").toBe(true)
        expect(near(place(magerie.mesh!.poseLayers(s, [{ clip: "bend", time: 0, weight: 0.5 }, { clip: null, time: 0, weight: 0.5 }])!.joints, 2), [0, 1, 0]), "a blend").toBe(true)
        apply(s, [{ op: "pose", set: [{ joint: "mid", turn: aboutZ(Math.PI / 2) }, { joint: "root", move: [0, 0.2, 0] }] }])
        // The kept pose moves the root; the hold keeps mid straight.
        expect(near(place(magerie.mesh!.keptPose(s)!, 2), [0, 1.2, 0]), "the kept pose").toBe(true)
        apply(s, [{ op: "hold", clear: true }])
        expect(near(place(magerie.mesh!.posed(s, "bend", 0)!.joints, 2), BENT)).toBe(true)
    })

    test("a held place: the joint keeps its place from its parent over the clip too; without one the clip's place stands", () => {
        const s = stick()
        apply(s, [{ op: "hold", set: [{ joint: "mid", turn: [0, 0, 0, 1] }, { joint: "tip", turn: [0, 0, 0, 1], place: [0.2, 0.4, 0] }] }])
        expect(hold(s).map(h => `${h.name} ${h.place ? h.place.map(v => v.toFixed(3)).join(",") : "-"}`)).toEqual(["mid -", "tip 0.200,0.400,0.000"])
        expect(near(place(magerie.mesh!.posed(s, "bend", 0)!.joints, 2), [0.2, 0.9, 0])).toBe(true)
        expect(near(place(magerie.mesh!.poseLayers(s, [{ clip: "bend", time: 0 }])!.joints, 2), [0.2, 0.9, 0])).toBe(true)
        expect(magerie.mesh!.apply(s, { op: "hold", set: [{ joint: "tip", turn: [0, 0, 0, 1], place: [0, 1] as unknown as [number, number, number] }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("hold: a place is [x, y, z], each within 1e6")
        // A finite double past a float (or just huge) would save as infinity and drop on reopen: refused.
        // Checked as a double, before it narrows to a float.
        for (const bad of [[1e100, 0, 0], [0, -2e6, 0], [1000000.01, 0, 0]] as P[]) {
            expect(magerie.mesh!.apply(s, { op: "hold", set: [{ joint: "tip", turn: [0, 0, 0, 1], place: bad }] }), `${bad}`).toBe(null)
            expect(magerie.mesh!.lastError()).toBe("hold: a place is [x, y, z], each within 1e6")
        }
        // Set again with no place: the place is let go.
        apply(s, [{ op: "hold", set: [{ joint: "tip", turn: [0, 0, 0, 1] }] }])
        expect(near(place(magerie.mesh!.posed(s, "bend", 0)!.joints, 2), [0, 1, 0])).toBe(true)
    })

    test("saved with the skeleton and read back; content for the hash; a removed joint's goes; the export carries none", () => {
        const s = stick(true)
        const glbFree = magerie.mesh!.toGlb(s)
        const before = magerie.mesh!.info(s)!.hash
        apply(s, [{ op: "hold", set: [{ joint: "mid", turn: aboutZ(0.4) }, { joint: "tip", turn: aboutZ(-0.2), place: [0.01, 0.5, 0] }] }])
        expect(magerie.mesh!.info(s)!.hash === before, "the hold is content").toBe(false)
        const back = engine()
        expect(magerie.mesh!.load(back, magerie.mesh!.toBytes(s)!)).toBe(true)
        expect(hold(back).map(h => h.name)).toEqual(["mid", "tip"])
        expect(near(hold(back)[0].turn, aboutZ(0.4)) && near(hold(back)[1].turn, aboutZ(-0.2))).toBe(true)
        expect(hold(back)[0].place === undefined && near(hold(back)[1].place!, [0.01, 0.5, 0])).toBe(true)
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(s)!.hash)
        expect(near(place(magerie.mesh!.posed(back, "bend", 0)!.joints, 2), place(magerie.mesh!.posed(s, "bend", 0)!.joints, 2))).toBe(true)
        // The export bakes the clips as they are: the same bytes held or not.
        const glbHeld = magerie.mesh!.toGlb(s)
        expect(glbFree !== null && glbHeld !== null).toBe(true)
        expect(near(new Uint8Array(glbHeld!.bytes), new Uint8Array(glbFree!.bytes), 0.5), "the export is the same").toBe(true)
        const tip = magerie.mesh!.info(s)!.skeleton!.find(j => j.name === "tip")!.id
        apply(s, [{ op: "removeJoints", joints: [tip] }])
        expect(hold(s).map(h => h.name)).toEqual(["mid"])
    })

    test("a saved place past the bound is read as damaged: the file opens with the hands free", () => {
        const s = stick()
        apply(s, [{ op: "hold", set: [{ joint: "tip", turn: [0, 0, 0, 1], place: [1234.5, 0, 0] }] }])
        // The .mmesh body (deflated after a 12-byte header; mesh-bad-layer.test.tsx's recipe), the place's first
        // float found by its value and made 1e30 (finite, past the bound), stored again as deflate's stored blocks.
        const file = new Uint8Array(magerie.mesh!.toBytes(s)!)
        const body = inflate(file.subarray(12), new DataView(file.buffer).getUint32(8, true))
        const want = new Uint8Array(new Float32Array([1234.5]).buffer)
        const at = body.findIndex((_, i) => want.every((b, k) => body[i + k] === b))
        expect(at >= 0, "the place is in the body").toBe(true)
        body.set(new Uint8Array(new Float32Array([1e30]).buffer), at)
        const blocks: number[] = []
        for (let i = 0; i < body.length; i += 65535) {
            const n = Math.min(65535, body.length - i)
            blocks.push(i + n >= body.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255, ...body.subarray(i, i + n))
        }
        const bytes = new Uint8Array(12 + blocks.length)
        bytes.set(file.subarray(0, 12))
        bytes.set(blocks, 12)
        const back = engine()
        expect(magerie.mesh!.load(back, bytes.buffer)).toBe(true)
        expect(magerie.mesh!.info(back)!.skeleton!.length, "the skeleton opens").toBe(3)
        expect(hold(back)).toEqual([])
    })

    test("with no clip playing, a hold alone shows: the kept pose reads it, and a view draws it as it draws a kept pose", () => {
        const s = stick(true)
        expect(magerie.mesh!.keptPose(s), "at rest, nothing kept").toBe(null)
        const view = (id: string) => {
            const out = magerie.mesh!.render(id, { width: 96, height: 96, selection: false, camera: { yaw: 0, pitch: 0, distance: 3, fovY: 40, target: [0, 0.5, 0] } } as never)
            if (!out) throw new Error(magerie.mesh!.lastError())
            const png = new Uint8Array(magerie.gpu!.encodeTextureToPng(out.textureId)!)
            magerie.gpu!.releaseTexture(out.textureId)
            return png
        }
        const atRest = view(s)
        apply(s, [{ op: "hold", set: [{ joint: "mid", turn: aboutZ(1) }] }])
        const kept = magerie.mesh!.keptPose(s)
        expect(kept !== null && near(place(kept, 2), BENT), "the kept pose has the held bend").toBe(true)
        const held = view(s)
        // The same bend kept by the pose op, no hold: the same picture.
        const posed = stick(true)
        apply(posed, [{ op: "pose", set: [{ joint: "mid", turn: aboutZ(1) }] }])
        const keptBend = view(posed)
        expect(near(held, atRest, 0.5), "the held bend is drawn, not rest").toBe(false)
        expect(near(held, keptBend, 0.5), "drawn as the kept pose draws it").toBe(true)
    })

    test("solveLimbs: a held joint in the chain keeps its turn; the IK solves the rest", () => {
        const s = stick()
        apply(s, [{ op: "hold", set: [{ joint: "mid", turn: aboutZ(0.5) }] }])
        const out = magerie.mesh!.solveLimbs(s, null, 0, [{ root: "root", mid: "mid", end: "tip", target: [0.4, 0.6, 0], pole: [1, 0.5, 0] }])!
        expect(near(relative(out.joints, 0, 1), matrixOf(aboutZ(0.5)), 1e-4), "mid's turn from root is the held one").toBe(true)
    })

    test("a stock pose's check leaves the hold out: its skin and its joints' turns are the same held or not", () => {
        const s = stick(true)
        const pose = { name: "bend", turns: { mid: [0, 0, 40] as P } }
        const skin = () => {
            const p = magerie.mesh!.posePreview(s, pose)
            if (!p) throw new Error(magerie.mesh!.lastError())
            made.push(p.mesh)
            return { at: Array.from(magerie.mesh!.arrays(p.mesh)!.positions), faults: p.faults }
        }
        const free = skin()
        apply(s, [{ op: "hold", set: [{ joint: "tip", turn: aboutZ(-1), place: [0.2, 0.4, 0] }] }])
        const held = skin()
        expect(held.faults).toBe(free.faults)
        expect(near(held.at, free.at, 1e-5), "the posed skin is the same").toBe(true)
    })
})

// Rig controls over a hold: a held joint wins over curl, spread and IK in
// every pose a view reads, and the IK/FK snap reads the pose as drawn.
describe("rig hold over the controls (engine)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    function human(): string {
        const id = engine()
        const t = listSkeletonTemplates().find(k => k.id === "humanoid")!
        apply(id, [{ op: "skeletonTemplate", joints: t.joints, height: 1.7, orient: t.orient, rotateOrder: t.rotateOrder, controls: t.controls }])
        return id
    }
    const index = (id: string, name: string) => magerie.mesh!.info(id)!.skeleton!.findIndex(j => j.name === name)
    const aboutX = (a: number): Q => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)]

    test("curl closes the hand but a held finger joint keeps its turn: the kept pose and a keyed clip's pose", () => {
        const id = human()
        const m1 = index(id, "middle1.L"), m2 = index(id, "middle2.L")
        apply(id, [{ op: "hold", set: [{ joint: "middle2.L", turn: [0, 0, 0, 1] }] }, { op: "pose", set: [{ control: "hand.L.curl", curl: 1 }] }])
        const kept = magerie.mesh!.keptPose(id)!
        // The curl still bends middle1 (the hand closes) ...
        expect(near(relative(kept, index(id, "hand.L"), m1), matrixOf([0, 0, 0, 1]), 1e-3), "middle1 curls").toBe(false)
        // ... but middle2 stays straight on it.
        expect(near(relative(kept, m1, m2), matrixOf([0, 0, 0, 1]), 1e-4), "middle2 held straight in the kept pose").toBe(true)
        apply(id, [{ op: "newClip", name: "Grip", frames: 2 }])
        const keyed = magerie.mesh!.keyedPose(id, "Grip", 0)!
        expect(near(relative(keyed, m1, m2), matrixOf([0, 0, 0, 1]), 1e-4), "and in the keyed clip's pose").toBe(true)
    })

    test("an IK arm with a held elbow: the elbow keeps its held turn", () => {
        const id = human()
        const arm = index(id, "arm.L"), forearm = index(id, "forearm.L")
        apply(id, [{ op: "hold", set: [{ joint: "forearm.L", turn: aboutX(-0.7) }] }, { op: "pose", ikfk: { control: "hand.L.ik", to: "ik" } }])
        apply(id, [{ op: "pose", set: [{ control: "hand.L.ik", move: [0.02, 0.2, 0.12] }] }])
        expect(near(relative(magerie.mesh!.keptPose(id)!, arm, forearm), matrixOf(aboutX(-0.7)), 1e-4)).toBe(true)
    })

    // The Reach setup (a re-check of 05100ea60): an IK arm moved off rest.
    function reach(): string {
        const id = human()
        apply(id, [{ op: "pose", ikfk: { control: "hand.L.ik", to: "ik" } }])
        apply(id, [{ op: "pose", set: [{ control: "hand.L.ik", move: [0.02, 0.2, 0.12] }] }])
        return id
    }
    const same = (a: ArrayLike<number>, b: ArrayLike<number>, e: number) => {
        let worst = 0
        for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]))
        return a.length === b.length && worst < e ? "same" : `off by ${worst.toFixed(5)}`
    }

    test("IK to FK over a held elbow: nothing moves, and let go, the arm is the unheld IK's, its twist too", () => {
        const id = reach()
        const free = Array.from(magerie.mesh!.keptPose(id)!)
        apply(id, [{ op: "hold", set: [{ joint: "forearm.L", turn: aboutX(-0.7) }] }])
        const held = Array.from(magerie.mesh!.keptPose(id)!)
        expect(same(held, free, 1e-4), "the hold moved the elbow").not.toBe("same")
        apply(id, [{ op: "pose", ikfk: { control: "hand.L.ik", to: "fk" } }])
        expect(same(magerie.mesh!.keptPose(id)!, held, 3e-4), "nothing moves at the switch").toBe("same")
        apply(id, [{ op: "hold", clear: true }])
        // The solve starts from the unheld limb, so its keys are the unheld IK's, twist and all.
        expect(same(magerie.mesh!.keptPose(id)!, free, 3e-4), "let go: the unheld IK arm").toBe("same")
    })

    // A re-check of a7ba86889: the snap keyed into a clip, with a held toe and a placed elbow.
    test("keyed IK to FK over a held toe: the zero-roll foot's toe keys its own turn, not the hold's", () => {
        const id = human()
        apply(id, [{ op: "pose", set: [{ control: "foot.L.ik", move: [0.02, 0.1, 0.14] }] }, { op: "newClip", name: "Toe", frames: 2 }])
        const free = Array.from(magerie.mesh!.posed(id, "Toe", 0)!.joints)
        apply(id, [{ op: "hold", set: [{ joint: "toe.L", turn: aboutX(0.6) }] }])
        const held = Array.from(magerie.mesh!.posed(id, "Toe", 0)!.joints)
        expect(same(held, free, 1e-4), "the hold turned the toe").not.toBe("same")
        apply(id, [{ op: "key", clip: "Toe", at: 0, ikfk: { control: "foot.L.ik", to: "fk" } }])
        expect(same(magerie.mesh!.posed(id, "Toe", 0)!.joints, held, 3e-4), "nothing moves at the switch").toBe("same")
        apply(id, [{ op: "hold", clear: true }])
        expect(same(magerie.mesh!.posed(id, "Toe", 0)!.joints, free, 3e-4), "let go: the toe is the clip's again").toBe("same")
    })

    test("keyed IK to FK over a placed elbow: nothing moves, and let go, the arm is the unheld IK's, saved and reopened too", () => {
        const id = reach()
        apply(id, [{ op: "newClip", name: "Reach", frames: 2 }])
        const free = Array.from(magerie.mesh!.posed(id, "Reach", 0)!.joints)
        apply(id, [{ op: "hold", set: [{ joint: "forearm.L", turn: aboutX(-0.7), place: [0.25, 0.1, 0.16] }] }])
        const held = Array.from(magerie.mesh!.posed(id, "Reach", 0)!.joints)
        apply(id, [{ op: "key", clip: "Reach", at: 0, ikfk: { control: "hand.L.ik", to: "fk" } }])
        expect(same(magerie.mesh!.posed(id, "Reach", 0)!.joints, held, 3e-4), "nothing moves at the switch").toBe("same")
        apply(id, [{ op: "hold", clear: true }])
        expect(same(magerie.mesh!.posed(id, "Reach", 0)!.joints, free, 3e-4), "let go: the unheld IK arm").toBe("same")
        const back = engine()
        expect(magerie.mesh!.load(back, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(same(magerie.mesh!.posed(back, "Reach", 0)!.joints, free, 3e-4), "reopened").toBe("same")
    })

    test("a keyed IK clip plays as the editor poses it over a hold: posed and keyedPose agree, the hold set before or after the clip", () => {
        for (const order of ["after", "before"]) {
            for (const h of [{ joint: "forearm.L", turn: aboutX(-0.7) }, { joint: "forearm.L", turn: aboutX(-0.7), place: [0.25, 0.1, 0.16] as P }]) {
                const id = reach()
                if (order === "before") apply(id, [{ op: "hold", set: [h] }])
                apply(id, [{ op: "newClip", name: "Reach", frames: 2 }])
                if (order === "after") apply(id, [{ op: "hold", set: [h] }])
                const label = `hold ${order}, ${h.place ? "placed" : "turned"}`
                expect(same(magerie.mesh!.posed(id, "Reach", 0)!.joints, magerie.mesh!.keyedPose(id, "Reach", 0)!, 2e-4), label).toBe("same")
                // Let go: both back to the unheld solve.
                apply(id, [{ op: "hold", clear: true }])
                expect(same(magerie.mesh!.posed(id, "Reach", 0)!.joints, magerie.mesh!.keyedPose(id, "Reach", 0)!, 2e-4), `${label}, let go`).toBe("same")
            }
        }
    })

    test("the IK/FK snap reads the pose as drawn: a bent FK arm with a held elbow switched to IK, nothing moves", () => {
        const id = human()
        apply(id, [{ op: "hold", set: [{ joint: "forearm.L", turn: aboutX(-0.9) }] }, { op: "pose", set: [{ joint: "arm.L", turn: aboutX(-0.6) }] }])
        const names = ["arm.L", "forearm.L", "hand.L", "index3.L"]
        const before = names.map(n => place(magerie.mesh!.keptPose(id)!, index(id, n)))
        apply(id, [{ op: "pose", ikfk: { control: "hand.L.ik", to: "ik" } }])
        const after = names.map(n => place(magerie.mesh!.keptPose(id)!, index(id, n)))
        names.forEach((n, i) => expect(near(after[i], before[i], 3e-4) ? n : `${n} moved: ${after[i]} from ${before[i]}`).toBe(n))
    })
})

/** Joint b's turn from joint a in a world pose (a 3x3, row-major): a's axes into b's. */
function relative(world: ArrayLike<number>, a: number, b: number): number[] {
    const out: number[] = []
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        let s = 0
        for (let k = 0; k < 3; k++) s += world[a * 16 + r * 4 + k] * world[b * 16 + c * 4 + k]
        out.push(s)
    }
    return out
}
/** A turn as a 3x3 (row-major). */
function matrixOf(q: Q): number[] {
    const [x, y, z, w] = q
    return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]
}
