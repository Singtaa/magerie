// A mesh's rig (docs/design/3d-character-gap.md section 11): a skeleton and
// clips as data in the mesh, and the .glb that carries them as a skin and
// animations. Every mesh a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOp, MeshOpOutcome } from "../src/magerie"

const made: string[] = []

function empty(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function run(id: string, op: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, op)
    if (out === null) throw new Error(magerie.mesh!.lastError())
    return out
}

function refusal(id: string, op: MeshOp): string {
    return magerie.mesh!.apply(id, op) === null ? magerie.mesh!.lastError() : "taken"
}

type P = [number, number, number]
type Q = [number, number, number, number]

const square = (y: number): P[] => [[0.1, y, 0.1], [0.1, y, -0.1], [-0.1, y, -0.1], [-0.1, y, 0.1]]

/** A turn of `angle` radians about +Z. */
const aboutZ = (angle: number): Q => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]

const JOINTS = [
    { name: "root", at: [0, 0, 0] as P },
    { name: "mid", parent: "root", at: [0, 0.5, 0] as P },
    { name: "tip", parent: "mid", at: [0, 1, 0] as P },
]

/** A square tube of three rings, each ring on its own joint, with the skeleton. */
function arm(): string {
    const id = empty()
    run(id, { op: "skeleton", joints: JOINTS })
    run(id, { op: "loft", rings: [square(0), square(0.5), square(1)], caps: "both", weights: [[["root", 1]], [["mid", 1]], [["tip", 1]]] })
    return id
}

interface Gltf {
    scenes: Array<{ nodes: number[] }>
    nodes: Array<{ name: string; mesh?: number; skin?: number; translation?: P; children?: number[] }>
    meshes: Array<{ primitives: Array<{ attributes: Record<string, number> }> }>
    skins?: Array<{ joints: number[]; inverseBindMatrices: number }>
    animations?: Array<{
        name: string
        channels: Array<{ sampler: number; target: { node: number; path: string } }>
        samplers: Array<{ input: number; output: number; interpolation: string }>
        extras: { fps: number; frames: number; loop: boolean; markers: Record<string, number> }
    }>
    accessors: Array<{ bufferView: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] }>
    bufferViews: Array<{ byteOffset: number; byteLength: number }>
}

/** A .glb's JSON and a reader of its accessors as rows of numbers. */
function parse(bytes: ArrayBuffer): { gltf: Gltf; rows: (accessor: number) => number[][] } {
    const view = new DataView(bytes)
    const jsonLength = view.getUint32(12, true)
    let text = ""
    for (let i = 0; i < jsonLength; i++) text += String.fromCharCode(view.getUint8(20 + i))
    const gltf = JSON.parse(text) as Gltf
    const bin = 20 + jsonLength + 8
    const width: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }
    const rows = (accessor: number) => {
        const a = gltf.accessors[accessor]
        const at = bin + gltf.bufferViews[a.bufferView].byteOffset
        const n = width[a.type]
        const out: number[][] = []
        for (let i = 0; i < a.count; i++) {
            const row: number[] = []
            for (let k = 0; k < n; k++) {
                row.push(a.componentType === 5123 ? view.getUint16(at + (i * n + k) * 2, true) : view.getFloat32(at + (i * n + k) * 4, true))
            }
            out.push(row)
        }
        return out
    }
    return { gltf, rows }
}

describe("mesh rig", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("skeleton gives the mesh its joints, read back in order with their parents", () => {
        const id = empty()
        expect(magerie.mesh!.info(id)!.skeleton).toBe(undefined)
        const out = run(id, { op: "skeleton", joints: JOINTS })
        expect(out.edit).toBe(true)
        const info = magerie.mesh!.info(id)!
        expect(info.skeleton!.map(j => j.name)).toEqual(["root", "mid", "tip"])
        expect(info.skeleton!.map(j => j.parent)).toEqual([null, "root", "mid"])
        expect(info.skeleton![1].at).toEqual([0, 0.5, 0])
        expect(info.clips).toEqual([])
    })

    test("skeleton refuses a parent named after its child, a name twice, and a joint with no place", () => {
        const id = empty()
        expect(refusal(id, { op: "skeleton", joints: [{ name: "a", parent: "b", at: [0, 0, 0] }, { name: "b", at: [0, 0, 0] }] })).toContain("not a joint named before it")
        expect(refusal(id, { op: "skeleton", joints: [{ name: "a", at: [0, 0, 0] }, { name: "a", at: [0, 1, 0] }] })).toContain("two joints are named a")
        expect(refusal(id, { op: "skeleton", joints: [{ name: "a" } as unknown as { name: string; at: P }] })).toContain("needs at")
        // A game's names keep (spaces, $), but not a quote, a backslash or a control character.
        expect(refusal(id, { op: "skeleton", joints: [{ name: "left\"arm", at: [0, 0, 0] }] })).toContain("needs a name")
        expect(refusal(id, { op: "skeleton", joints: [{ name: "left\tarm", at: [0, 0, 0] }] })).toContain("needs a name")
        expect(magerie.mesh!.info(id)!.skeleton).toBe(undefined)
    })

    test("weights name joints by name or index, and refuse one the skeleton does not have", () => {
        const id = arm()
        const el = magerie.mesh!.elements(id)!
        expect(el.verts[0].weights).toEqual([[0, 1]])
        expect(el.verts[4].weights).toEqual([[1, 1]])
        expect(el.verts[8].weights).toEqual([[2, 1]])
        run(id, { op: "weights", verts: [el.verts[4].id], weights: [["mid", 3], [2, 1]] })
        expect(magerie.mesh!.elements(id)!.verts[4].weights).toEqual([[1, 0.75], [2, 0.25]])
        expect(refusal(id, { op: "weights", verts: [el.verts[0].id], weights: [["elbow", 1]] })).toContain("one of its joints by name or index")
        expect(refusal(id, { op: "weights", verts: [el.verts[0].id], weights: [[3, 1]] })).toContain("one of its joints by name or index")
    })

    test("a skeleton in use keeps its joints first and in order; an empty one removes it and its clips", () => {
        const id = arm()
        run(id, { op: "clip", name: "bend", rotations: { mid: [aboutZ(0), aboutZ(1)] } })
        expect(refusal(id, { op: "skeleton", joints: [JOINTS[1], JOINTS[0], JOINTS[2]].map(j => ({ name: j.name, at: j.at })) })).toContain("must start with the same 3 joints")
        expect(refusal(id, { op: "skeleton", joints: JOINTS.slice(0, 2) })).toContain("must start with the same 3 joints")
        // Moved, re-parented and added to: allowed, and the clip stays.
        run(id, { op: "skeleton", joints: [JOINTS[0], { name: "mid", parent: "root", at: [0, 0.4, 0] }, { name: "tip", parent: "root", at: [0, 1, 0] }, { name: "hand", parent: "tip", at: [0, 1.2, 0] }] })
        const info = magerie.mesh!.info(id)!
        expect(info.skeleton!.map(j => j.name)).toEqual(["root", "mid", "tip", "hand"])
        expect(info.skeleton![2].parent).toBe("root")
        expect(info.clips!.map(c => c.name)).toEqual(["bend"])
        run(id, { op: "skeleton", joints: [] })
        expect(magerie.mesh!.info(id)!.skeleton).toBe(undefined)
        expect(magerie.mesh!.info(id)!.clips).toBe(undefined)
    })

    test("clip stores frames for the joints it names, replaces by name, and is removed by name", () => {
        const id = arm()
        run(id, { op: "clip", name: "wave", fps: 10, loop: true, markers: { hit: 0.2 }, rotations: { tip: [aboutZ(0), aboutZ(0.5), aboutZ(1)], mid: [aboutZ(0), aboutZ(0), aboutZ(0)] }, translations: { root: [[0, 0, 0], [0, 0.1, 0], [0, 0, 0]] } })
        let clips = magerie.mesh!.info(id)!.clips!
        expect(clips).toHaveLength(1)
        expect(clips[0].frames).toBe(3)
        expect(clips[0].fps).toBe(10)
        expect(Math.abs(clips[0].length - 0.2) < 1e-6).toBe(true)
        expect(clips[0].loop).toBe(true)
        expect(Math.abs(clips[0].markers.hit - 0.2) < 1e-6).toBe(true)
        // Tracks are listed in the skeleton's order whatever order they came in.
        expect(clips[0].rotations).toEqual(["mid", "tip"])
        expect(clips[0].translations).toEqual(["root"])
        run(id, { op: "clip", name: "idle", rotations: { root: [aboutZ(0)] } })
        run(id, { op: "clip", name: "wave", rotations: { tip: [aboutZ(0), aboutZ(1)] } })
        clips = magerie.mesh!.info(id)!.clips!
        expect(clips.map(c => c.name)).toEqual(["wave", "idle"])
        expect(clips[0].frames).toBe(2)
        expect(clips[0].loop).toBe(false)
        run(id, { op: "clip", name: "wave", remove: true })
        expect(magerie.mesh!.info(id)!.clips!.map(c => c.name)).toEqual(["idle"])
        expect(refusal(id, { op: "clip", name: "wave", remove: true })).toContain("no clip named wave")
    })

    test("clip refuses a mesh with no skeleton, an unknown joint, tracks of two lengths, a rotation of no length, a marker past the end", () => {
        const bare = empty()
        expect(refusal(bare, { op: "clip", name: "a", rotations: { root: [aboutZ(0)] } })).toContain("no skeleton yet")
        const id = arm()
        expect(refusal(id, { op: "clip", name: "a", rotations: { elbow: [aboutZ(0)] } })).toContain("no joint of that name")
        expect(refusal(id, { op: "clip", name: "a", rotations: { mid: [aboutZ(0), aboutZ(1)], tip: [aboutZ(0)] } })).toContain("every track of a clip is as long as the others")
        expect(refusal(id, { op: "clip", name: "a", rotations: { mid: [[0, 0, 0, 0]] } })).toContain("a rotation of no length")
        expect(refusal(id, { op: "clip", name: "a", fps: 10, markers: { late: 5 }, rotations: { mid: [aboutZ(0), aboutZ(1)] } })).toContain("a time in seconds inside the clip")
        expect(refusal(id, { op: "clip", name: "a" })).toContain("give rotations, translations or both")
        expect(magerie.mesh!.info(id)!.clips).toEqual([])
    })

    test("the rig is content: it changes the hash, undo takes it back, the file and the modeling ops carry it, clear drops it", () => {
        const id = empty()
        run(id, { op: "loft", rings: [square(0), square(1)], caps: "both" })
        const plain = magerie.mesh!.info(id)!.hash
        run(id, { op: "skeleton", joints: JOINTS })
        const boned = magerie.mesh!.info(id)!.hash
        expect(boned).not.toBe(plain)
        run(id, { op: "clip", name: "bend", markers: { half: 0.01 }, rotations: { mid: [aboutZ(0), aboutZ(1)] }, translations: { tip: [[0, 0.5, 0], [0, 0.6, 0]] } })
        const moving = magerie.mesh!.info(id)!.hash
        expect(moving).not.toBe(boned)

        const copy = empty()
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(magerie.mesh!.info(copy)!.hash).toBe(moving)
        expect(magerie.mesh!.info(copy)!.skeleton).toEqual(magerie.mesh!.info(id)!.skeleton)
        expect(magerie.mesh!.info(copy)!.clips).toEqual(magerie.mesh!.info(id)!.clips)

        // An op that rebuilds the mesh keeps the rig.
        const face = magerie.mesh!.elements(id)!.faces[0].id
        run(id, { op: "extrude", faces: [face], distance: 0.2 })
        expect(magerie.mesh!.info(id)!.skeleton!).toHaveLength(3)
        expect(magerie.mesh!.info(id)!.clips!).toHaveLength(1)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.info(id)!.hash).toBe(moving)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.info(id)!.hash).toBe(boned)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.info(id)!.hash).toBe(plain)
        expect(magerie.mesh!.info(id)!.skeleton).toBe(undefined)

        run(copy, { op: "clear" })
        expect(magerie.mesh!.info(copy)!.skeleton).toBe(undefined)
    })

    test("a mesh with a skeleton but no weights is written as it was before there were rigs", () => {
        const id = empty()
        run(id, { op: "loft", rings: [square(0), square(1)], caps: "both" })
        const before = new Uint8Array(magerie.mesh!.toGlb(id, "Arm")!.bytes)
        run(id, { op: "skeleton", joints: JOINTS })
        const glb = magerie.mesh!.toGlb(id, "Arm")!
        expect(glb.joints).toBe(0)
        const after = new Uint8Array(glb.bytes)
        expect(after.length).toBe(before.length)
        expect(after.every((b, i) => b === before[i])).toBe(true)
    })

    test("a glb carries the named numbers asked for, a float a vertex as _NAME, and is as it was when none is asked", () => {
        const id = empty()
        // Two triangles sharing an edge's two places but not its vertices: two parts of a merged mesh.
        run(id, { op: "build", verts: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]], faces: [[0, 1, 2], [3, 5, 4]], attributes: { prop: [0, 0, 0, 7, 7, 7], "wear.top": [0.5, 0.5, 0.5, 0.25, 0.25, 0.25] } })
        const plain = magerie.mesh!.toGlb(id, "Things")!
        // Without the ask the corners at one place weld and nothing is added.
        expect(plain.vertices).toBe(4)
        expect(Object.keys(parse(plain.bytes).gltf.meshes[0].primitives[0].attributes)).toEqual(["POSITION", "NORMAL"])
        const glb = magerie.mesh!.toGlb(id, "Things", undefined, 0, ["prop", "wear.top"])!
        expect(glb.vertices).toBe(6)
        const { gltf, rows } = parse(glb.bytes)
        const attrs = gltf.meshes[0].primitives[0].attributes
        expect(Object.keys(attrs)).toEqual(["POSITION", "NORMAL", "_PROP", "_WEAR_TOP"])
        const prop = gltf.accessors[attrs._PROP]
        expect(`${prop.type} ${prop.componentType} ${prop.count} ${prop.min} ${prop.max}`).toBe("SCALAR 5126 6 0 7")
        expect(rows(attrs._PROP).map(r => r[0])).toEqual([0, 0, 0, 7, 7, 7])
        expect(rows(attrs._WEAR_TOP).map(r => r[0])).toEqual([0.5, 0.5, 0.5, 0.25, 0.25, 0.25])
        // Each written vertex has its own part's number: the two at (1, 0, 0) differ.
        const at = rows(attrs.POSITION), part = rows(attrs._PROP)
        expect(at.map((p, i) => (p[0] === 1 && p[1] === 0 ? part[i][0] : -1)).filter(v => v >= 0)).toEqual([0, 7])
        expect(magerie.mesh!.toGlb(id, "Things", undefined, 0, ["dust"])).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("no attribute named dust")
    })

    test("the glb of a weighted mesh has a skin: a node a joint, joints and weights a vertex, inverse binds", () => {
        const id = arm()
        const glb = magerie.mesh!.toGlb(id, "Arm")!
        expect(glb.joints).toBe(3)
        expect(glb.clips).toBe(0)
        expect(glb.unweighted).toBe(0)
        const { gltf, rows } = parse(glb.bytes)
        // The mesh's node first, then a node a joint; the scene holds the mesh and the root joint.
        expect(gltf.nodes.map(n => n.name)).toEqual(["Arm", "root", "mid", "tip"])
        expect(gltf.nodes[0].skin).toBe(0)
        expect(gltf.scenes[0].nodes).toEqual([0, 1])
        expect(gltf.nodes[1].children).toEqual([2])
        expect(gltf.nodes[2].children).toEqual([3])
        expect(gltf.nodes[3].children).toBe(undefined)
        // A joint's node sits where the joint is from its parent.
        expect(gltf.nodes[2].translation).toEqual([0, 0.5, 0])
        expect(gltf.nodes[3].translation).toEqual([0, 0.5, 0])
        expect(gltf.skins![0].joints).toEqual([1, 2, 3])
        const binds = rows(gltf.skins![0].inverseBindMatrices)
        expect(binds).toHaveLength(3)
        expect(binds[2]).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1])

        const attributes = gltf.meshes[0].primitives[0].attributes
        const positions = rows(attributes.POSITION), joints = rows(attributes.JOINTS_0), weights = rows(attributes.WEIGHTS_0)
        expect(gltf.accessors[attributes.JOINTS_0].componentType).toBe(5123)
        expect(joints).toHaveLength(positions.length)
        expect(weights).toHaveLength(positions.length)
        // Every written vertex rides the joint of the ring it is on.
        for (let i = 0; i < positions.length; i++) {
            const y = positions[i][1]
            expect(joints[i]).toEqual([y < 0.25 ? 0 : y < 0.75 ? 1 : 2, 0, 0, 0])
            expect(weights[i]).toEqual([1, 0, 0, 0])
        }
    })

    test("a vertex with no weights rides joint 0 and is counted; a weight past the skeleton stops the export", () => {
        const id = empty()
        run(id, { op: "loft", rings: [square(0), square(1)], caps: "both", weights: [[[2, 1]], null] })
        // No skeleton yet: the weights are numbers nobody checks, the file plain.
        expect(magerie.mesh!.toGlb(id, "Arm")!.joints).toBe(0)
        run(id, { op: "skeleton", joints: JOINTS.slice(0, 2) })
        expect(magerie.mesh!.toGlb(id, "Arm")).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("name joint 2, and the skeleton has 2")
        run(id, { op: "skeleton", joints: JOINTS })
        const glb = magerie.mesh!.toGlb(id, "Arm")!
        expect(glb.unweighted).toBe(4)
        const { gltf, rows } = parse(glb.bytes)
        const attributes = gltf.meshes[0].primitives[0].attributes
        const positions = rows(attributes.POSITION), joints = rows(attributes.JOINTS_0), weights = rows(attributes.WEIGHTS_0)
        for (let i = 0; i < positions.length; i++) {
            expect(joints[i][0]).toBe(positions[i][1] < 0.5 ? 2 : 0)
            expect(weights[i]).toEqual([1, 0, 0, 0])
        }
    })

    test("a clip is an animation: a channel a track, times from the frame rate, loop and markers in extras", () => {
        const id = arm()
        run(id, { op: "clip", name: "bend", fps: 10, loop: true, markers: { top: 0.1 }, rotations: { mid: [aboutZ(0), aboutZ(0.5), aboutZ(-0.5)] }, translations: { root: [[0, 0, 0], [0, 0.25, 0], [0, 0.5, 0]] } })
        run(id, { op: "clip", name: "still", rotations: { tip: [[0, 0, 0, 2]] } })
        const glb = magerie.mesh!.toGlb(id, "Arm")!
        expect(glb.clips).toBe(2)
        expect(glb.keys).toBe(7)
        const { gltf, rows } = parse(glb.bytes)
        expect(gltf.animations!.map(a => a.name)).toEqual(["bend", "still"])
        const bend = gltf.animations![0]
        expect(bend.extras.loop).toBe(true)
        expect(Math.abs(bend.extras.markers.top - 0.1) < 1e-6).toBe(true)
        expect(bend.channels.map(c => [c.target.node, c.target.path])).toEqual([[2, "rotation"], [1, "translation"]])
        expect(bend.samplers.every(s => s.interpolation === "LINEAR")).toBe(true)
        // Tracks that keep every key share one list of times.
        expect(bend.samplers[0].input).toBe(bend.samplers[1].input)
        const times = rows(bend.samplers[0].input).map(r => r[0])
        expect(times.map(t => Math.round(t * 1000))).toEqual([0, 100, 200])
        expect(gltf.accessors[bend.samplers[0].input].min).toEqual([0])
        const turns = rows(bend.samplers[0].output)
        expect(turns).toHaveLength(3)
        expect(Math.abs(turns[1][2] - Math.sin(0.25)) < 1e-6).toBe(true)
        expect(Math.abs(turns[1][3] - Math.cos(0.25)) < 1e-6).toBe(true)
        expect(rows(bend.samplers[1].output)[2]).toEqual([0, 0.5, 0])
        // A rotation is stored unit length.
        expect(rows(gltf.animations![1].samplers[0].output)).toEqual([[0, 0, 0, 1]])
        expect(gltf.animations![1].extras).toEqual({ fps: 30, frames: 1, loop: false, markers: {} })
    })

    test("rotations are kept on one side, so neighbouring frames never turn the long way", () => {
        const id = arm()
        const a = aboutZ(0.2), b = aboutZ(0.4)
        run(id, { op: "clip", name: "flip", rotations: { mid: [a, [-b[0], -b[1], -b[2], -b[3]]] } })
        const { gltf, rows } = parse(magerie.mesh!.toGlb(id, "Arm")!.bytes)
        const turns = rows(gltf.animations![0].samplers[0].output)
        expect(turns[1][3] > 0).toBe(true)
        expect(Math.abs(turns[1][2] - b[2]) < 1e-6).toBe(true)
    })

    test("thin drops the keys their neighbours give back, and keeps the ones that bend", () => {
        const id = arm()
        const frames = 21
        const still: Q[] = Array.from({ length: frames }, () => aboutZ(0.3))
        // A steady turn: every key between the ends is the ends' blend.
        const steady: Q[] = Array.from({ length: frames }, (_, f) => aboutZ(f / (frames - 1)))
        // A place that rises in a line, then stays.
        const corner: P[] = Array.from({ length: frames }, (_, f) => [0, Math.min(f, 10) * 0.01, 0])
        // A turn that swings: no line fits it.
        const swing: Q[] = Array.from({ length: frames }, (_, f) => aboutZ(Math.sin(f / (frames - 1) * Math.PI * 2)))
        run(id, { op: "clip", name: "mixed", fps: 20, rotations: { root: still, mid: steady, tip: swing }, translations: { root: corner } })
        const whole = magerie.mesh!.toGlb(id, "Arm")!
        expect(whole.keys).toBe(frames * 4)
        const thinned = magerie.mesh!.toGlb(id, "Arm", undefined, 0.0004)!
        expect(thinned.bytes.byteLength < whole.bytes.byteLength).toBe(true)
        const { gltf, rows } = parse(thinned.bytes)
        const samplers = gltf.animations![0].samplers
        const timesOf = (i: number) => rows(samplers[i].input).map(r => Math.round(r[0] * 20))
        expect(timesOf(0)).toEqual([0, 20])
        expect(timesOf(1)).toEqual([0, 20])
        expect(timesOf(3)).toEqual([0, 10, 20])
        const swingKeys = timesOf(2)
        expect(swingKeys.length > 4).toBe(true)
        expect(swingKeys.length < frames).toBe(true)
        expect(swingKeys[0]).toBe(0)
        expect(swingKeys[swingKeys.length - 1]).toBe(20)
        expect(thinned.keys).toBe(2 + 2 + 3 + swingKeys.length)
        // A kept key is the key it was.
        const at10 = rows(samplers[3].output)[1]
        expect(Math.abs(at10[1] - 0.1) < 1e-6).toBe(true)
    })

    test("arrays reads the mesh in bulk: a row a vertex, weights and attributes beside it, the surface as triangles", () => {
        const id = arm()
        const el = magerie.mesh!.elements(id)!
        run(id, { op: "attribute", name: "along", verts: el.verts.map(v => v.id), values: el.verts.map(v => v.co[1]) })
        run(id, { op: "weights", verts: [el.verts[4].id], weights: [["mid", 3], ["tip", 1]] })
        const a = magerie.mesh!.arrays(id)!
        expect(a.ids instanceof Uint32Array).toBe(true)
        expect(a.positions instanceof Float32Array).toBe(true)
        expect(a.joints instanceof Uint16Array).toBe(true)
        expect(Array.from(a.ids)).toEqual(el.verts.map(v => v.id))
        expect(a.positions.length).toBe(el.verts.length * 3)
        expect(Array.from(a.positions.subarray(12, 15))).toEqual(el.verts[4].co.map(Math.fround))
        expect(Array.from(a.joints!.subarray(16, 20))).toEqual([1, 2, 0, 0])
        expect(Array.from(a.weights!.subarray(16, 20))).toEqual([0.75, 0.25, 0, 0])
        expect(Array.from(a.attributes.along)).toEqual(el.verts.map(v => Math.fround(v.co[1])))
        // 2 caps of a quad and 8 side quads: 20 triangles, each naming rows of the arrays and its face.
        expect(a.triangles.length).toBe(60)
        expect(a.triangleFaces.length).toBe(20)
        expect(Array.from(a.triangles).every(row => row < el.verts.length)).toBe(true)
        const faceIds = new Set(el.faces.map(f => f.id))
        expect(Array.from(a.triangleFaces).every(f => faceIds.has(f))).toBe(true)
        expect(new Set(Array.from(a.triangleFaces)).size).toBe(el.faces.length)
        // A mesh with no layers has none to read.
        const bare = empty()
        run(bare, { op: "primitive", shape: "cube" })
        const b = magerie.mesh!.arrays(bare)!
        expect(b.joints).toBe(undefined)
        expect(b.attributes).toEqual({})
        expect(b.triangles.length).toBe(36)
    })

    test("posed puts every vertex where its joints carry it, at a time of a clip", () => {
        const id = arm()
        // The middle joint turns a quarter about Z over one second; the tip rides it.
        run(id, { op: "clip", name: "bend", fps: 2, rotations: { mid: [aboutZ(0), aboutZ(Math.PI / 4), aboutZ(Math.PI / 2)] } })
        const rest = magerie.mesh!.posed(id)!
        const a = magerie.mesh!.arrays(id)!
        expect(Array.from(rest.positions)).toEqual(Array.from(a.positions))
        // At rest a joint's matrix is its place.
        expect(Array.from(rest.joints.subarray(32, 48))).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1])
        const near = (x: number, y: number) => Math.abs(x - y) < 1e-5
        const end = magerie.mesh!.posed(id, "bend", 1)!
        for (let i = 0; i < a.ids.length; i++) {
            const [x, y, z] = [a.positions[i * 3], a.positions[i * 3 + 1], a.positions[i * 3 + 2]]
            const p = end.positions.subarray(i * 3, i * 3 + 3)
            if (y < 0.25) {
                // The root's ring stays.
                expect(near(p[0], x) && near(p[1], y) && near(p[2], z)).toBe(true)
            } else {
                // The others turn a quarter about Z round the middle joint at (0, 0.5, 0): (x, y) to (-(y - 0.5), 0.5 + x).
                expect(near(p[0], -(y - 0.5)) && near(p[1], 0.5 + x) && near(p[2], z)).toBe(true)
            }
        }
        // The tip joint has swung from (0, 1, 0) to (-0.5, 0.5, 0).
        expect(near(end.joints[44], -0.5) && near(end.joints[45], 0.5) && near(end.joints[46], 0)).toBe(true)
        // Half way is the key between: an eighth turn.
        const half = magerie.mesh!.posed(id, "bend", 0.5)!
        expect(near(half.joints[44], -0.5 * Math.SQRT1_2) && near(half.joints[45], 0.5 + 0.5 * Math.SQRT1_2)).toBe(true)
        // Between two keys the turn is blended: a sixteenth turn at a quarter second, to the blend's accuracy.
        const quarter = magerie.mesh!.posed(id, "bend", 0.25)!
        expect(Math.abs(Math.atan2(-quarter.joints[44], quarter.joints[45] - 0.5) - Math.PI / 8) < 1e-3).toBe(true)
        // Past the end a clip that does not loop holds its last frame.
        expect(Array.from(magerie.mesh!.posed(id, "bend", 9)!.positions)).toEqual(Array.from(end.positions))
        // A clip the mesh has not is refused in words.
        expect(magerie.mesh!.posed(id, "wave", 0)).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("no clip named wave")
    })

    test("posed blends a vertex shared by two joints, wraps a looping clip, and moves a joint by its translation", () => {
        const id = arm()
        const el = magerie.mesh!.elements(id)!
        run(id, { op: "weights", verts: [el.verts[8].id], weights: [["root", 1], ["tip", 1]] })
        run(id, { op: "clip", name: "lift", fps: 1, loop: true, translations: { tip: [[0, 0.5, 0], [0, 0.9, 0], [0, 0.5, 0]] } })
        const rest = magerie.mesh!.posed(id)!
        const up = magerie.mesh!.posed(id, "lift", 1)!
        const near = (x: number, y: number) => Math.abs(x - y) < 1e-5
        // A tip vertex rises with its joint by 0.4; the one shared with the root by half that.
        expect(near(up.positions[9 * 3 + 1] - rest.positions[9 * 3 + 1], 0.4)).toBe(true)
        expect(near(up.positions[8 * 3 + 1] - rest.positions[8 * 3 + 1], 0.2)).toBe(true)
        expect(near(up.positions[0 * 3 + 1], rest.positions[0 * 3 + 1])).toBe(true)
        // The clip is 2 seconds long: 3 seconds in is 1 second in.
        expect(Array.from(magerie.mesh!.posed(id, "lift", 3)!.positions)).toEqual(Array.from(up.positions))
        expect(near(magerie.mesh!.posed(id, "lift", 2.5)!.positions[9 * 3 + 1] - rest.positions[9 * 3 + 1], 0.2)).toBe(true)
    })

    test("a glb read back keeps the rig: joints, weights, clips, and every pose where it was", () => {
        const id = arm()
        const el = magerie.mesh!.elements(id)!
        run(id, { op: "weights", verts: [el.verts[5].id], weights: [["root", 1], ["mid", 3]] })
        run(id, { op: "clip", name: "bend", fps: 10, loop: true, markers: { top: 0.1 }, rotations: { mid: [aboutZ(0), aboutZ(0.7), aboutZ(-0.4)], tip: [aboutZ(0), aboutZ(0.3), aboutZ(0.9)] }, translations: { root: [[0, 0, 0], [0, 0.25, 0], [0.1, 0.5, 0]] } })
        run(id, { op: "clip", name: "still", rotations: { tip: [aboutZ(0)] } })
        const back = empty()
        const out = run(back, { op: "import", data: base64(magerie.mesh!.toGlb(id, "Arm")!.bytes) })
        expect(out.label).toBe("Import 20 triangles, 3 joints, 2 clips")
        const was = magerie.mesh!.info(id)!, now = magerie.mesh!.info(back)!
        expect(now.skeleton).toEqual(was.skeleton)
        expect(now.clips!.map(c => c.name)).toEqual(["bend", "still"])
        expect(now.clips![0].frames).toBe(3)
        expect(now.clips![0].fps).toBe(10)
        expect(now.clips![0].loop).toBe(true)
        expect(Math.abs(now.clips![0].markers.top - 0.1) < 1e-6).toBe(true)
        expect(now.clips![0].rotations).toEqual(["mid", "tip"])
        expect(now.clips![0].translations).toEqual(["root"])
        expect(now.clips![1].frames).toBe(1)
        // The vertices come back in the file's order: pair them by their rest place.
        const a = magerie.mesh!.arrays(id)!, b = magerie.mesh!.arrays(back)!
        expect(b.ids.length).toBe(a.ids.length)
        const twin: number[] = []
        for (let i = 0; i < b.ids.length; i++) {
            let found = -1
            for (let j = 0; j < a.ids.length; j++) {
                if ([0, 1, 2].every(k => Math.abs(a.positions[j * 3 + k] - b.positions[i * 3 + k]) < 1e-6)) found = j
            }
            expect(found).not.toBe(-1)
            twin.push(found)
            expect(Array.from(b.joints!.subarray(i * 4, i * 4 + 4))).toEqual(Array.from(a.joints!.subarray(found * 4, found * 4 + 4)))
            expect([0, 1, 2, 3].every(k => Math.abs(b.weights![i * 4 + k] - a.weights![found * 4 + k]) < 1e-6)).toBe(true)
        }
        for (const time of [0, 0.05, 0.1, 0.17, 0.2]) {
            const p = magerie.mesh!.posed(id, "bend", time)!.positions, q = magerie.mesh!.posed(back, "bend", time)!.positions
            let worst = 0
            for (let i = 0; i < twin.length; i++) for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(q[i * 3 + k] - p[twin[i] * 3 + k]))
            expect(worst < 1e-5).toBe(true)
        }
    })

    test("a glb whose joints rest turned poses as the file says: the rest turn goes into the keys", () => {
        // Joint a rests a quarter turn about Z at the origin; b is its child one along a's own X, so at (0, 1, 0).
        // A triangle: two corners on a, one on b at (0, 1.5, 0). b's clip turns it a further quarter by its last key.
        const floats: number[] = []
        const put = (...n: number[]) => { const at = floats.length * 4; floats.push(...n); return at }
        const positions = put(0, 0, 0, 0.2, 0, 0, 0, 1.5, 0)
        const weights = put(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0)
        const binds = put(0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1)
        const times = put(0, 1)
        const turns = put(0, 0, 0, 1, ...aboutZ(Math.PI / 2))
        const bin = new Uint8Array(floats.length * 4 + 12)
        bin.set(new Uint8Array(new Float32Array(floats).buffer))
        const joints = floats.length * 4
        bin.set([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], joints)
        const view = (byteOffset: number, byteLength: number) => ({ buffer: 0, byteOffset, byteLength })
        const gltf = {
            asset: { version: "2.0" },
            scene: 0,
            scenes: [{ nodes: [0, 1] }],
            nodes: [
                { mesh: 0, skin: 0 },
                { name: "a", rotation: aboutZ(Math.PI / 2), children: [2] },
                { name: "b", translation: [1, 0, 0] },
            ],
            meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
            skins: [{ joints: [1, 2], inverseBindMatrices: 3 }],
            animations: [{ name: "turn", channels: [{ sampler: 0, target: { node: 2, path: "rotation" } }], samplers: [{ input: 4, output: 5, interpolation: "LINEAR" }] }],
            buffers: [{ byteLength: bin.length }],
            bufferViews: [view(positions, 36), view(joints, 12), view(weights, 48), view(binds, 128), view(times, 8), view(turns, 32)],
            accessors: [
                { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [0.2, 1.5, 0] },
                { bufferView: 1, componentType: 5121, count: 3, type: "VEC4" },
                { bufferView: 2, componentType: 5126, count: 3, type: "VEC4" },
                { bufferView: 3, componentType: 5126, count: 2, type: "MAT4" },
                { bufferView: 4, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
                { bufferView: 5, componentType: 5126, count: 2, type: "VEC4" },
            ],
        }
        const id = empty()
        const out = run(id, { op: "import", data: base64(glbOf(gltf, bin)) })
        expect(out.label).toBe("Import 1 triangle, 2 joints, 1 clip")
        const info = magerie.mesh!.info(id)!
        expect(info.skeleton!.map(j => [j.name, j.parent])).toEqual([["a", null], ["b", "a"]])
        const near = (x: number, y: number) => Math.abs(x - y) < 1e-5
        expect(near(info.skeleton![1].at[0], 0) && near(info.skeleton![1].at[1], 1)).toBe(true)
        // The file names no rate: 30 a second, so a second is 31 frames.
        expect(info.clips![0].frames).toBe(31)
        expect(info.clips![0].rotations).toEqual(["b"])
        expect(info.clips![0].translations).toEqual([])
        const a = magerie.mesh!.arrays(id)!
        const top = [0, 1, 2].findIndex(i => near(a.positions[i * 3 + 1], 1.5))
        expect(top).not.toBe(-1)
        // At the end b has turned a quarter about Z round (0, 1, 0): its corner goes from (0, 1.5, 0) to (-0.5, 1, 0).
        const end = magerie.mesh!.posed(id, "turn", 1)!.positions
        expect(near(end[top * 3], -0.5) && near(end[top * 3 + 1], 1) && near(end[top * 3 + 2], 0)).toBe(true)
        const start = magerie.mesh!.posed(id, "turn", 0)!.positions
        expect(Array.from(start).every((v, i) => near(v, a.positions[i]))).toBe(true)
    })

    test("a glb read refuses a skin whose joint is not a node, and binds that do not match", () => {
        const bin = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)
        const gltf = (skin: object) => ({
            asset: { version: "2.0" },
            scenes: [{ nodes: [0, 1] }],
            nodes: [{ mesh: 0, skin: 0 }, { name: "a" }],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
            skins: [skin],
            buffers: [{ byteLength: 36 }],
            bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
            accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
        })
        const id = empty()
        expect(refusal(id, { op: "import", data: base64(glbOf(gltf({ joints: [7] }), bin)) })).toContain("names a joint that is not one of its nodes")
        expect(refusal(id, { op: "import", data: base64(glbOf(gltf({ joints: [1], inverseBindMatrices: 0 }), bin)) })).toContain("inverse bind matrices do not match")
        // A skin nothing is weighted to still comes as the skeleton.
        run(id, { op: "import", data: base64(glbOf(gltf({ joints: [1] }), bin)) })
        expect(magerie.mesh!.info(id)!.skeleton!.map(j => j.name)).toEqual(["a"])
    })
})

/** A .glb of this JSON and binary chunk. */
function glbOf(gltf: object, bin: Uint8Array): ArrayBuffer {
    let text = JSON.stringify(gltf)
    while (text.length % 4 !== 0) text += " "
    const binLength = Math.ceil(bin.length / 4) * 4
    const out = new Uint8Array(12 + 8 + text.length + 8 + binLength)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, 0x46546c67, true)
    dv.setUint32(4, 2, true)
    dv.setUint32(8, out.length, true)
    dv.setUint32(12, text.length, true)
    dv.setUint32(16, 0x4e4f534a, true)
    for (let i = 0; i < text.length; i++) out[20 + i] = text.charCodeAt(i)
    dv.setUint32(20 + text.length, binLength, true)
    dv.setUint32(24 + text.length, 0x004e4942, true)
    out.set(bin, 28 + text.length)
    return out.buffer
}

function base64(buffer: ArrayBuffer): string {
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    const b = new Uint8Array(buffer)
    let s = ""
    for (let i = 0; i < b.length; i += 3) {
        const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0)
        s += abc[n >> 18] + abc[(n >> 12) & 63] + (i + 1 < b.length ? abc[(n >> 6) & 63] : "=") + (i + 2 < b.length ? abc[n & 63] : "=")
    }
    return s
}
