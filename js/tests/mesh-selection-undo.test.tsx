// Selection undo (docs/design/3d-selection-undo.md): a changed selection or
// component mode is a step in the mesh's own history, in order with its
// edits, as in Blender and Maya. A step keeps only the ids it toggled and the
// modes; it is not on the board's history, so the board never goes dirty for
// it. An edit's undo comes back with the selection it had, a new selection
// ends the redo branch (the board's too), and a box drag is one step. Made
// meshes only.

import { describe, describeIf, test, expect, afterEach, pressKey, primaryModifier, getText } from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { meshStep } from "../src/node-graph"
import type { MeshOp } from "../src/magerie"
import { MESH_VIEW, host, mountBoard, openEditor, settle, pickMode, centre, dragIn, state, view } from "./mesh-editor-harness"

const created: string[] = []

function cube(): string {
    const id = magerie.mesh!.create()!
    created.push(id)
    expect(magerie.mesh!.apply(id, { op: "primitive", shape: "cube" }) !== null).toBe(true)
    magerie.mesh!.clearHistory(id)
    return id
}

function select(id: string, op: MeshOp): void {
    const out = magerie.mesh!.apply(id, op)
    if (!out) throw new Error(`select refused: ${magerie.mesh!.lastError()}`)
    expect(out.edit).toBe(false)
}

const faces = (id: string) => [...magerie.mesh!.info(id)!.selected.faces].sort((a, b) => a - b)
const verts = (id: string) => [...magerie.mesh!.info(id)!.selected.verts].sort((a, b) => a - b)
const history = (id: string) => magerie.mesh!.history(id)!

describe("mesh selection steps (engine)", () => {
    afterEach(() => {
        for (const id of created.splice(0)) magerie.mesh!.release(id)
    })

    test("each changed selection is one step; undo and redo walk them; a select that changes nothing makes none", () => {
        const id = cube()
        select(id, { op: "select", mode: "set" })
        expect(faces(id)).toEqual([])
        const before = history(id).selectionUndo
        const f = magerie.mesh!.elements(id)!.faces.map(x => x.id)
        select(id, { op: "select", mode: "set", faces: [f[0]] })
        select(id, { op: "select", mode: "add", faces: [f[1]] })
        select(id, { op: "select", mode: "add", faces: [f[1]] })  // nothing new
        expect(history(id).selectionUndo).toBe(before + 2)
        expect(history(id).undo).toBe(0)  // no edit step
        expect(magerie.mesh!.undoSelection(id)).toBe(true)
        expect(faces(id)).toEqual([f[0]])
        expect(magerie.mesh!.undoSelection(id)).toBe(true)
        expect(faces(id)).toEqual([])
        expect(magerie.mesh!.redoSelection(id)).toBe(true)
        expect(faces(id)).toEqual([f[0]])
        expect(magerie.mesh!.redoSelection(id)).toBe(true)
        expect(faces(id)).toEqual([f[0], f[1]].sort((a, b) => a - b))
        expect(magerie.mesh!.redoSelection(id)).toBe(false)
    })

    test("an edit's undo passes the selections made after it and comes back with the selection it had", () => {
        const id = cube()
        const v = magerie.mesh!.elements(id)!.verts.map(x => x.id)
        select(id, { op: "select", mode: "set", verts: [v[0], v[1]] })
        const out = magerie.mesh!.apply(id, { op: "transform", verts: [v[0], v[1]], translate: [0, 0.5, 0] })
        expect(out!.edit).toBe(true)
        select(id, { op: "select", mode: "set", verts: [v[5]] })
        select(id, { op: "select", mode: "add", verts: [v[6]] })
        expect(history(id).undo).toBe(1)
        // The board's undo: the edit, the two selections above it on the way.
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(verts(id)).toEqual([v[0], v[1]].sort((a, b) => a - b))
        expect(history(id).redo).toBe(1)
        expect(history(id).selectionRedo).toBe(2)
        // Redo: the edit, then the selections one by one, in order.
        expect(magerie.mesh!.redo(id)).toBe(true)
        expect(verts(id)).toEqual([v[0], v[1]].sort((a, b) => a - b))
        expect(magerie.mesh!.redoSelection(id)).toBe(true)
        expect(verts(id)).toEqual([v[5]])
        expect(magerie.mesh!.redoSelection(id)).toBe(true)
        expect(verts(id)).toEqual([v[5], v[6]].sort((a, b) => a - b))
    })

    test("the mode comes back with its step; opening names the mode with no step", () => {
        const id = cube()
        magerie.mesh!.setMode(id, "vertex", true)
        const n = history(id).selectionUndo
        magerie.mesh!.setMode(id, "face")
        select(id, { op: "select", mode: "set" })
        expect(history(id).mode).toBe("face")
        expect(history(id).selectionUndo).toBe(n + 1)
        expect(magerie.mesh!.undoSelection(id)).toBe(true)
        expect(history(id).mode).toBe("vertex")
        expect(magerie.mesh!.redoSelection(id)).toBe(true)
        expect(history(id).mode).toBe("face")
    })

    test("a new selection ends the redo branch, edits and the board's mesh-edit steps too", () => {
        const id = cube()
        const v = magerie.mesh!.elements(id)!.verts.map(x => x.id)
        magerie.mesh!.apply(id, { op: "transform", verts: [v[0]], translate: [0, 1, 0] })
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(history(id).redo).toBe(1)
        select(id, { op: "select", mode: "set", verts: [v[3]] })
        expect(history(id).redo).toBe(0)
        expect(magerie.mesh!.redo(id)).toBe(false)
    })

    test("steps stay bounded: past 2000 the oldest go", () => {
        const id = cube()
        const f = magerie.mesh!.elements(id)!.faces.map(x => x.id)
        for (let i = 0; i < 2100; i++) select(id, { op: "select", mode: "set", faces: [f[i % 2]] })
        expect(history(id).selectionUndo).toBe(2000)
    })
})

describeIf(MESH_VIEW, "3D editor - selection undo", () => {
    afterEach(() => releaseAllMeshes())

    const undoKey = () => { pressKey("z", "KeyZ", primaryModifier()); settle() }
    const redoKey = () => { pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift); settle() }

    test("Cmd+Z in the editor walks a box drag, Select All and a mode switch, one step each, the board never touched", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("vertex")
        host.log!.markSavePoint()
        const actions = host.log!.getActions().length
        // One box over the whole view: one step for the drag.
        const c = centre()
        const before = magerie.mesh!.history(meshId)!.selectionUndo
        dragIn({ x: c.x - 300, y: c.y - 250 }, 600, 500)
        settle()
        const boxed = verts(meshId)
        expect(boxed.length).toBeGreaterThan(0)
        expect(magerie.mesh!.history(meshId)!.selectionUndo).toBe(before + 1)
        view().selectBy("none")
        settle()
        expect(verts(meshId)).toEqual([])
        pressKey("Tab", "Tab")  // to Edge: a step with the carried selection
        settle()
        expect(state().mode).toBe("edge")
        // Back: Edge to Vertex, then none to the box's.
        undoKey()
        expect(state().mode).toBe("vertex")
        expect(verts(meshId)).toEqual([])
        undoKey()
        expect(verts(meshId)).toEqual(boxed)
        expect(getText("mesh-editor-selection").length).toBeGreaterThan(0)
        undoKey()
        expect(verts(meshId)).toEqual([])
        // Forward again, the mode with it.
        redoKey()
        expect(verts(meshId)).toEqual(boxed)
        redoKey()
        redoKey()
        expect(state().mode).toBe("edge")
        // No board step, no dirty board.
        expect(host.log!.getActions().length).toBe(actions)
        expect(host.log!.isAtSavePoint()).toBe(true)
    })

    test("in order with edits: an edit undone in the editor comes back with its selection, and a new selection drops its redo on the board", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("vertex")
        const v = magerie.mesh!.elements(meshId)!.verts.map(x => x.id)
        meshStep(host.log!, "m1", [{ op: "select", mode: "set", verts: [v[0]] }])
        meshStep(host.log!, "m1", [{ op: "transform", verts: [v[0]], translate: [0, 0.25, 0] }])
        meshStep(host.log!, "m1", [{ op: "select", mode: "set", verts: [v[2]] }])
        settle()
        expect(host.log!.getActionsByScope("node:m1").map(a => a.kind)).toEqual(["mesh-edit"])
        undoKey()  // the selection after the edit
        expect(verts(meshId)).toEqual([v[0]])
        expect(magerie.mesh!.history(meshId)!.undo).toBe(1)
        undoKey()  // the edit, on the board
        expect(magerie.mesh!.history(meshId)!.undo).toBe(0)
        expect(host.log!.canRedo).toBe(true)
        view().selectBy("all")
        settle()
        expect(host.log!.canRedo).toBe(false)
        expect(magerie.mesh!.history(meshId)!.redo).toBe(0)
    })
})
