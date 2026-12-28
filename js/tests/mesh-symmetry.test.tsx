// Symmetry (docs/design/3d-character-workflow.md, Set A 2; src/core/mesh/
// MeshSymmetry.h): an op with "symmetry" runs mirrored across that axis's
// plane, the twins of moved vertices following and the centre held on the
// plane; Mirror makes the + side whole across it, welded; check reads the
// mesh's health, with a symmetry its unpaired vertices. In the editor the
// tools pill's Symmetry menu turns it on for every move and op.

import {
    describe, describeIf, test, expect, afterEach, click, pressKey, getText, elementExists, pointerSequence, primaryModifier, moveTo,
    expectElement, getRect, pixelAt,
} from "./framework"
import type { MeshElements, MeshOp } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, host, mountBoard, state, openEditor, settle, pickMode, centre, findHandle, menuIndex, clickIn, titleMenuRow } from "./mesh-editor-harness"

const made: string[] = []

function cube(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
    centreOnOrigin(id)
    return id
}

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function vertAt(id: string, co: [number, number, number]): { id: number; co: [number, number, number] } {
    const v = els(id).verts.find(w => w.co.every((c, k) => Math.abs(c - co[k]) < 1e-5))
    if (!v) throw new Error(`no vertex at ${co.join(", ")}`)
    return v as { id: number; co: [number, number, number] }
}

function coOf(id: string, vid: number): number[] {
    return els(id).verts.find(v => v.id === vid)!.co
}

/** The cube's face whose corners all sit at x = +0.5 (or -0.5). */
function sideFace(id: string, sign: 1 | -1): number {
    const el = els(id)
    const x = new Map(el.verts.map(v => [v.id, v.co[0]]))
    return el.faces.find(f => f.verts.every(v => Math.abs(x.get(v)! - sign * 0.5) < 1e-5))!.id
}

/** A loop of edges round the cube at x = 0: a centre line. */
function cutAtCentre(id: string): void {
    const el = els(id)
    const co = new Map(el.verts.map(v => [v.id, v.co]))
    const alongX = el.edges.find(e => Math.abs(co.get(e.verts[0])![0] - co.get(e.verts[1])![0]) > 0.9)!
    expect(run(id, { op: "loopCut", edge: alongX.id, factor: 0.5 })).not.toContain("error")
}

describe("Symmetry - the ops", () => {
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    test("a move with symmetry x takes the twin along, mirrored; one undo step puts both back", () => {
        const id = cube()
        const a = vertAt(id, [0.5, 0.5, 0.5])
        const b = vertAt(id, [-0.5, 0.5, 0.5])
        run(id, { op: "transform", verts: [a.id], translate: [0.2, 0.1, 0], symmetry: "x" })
        expect(coOf(id, a.id)[0]).toBeCloseTo(0.7, 5)
        expect(coOf(id, a.id)[1]).toBeCloseTo(0.6, 5)
        expect(coOf(id, b.id)[0]).toBeCloseTo(-0.7, 5)
        expect(coOf(id, b.id)[1]).toBeCloseTo(0.6, 5)
        expect(magerie.mesh!.check(id, "x")!.unpaired).toBe(0)
        magerie.mesh!.undo(id)
        expect(coOf(id, a.id)[0]).toBeCloseTo(0.5, 5)
        expect(coOf(id, b.id)[0]).toBeCloseTo(-0.5, 5)
    })

    test("without symmetry the same move leaves two vertices unpaired, and check names them", () => {
        const id = cube()
        const a = vertAt(id, [0.5, 0.5, 0.5])
        run(id, { op: "transform", verts: [a.id], translate: [0.2, 0, 0] })
        const check = magerie.mesh!.check(id, "x")!
        expect(check.unpaired).toBe(2)
        expect(check.unpairedIds).toContain(a.id)
        expect(check.ok).toBe(false)
    })

    test("of a pair both selected the + side leads: the two spread apart, not side by side", () => {
        const id = cube()
        const a = vertAt(id, [0.5, 0.5, 0.5])
        const b = vertAt(id, [-0.5, 0.5, 0.5])
        run(id, { op: "transform", verts: [a.id, b.id], translate: [0.25, 0, 0], symmetry: "x" })
        expect(coOf(id, a.id)[0]).toBeCloseTo(0.75, 5)
        expect(coOf(id, b.id)[0]).toBeCloseTo(-0.75, 5)
    })

    test("a vertex on the plane stays on it", () => {
        const id = cube()
        cutAtCentre(id)
        const mid = vertAt(id, [0, 0.5, 0.5])
        run(id, { op: "transform", verts: [mid.id], translate: [0.3, 0.1, 0], symmetry: "x" })
        expect(coOf(id, mid.id)[0]).toBe(0)
        expect(coOf(id, mid.id)[1]).toBeCloseTo(0.6, 5)
    })

    test("an extrude with symmetry extrudes the mirror face too, out its own way, in one step", () => {
        const id = cube()
        const before = magerie.mesh!.info(id)!.faces
        const label = run(id, { op: "extrude", faces: [sideFace(id, 1)], distance: 0.5, symmetry: "x" })
        expect(label).toContain("mirrored")
        const info = magerie.mesh!.info(id)!
        expect(info.faces).toBe(before + 8)
        expect(info.bounds!.max[0]).toBeCloseTo(1, 5)
        expect(info.bounds!.min[0]).toBeCloseTo(-1, 5)
        const check = magerie.mesh!.check(id, "x")!
        expect(check).toMatchObject({ unpaired: 0, open: 0, flipped: 0, nonManifold: 0, ok: true })
        // Both new faces selected.
        expect(info.selected.faces.length).toBe(2)
        magerie.mesh!.undo(id)
        expect(magerie.mesh!.info(id)!.faces).toBe(before)
    })

    test("Mirror keeps the + side and adds its mirror, welded on the plane: a closed mesh again", () => {
        const id = cube()
        cutAtCentre(id)
        // Drop the - side: what is left is open along the plane.
        const el = els(id)
        const x = new Map(el.verts.map(v => [v.id, v.co[0]]))
        const minus = el.faces.filter(f => f.verts.every(v => x.get(v)! <= 1e-6)).map(f => f.id)
        run(id, { op: "delete", faces: minus })
        expect(magerie.mesh!.check(id)!.open).toBeGreaterThan(0)
        // Pull a + corner out: the mirror must follow it.
        run(id, { op: "transform", verts: [vertAt(id, [0.5, 0.5, 0.5]).id], translate: [0.2, 0, 0] })
        expect(run(id, { op: "mirror", axis: "x" })).toBe("Mirror X")
        const check = magerie.mesh!.check(id, "x")!
        expect(check).toMatchObject({ open: 0, flipped: 0, nonManifold: 0, zeroArea: 0, unpaired: 0, ok: true })
        expect(magerie.mesh!.info(id)!.bounds!.min[0]).toBeCloseTo(-0.7, 5)
        expect(magerie.mesh!.info(id)!.valid).toBe(true)
    })

    test("check on a cube: 12 triangles, closed, none flipped; a bad symmetry word is refused", () => {
        const id = cube()
        expect(magerie.mesh!.check(id)).toMatchObject({ triangles: 12, open: 0, flipped: 0, zeroArea: 0, ok: true })
        expect(magerie.mesh!.check(id)!.unpaired).toBeUndefined()
        expect(run(id, { op: "transform", verts: [1], translate: [0, 0, 0], symmetry: "w" as "x" })).toContain("symmetry")
        expect(run(id, { op: "mirror", axis: "w" as "x" })).toContain("axis")
        // A face across the middle: Mirror asks for a centre line first.
        expect(run(id, { op: "mirror", axis: "x" })).toContain("Loop Cut")
    })
})

// The editor: the tools pill's Symmetry menu.

function type(text: string): void {
    for (const ch of text) {
        if (ch === ".") pressKey(".", "Period")
        else pressKey(ch, `Digit${ch}`)
    }
}

function pickSymmetry(label: "Off" | "X" | "Y" | "Z"): void {
    titleMenuRow("mesh-editor-symmetry", label)
}

describeIf(MESH_VIEW, "3D editor - symmetry", () => {
    afterEach(() => releaseAllMeshes())

    // A selection count sits beside the triangle count; under symmetry the
    // mirrored side lights too.
    test("a click says the count beside the triangles; with X on the twin lights in the hover gold and is counted", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        pickMode("vertex")
        const r = getRect("mesh-editor-viewport")
        const el = magerie.mesh!.elements(meshId)!
        const at = (co: [number, number, number]) => el.verts.find(v => v.co.every((c, k) => Math.abs(c - co[k]) < 1e-6))!.id
        /** Where a vertex is on screen: selected alone, the pivot is it. */
        const onScreen = (id: number) => {
            magerie.mesh!.apply(meshId, { op: "select", verts: [id] })
            settle()
            return { x: r.x + state().pivot!.x, y: r.y + state().pivot!.y }
        }
        // The new cube on the ground: top corners at y 1. A front right
        // corner, its twin across X, and a corner that is neither.
        const a = at([0.5, 1, 0.5]), b = at([-0.5, 1, 0.5]), other = at([0.5, 1, -0.5])
        const pa = onScreen(a), pb = onScreen(b), po = onScreen(other)
        magerie.mesh!.apply(meshId, { op: "select", verts: [] })
        settle()
        const gold = (p: { x: number; y: number }) => { const c = pixelAt(p.x, p.y); return c.r - c.b }
        // Plain vertices are white points.
        expect(gold(pb)).toBeLessThan(40)

        clickIn(pa)
        settle()
        expect(state().selected).toEqual([a])
        expect(getText("mesh-editor-selection")).toBe("1 vertex selected")
        expectElement("mesh-editor-selection").toBeVisible()
        expectElement("mesh-editor-selection").toBeInsideOf("mesh-editor")
        // Beside the triangle count, on its line, to its right.
        const tri = getRect("mesh-editor-triangles"), sel = getRect("mesh-editor-selection")
        expect(sel.x).toBeGreaterThan(tri.x + tri.width)
        expect(Math.abs(sel.y + sel.height / 2 - (tri.y + tri.height / 2))).toBeLessThan(2)
        expect(gold(pb)).toBeLessThan(40)

        pickSymmetry("X")
        expect(getText("mesh-editor-selection")).toBe("1 vertex selected, 1 mirrored")
        expect(gold(pb)).toBeGreaterThan(60)
        expect(gold(po)).toBeLessThan(40)
        // The twin lights; it is not selected.
        expect(state().selected).toEqual([a])

        // Faces: the +X side face, clicked; its mirror is the -X face.
        pickMode("face")
        const right = el.faces.find(f => f.verts.every(v => el.verts.find(w => w.id === v)!.co[0] > 0.4))!.id
        magerie.mesh!.apply(meshId, { op: "select", faces: [right] })
        settle()
        const face = { x: r.x + state().pivot!.x, y: r.y + state().pivot!.y }
        magerie.mesh!.apply(meshId, { op: "select", faces: [] })
        settle()
        clickIn(face)
        settle()
        expect(state().selected).toEqual([right])
        expect(getText("mesh-editor-selection")).toBe("1 face selected, 1 mirrored")

        pickSymmetry("Off")
        expect(getText("mesh-editor-selection")).toBe("1 face selected")
        // Nothing selected, nothing said.
        pressKey("Escape", "Escape")
        settle()
        expect(state().selected).toEqual([])
        expect(elementExists("mesh-editor-selection")).toBe(false)
        expectElement("mesh-editor-triangles").toBeVisible()
    })

    test("the Symmetry button opens Off, X, Y, Z; X lights it and reaches the viewport", () => {
        mountBoard()
        openEditor()
        expectElement("mesh-editor-symmetry").toBeVisible()
        expectElement("mesh-editor-symmetry").toBeInsideOf("editor-host")
        expect(state().symmetry).toBe("none")
        pickSymmetry("X")
        expect(host.editor!.symmetry).toBe("x")
        expect(state().symmetry).toBe("x")
        pickSymmetry("Off")
        expect(state().symmetry).toBe("none")
    })

    test("with X on, a Move of one corner by 0.25 moves its twin the other way, in one step", () => {
        const meshId = mountBoard()
        openEditor()
        pickSymmetry("X")
        pickMode("vertex")
        const a = magerie.mesh!.elements(meshId)!.verts.find(v => v.co[0] > 0.4 && v.co[1] > 0.4 && v.co[2] > 0.4)!
        const b = magerie.mesh!.elements(meshId)!.verts.find(v => v.co[0] < -0.4 && v.co[1] > 0.4 && v.co[2] > 0.4)!
        magerie.mesh!.apply(meshId, { op: "select", verts: [a.id] })
        settle()
        pressKey("w", "KeyW")
        let at: { x: number; y: number } | null = null
        for (const r of [60, 70, 50, 80, 90]) {
            try { at = findHandle("x", r); break } catch { /* the next radius */ }
        }
        expect(at === null ? "no x handle" : "found").toBe("found")
        pointerSequence([
            { type: "down", x: at!.x, y: at!.y, button: 0, buttons: 1 },
            { type: "move", x: at!.x + 12, y: at!.y, button: 0, buttons: 1 },
        ])
        // The twin follows in the preview already.
        type("0.25")
        pressKey("Enter", "Enter")
        pointerSequence([{ type: "up", x: at!.x + 12, y: at!.y, button: 0, buttons: 0 }])
        const after = magerie.mesh!.elements(meshId)!.verts
        expect(after.find(v => v.id === a.id)!.co[0]).toBeCloseTo(0.75, 5)
        expect(after.find(v => v.id === b.id)!.co[0]).toBeCloseTo(-0.75, 5)
        expect(host.log!.getActionsByScope("node:m1").length).toBe(1)
    })

    test("with X on, Cmd+E on the +X face extrudes the -X face too", () => {
        const meshId = mountBoard()
        openEditor()
        pickSymmetry("X")
        pressKey("q", "KeyQ")
        pickMode("face")
        const el = magerie.mesh!.elements(meshId)!
        const x = new Map(el.verts.map(v => [v.id, v.co[0]]))
        const plus = el.faces.find(f => f.verts.every(v => x.get(v)! > 0.49))!.id
        magerie.mesh!.apply(meshId, { op: "select", faces: [plus] })
        settle()
        moveTo(centre().x, centre().y)
        pressKey("e", "KeyE", primaryModifier())
        expect(state().live?.name).toBe("extrude")
        type("0.5")
        pressKey("Enter", "Enter")
        const b = magerie.mesh!.info(meshId)!.bounds!
        expect(b.max[0]).toBeCloseTo(1, 5)
        expect(b.min[0]).toBeCloseTo(-1, 5)
        expect(magerie.mesh!.check(meshId, "x")!.ok).toBe(true)
    })

    test("Mirror in the right-click menu, in Object Mode too, makes a half whole", () => {
        const meshId = mountBoard()
        openEditor()
        cutAtCentre(meshId)
        const el = els(meshId)
        const x = new Map(el.verts.map(v => [v.id, v.co[0]]))
        magerie.mesh!.apply(meshId, { op: "delete", faces: el.faces.filter(f => f.verts.every(v => x.get(v)! <= 1e-6)).map(f => f.id) })
        settle()
        expect(magerie.mesh!.info(meshId)!.faces).toBe(5)
        const c = centre()
        pointerSequence([
            { type: "down", x: c.x, y: c.y, button: 2, buttons: 2 },
            { type: "up", x: c.x, y: c.y, button: 2, buttons: 0 },
        ])
        settle()
        const i = menuIndex("Mirror")
        expect(elementExists(`context-menu-item-${i}`)).toBe(true)
        expect(getText(`context-menu-item-${i}-label`)).toBe("Mirror")
        click(`context-menu-item-${i}`)
        settle()
        expect(magerie.mesh!.info(meshId)!.faces).toBe(10)
        expect(magerie.mesh!.check(meshId, "x")).toMatchObject({ open: 0, unpaired: 0, ok: true })
    })
}, { platformGated: !MESH_VIEW })
