// Symmetry's one pairing rule (src/core/mesh/MeshSymmetry.h PairTolerance;
// Select Unpaired once found 27 on a body where 5 differ). Twins pair within
// a tolerance that scales with the mesh (about 1 mm on a 1.3 m body), shown
// parts only, copies at one place counted once; a twin off by a hair is its
// own tier, which Snap to Symmetry puts exact without touching the topology.
// Every mesh here is made by the test.

import {
    describe, describeIf, test, expect, afterEach, click, getText, expectElement, auditLayout, getRect, elementExists,
} from "./framework"
import type { MeshElements, MeshOp } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"
import { noteMeshChanged, releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, mountBoard, openEditor, settle, centre, openMenu, pickRow, pickMode, state, titleMenuRow } from "./mesh-editor-harness"

const made: string[] = []

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function cube(subdivisions: number, size = 1, id = magerie.mesh!.create()!): string {
    if (!made.includes(id)) made.push(id)
    expect(run(id, { op: "primitive", shape: "cube", settings: { subdivisions, size } })).not.toContain("error")
    centreOnOrigin(id)
    return id
}

/** A vertex on the +X side, off the plane, by a fixed pick. */
function plusVertex(el: MeshElements, n: number): MeshElements["verts"][number] {
    return el.verts.filter(v => v.co[0] > 0.1).sort((a, b) => a.id - b.id)[n]
}

/** A small, fixed nudge (no Math.random: the same each run). */
function noise(i: number, k: number, size: number): number {
    const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453
    return (s - Math.floor(s) - 0.5) * 2 * size
}

describe("Symmetry pairing - one rule", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("the tolerance scales with the shown mesh: about 1 mm on a 1.3 m body, 0.1 mm at least; check says it", () => {
        const body = cube(2, 1.3)
        expect(magerie.mesh!.info(body)!.pairTolerance).toBeCloseTo(0.00104, 6)
        expect(magerie.mesh!.check(body, "x")!.tolerance).toBeCloseTo(0.00104, 6)
        const small = cube(1, 0.05)
        expect(magerie.mesh!.info(small)!.pairTolerance).toBe(0.0001)
    })

    test("two tiers: float noise and sub-mm misses are off by a hair, not unpaired; a 5 mm miss is unpaired", () => {
        const id = cube(4, 1.3)
        // Every vertex nudged under 0.4 mm: an exporter's rounding.
        for (const v of els(id).verts) {
            run(id, { op: "transform", verts: [v.id], translate: [noise(v.id, 0, 0.0002), noise(v.id, 1, 0.0002), noise(v.id, 2, 0.0002)] })
        }
        // At the old fixed 0.1 mm, most of them read as unpaired.
        expect(magerie.mesh!.apply(id, { op: "select", unpaired: "verts", axis: "x", tolerance: 0.0001 })!.unpaired).toBeGreaterThan(20)
        const hair = magerie.mesh!.apply(id, { op: "select", unpaired: "verts", axis: "x" })!
        expect(hair.unpaired).toBe(0)
        expect(hair.near).toBeGreaterThan(20)
        expect(hair.tolerance).toBeCloseTo(0.00104, 6)
        // A real difference: one vertex 5 mm out. It and its old twin have none.
        const far = plusVertex(els(id), 3)
        run(id, { op: "transform", verts: [far.id], translate: [0, 0.005, 0] })
        const out = magerie.mesh!.apply(id, { op: "select", unpaired: "verts", axis: "x" })!
        expect(out.unpaired).toBe(2)
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 2, unpairedVerts: 2 })
    })

    test("Snap to Symmetry puts every near twin exact and leaves the topology and the real misses alone; one undo step", () => {
        const id = cube(4, 1.3)
        const el0 = els(id)
        const near = plusVertex(el0, 1)
        const far = plusVertex(el0, 5)
        const mid = el0.verts.find(v => Math.abs(v.co[0]) < 1e-6 && v.co[1] > 0.6)!
        run(id, { op: "transform", verts: [near.id], translate: [0.0003, -0.0002, 0.0001] })
        run(id, { op: "transform", verts: [far.id], translate: [0, 0.008, 0] })
        run(id, { op: "transform", verts: [mid.id], translate: [0.0006, 0, 0] })
        const before = magerie.mesh!.check(id, "x")!
        expect(before.unpaired).toBe(2)
        const out = magerie.mesh!.apply(id, { op: "snapSymmetry", axis: "x" })!
        expect(out.label).toBe("Snap to Symmetry (3 vertices moved, the largest 0.60 mm, within 1.0 mm)")
        expect(out.snapped).toBe(3)
        const el = els(id)
        expect(el.faces.length).toBe(el0.faces.length)
        expect(el.verts.length).toBe(el0.verts.length)
        // The centre vertex lies on the plane, exactly.
        expect(el.verts.find(v => v.id === mid.id)!.co[0]).toBe(0)
        // The near pair: each exactly on the other's mirror.
        const n = el.verts.find(v => v.id === near.id)!
        const twin = el.verts.find(v => v.id !== n.id && Math.abs(v.co[0] + n.co[0]) < 1e-7 && Math.abs(v.co[1] - n.co[1]) < 1e-7 && Math.abs(v.co[2] - n.co[2]) < 1e-7)
        expect(twin !== undefined).toBe(true)
        const after = magerie.mesh!.apply(id, { op: "select", unpaired: "verts", axis: "x" })!
        expect(after).toMatchObject({ unpaired: 2, near: 0 })
        // Nothing left to snap: refused in words.
        expect(magerie.mesh!.apply(id, { op: "snapSymmetry", axis: "x" })).toBeNull()
        expect(magerie.mesh!.lastError()).toBe("Nothing to snap: every twin within 1.0 mm is exact already")
    })

    test("hidden parts are not counted, and copies at one place count once", () => {
        const id = cube(2, 1.3)
        const el = els(id)
        // A piece on +X only, its own part: lopsided while shown.
        run(id, { op: "part", part: 1, faces: el.faces.map(f => f.id) })
        const out = magerie.mesh!.apply(id, { op: "primitive", shape: "cube", settings: { size: 0.1 }, add: true })!
        run(id, { op: "transform", verts: out.made.verts, translate: [0.9, 0, 0] })
        run(id, { op: "part", part: 2, faces: out.made.faces })
        expect(magerie.mesh!.check(id, "x")!.unpaired).toBe(8)
        run(id, { op: "parts", set: [{ part: 2, visible: false }] })
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0 })
        // Copies at one place: a face built again over a top face's corners
        // (a part's copy of a seam point), its outer corner then moved 5 mm
        // with the copy. Two places (it and its old twin), three vertices;
        // the faces still pair by place elsewhere.
        run(id, { op: "parts", set: [{ part: 2, visible: true }] })
        run(id, { op: "delete", faces: out.made.faces })
        const now = els(id)
        const at = new Map(now.verts.map(v => [v.id, v.co]))
        const top = now.faces.find(f => f.verts.every(v => at.get(v)![1] > 0.6) && f.verts.some(v => at.get(v)![0] > 0.6 && at.get(v)![2] > 0.6))!
        const copy = magerie.mesh!.apply(id, { op: "build", verts: top.verts.map(v => [...at.get(v)!] as [number, number, number]), faces: [[0, 1, 2, 3]] })!
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0 })
        const outer = els(id).verts.filter(v => v.co[0] > 0.6 && v.co[1] > 0.6 && v.co[2] > 0.6)
        expect(outer.length).toBe(2)
        run(id, { op: "transform", verts: outer.map(v => v.id), translate: [0, 0.005, 0] })
        const check = magerie.mesh!.check(id, "x")!
        expect(check.unpaired).toBe(2)
        expect(check.unpairedVerts).toBe(3)
        expect(copy.made.faces.length).toBe(1)
    })

    test("Symmetrize and Tris to Quads pair by the same rule, and take its tolerance", () => {
        const id = cube(4, 1.3)
        // Sub-mm noise everywhere: Symmetrize on a selection meets its border's twins.
        for (const v of els(id).verts) run(id, { op: "transform", verts: [v.id], translate: [0, noise(v.id, 1, 0.0003), 0] })
        const el = els(id)
        const co = new Map(el.verts.map(v => [v.id, v.co]))
        const shoulder = el.faces.filter(f => f.verts.every(v => co.get(v)![0] > 0.2 && co.get(v)![1] > 0.3)).map(f => f.id)
        expect(run(id, { op: "symmetrize", axis: "x", side: "+", faces: shoulder })).toBe("Symmetrize +X (selection)")
        // Too tight a tolerance: the border has no twins, refused in words.
        const id2 = cube(4, 1.3)
        for (const v of els(id2).verts) run(id2, { op: "transform", verts: [v.id], translate: [0, noise(v.id, 1, 0.0003), 0] })
        const el2 = els(id2)
        const co2 = new Map(el2.verts.map(v => [v.id, v.co]))
        const s2 = el2.faces.filter(f => f.verts.every(v => co2.get(v)![0] > 0.2 && co2.get(v)![1] > 0.3)).map(f => f.id)
        // Too tight a tolerance: no border point pairs, so the selection grows
        // to the centre line, where every point is its own twin.
        expect(run(id2, { op: "symmetrize", axis: "x", side: "+", faces: s2, snap: 0, tolerance: 0.00001 })).toMatch(/grown by \d+ faces/)
        expect(run(id2, { op: "trisToQuads", tolerance: 0 })).toContain("tolerance is metres")
    })
})

/** Positions by vertex id. */
function at(id: string): Map<number, [number, number, number]> {
    return new Map(els(id).verts.map(v => [v.id, v.co as [number, number, number]]))
}

function dist(a: number[], b: number[]): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

describe("Snap to Symmetry - one to one, places exact, parts kept apart", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("two points 0.5 mm apart on one side stay apart: each keeps its own twin", () => {
        const id = cube(1, 1.3)
        // A1 and A2 0.5 mm apart; their twins B1 near A1's mirror and B2
        // further off, so nearest-only would give both A's the twin B1.
        const pts: Array<[number, number, number]> = [
            [0.3, 0.5, 0], [0.3, 0.5005, 0], [0.35, 0.6, 0],
            [-0.3002, 0.5, 0], [-0.3, 0.5011, 0], [-0.35, 0.6, 0],
        ]
        const out = magerie.mesh!.apply(id, { op: "build", verts: pts, faces: [[0, 1, 2], [3, 5, 4]] })!
        const [a1, a2, , b1, b2] = out.made.verts
        expect(magerie.mesh!.apply(id, { op: "snapSymmetry", axis: "x" })).not.toBeNull()
        const co = at(id)
        expect(dist(co.get(a1)!, co.get(a2)!)).toBeGreaterThan(0.0004)
        expect(dist(co.get(b1)!, co.get(b2)!)).toBeGreaterThan(0.0004)
        expect(dist(co.get(a1)!, [-co.get(b1)![0], co.get(b1)![1], co.get(b1)![2]])).toBeLessThan(1e-6)
        expect(dist(co.get(a2)!, [-co.get(b2)![0], co.get(b2)![1], co.get(b2)![2]])).toBeLessThan(1e-6)
    })

    test("a shell 0.8 mm over the skin stays a shell; while hidden, Snap leaves it alone", () => {
        const id = cube(1, 1.3)
        const el = els(id)
        run(id, { op: "part", part: 1, faces: el.faces.map(f => f.id) })
        // The shell: a quad 0.8 mm over the top on each side, a little off.
        const y = 0.65 + 0.0008
        const shell = magerie.mesh!.apply(id, { op: "build", verts: [
            [0.1, y, -0.1], [0.1, y, 0.1], [0.3001, y, 0.1], [0.3, y, -0.1],
            [-0.1, y, -0.1], [-0.3, y, -0.1], [-0.3, y, 0.1004], [-0.1, y, 0.1],
        ], faces: [[0, 1, 2, 3], [4, 5, 6, 7]] })!
        // And skin under it on both sides, the same corners 0.8 mm lower.
        const skin = magerie.mesh!.apply(id, { op: "build", verts: [
            [0.1, 0.65, -0.1], [0.1, 0.65, 0.1], [0.3, 0.65, 0.1], [0.3, 0.65, -0.1],
            [-0.1, 0.65, -0.1], [-0.3, 0.65, -0.1], [-0.3, 0.65, 0.1], [-0.1, 0.65, 0.1],
        ], faces: [[0, 1, 2, 3], [4, 5, 6, 7]] })!
        run(id, { op: "part", part: 2, faces: shell.made.faces })
        run(id, { op: "part", part: 3, faces: skin.made.faces })
        run(id, { op: "parts", set: [{ part: 2, name: "Sleeve", visible: false }, { part: 3, name: "Skin" }] })
        const before = at(id)
        // The one rule: the shell is hidden, so it does not move.
        expect(magerie.mesh!.apply(id, { op: "snapSymmetry", axis: "x" })).toBeNull()
        expect(magerie.mesh!.lastError()).toContain("Nothing to snap")
        run(id, { op: "parts", set: [{ part: 2, visible: true }] })
        const out = magerie.mesh!.apply(id, { op: "snapSymmetry", axis: "x" })!
        // One shell pair is off (0.1 mm): both move, nothing else.
        expect(out.snapped).toBe(2)
        const after = at(id)
        // Every shell point stays 0.8 mm over its skin point.
        for (let k = 0; k < 8; k++) {
            const s = after.get(shell.made.verts[k])!, u = after.get(skin.made.verts[k])!
            expect(s[1] - u[1]).toBeCloseTo(0.0008, 6)
            expect(dist(u, before.get(skin.made.verts[k])!)).toBe(0)
        }
    })

    test("a twin in the mirror-named part is taken over a nearer one in another part", () => {
        // Glove_R's point 0.9 mm off the mirror, Body's 0.2 mm and 1.1 mm from
        // Glove_R's: nearest-only would pair the glove with the body.
        const id = cube(1, 1.3)
        run(id, { op: "part", part: 1, faces: els(id).faces.map(f => f.id) })
        const glove = magerie.mesh!.apply(id, { op: "build", verts: [[0.3, 0.2, 0], [0.35, 0.2, 0], [0.3, 0.25, 0]], faces: [[0, 1, 2]] })!
        const gloveR = magerie.mesh!.apply(id, { op: "build", verts: [[-0.3, 0.2009, 0], [-0.3, 0.25, 0], [-0.35, 0.2, 0]], faces: [[0, 1, 2]] })!
        const body = magerie.mesh!.apply(id, { op: "build", verts: [[-0.3, 0.1998, 0], [-0.3, 0.1998, 0.05], [-0.32, 0.1998, 0.05]], faces: [[0, 1, 2]] })!
        run(id, { op: "part", part: 2, faces: glove.made.faces })
        run(id, { op: "part", part: 3, faces: gloveR.made.faces })
        run(id, { op: "part", part: 4, faces: body.made.faces })
        run(id, { op: "parts", set: [{ part: 2, name: "Glove_L" }, { part: 3, name: "Glove_R" }, { part: 4, name: "Body" }] })
        magerie.mesh!.apply(id, { op: "snapSymmetry", axis: "x" })
        const co = at(id)
        const a = co.get(glove.made.verts[0])!, b = co.get(gloveR.made.verts[0])!
        expect(dist(a, [-b[0], b[1], b[2]])).toBeLessThan(1e-6)
        expect(co.get(body.made.verts[0])![1]).toBeCloseTo(0.1998, 6)
    })

    test("moved counts moves over a micrometre and says the largest", () => {
        const id = cube(2, 1.3)
        const v = plusVertex(els(id), 2)
        run(id, { op: "transform", verts: [v.id], translate: [0, 0.0006, 0] })
        const out = magerie.mesh!.apply(id, { op: "snapSymmetry", axis: "x" })!
        expect(out.snapped).toBe(2)
        expect(out.largest).toBeCloseTo(0.0003, 6)
        expect(out.label).toBe("Snap to Symmetry (2 vertices moved, the largest 0.30 mm, within 1.0 mm)")
    })
})

describe("Symmetrize Selection - grows to fit, else marks what does not", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a border point with no twin: the selection grows ring by ring until it fits, the faces added said", () => {
        const id = cube(8, 1.3)
        const el = els(id)
        // A +X point 5 mm out: no twin. One face using it selected.
        const odd = el.verts.find(v => v.co[0] > 0.6 && Math.abs(v.co[1]) < 0.1 && Math.abs(v.co[2]) < 0.1)!
        run(id, { op: "transform", verts: [odd.id], translate: [0, 0.005, 0] })
        const face = els(id).faces.find(f => f.verts.includes(odd.id))!
        const label = run(id, { op: "symmetrize", axis: "x", side: "+", faces: [face.id] })
        expect(label).toMatch(/^Symmetrize \+X \(selection, grown by \d+ faces\)$/)
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, unpairedFaces: 0, open: 0 })
    })

    test("more than eight rings from the centre with no twins: refused in plain words", () => {
        const id = cube(24, 1.3)
        // Every +X point off its twin by 5 mm: no ring short of the centre fits.
        run(id, { op: "transform", verts: els(id).verts.filter(v => v.co[0] > 0.01).map(v => v.id), translate: [0, 0.005, 0] })
        const co = at(id)
        const face = els(id).faces.find(f => f.verts.every(v => co.get(v)![0] > 0.3))!
        expect(run(id, { op: "symmetrize", axis: "x", side: "+", faces: [face.id] }))
            .toMatch(/^error: Symmetrize: 4 points on the selection's edge have no twin on the other side \(marked\)\. Select a little more, or the whole mesh$/)
    })
})

describeIf(MESH_VIEW, "Symmetry pairing - in the editor", () => {
    afterEach(() => releaseAllMeshes())

    test("Symmetry Tolerance...: Auto from the mesh, Select Unpaired and Snap to Symmetry from the panel, the tolerance said", () => {
        const meshId = mountBoard()
        openEditor()
        cube(2, 1.3, meshId)
        const near = plusVertex(els(meshId), 1)
        run(meshId, { op: "transform", verts: [near.id], translate: [0.0004, 0, 0] })
        noteMeshChanged("m1")
        settle()
        openMenu(centre())
        pickRow("Symmetry", "Symmetry Tolerance...")
        expectElement("mesh-editor-symmetry-panel").toBeVisible()
        expect(getText("mesh-editor-symmetry-hint")).toBe("Auto: 1.04 mm, from the mesh's size")
        expectElement("mesh-editor-symmetry-hint").toMeetWCAG("AA", "mesh-editor-symmetry-panel")
        // The hint stands in from the panel's edge, as the rows above it do.
        expect(getRect("mesh-editor-symmetry-hint").x - getRect("mesh-editor-symmetry-panel").x).toBeGreaterThanOrEqual(8)
        expectElement("mesh-editor-symmetry-snap").toBeInsideOf("mesh-editor-symmetry-panel")
        expect(auditLayout("mesh-editor-symmetry-panel").filter(i => i.severity === "error")).toHaveLength(0)
        click("mesh-editor-symmetry-check")
        settle()
        expect(getText("mesh-editor-notice-text")).toBe("Every vertex has a mirror twin within 1.0 mm. 2 are off by a hair: Snap to Symmetry")
        click("mesh-editor-symmetry-snap")
        settle()
        expect(getText("mesh-editor-notice-text")).toBe("Snap to Symmetry (2 vertices moved, the largest 0.20 mm, within 1.0 mm)")
        click("mesh-editor-symmetry-check")
        settle()
        expect(getText("mesh-editor-notice-text")).toBe("Both sides match exactly across X")
    })

    test("the panel closes with the editor: the next editor opens without it", () => {
        mountBoard()
        openEditor()
        openMenu(centre())
        pickRow("Symmetry", "Symmetry Tolerance...")
        expectElement("mesh-editor-symmetry-panel").toBeVisible()
        mountBoard()
        openEditor()
        expect(elementExists("mesh-editor-done")).toBe(true)
        expect(elementExists("mesh-editor-symmetry-panel")).toBe(false)
    })

    test("Symmetrize Selection refused: the notice in plain words, the face selection kept", () => {
        const meshId = mountBoard()
        openEditor()
        cube(24, 1.3, meshId)
        run(meshId, { op: "transform", verts: els(meshId).verts.filter(v => v.co[0] > 0.01).map(v => v.id), translate: [0, 0.005, 0] })
        const co = at(meshId)
        const face = els(meshId).faces.find(f => f.verts.every(v => co.get(v)![0] > 0.3))!
        noteMeshChanged("m1")
        settle()
        pickMode("face")
        magerie.mesh!.apply(meshId, { op: "select", faces: [face.id] })
        noteMeshChanged("m1")
        settle()
        // The tools pill's Symmetry button: its flyout ends with the Symmetry rows.
        titleMenuRow("mesh-editor-symmetry", "Symmetrize Selection +X to -X")
        expect(getText("mesh-editor-notice-text")).toMatch(/^Symmetrize: 4 points on the selection's edge have no twin on the other side \(marked\)\. Select a little more, or the whole mesh$/)
        expect(state().selected).toEqual([face.id])
        // The count (and the marks, from the same points): the selected
        // face's own corners, not the edge eight rings out.
    })
}, { platformGated: !MESH_VIEW })
