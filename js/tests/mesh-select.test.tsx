// Phase 2c, selection (docs/design/3d-mesh.md sections 11 and 13.2): the
// select op's selectors (edge loops and rings, all, grow, shrink, linked,
// invert), the same for agents and the editor; in the editor a double-click
// on an edge selects its loop (Shift adds one), Cmd+A, Cmd+Shift+I, > and <,
// and the right-click menu's Select rows.

import {
    describe, describeIf, test, expect, afterEach, click, pressKey, moveTo, primaryModifier, getText, elementExists, getRect,
} from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import type { MeshOp } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"
import { MESH_VIEW, mountBoard, state, openEditor, settle, menuIndex, pickMode, centre, clickIn, openMenu } from "./mesh-editor-harness"

const created: string[] = []

function mesh(op: MeshOp): string {
    const id = magerie.mesh!.create()!
    created.push(id)
    expect(magerie.mesh!.apply(id, op) !== null).toBe(true)
    if (op.op === "primitive") centreOnOrigin(id)
    return id
}

function selected(id: string): { verts: number[]; edges: number[]; faces: number[] } {
    return magerie.mesh!.info(id)!.selected
}

function select(id: string, op: MeshOp): void {
    const out = magerie.mesh!.apply(id, op)
    if (!out) throw new Error(`select refused: ${magerie.mesh!.lastError()}`)
    expect(out.edit).toBe(false)
}

/** Each edge's two ends' positions. */
function edgeEnds(id: string): Map<number, [number[], number[]]> {
    const el = magerie.mesh!.elements(id)!
    const co = new Map(el.verts.map(v => [v.id, v.co]))
    return new Map(el.edges.map(e => [e.id, [co.get(e.verts[0])!, co.get(e.verts[1])!]]))
}

/** The edge of `id` from a to b (either way round). */
function edgeBetween(id: string, a: number[], b: number[]): number {
    const near = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-4
    for (const [e, [p, q]] of edgeEnds(id)) if ((near(p, a) && near(q, b)) || (near(p, b) && near(q, a))) return e
    throw new Error(`no edge from ${a} to ${b}`)
}

describe("mesh select op - loops, rings, grow, shrink", () => {
    afterEach(() => { for (const id of created.splice(0)) magerie.mesh!.release(id) })

    test("the loop through an edge on a cube cut in two goes round the cube: eight edges, closed", () => {
        const id = mesh({ op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
        // On the front face's middle row: from the left edge's midpoint to the face's centre.
        const e = edgeBetween(id, [-0.5, 0, 0.5], [0, 0, 0.5])
        select(id, { op: "select", edges: { loop: e } })
        const loop = selected(id).edges
        expect(loop.length).toBe(8)
        // Every edge of it lies on the ground plane's height: the cube's equator.
        const ends = edgeEnds(id)
        for (const l of loop) for (const p of ends.get(l)!) expect(Math.abs(p[1])).toBeLessThan(1e-4)
    })

    test("the ring through the same edge crosses the quads: eight edges parallel to X, side by side", () => {
        const id = mesh({ op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
        const e = edgeBetween(id, [-0.5, 0, 0.5], [0, 0, 0.5])
        select(id, { op: "select", edges: { ring: e } })
        const ring = selected(id).edges
        expect(ring.length).toBe(8)
        const ends = edgeEnds(id)
        for (const r of ring) {
            const [p, q] = ends.get(r)!
            expect([Math.min(p[0], q[0]), Math.max(p[0], q[0])]).toEqual([-0.5, 0])
        }
    })

    test("a loop stops at a pole: on a plain cube every corner has three edges, so the loop is the edge", () => {
        const id = mesh({ op: "primitive", shape: "cube" })
        const e = edgeBetween(id, [-0.5, -0.5, 0.5], [0.5, -0.5, 0.5])
        select(id, { op: "select", edges: { loop: e } })
        expect(selected(id).edges).toEqual([e])
    })

    test("on an open border the loop follows the border round", () => {
        const id = mesh({ op: "primitive", shape: "plane", settings: { subdivisions: 2 } })
        const ends = edgeEnds(id)
        const border = [...ends.entries()].filter(([, [p, q]]) => [p, q].every(c => Math.abs(Math.abs(c[0]) - 0.5) < 1e-4) ||
            [p, q].every(c => Math.abs(Math.abs(c[2]) - 0.5) < 1e-4)).map(([e]) => e).sort((a, b) => a - b)
        expect(border.length).toBe(8)
        select(id, { op: "select", edges: { loop: border[0] } })
        expect(selected(id).edges).toEqual(border)
    })

    test("loops add up: mode add keeps the first loop", () => {
        const id = mesh({ op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
        const equator = edgeBetween(id, [-0.5, 0, 0.5], [0, 0, 0.5])
        const upright = edgeBetween(id, [0, -0.5, 0.5], [0, 0, 0.5])
        select(id, { op: "select", edges: { loop: equator } })
        select(id, { op: "select", mode: "add", edges: { loop: upright } })
        expect(selected(id).edges.length).toBe(16)
        select(id, { op: "select", edges: { loop: [equator, upright] } })
        expect(selected(id).edges.length).toBe(16)
    })

    test("grow takes in every face touching the selection; shrink takes it back to the one face", () => {
        const id = mesh({ op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
        const face = magerie.mesh!.elements(id)!.faces[0].id
        select(id, { op: "select", faces: [face] })
        select(id, { op: "select", grow: "faces" })
        // Its own side's four, and two on each of the two sides it meets.
        expect(selected(id).faces.length).toBe(8)
        select(id, { op: "select", shrink: "faces" })
        expect(selected(id).faces).toEqual([face])
    })

    test("vertices grow along their edges and shrink from the rim", () => {
        const id = mesh({ op: "primitive", shape: "cube" })
        const v = magerie.mesh!.elements(id)!.verts[0].id
        select(id, { op: "select", verts: [v] })
        select(id, { op: "select", grow: "verts" })
        expect(selected(id).verts.length).toBe(4)
        select(id, { op: "select", shrink: "verts" })
        expect(selected(id).verts).toEqual([v])
    })

    test("all, invert and linked", () => {
        const id = mesh({ op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
        select(id, { op: "select", faces: "all" })
        expect(selected(id).faces.length).toBe(24)
        const face = magerie.mesh!.elements(id)!.faces[3].id
        select(id, { op: "select", faces: [face] })
        select(id, { op: "select", invert: "faces" })
        expect(selected(id).faces.length).toBe(23)
        expect(selected(id).faces.includes(face)).toBe(false)
        select(id, { op: "select", edges: [magerie.mesh!.elements(id)!.edges[0].id] })
        select(id, { op: "select", linked: "edges" })
        expect(selected(id).edges.length).toBe(48)
        // None of it is an undo step: only the primitive and the centring are.
        expect(magerie.mesh!.history(id)!.undo).toBe(2)
    })

    test("a selector the op cannot read is refused with the reason", () => {
        const id = mesh({ op: "primitive", shape: "cube" })
        const face = magerie.mesh!.elements(id)!.faces[0].id
        expect(magerie.mesh!.apply(id, { op: "select", faces: { loop: face } } as unknown as MeshOp)).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("faces is an array of ids")
        expect(magerie.mesh!.apply(id, { op: "select", grow: "faces", faces: [face] } as unknown as MeshOp)).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("stands alone")
        expect(magerie.mesh!.apply(id, { op: "select", edges: { loop: 99999 } })).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("no edge 99999")
    })
})

describeIf(MESH_VIEW, "3D editor - selecting loops, growing, the Select menu", () => {
    afterEach(() => releaseAllMeshes())

    function cutCube(): string {
        const meshId = mountBoard()
        magerie.mesh!.apply(meshId, { op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
        openEditor()
        // The tool lasts across sessions: Select, so no gizmo covers the mesh.
        pressKey("q", "KeyQ")
        return meshId
    }

    /** The loop through `edge`, as the engine gives it (the selection is put back). */
    function loopOf(meshId: string, edge: number): number[] {
        const before = magerie.mesh!.info(meshId)!.selected.edges
        magerie.mesh!.apply(meshId, { op: "select", edges: { loop: edge } })
        const loop = magerie.mesh!.info(meshId)!.selected.edges
        magerie.mesh!.apply(meshId, { op: "select", edges: before })
        return loop
    }

    /** The screen point over `edge` (the viewport's pivot with it alone
     *  selected), checked by hovering it. The selection is cleared. */
    function edgeOnScreen(meshId: string, edge: number): { x: number; y: number } {
        magerie.mesh!.apply(meshId, { op: "select", edges: [edge] })
        settle()
        const r = getRect("mesh-editor-viewport")
        const pivot = state().pivot!
        magerie.mesh!.apply(meshId, { op: "select", edges: [] })
        settle()
        const at = { x: r.x + pivot.x, y: r.y + pivot.y }
        moveTo(at.x, at.y)
        expect(state().hover).toBe(edge)
        return at
    }

    test("a double-click on an edge selects its loop; Shift and a double-click adds a second", () => {
        const meshId = cutCube()
        pickMode("edge")
        // Two edges on the front face (+z, facing the camera): one on the
        // cube's equator, one upright across it, in different loops. The
        // cube rests on the ground: its equator is at y = 0.5.
        const equator = edgeBetween(meshId, [-0.5, 0.5, 0.5], [0, 0.5, 0.5])
        const upright = edgeBetween(meshId, [0, 0, 0.5], [0, 0.5, 0.5])
        const a = edgeOnScreen(meshId, equator)
        const b = edgeOnScreen(meshId, upright)
        clickIn(a)
        expect(state().selected).toEqual([equator])
        clickIn(a)
        const loop = loopOf(meshId, equator)
        expect(loop.length).toBe(8)
        expect(state().selected).toEqual(loop)
        clickIn(b, magerie.Modifier.Shift)
        clickIn(b, magerie.Modifier.Shift)
        const both = [...loop, ...loopOf(meshId, upright)].sort((x, y) => x - y)
        expect(both.length).toBe(16)
        expect(state().selected).toEqual(both)
        // A click on another edge after a click is no double-click.
        clickIn(a)
        clickIn(b)
        expect(state().selected).toEqual([upright])
    })

    test("Cmd+A selects all, Cmd+Shift+I inverts, > grows and < shrinks", () => {
        cutCube()
        pickMode("face")
        const c = centre()
        clickIn({ x: c.x - 30, y: c.y + 40 })
        const one = state().selected
        expect(one.length).toBe(1)
        pressKey(">", "Period", magerie.Modifier.Shift)
        expect(state().selected.length).toBeGreaterThan(1)
        pressKey("<", "Comma", magerie.Modifier.Shift)
        expect(state().selected).toEqual(one)
        pressKey("a", "KeyA", primaryModifier())
        expect(state().selected.length).toBe(24)
        pressKey("i", "KeyI", primaryModifier() | magerie.Modifier.Shift)
        expect(state().selected).toEqual([])
        // In Object Mode, Cmd+A selects the mesh.
        pickMode("object")
        pressKey("Escape", "Escape")
        expect(state().objectSelected).toBe(false)
        pressKey("a", "KeyA", primaryModifier())
        expect(state().objectSelected).toBe(true)
    })

    test("the menu's Select rows: Ring of the selected edge; with nothing selected only All and Invert", () => {
        const meshId = cutCube()
        pickMode("edge")
        const c = centre()
        openMenu(c)
        click(`context-menu-item-${menuIndex("Select")}`)
        settle()
        const rows: string[] = []
        for (let i = 0; i < 12; i++) if (elementExists(`context-menu-submenu-item-${i}-label`)) rows.push(getText(`context-menu-submenu-item-${i}-label`))
        // Nothing selected: what needs a selection is not listed.
        expect(rows).toEqual(["All", "Invert"])
        // Escape closes the submenu, then the menu.
        for (let i = 0; i < 2 && elementExists("context-menu"); i++) {
            pressKey("Escape", "Escape")
            settle()
        }
        expect(elementExists("context-menu")).toBe(false)
        expect(elementExists("mesh-editor")).toBe(true)
        const edge = edgeBetween(meshId, [-0.5, 0, 0.5], [0, 0, 0.5])
        const at = edgeOnScreen(meshId, edge)
        clickIn(at)
        expect(state().selected).toEqual([edge])
        openMenu(at)
        click(`context-menu-item-${menuIndex("Select")}`)
        settle()
        click("context-menu-submenu-item-4")
        const picked = state().selected
        magerie.mesh!.apply(meshId, { op: "select", edges: { ring: edge } })
        const ring = magerie.mesh!.info(meshId)!.selected.edges
        expect(ring.length).toBeGreaterThan(1)
        expect(picked).toEqual(ring)
    })
}, { platformGated: !MESH_VIEW })
