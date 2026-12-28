// Clip edits (src/core/mesh/anim/ClipEdit.h): Retime pins and Layers of
// additive keys over any clip, its own keys untouched (the mg-retarget plan's
// P1). The ops from a plain script on a four-joint arm whose clip swings the
// upper joint from 0 to 90 degrees in a second; then the file, a removed
// joint, a keyed clip's rename, the clip op replacing a clip, and poseLayers'
// per-play overrides (what a Scene component returns).

import { describeIf, test, expect, afterEach } from "./framework"
import type { MeshOp, MeshOpOutcome } from "../src/magerie"

type P = [number, number, number]
type Q = [number, number, number, number]

const DEG = Math.PI / 180
const aboutZ = (degrees: number): Q => [0, 0, Math.sin(degrees * DEG / 2), Math.cos(degrees * DEG / 2)]

const made: string[] = []
function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}
function op(id: string, o: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, o)
    if (!out) throw new Error(`${o.op}: ${magerie.mesh!.lastError()}`)
    return out
}
/** The op refused: null back, and lastError says why. */
function refused(id: string, o: MeshOp): string {
    expect(magerie.mesh!.apply(id, o)).toBe(null)
    return magerie.mesh!.lastError()
}
function cleanup(): void {
    for (const id of made.splice(0)) magerie.mesh!.release(id)
}

/** An arm up the y axis: Base, Upper (turned by the clip), Lower, Tip. The
 *  clip "swing" turns Upper about z from 0 to 90 degrees over 1 s at 10 fps,
 *  with a mark "hit" at 0.5 s. */
function arm(): string {
    const id = engine()
    op(id, { op: "skeleton", joints: [
        { name: "Base", at: [0, 0, 0] },
        { name: "Upper", parent: "Base", at: [0, 1, 0] },
        { name: "Lower", parent: "Upper", at: [0, 2, 0] },
        { name: "Tip", parent: "Lower", at: [0, 3, 0] },
    ] })
    op(id, { op: "clip", name: "swing", fps: 10, markers: { hit: 0.5 },
        rotations: { Upper: Array.from({ length: 11 }, (_, f) => aboutZ(f * 9)) } })
    return id
}

const index = (id: string, name: string) => magerie.mesh!.info(id)!.skeleton!.findIndex(j => j.name === name)
const jointId = (id: string, name: string) => magerie.mesh!.info(id)!.skeleton!.find(j => j.name === name)!.id
const clipInfo = (id: string, name: string) => magerie.mesh!.info(id)!.clips!.find(c => c.name === name)!
function place(joints: Float32Array, j: number): P {
    return [joints[j * 16 + 12], joints[j * 16 + 13], joints[j * 16 + 14]]
}
/** Upper's swing in degrees, from where Lower sits around it in world. */
function swingOf(id: string, joints: Float32Array): number {
    const a = place(joints, index(id, "Upper")), b = place(joints, index(id, "Lower"))
    return Math.atan2(-(b[0] - a[0]), b[1] - a[1]) / DEG
}
function swing(id: string, clip: string, time: number): number {
    const pose = magerie.mesh!.posed(id, clip, time)
    if (!pose) throw new Error(magerie.mesh!.lastError())
    return swingOf(id, pose.joints)
}
function layered(id: string, clip: string, time: number, edits?: object): number | null {
    const pose = magerie.mesh!.poseLayers(id, [{ clip, time, ...(edits ? { edits } : {}) }])
    return pose ? swingOf(id, pose.joints) : null
}

describeIf(typeof magerie !== "undefined" && !!magerie.mesh, "clip edits: retime", () => {
    afterEach(cleanup)

    test("a pin stretches the clip: its length, its frames and its marks follow, one undo step", () => {
        const id = arm()
        expect(swing(id, "swing", 0.5)).toBeCloseTo(45, 3)
        const steps = magerie.mesh!.history(id)!.undo
        op(id, { op: "retime", clip: "swing", pins: [{ from: 1, to: 2 }] })
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        const info = clipInfo(id, "swing")
        expect(info.length).toBeCloseTo(2, 5)
        expect(info.frames).toBe(21)
        expect(info.markers.hit).toBeCloseTo(1, 4)
        expect(info.edit!.sourceLength).toBeCloseTo(1, 5)
        expect(info.edit!.pins).toEqual([{ from: 1, to: 2 }])
        // Half speed throughout: the played second is the source's half.
        expect(swing(id, "swing", 1)).toBeCloseTo(45, 2)
        expect(swing(id, "swing", 2)).toBeCloseTo(90, 2)
        // Undo takes the edit away; redo brings it back.
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(clipInfo(id, "swing").length).toBeCloseTo(1, 5)
        expect(clipInfo(id, "swing").edit).toBe(undefined)
        expect(magerie.mesh!.redo(id)).toBe(true)
        expect(clipInfo(id, "swing").length).toBeCloseTo(2, 5)
    })

    test("two pins at one source moment hold its pose; the rest plays at source speed", () => {
        const id = arm()
        op(id, { op: "retime", clip: "swing", pins: [{ from: 0.5, to: 0.5 }, { from: 0.5, to: 1.5 }] })
        expect(clipInfo(id, "swing").length).toBeCloseTo(2, 4)
        for (const t of [0.5, 0.8, 1, 1.5]) expect(swing(id, "swing", t)).toBeCloseTo(45, 2)
        expect(swing(id, "swing", 2)).toBeCloseTo(90, 2)
        // Before the hold it still moves: not frozen from the start.
        expect(swing(id, "swing", 0.2)).toBeLessThan(40)
        expect(swing(id, "swing", 0.2)).toBeGreaterThan(5)
        // An empty list takes the retime away.
        op(id, { op: "retime", clip: "swing", pins: [] })
        expect(clipInfo(id, "swing").edit).toBe(undefined)
        expect(swing(id, "swing", 0.5)).toBeCloseTo(45, 3)
    })

    test("add puts a pin on the moment playing there: nothing moves until the pin does; the pins stay in order", () => {
        const id = arm()
        op(id, { op: "retime", clip: "swing", pins: [{ from: 0.5, to: 1 }] })
        const at = swing(id, "swing", 0.6)
        const steps = magerie.mesh!.history(id)!.undo
        op(id, { op: "retime", clip: "swing", add: 0.6 })
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        const pins = clipInfo(id, "swing").edit!.pins
        expect(pins.map(p => Math.round(p.to * 1000) / 1000)).toEqual([0.6, 1])
        // The new pin's source moment is the one played at 0.6 s before it came.
        expect(swing(id, "swing", 0.6)).toBeCloseTo(at, 3)
        expect(swing(id, "swing", 1)).toBeCloseTo(45, 3)
        expect(clipInfo(id, "swing").length).toBeCloseTo(1.5, 4)
        // Moving the new pin later slows what comes before it.
        op(id, { op: "retime", clip: "swing", pins: [{ from: pins[0].from, to: 0.9 }, { from: 0.5, to: 1 }] })
        expect(swing(id, "swing", 0.9)).toBeCloseTo(at, 3)
        // A clip with no pins takes one too: 0.5 s plays 0.5 s.
        const plain = arm()
        op(plain, { op: "retime", clip: "swing", add: 0.5 })
        expect(clipInfo(plain, "swing").edit!.pins).toEqual([{ from: 0.5, to: 0.5 }])
        expect(swing(plain, "swing", 0.5)).toBeCloseTo(45, 3)
        // Refused: a pin there already, past the end, or pins and add at once.
        expect(refused(plain, { op: "retime", clip: "swing", add: 0.5 })).toContain("already")
        expect(refused(plain, { op: "retime", clip: "swing", add: 3 })).toContain("add")
        expect(refused(plain, { op: "retime", clip: "swing", add: 0.3, pins: [] } as MeshOp)).toContain("retime")
    })

    test("refuses pins the clip cannot take, naming why", () => {
        const id = arm()
        const before = magerie.mesh!.info(id)!.hash
        expect(refused(id, { op: "retime", clip: "swing", pins: [{ from: 2, to: 1 }] })).toContain("retime")
        expect(refused(id, { op: "retime", clip: "swing", pins: [{ from: 0.5, to: 1 }, { from: 0.8, to: 0.9 }] })).toContain("retime")
        expect(refused(id, { op: "retime", clip: "swing", pins: [{ from: 0.8, to: 1 }, { from: 0.5, to: 1.5 }] })).toContain("retime")
        expect(refused(id, { op: "retime", clip: "swing", pins: [{ from: 0, to: 0 }] })).toContain("retime")
        expect(refused(id, { op: "retime", clip: "nothing", pins: [] })).toContain("nothing")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
    })
})

describeIf(typeof magerie !== "undefined" && !!magerie.mesh, "clip edits: layers", () => {
    afterEach(cleanup)

    test("a layer's key adds to the clip at its weight; mute, rename and remove each one undo step", () => {
        const id = arm()
        op(id, { op: "clipLayer", clip: "swing", layer: "Deepen", add: true })
        expect(clipInfo(id, "swing").edit!.layers).toEqual([{ name: "Deepen", weight: 1, muted: false, joints: [] }])
        // No keys yet: the clip plays as it was.
        expect(swing(id, "swing", 0.5)).toBeCloseTo(45, 3)
        op(id, { op: "layerKey", clip: "swing", layer: "Deepen", at: 5, set: [{ joint: "Upper", turn: aboutZ(20) }] })
        expect(swing(id, "swing", 0.5)).toBeCloseTo(65, 2)
        const joints = clipInfo(id, "swing").edit!.layers[0].joints
        expect(joints.map(j => [j.name, j.frames, j.eases])).toEqual([["Upper", [5], ["smooth"]]])
        // The clip's own keys are untouched: the source still says 45.
        op(id, { op: "clipLayer", clip: "swing", layer: "Deepen", weight: 0.5 })
        expect(swing(id, "swing", 0.5)).toBeCloseTo(55, 2)
        op(id, { op: "clipLayer", clip: "swing", layer: "Deepen", muted: true })
        expect(swing(id, "swing", 0.5)).toBeCloseTo(45, 3)
        op(id, { op: "clipLayer", clip: "swing", layer: "Deepen", muted: false, rename: "Crouch" })
        expect(clipInfo(id, "swing").edit!.layers.map(l => [l.name, l.weight, l.muted])).toEqual([["Crouch", 0.5, false]])
        expect(swing(id, "swing", 0.5)).toBeCloseTo(55, 2)
        const steps = magerie.mesh!.history(id)!.undo
        op(id, { op: "clipLayer", clip: "swing", layer: "Crouch", remove: true })
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        expect(clipInfo(id, "swing").edit).toBe(undefined)
        expect(swing(id, "swing", 0.5)).toBeCloseTo(45, 3)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(swing(id, "swing", 0.5)).toBeCloseTo(55, 2)
    })

    test("a pose key works out the change under a part weight; layers stack in order", () => {
        const id = arm()
        op(id, { op: "clipLayer", clip: "swing", layer: "One", add: true })
        op(id, { op: "layerKey", clip: "swing", layer: "One", at: 5, set: [{ joint: "Upper", turn: aboutZ(10) }] })
        op(id, { op: "clipLayer", clip: "swing", layer: "Two", add: true })
        op(id, { op: "clipLayer", clip: "swing", layer: "Two", weight: 0.5 })
        // Wanted 75 degrees at frame 5 through Two at half weight, over 55.
        op(id, { op: "layerKey", clip: "swing", layer: "Two", at: 5, pose: [{ joint: "Upper", turn: aboutZ(75) }] })
        expect(swing(id, "swing", 0.5)).toBeCloseTo(75, 2)
        // Two's change itself is 40 degrees: half is the 20 it adds.
        op(id, { op: "clipLayer", clip: "swing", layer: "Two", weight: 1 })
        expect(swing(id, "swing", 0.5)).toBeCloseTo(95, 2)
        op(id, { op: "clipLayer", clip: "swing", layer: "One", muted: true })
        expect(swing(id, "swing", 0.5)).toBeCloseTo(85, 2)
        // A muted layer takes no pose key.
        expect(refused(id, { op: "layerKey", clip: "swing", layer: "One", at: 5, pose: [{ joint: "Upper", turn: aboutZ(0) }] })).toContain("muted")
    })

    test("a key stays at its source moment when the pins move it; remove takes keys out", () => {
        const id = arm()
        op(id, { op: "clipLayer", clip: "swing", layer: "Fix", add: true })
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", at: 2, set: [{ joint: "Upper", turn: aboutZ(10) }] })
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", at: 8, set: [{ joint: "Upper", turn: aboutZ(-10) }] })
        op(id, { op: "retime", clip: "swing", pins: [{ from: 1, to: 2 }] })
        expect(clipInfo(id, "swing").edit!.layers[0].joints[0].frames.map(f => Math.round(f * 1000) / 1000)).toEqual([4, 16])
        // Frame 16 of the played clip is source 0.8 s: 72 less the key's 10.
        expect(swing(id, "swing", 1.6)).toBeCloseTo(62, 2)
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", remove: [{ joint: "Upper", at: 4 }] })
        expect(clipInfo(id, "swing").edit!.layers[0].joints[0].frames.map(f => Math.round(f * 1000) / 1000)).toEqual([16])
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", at: 16, remove: ["Upper"] })
        expect(clipInfo(id, "swing").edit!.layers[0].joints).toEqual([])
    })

    test("move takes layer keys to other frames, each leaving before any lands; one undo step", () => {
        const id = arm()
        op(id, { op: "clipLayer", clip: "swing", layer: "Fix", add: true })
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", at: 2, set: [{ joint: "Upper", turn: aboutZ(10) }] })
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", at: 8, set: [{ joint: "Upper", turn: aboutZ(-10) }] })
        const frames = () => clipInfo(id, "swing").edit!.layers[0].joints[0].frames.map(f => Math.round(f * 1000) / 1000)
        const steps = magerie.mesh!.history(id)!.undo
        // A swap: 2 to 8 and 8 to 2 in one move, neither lost to the other.
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", move: [{ joint: "Upper", from: 2, to: 8 }, { joint: "Upper", from: 8, to: 2 }] })
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        expect(frames()).toEqual([2, 8])
        expect(swing(id, "swing", 0.2)).toBeCloseTo(18 - 10, 2)
        expect(swing(id, "swing", 0.8)).toBeCloseTo(72 + 10, 2)
        // Onto a key: it takes that key's place.
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", move: [{ joint: "Upper", from: 2, to: 8 }] })
        expect(frames()).toEqual([8])
        expect(swing(id, "swing", 0.8)).toBeCloseTo(72 - 10, 2)
        // In played frames: under a retime the key lands where it is shown.
        op(id, { op: "retime", clip: "swing", pins: [{ from: 1, to: 2 }] })
        expect(frames()).toEqual([16])
        op(id, { op: "layerKey", clip: "swing", layer: "Fix", move: [{ joint: "Upper", from: 16, to: 10 }] })
        expect(frames()).toEqual([10])
        expect(swing(id, "swing", 1)).toBeCloseTo(45 - 10, 2)
        expect(refused(id, { op: "layerKey", clip: "swing", layer: "Fix", move: [{ joint: "Upper", from: 3, to: 4 }] })).toContain("no key")
    })

    test("refuses a layer it has not, a second layer of one name and a bad entry", () => {
        const id = arm()
        expect(refused(id, { op: "clipLayer", clip: "swing", layer: "Nope", weight: 0.5 })).toContain("Nope")
        op(id, { op: "clipLayer", clip: "swing", layer: "A", add: true })
        expect(refused(id, { op: "clipLayer", clip: "swing", layer: "A", add: true })).toContain("A")
        expect(refused(id, { op: "clipLayer", clip: "swing", layer: "A", weight: 2 })).toContain("weight")
        expect(refused(id, { op: "layerKey", clip: "swing", layer: "A", at: 5, set: [{ joint: "Elbow", turn: aboutZ(1) }] })).toContain("joint")
        expect(refused(id, { op: "layerKey", clip: "swing", layer: "A", at: 50, set: [{ joint: "Upper", turn: aboutZ(1) }] })).toContain("layerKey")
    })

    test("a layer's name may hold a space; addLayer makes the layer with its first key, one undo step; the file keeps the name", () => {
        const id = arm()
        op(id, { op: "clipLayer", clip: "swing", layer: "Layer 1", add: true })
        expect(clipInfo(id, "swing").edit!.layers.map(l => l.name)).toEqual(["Layer 1"])
        for (const bad of [" Layer", "Layer ", "Layer:2", ""]) expect(refused(id, { op: "clipLayer", clip: "swing", layer: bad, add: true })).toContain("no space at either end")
        expect(refused(id, { op: "clipLayer", clip: "swing", layer: "Layer 1", rename: "Layer 1 " })).toContain("no space at either end")
        // Without addLayer, a layer the clip has not is refused.
        expect(refused(id, { op: "layerKey", clip: "swing", layer: "Layer 2", at: 5, set: [{ joint: "Upper", turn: aboutZ(20) }] })).toContain("Layer 2")
        expect(clipInfo(id, "swing").edit!.layers.length).toBe(1)
        const steps = magerie.mesh!.history(id)!.undo
        op(id, { op: "layerKey", clip: "swing", layer: "Layer 2", addLayer: true, at: 5, set: [{ joint: "Upper", turn: aboutZ(20) }] })
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        expect(clipInfo(id, "swing").edit!.layers.map(l => [l.name, l.weight, l.joints.map(j => [j.name, j.frames])])).toEqual([["Layer 1", 1, []], ["Layer 2", 1, [["Upper", [5]]]]])
        expect(swing(id, "swing", 0.5)).toBeCloseTo(65, 2)
        // addLayer on a layer the clip has keys it, nothing added.
        op(id, { op: "layerKey", clip: "swing", layer: "Layer 2", addLayer: true, at: 8, set: [{ joint: "Upper", turn: aboutZ(10) }] })
        expect(clipInfo(id, "swing").edit!.layers.map(l => l.name)).toEqual(["Layer 1", "Layer 2"])
        // The file keeps the spaced names.
        const copy = engine()
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(clipInfo(copy, "swing")).toEqual(clipInfo(id, "swing"))
        // One undo takes the second key; the next takes the layer and its key together.
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(clipInfo(id, "swing").edit!.layers[1].joints[0].frames).toEqual([5])
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(clipInfo(id, "swing").edit!.layers.map(l => l.name)).toEqual(["Layer 1"])
        expect(swing(id, "swing", 0.5)).toBeCloseTo(45, 3)
    })
})

describeIf(typeof magerie !== "undefined" && !!magerie.mesh, "clip edits: what keeps them", () => {
    afterEach(cleanup)

    function edited(): string {
        const id = arm()
        op(id, { op: "retime", clip: "swing", pins: [{ from: 0.5, to: 1 }] })
        op(id, { op: "clipLayer", clip: "swing", layer: "Deepen", add: true })
        op(id, { op: "layerKey", clip: "swing", layer: "Deepen", at: 10, set: [{ joint: "Upper", turn: aboutZ(20) }, { joint: "Tip", move: [0, 0.1, 0] }], ease: "smooth" })
        op(id, { op: "clipLayer", clip: "swing", layer: "Deepen", weight: 0.75 })
        return id
    }

    test("the file keeps the source and the edit: the copy plays the same and edits on", () => {
        const id = edited()
        const copy = engine()
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(clipInfo(copy, "swing")).toEqual(clipInfo(id, "swing"))
        for (const t of [0, 0.4, 1, 1.2, 1.5]) expect(swing(copy, "swing", t)).toBeCloseTo(swing(id, "swing", t), 4)
        // The source came through, not the bake: taking the edit away plays
        // the clip as imported.
        op(copy, { op: "retime", clip: "swing", pins: [] })
        op(copy, { op: "clipLayer", clip: "swing", layer: "Deepen", remove: true })
        expect(clipInfo(copy, "swing").length).toBeCloseTo(1, 5)
        expect(swing(copy, "swing", 0.5)).toBeCloseTo(45, 3)
    })

    test("a mesh whose edits are all taken away saves the bytes it saved before", () => {
        const id = arm()
        const before = magerie.mesh!.toBytes(id)!
        op(id, { op: "retime", clip: "swing", pins: [{ from: 1, to: 3 }] })
        op(id, { op: "clipLayer", clip: "swing", layer: "A", add: true })
        expect(new Uint8Array(magerie.mesh!.toBytes(id)!)).not.toEqual(new Uint8Array(before))
        op(id, { op: "retime", clip: "swing", pins: [] })
        op(id, { op: "clipLayer", clip: "swing", layer: "A", remove: true })
        expect(new Uint8Array(magerie.mesh!.toBytes(id)!)).toEqual(new Uint8Array(before))
    })

    test("a removed joint takes its layer keys; the rest of the edit stays", () => {
        const id = edited()
        expect(clipInfo(id, "swing").edit!.layers[0].joints.map(j => j.name)).toEqual(["Upper", "Tip"])
        op(id, { op: "removeJoints", joints: [jointId(id, "Tip")] })
        const edit = clipInfo(id, "swing").edit!
        expect(edit.layers[0].joints.map(j => j.name)).toEqual(["Upper"])
        expect(edit.pins).toEqual([{ from: 0.5, to: 1 }])
        expect(swing(id, "swing", 1)).toBeCloseTo(45 + 15, 2)
    })

    test("the clip op replacing a clip drops its edit", () => {
        const id = edited()
        op(id, { op: "clip", name: "swing", fps: 10, rotations: { Upper: [aboutZ(0), aboutZ(30)] } })
        expect(clipInfo(id, "swing").edit).toBe(undefined)
        expect(swing(id, "swing", 0.1)).toBeCloseTo(30, 3)
    })

    test("a keyed clip keeps its edit through new keys and a rename", () => {
        const id = arm()
        op(id, { op: "newClip", name: "Wave", frames: 11, fps: 10 })
        op(id, { op: "key", clip: "Wave", at: 10, set: [{ joint: "Upper", turn: aboutZ(90) }] })
        op(id, { op: "clipLayer", clip: "Wave", layer: "More", add: true })
        op(id, { op: "layerKey", clip: "Wave", layer: "More", at: 10, set: [{ joint: "Upper", turn: aboutZ(10) }] })
        expect(swing(id, "Wave", 1)).toBeCloseTo(100, 2)
        op(id, { op: "key", clip: "Wave", at: 10, set: [{ joint: "Upper", turn: aboutZ(60) }] })
        expect(swing(id, "Wave", 1)).toBeCloseTo(70, 2)
        op(id, { op: "clipSettings", clip: "Wave", name: "Wave_Big" })
        expect(clipInfo(id, "Wave_Big").edit!.layers.map(l => l.name)).toEqual(["More"])
        expect(swing(id, "Wave_Big", 1)).toBeCloseTo(70, 2)
        // The file keeps a keyed clip's edit too.
        const copy = engine()
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(swing(copy, "Wave_Big", 1)).toBeCloseTo(70, 2)
    })
})

describeIf(typeof magerie !== "undefined" && !!magerie.mesh, "clip edits: per-play overrides (poseLayers)", () => {
    afterEach(cleanup)

    test("a layer's weight or mute and other pins for one pose, never stored", () => {
        const id = arm()
        op(id, { op: "clipLayer", clip: "swing", layer: "Deepen", add: true })
        op(id, { op: "layerKey", clip: "swing", layer: "Deepen", at: 5, set: [{ joint: "Upper", turn: aboutZ(20) }] })
        op(id, { op: "clipLayer", clip: "swing", layer: "Deepen", muted: true })
        const hash = magerie.mesh!.info(id)!.hash
        expect(layered(id, "swing", 0.5)).toBeCloseTo(45, 2)
        expect(layered(id, "swing", 0.5, { layers: { Deepen: { muted: false } } })).toBeCloseTo(65, 2)
        expect(layered(id, "swing", 0.5, { layers: { Deepen: { muted: false, weight: 0.5 } } })).toBeCloseTo(55, 2)
        expect(layered(id, "swing", 1, { pins: [{ from: 1, to: 2 }] })).toBeCloseTo(45, 2)
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
        expect(layered(id, "swing", 0.5)).toBeCloseTo(45, 2)
    })

    test("override pins on a clip with no edit; [] plays an edited clip unretimed", () => {
        const id = arm()
        expect(layered(id, "swing", 1, { pins: [{ from: 1, to: 2 }] })).toBeCloseTo(45, 2)
        op(id, { op: "retime", clip: "swing", pins: [{ from: 1, to: 2 }] })
        expect(layered(id, "swing", 1)).toBeCloseTo(45, 2)
        expect(layered(id, "swing", 0.5, { pins: [] })).toBeCloseTo(45, 2)
        expect(layered(id, "swing", 1, { pins: [] })).toBeCloseTo(90, 2)
    })

    test("refuses a layer the clip has not and pins the retime op would refuse", () => {
        const id = arm()
        expect(layered(id, "swing", 0.5, { layers: { Nope: { weight: 0 } } })).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("Nope")
        expect(layered(id, "swing", 0.5, { pins: [{ from: 3, to: 1 }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("pins")
        op(id, { op: "clipLayer", clip: "swing", layer: "A", add: true })
        expect(layered(id, "swing", 0.5, { layers: { A: { weight: 3 } } })).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("weight")
    })
})
