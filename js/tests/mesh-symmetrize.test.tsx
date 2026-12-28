// Symmetrize, so base meshes can be perfectly symmetrical
// (src/core/mesh/MeshSymmetry.h): the manual path on a body in parts with a
// skin (delete a half, Mirror) keeps the UVs, the parts, the hard edges and
// the weights mirrored by joint name; Symmetrize does it in one step, cutting
// faces across the middle and snapping the centre, on the whole mesh or a
// shoulder; Select Unpaired shows where the sides differ; symmetric moves
// hold afterwards; Tris to Quads pairs a symmetric mesh symmetrically;
// Triangulate cuts a selection. Every mesh here is made by the test.

import {
    describe, describeIf, test, expect, afterEach, click, getText, elementExists, expectElement, getRect, auditLayout,
} from "./framework"
import type { MeshElements, MeshOp } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"
import { foreignGlb } from "./test-helpers"
import { noteMeshChanged, releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, mountBoard, openEditor, settle, centre, openMenu, pickRow, submenuRows, state } from "./mesh-editor-harness"

const made: string[] = []
const JOINTS = ["Spine", "LeftArm", "RightArm", "hand.L", "hand.R"]

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function cube(subdivisions: number, id = magerie.mesh!.create()!): string {
    if (!made.includes(id)) made.push(id)
    expect(run(id, { op: "primitive", shape: "cube", settings: { subdivisions } })).not.toContain("error")
    centreOnOrigin(id)
    return id
}

function centroidX(el: MeshElements, f: { verts: number[] }): number {
    const co = new Map(el.verts.map(v => [v.id, v.co]))
    return f.verts.reduce((s, v) => s + co.get(v)![0], 0) / f.verts.length
}

/** A body's stand-in: a cube cut at the middle with box UVs, three parts
 *  (Body, Glove_L on +X up top, Glove_R on -X up top), a skeleton whose
 *  +X joints are the Left ones (Blender's way), weights by side, and one
 *  hard edge on the +X side. */
function body(id?: string): string {
    const m = cube(2, id)
    run(m, { op: "uv", projection: "box" })
    run(m, { op: "skeleton", joints: [
        { name: "Spine", at: [0, 0, 0] },
        { name: "LeftArm", parent: "Spine", at: [0.5, 0, 0] }, { name: "RightArm", parent: "Spine", at: [-0.5, 0, 0] },
        { name: "hand.L", parent: "LeftArm", at: [0.6, 0, 0] }, { name: "hand.R", parent: "RightArm", at: [-0.6, 0, 0] },
    ] })
    const el = els(m)
    const plus = el.verts.filter(v => v.co[0] > 1e-6).map(v => v.id)
    const minus = el.verts.filter(v => v.co[0] < -1e-6).map(v => v.id)
    const mid = el.verts.filter(v => Math.abs(v.co[0]) <= 1e-6).map(v => v.id)
    run(m, { op: "weights", verts: plus, weights: [["LeftArm", 0.7], ["hand.L", 0.3]] })
    run(m, { op: "weights", verts: minus, weights: [["RightArm", 0.7], ["hand.R", 0.3]] })
    run(m, { op: "weights", verts: mid, weights: [["Spine", 1]] })
    const co = new Map(el.verts.map(v => [v.id, v.co]))
    const top = (f: { verts: number[] }) => f.verts.every(v => co.get(v)![1] > 0.49)
    run(m, { op: "part", part: 1, faces: el.faces.map(f => f.id) })
    run(m, { op: "part", part: 2, faces: el.faces.filter(f => top(f) && centroidX(el, f) > 0).map(f => f.id) })
    run(m, { op: "part", part: 3, faces: el.faces.filter(f => top(f) && centroidX(el, f) < 0).map(f => f.id) })
    run(m, { op: "parts", set: [{ part: 1, name: "Body" }, { part: 2, name: "Glove_L" }, { part: 3, name: "Glove_R" }] })
    const sharp = el.edges.find(e => e.verts.every(v => co.get(v)![0] > 0.49) && Math.abs(co.get(e.verts[0])![1] - co.get(e.verts[1])![1]) > 0.4)!
    run(m, { op: "shade", sharp: [sharp.id] })
    return m
}

/** Each vertex's twin across X by position, or undefined. */
function twinOf(el: MeshElements): Map<number, number | undefined> {
    const out = new Map<number, number | undefined>()
    for (const v of el.verts) {
        const t = el.verts.find(w => Math.abs(w.co[0] + v.co[0]) < 1e-5 && Math.abs(w.co[1] - v.co[1]) < 1e-5 && Math.abs(w.co[2] - v.co[2]) < 1e-5)
        out.set(v.id, t?.id)
    }
    return out
}

/** The face over exactly these vertices. */
function faceOver(el: MeshElements, verts: number[]): MeshElements["faces"][number] | undefined {
    const key = [...verts].sort((a, b) => a - b).join(",")
    return el.faces.find(f => [...f.verts].sort((a, b) => a - b).join(",") === key)
}

function deleteSide(id: string, sign: 1 | -1): void {
    const el = els(id)
    const x = new Map(el.verts.map(v => [v.id, v.co[0]]))
    const faces = el.faces.filter(f => f.verts.every(v => x.get(v)! * sign >= -1e-6) && f.verts.some(v => x.get(v)! * sign > 1e-6)).map(f => f.id)
    expect(run(id, { op: "delete", faces })).not.toContain("error")
}

/** A small, fixed nudge a vertex (no Math.random: the same each run). */
function jitter(i: number, k: number): number {
    const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453
    return (s - Math.floor(s) - 0.5) * 0.06
}

describe("Symmetrize - the ops", () => {
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    test("delete a half and Mirror: watertight, UVs copied corner for corner, parts, hard edges and weights mirrored by name", () => {
        const id = body()
        deleteSide(id, -1)
        expect(run(id, { op: "mirror", axis: "x" })).toBe("Mirror X")
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ open: 0, nonManifold: 0, flipped: 0, unpaired: 0, unpairedFaces: 0, ok: true })
        const el = els(id)
        const twin = twinOf(el)
        const uvAt = (f: MeshElements["faces"][number], v: number) => f.uvs![f.verts.indexOf(v)]
        let faces = 0
        for (const f of el.faces) {
            if (centroidX(el, f) >= 0) continue
            const g = faceOver(el, f.verts.map(v => twin.get(v)!))!
            expect(g === undefined ? "no twin face" : "twin").toBe("twin")
            for (const v of f.verts) {
                expect(uvAt(f, v)[0]).toBeCloseTo(uvAt(g, twin.get(v)!)[0], 5)
                expect(uvAt(f, v)[1]).toBeCloseTo(uvAt(g, twin.get(v)!)[1], 5)
            }
            // Glove_L's mirror is Glove_R; Body stays Body.
            const want = g.part === 2 ? 3 : g.part
            expect(f.part).toBe(want)
            faces++
        }
        expect(faces).toBe(12)
        // The hard edge has its mirror.
        const sharp = el.edges.filter(e => e.sharp)
        expect(sharp.length).toBe(2)
        expect(sharp.some(e => e.verts.every(v => el.verts.find(w => w.id === v)!.co[0] < 0))).toBe(true)
        // LeftArm 0.7 / hand.L 0.3 on +X; its twin has RightArm / hand.R.
        const name = (j: number) => JOINTS[j]
        for (const v of el.verts) {
            if (v.co[0] >= -1e-6) continue
            const w = v.weights!.map(([j, x]) => `${name(j)} ${x.toFixed(2)}`).sort()
            expect(w).toEqual(["RightArm 0.70", "hand.R 0.30"])
        }
    })

    test("Mirror refuses a face across the middle and says Symmetrize cuts it", () => {
        const id = cube(1)
        expect(run(id, { op: "mirror", axis: "x" })).toContain("Symmetrize")
    })

    test("Symmetrize cuts the faces across the middle, keeps the side asked for, and closes", () => {
        const id = cube(1)
        // Lopsided: a +X corner pulled out.
        const corner = els(id).verts.find(v => v.co[0] > 0.4 && v.co[1] > 0.4 && v.co[2] > 0.4)!
        run(id, { op: "transform", verts: [corner.id], translate: [0.2, 0, 0] })
        expect(magerie.mesh!.check(id, "x")!.unpaired).toBeGreaterThan(0)
        const out = magerie.mesh!.apply(id, { op: "symmetrize", axis: "x", side: "-" })!
        expect(out.label).toBe("Symmetrize -X (4 faces cut)")
        expect(out.symmetrize).toEqual({ kept: 5, mirrored: 5, cut: 4, snapped: 0 })
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ open: 0, nonManifold: 0, flipped: 0, unpaired: 0, unpairedFaces: 0, ok: true })
        const b = magerie.mesh!.info(id)!.bounds!
        expect(b.max[0]).toBeCloseTo(0.5, 5)
    })

    test("Symmetrize snaps a centre vertex an exporter left a hair off onto the plane", () => {
        const id = cube(2)
        const c = els(id).verts.find(v => Math.abs(v.co[0]) < 1e-6)!
        // Past the pairing tolerance (0.8 mm on this 1 m cube), inside the snap (1 mm).
        run(id, { op: "transform", verts: [c.id], translate: [0.0009, 0, 0] })
        expect(magerie.mesh!.check(id, "x")!.unpaired).toBe(1)
        const out = magerie.mesh!.apply(id, { op: "symmetrize", axis: "x" })!
        expect(out.symmetrize!.snapped).toBe(1)
        expect(els(id).verts.find(v => v.id === c.id)!.co[0]).toBe(0)
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0, open: 0 })
    })

    test("unpaired faces: a face cut differently on one side counts, with its twin; select finds them", () => {
        const id = cube(4)
        const el = els(id)
        const co = new Map(el.verts.map(v => [v.id, v.co]))
        // A quad in the middle of the +X side, cut in two: the shoulders differ.
        const side = el.faces.filter(f => f.verts.every(v => co.get(v)![0] > 0.49))
        const inner = side.find(f => f.verts.every(v => Math.abs(co.get(v)![1]) < 0.26 && co.get(v)![2] > -0.01 && co.get(v)![2] < 0.26))!
        expect(run(id, { op: "triangulate", faces: [inner.id] })).toBe("Triangulate (1 face)")
        const check = magerie.mesh!.check(id, "x")!
        expect(check.unpaired).toBe(0)
        expect(check.unpairedFaces).toBe(3)
        expect(check.ok).toBe(false)
        const out = magerie.mesh!.apply(id, { op: "select", unpaired: "faces", axis: "x" })!
        expect(out.unpaired).toBe(3)
        expect(magerie.mesh!.info(id)!.selected.faces.length).toBe(3)
    })

    test("Symmetrize a selection (one shoulder): only that region is replaced, the rest keeps its ids", () => {
        const id = cube(4)
        const el = els(id)
        const co = new Map(el.verts.map(v => [v.id, v.co]))
        const plusSide = el.faces.filter(f => f.verts.every(v => co.get(v)![0] > 0.49))
        const inner = plusSide.find(f => f.verts.every(v => Math.abs(co.get(v)![1]) < 0.26 && co.get(v)![2] > -0.01 && co.get(v)![2] < 0.26))!
        run(id, { op: "triangulate", faces: [inner.id] })
        const now = els(id)
        const nowCo = new Map(now.verts.map(v => [v.id, v.co]))
        const minusSide = now.faces.filter(f => f.verts.every(v => nowCo.get(v)![0] < -0.49)).map(f => f.id)
        const others = now.faces.filter(f => !f.verts.every(v => Math.abs(nowCo.get(v)![0]) > 0.49)).map(f => f.id)
        expect(minusSide.length).toBe(16)
        const out = magerie.mesh!.apply(id, { op: "symmetrize", axis: "x", side: "-", faces: minusSide })!
        expect(out.label).toBe("Symmetrize -X (selection)")
        expect(out.symmetrize).toMatchObject({ kept: 16, mirrored: 16 })
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ open: 0, nonManifold: 0, unpaired: 0, unpairedFaces: 0, ok: true })
        const after = new Set(els(id).faces.map(f => f.id))
        expect(others.every(f => after.has(f))).toBe(true)
        expect(magerie.mesh!.info(id)!.faces).toBe(96)
    })

    test("a selection whose border has a point with no twin grows past it, and says so", () => {
        const id = cube(4)
        const el = els(id)
        const co = new Map(el.verts.map(v => [v.id, v.co]))
        // A +X border vertex pulled off its twin's mirror.
        const rim = el.verts.find(v => v.co[0] < -0.49 && Math.abs(v.co[1] - 0.25) < 1e-6 && Math.abs(v.co[2] - 0.5) < 1e-6)!
        const minusSide = el.faces.filter(f => f.verts.every(v => co.get(v)![0] < -0.49)).map(f => f.id)
        const twin = el.verts.find(v => Math.abs(v.co[0] + rim.co[0]) < 1e-6 && Math.abs(v.co[1] - rim.co[1]) < 1e-6 && Math.abs(v.co[2] - rim.co[2]) < 1e-6)!
        run(id, { op: "transform", verts: [twin.id], translate: [0, 0.05, 0] })
        expect(run(id, { op: "symmetrize", axis: "x", side: "-", faces: minusSide })).toBe("Symmetrize -X (selection, grown by 2 faces)")
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, open: 0 })
    })

    test("after Symmetrize, a move with symmetry X lands on both sides", () => {
        const id = body()
        const corner = els(id).verts.find(v => v.co[0] > 0.4 && v.co[1] > 0.4 && v.co[2] > 0.4)!
        run(id, { op: "transform", verts: [corner.id], translate: [0.1, 0, 0] })
        run(id, { op: "symmetrize", axis: "x" })
        const a = els(id).verts.find(v => v.co[0] > 0.55 && v.co[1] > 0.4 && v.co[2] > 0.4)!
        run(id, { op: "transform", verts: [a.id], translate: [0, 0.2, 0], symmetry: "x" })
        const el = els(id)
        const b = el.verts.find(v => Math.abs(v.co[0] + 0.6) < 1e-5 && v.co[2] > 0.4 && v.co[1] > 0.65)
        expect(b === undefined ? "twin did not follow" : "followed").toBe("followed")
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0 })
    })

    test("Tris to Quads on a symmetric mesh gives a symmetric result", () => {
        const id = cube(4)
        // Triangles everywhere, nudged out of square on the + side, then made
        // symmetric: scores tie side for side, so a pick by edge order alone
        // would differ between the halves.
        run(id, { op: "triangulate" })
        const el = els(id)
        el.verts.forEach((v, i) => {
            if (v.co[0] > 1e-6) run(id, { op: "transform", verts: [v.id], translate: [jitter(i, 0) * 0.3, jitter(i, 1), jitter(i, 2)] })
        })
        deleteSide(id, -1)
        run(id, { op: "mirror", axis: "x" })
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0 })
        const out = magerie.mesh!.apply(id, { op: "trisToQuads" })!
        expect(out.quads!.joined).toBeGreaterThan(20)
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0 })
        // And with faces named under symmetry, the mirror half joins too.
        const id2 = cube(4)
        run(id2, { op: "triangulate" })
        deleteSide(id2, -1)
        run(id2, { op: "mirror", axis: "x" })
        const el2 = els(id2)
        const plus = el2.faces.filter(f => centroidX(el2, f) > 0).map(f => f.id)
        magerie.mesh!.apply(id2, { op: "trisToQuads", faces: plus, symmetry: "x" })
        expect(magerie.mesh!.check(id2, "x")).toMatchObject({ unpairedFaces: 0 })
        expect(magerie.mesh!.info(id2)!.faces).toBe(96)
    })

    test("a triangle across the middle that could pair either way pairs neither: never one side only", () => {
        // Three triangles in a row, the middle one across the plane: joining
        // it left or right scores the same, and either would leave the
        // halves different. The limits off, so only the rule decides.
        const id = magerie.mesh!.create()!
        made.push(id)
        run(id, { op: "build", verts: [[-1, 0, 0], [1, 0, 0], [0, 1, 0], [-1, 1, 0], [1, 1, 0]], faces: [[0, 1, 2], [0, 2, 3], [2, 1, 4]] })
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0 })
        const out = magerie.mesh!.apply(id, { op: "trisToQuads", faceAngle: 180, shapeAngle: 180 })!
        expect(out.quads).toEqual({ joined: 0, left: 3 })
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpairedFaces: 0 })
    })

    test("Triangulate: quads on their shorter diagonal, UVs and parts kept, the new triangles selected", () => {
        const id = cube(1)
        run(id, { op: "part", part: 4, faces: [els(id).faces[0].id] })
        const out = magerie.mesh!.apply(id, { op: "triangulate" })!
        expect(out.label).toBe("Triangulate (6 faces)")
        expect(out.triangulated).toEqual({ faces: 6, triangles: 12 })
        const el = els(id)
        expect(el.faces.every(f => f.verts.length === 3)).toBe(true)
        expect(el.faces.filter(f => f.part === 4).length).toBe(2)
        expect(el.faces.every(f => f.uvs !== undefined)).toBe(true)
        expect(magerie.mesh!.check(id)).toMatchObject({ open: 0, triangles: 12 })
        expect(run(id, { op: "triangulate" })).toContain("no face of four corners")
    })

    test("an imported model's quad splits in two by Connect on two opposite corners (Vertex Mode), or by Triangulate", () => {
        const id = cube(1)
        const glb = foreignGlb(magerie.mesh!.toGlb(id, "Cube")!.bytes)
        run(id, { op: "import", data: magerie.crypto.base64Encode(glb) })
        expect(magerie.mesh!.info(id)!.faces).toBe(12)
        run(id, { op: "trisToQuads" })
        const quad = els(id).faces[0]
        expect(quad.verts.length).toBe(4)
        expect(run(id, { op: "connect", verts: [quad.verts[0], quad.verts[2]] })).not.toContain("error")
        const el = els(id)
        expect(el.faces.length).toBe(7)
        expect(el.faces.filter(f => f.verts.length === 3).length).toBe(2)
        expect(magerie.mesh!.check(id)).toMatchObject({ open: 0, nonManifold: 0 })
        const quad2 = el.faces.find(f => f.verts.length === 4)!
        expect(run(id, { op: "triangulate", faces: [quad2.id] })).toBe("Triangulate (1 face)")
        expect(magerie.mesh!.info(id)!.faces).toBe(8)
    })
})

describeIf(MESH_VIEW, "Symmetrize - in the editor", () => {
    afterEach(() => releaseAllMeshes())

    test("Symmetry > in the right-click menu: Symmetrize either side and Select Unpaired, with what they did said", () => {
        const meshId = mountBoard()
        openEditor()
        cube(1, meshId)
        const corner = els(meshId).verts.find(v => v.co[0] > 0.4 && v.co[1] > 0.4 && v.co[2] > 0.4)!
        run(meshId, { op: "transform", verts: [corner.id], translate: [0.2, 0, 0] })
        noteMeshChanged("m1")
        settle()
        expect(magerie.mesh!.check(meshId, "x")!.unpaired).toBe(2)
        openMenu(centre())
        expect(submenuRows("Symmetry")).toEqual(["Symmetrize +X to -X", "Symmetrize -X to +X", "Select Unpaired", "Snap to Symmetry", "Symmetry Tolerance..."])
        // Select Unpaired from Object Mode: Vertex Mode, the unpaired lit, the count said.
        click(`context-menu-submenu-item-2`)
        settle()
        expect(state().mode).toBe("vertex")
        expect(state().selected.length).toBe(2)
        expect(getText("mesh-editor-notice-text")).toBe("2 vertices with no mirror twin across X within 1.0 mm")
        expectElement("mesh-editor-notice").toBeVisible()
        expectElement("mesh-editor-notice-text").toMeetWCAG("AA", "mesh-editor-notice")
        openMenu(centre())
        pickRow("Symmetry", "Symmetrize -X to +X")
        expect(getText("mesh-editor-notice-text")).toBe("Symmetrize -X (4 faces cut)")
        expect(magerie.mesh!.check(meshId, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0, open: 0 })
        openMenu(centre())
        pickRow("Symmetry", "Select Unpaired")
        expect(getText("mesh-editor-notice-text")).toBe("Both sides match exactly across X")
    })

    test("a refused op says why in the notice: Mirror across a face over the middle", () => {
        const meshId = mountBoard()
        openEditor()
        cube(1, meshId)
        noteMeshChanged("m1")
        settle()
        openMenu(centre())
        pickRow("Mirror")
        expect(getText("mesh-editor-notice-text")).toContain("cross the middle")
    })

    test("Tris to Quads Options: Face angle and Shape angle as fields, Join runs it with them", () => {
        const meshId = mountBoard()
        openEditor()
        cube(2, meshId)
        run(meshId, { op: "triangulate" })
        noteMeshChanged("m1")
        settle()
        openMenu(centre())
        expect(submenuRows("Join")).toEqual(["Tris to Quads", "Tris to Quads Options..."])
        click(`context-menu-submenu-item-1`)
        settle()
        for (const id of ["mesh-editor-quads-panel", "mesh-editor-quads-face-angle", "mesh-editor-quads-shape-angle", "mesh-editor-quads-join"]) {
            expectElement(id).toBeVisible()
        }
        expectElement("mesh-editor-quads-face-angle").toBeInsideOf("mesh-editor-quads-panel")
        expect(auditLayout("mesh-editor-quads-panel").filter(i => i.severity === "error")).toHaveLength(0)
        click("mesh-editor-quads-join")
        settle()
        expect(elementExists("mesh-editor-quads-panel")).toBe(false)
        expect(getText("mesh-editor-notice-text")).toBe("Tris to Quads (24 quads, 0 triangles left)")
    })

    test("the triangle readout counts the shown parts, the whole beside it while a part is hidden", () => {
        const meshId = mountBoard()
        openEditor()
        body(meshId)
        noteMeshChanged("m1")
        settle()
        expect(getText("mesh-editor-triangles")).toBe("48 triangles")
        magerie.mesh!.apply(meshId, { op: "parts", set: [{ part: 2, visible: false }] })
        noteMeshChanged("m1")
        settle()
        expect(getText("mesh-editor-triangles")).toBe("44 triangles (48 with hidden parts)")
    })
}, { platformGated: !MESH_VIEW })
