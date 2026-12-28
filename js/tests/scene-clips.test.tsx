// Clips on the Scene's timeline (docs/design/3d-scene-model.md 5): a block
// plays a clip of a wired mesh's rig over the scene's time, the body posed
// on the CPU (mesh/anim's PoseLayers and SkinInto) and its surfaces replaced
// in the scene's view. A made arm (three joints, a bend clip) stands in for
// a body.

import { describe, test, expect, afterEach, readTexture } from "./framework"
import type { MeshOp, SceneOp } from "../src/magerie"

type P = [number, number, number]
type Q = [number, number, number, number]

const square = (y: number): P[] => [[0.1, y, 0.1], [0.1, y, -0.1], [-0.1, y, -0.1], [-0.1, y, 0.1]]
const aboutZ = (angle: number): Q => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]

/** A tube on three joints; "bend" turns the middle a quarter over one
 *  second and holds; "still" keeps the rest. */
const ARM: MeshOp[] = [
    { op: "skeleton", joints: [
        { name: "root", at: [0, 0, 0] },
        { name: "mid", parent: "root", at: [0, 0.5, 0] },
        { name: "tip", parent: "mid", at: [0, 1, 0] },
    ] },
    { op: "loft", rings: [square(0), square(0.5), square(1)], caps: "both", weights: [[["root", 1]], [["mid", 1]], [["tip", 1]]] },
    { op: "clip", name: "bend", fps: 2, rotations: { mid: [aboutZ(0), aboutZ(Math.PI / 4), aboutZ(Math.PI / 2)] } },
    { op: "clip", name: "loop-bend", fps: 2, loop: true, rotations: { mid: [aboutZ(0), aboutZ(Math.PI / 4), aboutZ(Math.PI / 2)] } },
    { op: "clip", name: "still", fps: 2, rotations: { mid: [aboutZ(0), aboutZ(0)] } },
]

const meshes: string[] = []
const scenes: string[] = []
const textures: string[] = []

function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    for (const s of scenes.splice(0)) magerie.scene!.release(s)
    for (const m of meshes.splice(0)) magerie.mesh!.release(m)
}

/** A small cube's snapshot (a prop). */
function cube(): string {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    if (!magerie.mesh!.apply(id, { op: "primitive", shape: "cube", settings: { size: 0.1 } })) throw new Error(magerie.mesh!.lastError())
    const snap = magerie.mesh!.snapshot(id)!
    meshes.push(snap)
    return snap
}

const centre = (scene: string, object: number): P => {
    const b = magerie.scene!.bounds(scene, object)!
    return [0, 1, 2].map(k => (b.min[k] + b.max[k]) / 2) as P
}
const close = (a: P, b: P, eps = 1e-3) => a.every((v, k) => Math.abs(v - b[k]) < eps)

/** A scene with the arm wired in: the scene and the arm's object id. */
function stage(): { scene: string; arm: number } {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    for (const op of ARM) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
    const snap = magerie.mesh!.snapshot(id)!
    meshes.push(snap)
    const scene = magerie.scene!.create()!
    scenes.push(scene)
    magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Arm", mesh: snap, albedos: [] }])
    const arm = magerie.scene!.objects(scene)!.find(o => o.name === "Arm")!.id
    return { scene, arm }
}

const camera = { yaw: 0, pitch: 0, distance: 3, target: [0, 0.5, 0] as P, fovY: 40 }

function picture(scene: string): Uint8Array {
    const r = magerie.scene!.render(scene, { width: 160, height: 160, supersample: 1, camera })
    if (!r) throw new Error(magerie.scene!.lastError())
    textures.push(r.textureId)
    return readTexture(r.textureId).data
}

function differing(a: Uint8Array, b: Uint8Array): number {
    let n = 0
    for (let i = 0; i < a.length; i += 4) if (a[i + 3] !== b[i + 3]) n++
    return n
}

describe("clips on the scene's timeline", () => {
    afterEach(cleanup)

    test("a block is kept with its fields; an unknown object or no length is refused", () => {
        const { scene, arm } = stage()
        const id = magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0.5, length: 1, blendIn: 0.25 })
        expect(id > 0).toBe(true)
        expect(magerie.scene!.clipBlocks(scene)).toEqual([{ id, object: arm, clip: "bend", start: 0.5, length: 1, speed: 1, blendIn: 0.25 }])
        expect(magerie.scene!.addClipBlock(scene, { object: 9999, clip: "bend", start: 0, length: 1 })).toBe(0)
        expect(magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0, length: 0 })).toBe(0)
        expect(magerie.scene!.removeClipBlock(scene, id)).toBe(true)
        expect(magerie.scene!.clipBlocks(scene)).toEqual([])
    })

    test("the arm bends in the picture as the time runs through its block, and comes back where none plays", () => {
        const { scene, arm } = stage()
        const rest = picture(scene)
        // No block: the time changes nothing.
        expect(magerie.scene!.setTime(scene, 1)).toBe(false)
        magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0, length: 2 })
        magerie.scene!.setTime(scene, 0)
        const start = picture(scene)
        expect(differing(rest, start)).toBe(0)
        expect(magerie.scene!.setTime(scene, 1)).toBe(true)
        const bent = picture(scene)
        // The upper half turned a quarter: a few hundred pixels moved.
        expect(differing(rest, bent) > 200).toBe(true)
        // Past the block: the rest pose again.
        magerie.scene!.setTime(scene, 3)
        expect(differing(rest, picture(scene))).toBe(0)
    })

    test("the exact end of a clip block draws its last key", () => {
        const { scene, arm } = stage()
        const rest = picture(scene)
        const longer = magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0.25, length: 2 })
        magerie.scene!.setTime(scene, 1.25)
        const last = picture(scene)
        expect(differing(rest, last)).toBeGreaterThan(200)
        magerie.scene!.removeClipBlock(scene, longer)
        magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0.25, length: 1 })
        magerie.scene!.setTime(scene, 0.75)
        magerie.scene!.setTime(scene, 1.25)
        expect(differing(last, picture(scene))).toBe(0)
    })

    test("a looping block wraps during playback and holds its last key at the exact end", () => {
        const { scene, arm } = stage()
        const rest = picture(scene)
        const bend = magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0, length: 2 })
        magerie.scene!.setTime(scene, 1)
        const last = picture(scene)
        expect(differing(rest, last)).toBeGreaterThan(200)
        magerie.scene!.removeClipBlock(scene, bend)
        magerie.scene!.addClipBlock(scene, { object: arm, clip: "loop-bend", start: 0, length: 2 })
        magerie.scene!.setTime(scene, 0.5)
        magerie.scene!.setTime(scene, 1)
        expect(differing(rest, picture(scene))).toBe(0)
        magerie.scene!.setTime(scene, 2)
        expect(differing(last, picture(scene))).toBe(0)
    })

    test("a block fading in starts from the block before it and ends on its own pose", () => {
        const { scene, arm } = stage()
        magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0, length: 1 })
        magerie.scene!.addClipBlock(scene, { object: arm, clip: "still", start: 1, length: 1, blendIn: 0.5 })
        magerie.scene!.setTime(scene, 0.999)
        const bent = picture(scene)
        // At the fade's start the held bend shows whole.
        magerie.scene!.setTime(scene, 1)
        expect(differing(bent, picture(scene)) < 20).toBe(true)
        // Half way the arm is between; at the fade's end it is straight.
        magerie.scene!.setTime(scene, 1.25)
        const half = picture(scene)
        magerie.scene!.setTime(scene, 1.5)
        const straight = picture(scene)
        expect(differing(bent, half) > 50).toBe(true)
        expect(differing(half, straight) > 50).toBe(true)
        magerie.scene!.setTime(scene, 5)
        expect(differing(straight, picture(scene))).toBe(0)
    })

    test("removing the last block draws the mesh as it is again", () => {
        const { scene, arm } = stage()
        const rest = picture(scene)
        const id = magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0, length: 2 })
        magerie.scene!.setTime(scene, 1)
        expect(differing(rest, picture(scene)) > 200).toBe(true)
        magerie.scene!.removeClipBlock(scene, id)
        expect(differing(rest, picture(scene))).toBe(0)
    })
})

describe("hanging from a joint", () => {
    afterEach(cleanup)

    /** The arm with a cube wired beside it, hung from the arm's tip. */
    function hung(): { scene: string; arm: number; prop: number } {
        const { scene, arm } = stage()
        const snap = magerie.scene!.objects(scene)!
        const armSnap = magerie.mesh!.snapshot(meshes[0])!
        meshes.push(armSnap)
        magerie.scene!.setWired(scene, [
            { port: "in-object-1", name: "Arm", mesh: armSnap, albedos: [] },
            { port: "in-object-2", name: "Prop", mesh: cube(), albedos: [] },
        ])
        expect(snap.length).toBe(1)
        const prop = magerie.scene!.objects(scene)!.find(o => o.name === "Prop")!.id
        expect(magerie.scene!.setParent(scene, prop, arm, "tip")).toBe(true)
        expect(magerie.scene!.setPlace(scene, prop, { position: [0, 0, 0], rotation: [0, 0, 0, 1] })).toBe(true)
        return { scene, arm, prop }
    }

    test("a prop on the tip joint stands at the tip, and follows it as the clip bends the arm", () => {
        const { scene, arm, prop } = hung()
        const armAt = magerie.scene!.objects(scene)!.find(o => o.id === arm)!.position
        // The cube stands on its own floor: its centre is 0.05 up the joint.
        expect(close(centre(scene, prop), [armAt[0], armAt[1] + 1.05, armAt[2]])).toBe(true)
        magerie.scene!.addClipBlock(scene, { object: arm, clip: "bend", start: 0, length: 2 })
        magerie.scene!.setTime(scene, 1)
        // The middle joint (half a metre up) turned a quarter about z: the tip
        // is half a metre to the -x side of it, and the cube's up turned with it.
        expect(close(centre(scene, prop), [armAt[0] - 0.55, armAt[1] + 0.5, armAt[2]])).toBe(true)
        magerie.scene!.setTime(scene, 3)
        expect(close(centre(scene, prop), [armAt[0], armAt[1] + 1.05, armAt[2]])).toBe(true)
    })

    test("a joint the rig lacks, a parent under the object, or a joint on the scene itself is refused", () => {
        const { scene, arm, prop } = hung()
        expect(magerie.scene!.setParent(scene, prop, arm, "nope")).toBe(false)
        expect(magerie.scene!.setParent(scene, arm, prop)).toBe(false)
        expect(magerie.scene!.setParent(scene, prop, null, "tip")).toBe(false)
        expect(magerie.scene!.objects(scene)!.find(o => o.id === prop)!.joint).toBe("tip")
    })

    test("the joint is saved and read back", () => {
        const { scene, prop } = hung()
        const bytes = magerie.scene!.toBytes(scene)!
        const again = magerie.scene!.create()!
        scenes.push(again)
        expect(magerie.scene!.load(again, bytes)).toBe(true)
        const row = magerie.scene!.objects(again)!.find(o => o.id === prop)!
        expect(row.joint).toBe("tip")
    })
})

describe("keys and events", () => {
    afterEach(cleanup)

    test("a position key pair moves the object between them, eased as the earlier key says, and holds outside", () => {
        const { scene, arm } = stage()
        const at = () => magerie.scene!.objects(scene)!.find(o => o.id === arm)!.position
        expect(magerie.scene!.setKey(scene, { object: arm, field: "position", time: 1, value: [0, 0, 0] })).toBe(true)
        expect(magerie.scene!.setKey(scene, { object: arm, field: "position", time: 2, value: [4, 0, 0] })).toBe(true)
        magerie.scene!.setTime(scene, 0)
        expect(at()).toEqual([0, 0, 0])
        magerie.scene!.setTime(scene, 1.5)
        expect(at()).toEqual([2, 0, 0])
        magerie.scene!.setTime(scene, 9)
        expect(at()).toEqual([4, 0, 0])
        // Smooth: a quarter of the way in time is less than a quarter of the way.
        magerie.scene!.setKey(scene, { object: arm, field: "position", time: 1, value: [0, 0, 0], ease: "smooth" })
        magerie.scene!.setTime(scene, 1.25)
        expect(at()[0] > 0 && at()[0] < 1).toBe(true)
        // Hold: the earlier value until the next key.
        magerie.scene!.setKey(scene, { object: arm, field: "position", time: 1, value: [0, 0, 0], ease: "hold" })
        magerie.scene!.setTime(scene, 1.99)
        expect(at()).toEqual([0, 0, 0])
        expect(magerie.scene!.keys(scene)!.length).toBe(2)
    })

    test("size and shown keys: a flash grows and hides on cue", () => {
        const { scene, arm } = stage()
        const row = () => magerie.scene!.objects(scene)!.find(o => o.id === arm)!
        magerie.scene!.setKey(scene, { object: arm, field: "size", time: 0, value: 1 })
        magerie.scene!.setKey(scene, { object: arm, field: "size", time: 1, value: 3 })
        magerie.scene!.setKey(scene, { object: arm, field: "shown", time: 0, value: true })
        magerie.scene!.setKey(scene, { object: arm, field: "shown", time: 1.5, value: false })
        magerie.scene!.setTime(scene, 0.5)
        expect(row().scale).toEqual([2, 2, 2])
        expect(row().shown).toBe(true)
        // Shown holds up to its next key: it never eases half way.
        magerie.scene!.setTime(scene, 1.4)
        expect(row().shown).toBe(true)
        magerie.scene!.setTime(scene, 2)
        expect(row().shown).toBe(false)
        expect(magerie.scene!.removeKey(scene, arm, "shown", 1.5)).toBe(true)
        magerie.scene!.setTime(scene, 2.1)
        expect(row().shown).toBe(true)
    })

    test("turn keys: rocked back and settled, the turn eased between keys in degrees, held outside, and the dump reads it", () => {
        const { scene, arm } = stage()
        const row = () => magerie.scene!.objects(scene)!.find(o => o.id === arm)!
        // Facing back the way it came (heading 180), then rocked 20 degrees back about x, then settled.
        expect(magerie.scene!.setKey(scene, { object: arm, field: "turn", time: 0, value: [0, 180, 0] })).toBe(true)
        expect(magerie.scene!.setKey(scene, { object: arm, field: "turn", time: 1, value: [-20, 180, 0] })).toBe(true)
        expect(magerie.scene!.setKey(scene, { object: arm, field: "turn", time: 2, value: [0, 180, 0] })).toBe(true)
        // As set's turn makes the same degrees.
        const turned = (d: [number, number, number]) => {
            const other = magerie.scene!.create()!
            scenes.push(other)
            const m = magerie.mesh!.create()!
            meshes.push(m)
            magerie.mesh!.apply(m, { op: "primitive", shape: "cube" })
            const snap = magerie.mesh!.snapshot(m)!
            meshes.push(snap)
            magerie.scene!.setWired(other, [{ port: "in-object-1", name: "C", mesh: snap, albedos: [] }])
            magerie.scene!.apply(other, { op: "set", object: "C", field: "turn", value: d })
            return magerie.scene!.objects(other)![0].rotation
        }
        const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-5) || a.every((v, i) => Math.abs(v + b[i]) < 1e-5)
        magerie.scene!.setTime(scene, 0.5)
        expect(near(row().rotation, turned([-10, 180, 0]))).toBe(true)
        magerie.scene!.setTime(scene, 1)
        expect(near(row().rotation, turned([-20, 180, 0]))).toBe(true)
        magerie.scene!.setTime(scene, 5)
        expect(near(row().rotation, turned([0, 180, 0]))).toBe(true)
        expect(magerie.scene!.keys(scene)!.filter(k => k.field === "turn").map(k => k.value)).toEqual([[0, 180, 0], [-20, 180, 0], [0, 180, 0]])
        // By op: a number is degrees about up; no value keys the turn it has now.
        expect(magerie.scene!.apply(scene, { op: "key", object: arm, field: "turn", at: 90, value: 45 })).not.toBe(null)
        expect(magerie.scene!.keys(scene)!.find(k => k.field === "turn" && Math.abs(k.time - 3) < 1e-6)!.value).toEqual([0, 45, 0])
        expect(magerie.scene!.dump(scene)!).toContain("turn keys f 0 0 180 0 | f 30 -20 180 0 | f 60 0 180 0 | f 90 0 45 0")
        expect(magerie.scene!.removeKey(scene, arm, "turn", 3)).toBe(true)
        expect(magerie.scene!.apply(scene, { op: "key", object: arm, field: "turn", at: 10, value: [1, 2] } as never)).toBe(null)
        expect(magerie.scene!.lastError()).toContain("turn degrees about up or [x, y, z] degrees")
    })

    test("events keep one time a name, in time order", () => {
        const { scene } = stage()
        expect(magerie.scene!.setEvent(scene, "hit", 1.7)).toBe(true)
        expect(magerie.scene!.setEvent(scene, "release", 0.533)).toBe(true)
        expect(magerie.scene!.events(scene)).toEqual([{ name: "release", time: 0.533 }, { name: "hit", time: 1.7 }])
        magerie.scene!.setEvent(scene, "release", 2)
        expect(magerie.scene!.events(scene)!.map(e => e.name)).toEqual(["hit", "release"])
        expect(magerie.scene!.removeEvent(scene, "hit")).toBe(true)
        expect(magerie.scene!.setEvent(scene, "", 1)).toBe(false)
    })
})

describe("the ops and the dump", () => {
    afterEach(cleanup)

    /** The arm and a prop, wired; ops only from here, by name. */
    function opsStage(): string {
        const { scene } = stage()
        const arm = magerie.scene!.objects(scene)!.find(o => o.name === "Arm")!
        const snap = magerie.mesh!.snapshot(meshes[meshes.length - 2])!
        meshes.push(snap)
        magerie.scene!.setWired(scene, [
            { port: "in-object-1", name: "Arm", mesh: snap, albedos: [] },
            { port: "in-object-2", name: "Ball", mesh: cube(), albedos: [] },
        ])
        expect(magerie.scene!.objects(scene)!.find(o => o.name === "Arm")!.id).toBe(arm.id)
        return scene
    }
    const apply = (scene: string, op: SceneOp) => {
        const r = magerie.scene!.apply(scene, op)
        if (!r) throw new Error(magerie.scene!.lastError())
        return r
    }

    test("a small cast by ops, by name, in frames; the dump reads it back", () => {
        const scene = opsStage()
        apply(scene, { op: "set", object: "Arm", field: "turn", value: 90 })
        apply(scene, { op: "set", object: "Arm", field: "turn", value: 0 })
        apply(scene, { op: "parent", object: "Ball", hangsFrom: "Arm:tip" })
        apply(scene, { op: "set", object: "Ball", field: "position", value: [0, 0.1, 0] })
        // bend is 1 s: 30 frames at 30, its length taken from the clip.
        const block = apply(scene, { op: "play", object: "Arm", clip: "bend", at: 12, blendIn: 3 })
        expect(block.start).toBe(0.4)
        expect(Math.abs(block.length! - 1) < 1e-9).toBe(true)
        apply(scene, { op: "mark", name: "release", at: 20 })
        // A key at an event's name, with the value the field has now.
        apply(scene, { op: "set", object: "Ball", field: "size", value: 2 })
        apply(scene, { op: "key", object: "Ball", field: "size", at: "release" })
        apply(scene, { op: "key", object: "Ball", field: "size", at: 26, value: 0.5, ease: "hold" })
        // Before its first key a field holds that key: shown keys on at 0.
        apply(scene, { op: "key", object: "Ball", field: "shown", at: 0, value: true })
        apply(scene, { op: "key", object: "Ball", field: "shown", at: 30, value: false })
        expect(apply(scene, { op: "time", at: 27 }).frame).toBe(27)
        const ball = magerie.scene!.objects(scene)!.find(o => o.name === "Ball")!
        expect(ball.joint).toBe("tip")
        expect(ball.scale).toEqual([0.5, 0.5, 0.5])
        const text = magerie.scene!.dump(scene)!
        console.log(text)
        expect(text).toBe([
            "Scene  42 f at 30 (1.4 s)  now f 27",
            "  light studio",
            "#1 Arm  Mesh  at 0 0 0",
            "     plays bend f 12-42 (blend 3 f)",
            "#2   Ball  Mesh  on Arm:tip  at 0 0.1 0  size 0.5",
            "     size keys f 20 2 | f 26 0.5 hold",
            "     shown keys f 0 on | f 30 off",
            "events: release f 20",
            "",
        ].join("\n"))
        // dump as an op, of one object.
        expect(apply(scene, { op: "dump", object: "Ball" }).text!.startsWith("#2 Ball  Mesh  on Arm:tip")).toBe(true)
    })

    test("the timeline, its fps and the scene's light are saved and read back: the loaded scene plays the same", () => {
        const scene = opsStage()
        apply(scene, { op: "time", fps: 24 })
        apply(scene, { op: "set", field: "preset", value: "dusk" })
        apply(scene, { op: "set", field: "sun.heading", value: 200 })
        apply(scene, { op: "play", object: "Arm", clip: "bend", at: 6, blendIn: 2 })
        apply(scene, { op: "mark", name: "release", at: 14 })
        apply(scene, { op: "key", object: "Ball", field: "position", at: 0, value: [1, 0, 0], ease: "smooth" })
        apply(scene, { op: "key", object: "Ball", field: "position", at: "release", value: [2, 0.5, 0] })
        apply(scene, { op: "key", object: "Ball", field: "shown", at: 20, value: false })
        apply(scene, { op: "key", object: "Ball", field: "turn", at: 10, value: [0, 0, 0] })
        apply(scene, { op: "key", object: "Ball", field: "turn", at: 22, value: [15, 90, 0], ease: "smooth" })
        apply(scene, { op: "time", at: 0 })
        const bytes = magerie.scene!.toBytes(scene)!
        const again = magerie.scene!.create()!
        scenes.push(again)
        expect(magerie.scene!.load(again, bytes)).toBe(true)
        // The wired meshes are the Mesh nodes': wired again, as a document's open does.
        const rows = magerie.scene!.objects(scene)!
        // opsStage made the arm's mesh five meshes back (its two snapshots and the ball's two follow it).
        const armSnap = magerie.mesh!.snapshot(meshes[meshes.length - 5])!
        meshes.push(armSnap)
        magerie.scene!.setWired(again, [
            { port: "in-object-1", name: "Arm", mesh: armSnap, albedos: [] },
            { port: "in-object-2", name: "Ball", mesh: cube(), albedos: [] },
        ])
        expect(magerie.scene!.objects(again)!.map(o => o.id)).toEqual(rows.map(o => o.id))
        expect(magerie.scene!.clipBlocks(again)).toEqual(magerie.scene!.clipBlocks(scene))
        expect(magerie.scene!.keys(again)).toEqual(magerie.scene!.keys(scene))
        expect(magerie.scene!.events(again)).toEqual(magerie.scene!.events(scene))
        // The same scene at the same moment: dumps alike (fps 24, dusk with its sun), pictures alike.
        for (const frame of [0, 10, 14, 22]) {
            apply(scene, { op: "time", at: frame })
            apply(again, { op: "time", at: frame })
            expect(magerie.scene!.dump(again)).toBe(magerie.scene!.dump(scene))
            expect(differing(picture(again), picture(scene))).toBe(0)
        }
        const head = magerie.scene!.dump(again)!.split("\n")
        expect(head[0]).toContain("at 24")
        expect(head[1].startsWith("  light dusk: sun 200 deg")).toBe(true)
    })

    test("a failed op says why and changes nothing", () => {
        const scene = opsStage()
        const fails = (op: SceneOp, why: string) => {
            const before = magerie.scene!.dump(scene)
            expect(magerie.scene!.apply(scene, op)).toBe(null)
            expect(magerie.scene!.lastError()).toBe(why)
            expect(magerie.scene!.dump(scene)).toBe(before)
        }
        fails({ op: "set", object: "Nobody", field: "size", value: 1 }, "no object named Nobody")
        fails({ op: "play", object: "Arm", clip: "dance", at: 0 }, "Arm has no clip named dance")
        fails({ op: "play", object: "Ball", clip: "bend", at: 0 }, "Ball has no clip named bend")
        fails({ op: "key", object: "Ball", field: "size", at: "hit" }, "no event named hit")
        fails({ op: "parent", object: "Ball", hangsFrom: "Arm:wrist" }, "parent: no joint wrist in the parent's rig, or it would hang under itself")
        fails({ op: "parent", object: "Arm", hangsFrom: "Arm" }, "parent: it would hang under itself")
        fails({ op: "set", object: "Arm", field: "size", value: "big" } as unknown as SceneOp, "size takes a number")
        fails({ op: "add" } as unknown as SceneOp, "add: the Scene node's editor makes and takes Mesh objects (not yet); add takes type \"Effect\" or \"Light\"")
    })
})
