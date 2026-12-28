// Authored normals (#1397, docs/design/3d-vertex-normals.md): the normals op
// stores a normal a corner, and everything that reads the drawn surface
// (the glb here, which is written from it) takes the stored one. Read from
// the .glb as mesh-sharp does. Every mesh a test makes is freed.

import { describe, describeIf, test, expect, afterEach, beforeEach } from "./framework"
import type { MeshOp, MeshShape } from "../src/magerie"
import { checkEveryOpRoundTrips } from "./mesh-round-trip"
import { base64Encode } from "../src/document"
import { BUSH, BUSH_VERTS, BUSH_NORMALS, BUSH_TRIS, BUSH_PROBES, studyNoonGrey } from "./study-bush"

const made: string[] = []

function prim(shape: MeshShape): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape })
    return id
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

type V3 = [number, number, number]
interface Corner { p: V3; n: V3 }

/** Every vertex the .glb holds: its place and its normal. */
function glbCorners(id: string): Corner[] {
    const glb = magerie.mesh!.toGlb(id, "T")!
    const view = new DataView(glb.bytes)
    const jsonLength = view.getUint32(12, true)
    const json = JSON.parse(String.fromCharCode(...new Uint8Array(glb.bytes, 20, jsonLength))) as {
        meshes: Array<{ primitives: Array<{ attributes: { POSITION: number; NORMAL: number } }> }>
        accessors: Array<{ bufferView: number; count: number }>
        bufferViews: Array<{ byteOffset: number }>
    }
    const attrs = json.meshes[0].primitives[0].attributes
    const binAt = 20 + jsonLength + 8
    const read = (accessor: number, i: number): V3 => {
        const at = binAt + json.bufferViews[json.accessors[accessor].bufferView].byteOffset + i * 12
        return [view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true)]
    }
    const out: Corner[] = []
    for (let i = 0; i < json.accessors[attrs.POSITION].count; i++) out.push({ p: read(attrs.POSITION, i), n: read(attrs.NORMAL, i) })
    return out
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = (a: V3): V3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l] }

describe("mesh normals: authored a corner", () => {
    // Every op here saves and reloads to the same bytes, normals and all.
    let restore = () => {}
    beforeEach(() => { restore = checkEveryOpRoundTrips() })
    afterEach(() => {
        restore()
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("radiate from below a flat card: every corner leans out from the point, as the game lights a crown", () => {
        const id = prim("plane")
        // A flat card draws one normal everywhere: straight up.
        const flat = glbCorners(id)
        expect(flat.every(c => c.n[1] > 0.999)).toBe(true)
        const from: V3 = [0, -1, 0]
        expect(run(id, { op: "normals", mode: "radiate", from })).toBe("Normals radiate")
        const bent = glbCorners(id)
        expect(bent.length).toBeGreaterThan(3)
        for (const c of bent) {
            // Each corner's normal is the way out from the point to it.
            expect(dot(unit(c.n), unit(sub(c.p, from)))).toBeGreaterThan(0.999)
        }
        // So a corner off the middle leans off straight up.
        const edge = bent.find(c => Math.abs(c.p[0]) > 0.1)!
        expect(edge.n[1]).toBeLessThan(0.99)
    })

    test("radiate's offset moves the point from the faces' middle (the Normals node's From)", () => {
        const id = prim("plane")
        // The plane's middle is the origin, so an offset of [0, -1, 0] is from [0, -1, 0].
        expect(run(id, { op: "normals", mode: "radiate", offset: [0, -1, 0] })).toBe("Normals radiate")
        for (const c of glbCorners(id)) expect(dot(unit(c.n), unit(sub(c.p, [0, -1, 0])))).toBeGreaterThan(0.999)
    })

    test("clear gives back the computed normals", () => {
        const id = prim("plane")
        run(id, { op: "normals", mode: "radiate", from: [0, -1, 0] })
        expect(run(id, { op: "normals", mode: "clear" })).toBe("Normals clear")
        expect(glbCorners(id).every(c => c.n[1] > 0.999)).toBe(true)
    })

    test("lean tips every corner toward a direction by the blend", () => {
        const id = prim("plane")
        expect(run(id, { op: "normals", mode: "lean", direction: [1, 0, 0], blend: 0.5 })).toBe("Normals lean")
        const half = unit([1, 1, 0])
        expect(glbCorners(id).every(c => dot(unit(c.n), half) > 0.999)).toBe(true)
        // No direction is refused, in words.
        expect(run(id, { op: "normals", mode: "lean" })).toContain("lean needs a direction")
    })

    test("by angle: under the angle a box stays crisp, past it every corner is its faces' mean", () => {
        const id = prim("cube")
        expect(run(id, { op: "normals", mode: "angle", angle: 30 })).toBe("Normals by angle")
        // 90 degree corners are past 30: each corner its own face's normal.
        expect(glbCorners(id).every(c => Math.max(...c.n.map(Math.abs)) > 0.999)).toBe(true)
        run(id, { op: "normals", mode: "angle", angle: 100 })
        // Within 100: a corner takes its three faces, the diagonal.
        expect(glbCorners(id).every(c => c.n.every(x => Math.abs(Math.abs(x) - 1 / Math.sqrt(3)) < 1e-3))).toBe(true)
    })

    test("a cut keeps them: the new corners take the normal of the point they cut", () => {
        const id = prim("plane")
        const from: V3 = [0, -1, 0]
        run(id, { op: "normals", mode: "radiate", from })
        const edge = magerie.mesh!.elements(id)!.edges[0].id
        expect(run(id, { op: "loopCut", edge, cuts: 1 })).not.toContain("error")
        const cut = glbCorners(id)
        expect(cut.length).toBeGreaterThan(4)
        expect(cut.every(c => dot(unit(c.n), unit(sub(c.p, from))) > 0.99)).toBe(true)
    })

    test("a whole-mesh turn turns them, and its undo gives them back", () => {
        const id = prim("plane")
        run(id, { op: "normals", mode: "radiate", from: [0, -1, 0] })
        // 90 degrees about Z, column-major: x goes to y, y to -x.
        expect(run(id, { op: "transform", matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })).not.toContain("error")
        const turned: V3 = [1, 0, 0]   // where the point went
        expect(glbCorners(id).every(c => dot(unit(c.n), unit(sub(c.p, turned))) > 0.999)).toBe(true)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(glbCorners(id).every(c => dot(unit(c.n), unit(sub(c.p, [0, -1, 0]))) > 0.999)).toBe(true)
    })

    test("mirror reflects them onto the copy", () => {
        const id = prim("plane")
        run(id, { op: "transform", translate: [3, 0, 0] })
        run(id, { op: "normals", mode: "radiate", from: [3, -1, 0] })
        expect(run(id, { op: "mirror", axis: "x" })).toContain("Mirror X")
        const all = glbCorners(id)
        const copy = all.filter(c => c.p[0] < 0)
        expect(copy.length).toBeGreaterThan(3)
        // The copy radiates from the point mirrored.
        expect(copy.every(c => dot(unit(c.n), unit(sub(c.p, [-3, -1, 0]))) > 0.999)).toBe(true)
        expect(all.filter(c => c.p[0] > 0).every(c => dot(unit(c.n), unit(sub(c.p, [3, -1, 0]))) > 0.999)).toBe(true)
    })

    test("join brings a piece's normals, turned with it", () => {
        const stone = prim("plane")
        run(stone, { op: "normals", mode: "radiate", from: [0, -1, 0] })
        const id = prim("plane")
        run(id, { op: "transform", translate: [5, 0, 0] })
        // 90 degrees about Z: the point below the piece goes to +X of it.
        expect(run(id, { op: "join", data: base64Encode(magerie.mesh!.toBytes(stone)!), turn: [0, 0, Math.SQRT1_2, Math.SQRT1_2] })).not.toContain("error")
        const all = glbCorners(id)
        const piece = all.filter(c => c.p[0] < 2.5), base = all.filter(c => c.p[0] > 2.5)
        expect(piece.length).toBeGreaterThan(3)
        expect(piece.every(c => dot(unit(c.n), unit(sub(c.p, [1, 0, 0]))) > 0.999)).toBe(true)
        // What was there keeps its computed normal.
        expect(base.every(c => c.n[1] > 0.999)).toBe(true)
    })

    test("shade smooth or flat re-shades: those faces' authored normals go", () => {
        const id = prim("plane")
        run(id, { op: "normals", mode: "radiate", from: [0, -1, 0] })
        run(id, { op: "shade", smooth: true })
        expect(glbCorners(id).every(c => c.n[1] > 0.999)).toBe(true)
    })

    test("they save and load with the mesh", () => {
        const id = prim("plane")
        const from: V3 = [0.2, -1, 0.1]
        run(id, { op: "normals", mode: "radiate", from })
        const bytes = magerie.mesh!.toBytes(id)!
        const back = magerie.mesh!.create()!
        made.push(back)
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        const loaded = glbCorners(back)
        expect(loaded.length).toBe(glbCorners(id).length)
        expect(loaded.every(c => dot(unit(c.n), unit(sub(c.p, from))) > 0.999)).toBe(true)
    })
})

describe("mesh normals: game-study's bush, Radiate against their numpy reference", () => {
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    /** The bush built unwelded as they sent it (its triangles already wound
     *  outward), smooth; each vertex its own UV so the .glb keeps them apart. */
    function bush(): string {
        const id = magerie.mesh!.create()!
        made.push(id)
        const faces = BUSH_TRIS.map(f => [...f])
        const uvOf = (i: number): [number, number] => [(i + 0.5) / BUSH_VERTS.length, 0.5]
        const out = magerie.mesh!.apply(id, { op: "build", verts: BUSH_VERTS, faces, uvs: faces.map(f => f.map(uvOf)), smooth: true })
        expect(out === null ? magerie.mesh!.lastError() : "built").toBe("built")
        return id
    }

    /** A normal a vertex of the bush, by its UV. */
    function normalsOf(id: string): V3[] {
        const glb = magerie.mesh!.toGlb(id, "T")!
        const view = new DataView(glb.bytes)
        const jsonLength = view.getUint32(12, true)
        const json = JSON.parse(String.fromCharCode(...new Uint8Array(glb.bytes, 20, jsonLength))) as {
            meshes: Array<{ primitives: Array<{ attributes: { NORMAL: number; TEXCOORD_0: number } }> }>
            accessors: Array<{ bufferView: number; count: number }>
            bufferViews: Array<{ byteOffset: number }>
        }
        const attrs = json.meshes[0].primitives[0].attributes
        const binAt = 20 + jsonLength + 8
        const at = (accessor: number, i: number, size: number) => binAt + json.bufferViews[json.accessors[accessor].bufferView].byteOffset + i * size
        const out: V3[] = []
        for (let i = 0; i < json.accessors[attrs.NORMAL].count; i++) {
            const u = view.getFloat32(at(attrs.TEXCOORD_0, i, 8), true)
            const k = Math.round(u * BUSH_VERTS.length - 0.5)
            const n = at(attrs.NORMAL, i, 12)
            out[k] = [view.getFloat32(n, true), view.getFloat32(n + 4, true), view.getFloat32(n + 8, true)]
        }
        return out
    }

    const degrees = (a: V3, b: V3) => Math.acos(Math.min(1, dot(unit(a), unit(b)))) * 180 / Math.PI

    test("the op is their formula on Magerie's own face normals, and the bush lights as theirs: every probe within 2 grey", () => {
        const id = bush()
        const fn = normalsOf(id)
        expect(fn.filter(Boolean).length).toBe(BUSH_VERTS.length)
        expect(run(id, { op: "normals", mode: "radiate", from: BUSH.C, blend: BUSH.bend, lift: BUSH.lift })).toBe("Normals radiate")
        const n = normalsOf(id)
        // The formula, exactly: N = normalize(FN (1 - bend) + outward bend + lift up), FN the normal it drew.
        const formula = BUSH_VERTS.map((p, i) => {
            const o = unit(sub(p, BUSH.C))
            return unit([0, 1, 2].map(k => fn[i][k] * (1 - BUSH.bend) + o[k] * BUSH.bend + (k === 1 ? BUSH.lift : 0)) as V3)
        })
        expect(Math.max(...n.map((v, i) => degrees(v, formula[i])))).toBeLessThan(0.05)
        // Their vertex normals: apart only where FN is (Magerie weights a face
        // by its area, theirs a plain mean: 11.5 degrees at a fin's tip).
        const off = n.map((v, i) => degrees(v, BUSH_NORMALS[i])).sort((a, b) => a - b)
        console.log("[study-bush] vs theirs, degrees: median " + off[off.length >> 1].toFixed(2) + " p90 " + off[Math.floor(off.length * 0.9)].toFixed(2) + " max " + off[off.length - 1].toFixed(2))
        expect(off[off.length >> 1]).toBeLessThan(0.2)
        expect(off[Math.floor(off.length * 0.9)]).toBeLessThan(2)
        expect(off[off.length - 1]).toBeLessThan(15)
        // Their probes, lit by the study's noon: a triangle's mean normal.
        const grey = (normals: V3[], tri: number) => {
            const [a, b, c] = BUSH_TRIS[tri]
            return studyNoonGrey(unit([0, 1, 2].map(k => normals[a][k] + normals[b][k] + normals[c][k]) as V3))
        }
        for (const p of BUSH_PROBES) {
            const ours = grey(n, p.tri), unbent = grey(fn, p.tri)
            console.log("[study-bush] " + p.spot + ": theirs " + p.grey + ", ours " + Math.round(ours) + " (unbent " + Math.round(unbent) + ")")
            expect(Math.abs(ours - p.grey)).toBeLessThan(2)
            // Liveness: where their face normal leaves a spot at flat ambient,
            // Radiate is what lifts it (the bush reads as one lit ball).
            if (p.faceGrey < 70) expect(ours - Math.min(unbent, p.faceGrey)).toBeGreaterThan(20)
        }
    })
})

// The renderers with the view pass (as mesh-engine): Metal and D3D11.
const MESH_VIEW = typeof magerie !== "undefined" && (magerie.platform === "macos" || magerie.platform === "windows")

describeIf(MESH_VIEW, "mesh normals: a pose turns them", () => {
    const textures: string[] = []
    afterEach(() => {
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    function pixels(id: string, options: Parameters<NonNullable<typeof magerie.mesh>["render"]>[1]) {
        const r = magerie.mesh!.render(id, options)
        expect(r === null ? magerie.mesh!.lastError() : "rendered").toBe("rendered")
        textures.push(r!.textureId)
        return { camera: r!.camera, data: magerie.gpu!.readbackTexture(r!.textureId)!.data }
    }

    /** The share of pixels whose colour differs by more than 8 in a channel. */
    function differ(a: Uint8Array, b: Uint8Array): number {
        let n = 0
        for (let i = 0; i < a.length; i += 4) {
            if (Math.abs(a[i] - b[i]) > 8 || Math.abs(a[i + 1] - b[i + 1]) > 8 || Math.abs(a[i + 2] - b[i + 2]) > 8 || a[i + 3] !== b[i + 3]) n++
        }
        return n / (a.length / 4)
    }

    test("a card on one joint, turned 90 degrees by a clip, draws as the same card turned by hand: its radiated normals turn with the bone", () => {
        const radiated = () => {
            const id = prim("plane")
            run(id, { op: "normals", mode: "radiate", from: [0, -1, 0], blend: 0.8 })
            return id
        }
        // By hand: turned 90 degrees about Z (x to y, y to -x), normals and all.
        const byHand = radiated()
        run(byHand, { op: "transform", matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })
        // By the bone: the same card on one joint, a clip turning it the same way.
        const posed = radiated()
        expect(run(posed, { op: "skeleton", joints: [{ name: "Root", at: [0, 0, 0] }] })).not.toContain("error")
        const verts = magerie.mesh!.elements(posed)!.verts.map(v => v.id)
        expect(run(posed, { op: "weights", verts, weights: [["Root", 1]] })).not.toContain("error")
        expect(run(posed, { op: "clip", name: "turn", rotations: { Root: [[0, 0, Math.SQRT1_2, Math.SQRT1_2]] } })).not.toContain("error")
        // Looked at from -X, which the turned card faces.
        const hand = pixels(byHand, { width: 96, height: 96, supersample: 1, camera: { yaw: -90, pitch: 10 }, selection: false })
        const bone = pixels(posed, { width: 96, height: 96, supersample: 1, camera: hand.camera, selection: false, clip: "turn", time: 0 })
        // Liveness: the normals show in the picture, so a card turned with
        // computed normals draws differently.
        const plain = prim("plane")
        run(plain, { op: "transform", matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })
        const computed = pixels(plain, { width: 96, height: 96, supersample: 1, camera: hand.camera, selection: false })
        expect(differ(hand.data, computed.data)).toBeGreaterThan(0.05)
        expect(differ(bone.data, hand.data)).toBeLessThan(0.01)
    })
}, { platformGated: !MESH_VIEW })
