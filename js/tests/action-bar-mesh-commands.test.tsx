// Action Bar 2, phase 2 in the 3D editor (docs/design/action-bar-2.md
// section 2): each op the viewport runs is noted with its resolved
// parameters as the last command; a replay runs it again on the selection
// then, as one undo step; "last" follows undo and redo; a replay with
// nothing to run on refuses and changes nothing.

import { describeIf, test, expect, afterEach, pressKey, moveTo, primaryModifier } from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { commandMemoryFor } from "../src/action-bar"
import { replayMeshCommand } from "../src/mesh-editor"
import { MESH_VIEW, host, mountBoard, state, openEditor, settle, pickMode, centre, view, counts } from "./mesh-editor-harness"

function steps(): number {
    return host.log!.getActionsByScope("node:m1").length
}

function last() {
    return commandMemoryFor(host.log!).last("mesh")
}

function type(text: string): void {
    for (const ch of text) {
        if (ch === ".") pressKey(".", "Period")
        else pressKey(ch, `Digit${ch}`)
    }
}

/** The face whose corners all sit above (or below) `y`, selected. */
function selectFace(meshId: string, above: boolean, y: number): number {
    const el = magerie.mesh!.elements(meshId)!
    const at = new Map(el.verts.map(v => [v.id, v.co[1]]))
    const face = el.faces.find(f => f.verts.every(v => above ? at.get(v)! > y : at.get(v)! < y))!.id
    pickMode("face")
    magerie.mesh!.apply(meshId, { op: "select", faces: [face] })
    settle()
    return face
}

function bounds(meshId: string) {
    return magerie.mesh!.info(meshId)!.bounds!
}

/** Cmd+E, 0.5, Enter on the cube's top face: the new cube spans y 0..1. */
function extrudeTopHalfMetre(meshId: string): void {
    pressKey("q", "KeyQ")
    selectFace(meshId, true, 0.99)
    moveTo(centre().x, centre().y)
    pressKey("e", "KeyE", primaryModifier())
    expect(state().live?.name).toBe("extrude")
    type("0.5")
    pressKey("Enter", "Enter")
    settle()
    expect(state().live).toBe(null)
    expect(bounds(meshId).max[1]).toBeCloseTo(1.5, 5)
}

describeIf(MESH_VIEW, "Action Bar 2 - the 3D editor's commands", () => {
    afterEach(() => releaseAllMeshes())

    test("a typed Extrude is the last command, with its 0.5 m", () => {
        const meshId = mountBoard()
        openEditor()
        expect(last()).toBe(null)
        extrudeTopHalfMetre(meshId)
        const cmd = last()!
        expect(cmd.label).toBe("Extrude 0.5 m")
        expect(cmd.title).toBe("Extrude")
        expect(cmd.detail).toBe("0.5 m")
        expect(cmd.needs).toBe("faces")
        expect(cmd.params).toEqual({ op: "extrude", at: "", params: { amount: 0.5 } })
        // The board's last command is its own.
        expect(commandMemoryFor(host.log!).last("board")).toBe(null)
    })

    test("its replay extrudes the face selected now by the same 0.5 m, as one step that undoes whole", () => {
        const meshId = mountBoard()
        openEditor()
        extrudeTopHalfMetre(meshId)
        const cmd = last()!
        const before = steps()
        const shape = counts(meshId)

        selectFace(meshId, false, 0.01)
        const out = replayMeshCommand(view(), cmd)
        settle()
        expect(out.ok).toBe(true)
        expect(bounds(meshId).min[1]).toBeCloseTo(-0.5, 5)
        expect(steps()).toBe(before + 1)
        // The replay is the last command now, the same words.
        expect(last()!.label).toBe("Extrude 0.5 m")

        host.log!.undo()
        settle()
        expect(bounds(meshId).min[1]).toBeCloseTo(0, 5)
        expect(counts(meshId)).toBe(shape)
    })

    test("last follows undo and redo: Subdivide, undone, leaves Extrude last; redone, Subdivide again", () => {
        const meshId = mountBoard()
        openEditor()
        extrudeTopHalfMetre(meshId)
        selectFace(meshId, false, 0.01)
        expect(view().runOp("subdivide")).toBe(true)
        settle()
        expect(last()!.label).toBe("Subdivide")
        // runOp with no `at` runs at the binding's default, which Subdivide ignores.
        expect(last()!.params).toEqual({ op: "subdivide", at: "centre", params: {} })

        host.log!.undo()
        settle()
        expect(last()!.label).toBe("Extrude 0.5 m")
        host.log!.redo()
        settle()
        expect(last()!.label).toBe("Subdivide")

        // Two undos: nothing of the mesh's is applied, so there is no last.
        host.log!.undo()
        host.log!.undo()
        settle()
        expect(last()).toBe(null)
    })

    test("an op with no amount replays on another face: Subdivide", () => {
        const meshId = mountBoard()
        openEditor()
        selectFace(meshId, true, 0.99)
        expect(view().runOp("subdivide")).toBe(true)
        settle()
        const faces = magerie.mesh!.info(meshId)!.faces
        const cmd = last()!
        selectFace(meshId, false, 0.01)
        expect(replayMeshCommand(view(), cmd).ok).toBe(true)
        settle()
        // A quad split in four, each time: three more faces.
        expect(magerie.mesh!.info(meshId)!.faces).toBe(faces + 3)
    })

    test("Loop Cut with an amount cuts the selected edge's ring at once, named by its share", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("edge")
        const el = magerie.mesh!.elements(meshId)!
        magerie.mesh!.apply(meshId, { op: "select", edges: [el.edges[0].id] })
        settle()
        const faces = magerie.mesh!.info(meshId)!.faces
        const before = steps()
        expect(view().runOp("loopCut", undefined, { amount: 0.5 })).toBe(true)
        settle()
        // No live op started: it applied.
        expect(state().live).toBe(null)
        expect(magerie.mesh!.info(meshId)!.faces).toBe(faces + 4)
        expect(steps()).toBe(before + 1)
        expect(last()!.label).toBe("Loop Cut 50%")
    })

    test("with nothing selected a replay refuses, says why, and makes no step", () => {
        const meshId = mountBoard()
        openEditor()
        extrudeTopHalfMetre(meshId)
        const cmd = last()!
        const before = steps()
        const shape = counts(meshId)
        magerie.mesh!.apply(meshId, { op: "select", mode: "set" })
        settle()
        const out = replayMeshCommand(view(), cmd)
        settle()
        expect(out.ok).toBe(false)
        expect(out.refusal).toBe("Extrude needs selected faces.")
        expect(steps()).toBe(before)
        expect(counts(meshId)).toBe(shape)
        // Liveness: with the face selected again, the same replay runs.
        selectFace(meshId, false, 0.01)
        expect(replayMeshCommand(view(), cmd).ok).toBe(true)
        settle()
        expect(steps()).toBe(before + 1)
    })
})
