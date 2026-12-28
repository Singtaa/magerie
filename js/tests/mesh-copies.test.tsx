// Duplicate, Copy and Paste in the 3D editor (Cmd+C, Cmd+V and Cmd+D on a
// selected object). A copy is a part of its own, named after its source
// ("Cube 2"), the selection, in Face Mode, ready to move, one undo step. And
// the Skeleton editor's title bar keeps the modes apart from its Model, Build
// and Animate pills, with a subtle divider or spacing.

import {
    describeIf, test, expect, afterEach, getRect, expectElement, elementExists, auditLayout, click, pressKey, flushAll, primaryModifier,
    mountTestHarness, doubleClick,
} from "./framework"
import React from "react"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { releaseAllMeshes, skeletonForNode, peekMeshForNode } from "../src/mesh"
import { clearMeshCopy } from "../src/mesh-editor"
import { MESH_VIEW, Host, host, state, view, settle, finishMotion, openMenu, pickRow, centre, mountBoard, openEditor, pickMode, findHandle, dragIn } from "./mesh-editor-harness"

const SKELETON = "s1"

function mountSkeleton(): void {
    const nodes = [createGraphNode({ type: "skeleton", x: 80, y: 80, id: SKELETON, label: "Lamp" })]
    registerUiIcons()
    mountTestHarness(<Host initial={{ nodes, connections: [] }} withBoard />)
    flushAll()
}

/** The Skeleton's Model view with one Cube added (selected, in Face Mode). */
function modelWithCube(): string {
    mountSkeleton()
    doubleClick(`node-${SKELETON}`)
    settle()
    finishMotion()
    click("skeleton-editor-view-model")
    settle()
    openMenu(centre())
    pickRow("Add Shape", "Cube")
    return skeletonForNode(SKELETON)!
}

function steps(nodeId: string): string[] {
    return host.log!.getActionsByScope(`node:${nodeId}`).map(s => s.label)
}

function parts(meshId: string): string[] {
    return (magerie.mesh!.info(meshId)!.parts ?? []).map(p => `${p.name}: ${p.faces}`)
}

function selectedByPart(meshId: string): number[] {
    return (magerie.mesh!.info(meshId)!.parts ?? []).map(p => p.selected)
}

/** Each part's vertex places, sorted, by part name. */
function placesByPart(meshId: string): Map<string, string[]> {
    const info = magerie.mesh!.info(meshId)!
    const el = magerie.mesh!.elements(meshId)!
    const co = new Map(el.verts.map(v => [v.id, v.co]))
    const out = new Map<string, string[]>()
    for (const p of info.parts ?? []) {
        const ids = new Set(el.faces.filter(f => (f.part ?? 0) === p.part).flatMap(f => f.verts))
        out.set(p.name, [...ids].map(id => co.get(id)!.map(c => c.toFixed(4)).join(",")).sort())
    }
    return out
}

function cmd(key: string): void {
    pressKey(key, `Key${key.toUpperCase()}`, primaryModifier())
}

describeIf(MESH_VIEW, "3D editor - Duplicate, Copy and Paste", () => {
    afterEach(() => {
        host.left = null
        clearMeshCopy()
        releaseAllMeshes()
    })

    test("Cmd+D duplicates the selected shape in place as Cube 2, selected, with Move up, one undo step", () => {
        const own = modelWithCube()
        expect(parts(own)).toEqual(["Cube: 6"])
        pressKey("q", "KeyQ")
        expect(host.editor!.tool).toBe("select")
        cmd("d")
        expect(parts(own)).toEqual(["Cube: 6", "Cube 2: 6"])
        expect(selectedByPart(own)).toEqual([0, 6])
        expect(host.editor!.mode).toBe("face")
        expect(host.editor!.tool).toBe("move")
        const places = placesByPart(own)
        expect(places.get("Cube 2")).toEqual(places.get("Cube"))
        expect(steps(SKELETON)).toEqual(["Add Cube", "Duplicate as Cube 2"])
        // Again: Cube 3, from the copy.
        cmd("d")
        expect(parts(own)).toEqual(["Cube: 6", "Cube 2: 6", "Cube 3: 6"])
        pressKey("z", "KeyZ", primaryModifier())
        pressKey("z", "KeyZ", primaryModifier())
        expect(parts(own)).toEqual(["Cube: 6"])
    })

    test("the duplicate is what the Move gizmo drags: the shape it came from stays", () => {
        const own = modelWithCube()
        cmd("d")
        settle()
        const before = placesByPart(own)
        const at = findHandle("x", 70)
        const pivot = state().pivot!
        const r = getRect("mesh-editor-viewport")
        const dir = { x: at.x - (r.x + pivot.x), y: at.y - (r.y + pivot.y) }
        const len = Math.hypot(dir.x, dir.y)
        dragIn(at, dir.x / len * 60, dir.y / len * 60)
        const after = placesByPart(own)
        expect(after.get("Cube")).toEqual(before.get("Cube"))
        expect(after.get("Cube 2")).not.toEqual(before.get("Cube 2"))
    })

    test("in Object Mode, Cmd+D duplicates the whole mesh; with nothing selected it says so and changes nothing", () => {
        const meshId = mountBoard()
        openEditor()
        expect(host.editor!.mode).toBe("object")
        const faces = magerie.mesh!.info(meshId)!.faces
        view().selectBy("none")
        cmd("d")
        expect(magerie.mesh!.info(meshId)!.faces).toBe(faces)
        expect(steps("m1")).toEqual([])
        view().selectBy("all")
        expect(state().objectSelected).toBe(true)
        cmd("d")
        expect(magerie.mesh!.info(meshId)!.faces).toBe(2 * faces)
        expect(host.editor!.mode).toBe("face")
        // The mesh's one unnamed part (the panel's "Submesh 0") gives "Submesh 1".
        expect((magerie.mesh!.info(meshId)!.parts ?? []).map(p => [p.name, p.faces, p.selected])).toEqual([["", faces, 0], ["Submesh 1", faces, faces]])
    })

    test("Cmd+C in one Mesh node and Cmd+V in another pastes the faces there as a part of their own, selected", () => {
        const second = createGraphNode({ type: "mesh", x: 420, y: 80, id: "m2", label: "Other" })
        const first = mountBoard("m1", [second])
        openEditor("m1")
        pickMode("face")
        const top = magerie.mesh!.elements(first)!.faces[0].id
        magerie.mesh!.apply(first, { op: "select", faces: [top] })
        settle()
        cmd("c")
        // A copy changes nothing.
        expect(steps("m1")).toEqual([])
        click("mesh-editor-done")
        finishMotion()
        openEditor("m2")
        const other = peekMeshForNode("m2")!
        const faces = magerie.mesh!.info(other)!.faces
        cmd("v")
        expect(magerie.mesh!.info(other)!.faces).toBe(faces + 1)
        expect(host.editor!.mode).toBe("face")
        expect(state().selected.length).toBe(1)
        const info = magerie.mesh!.info(other)!.parts ?? []
        expect(info.map(p => [p.name, p.faces, p.selected])).toEqual([["", faces, 0], ["Submesh 1", 1, 1]])
        expect(steps("m2").length).toBe(1)
        expect(steps("m2")[0].startsWith("Paste")).toBe(true)
        pressKey("z", "KeyZ", primaryModifier())
        expect(magerie.mesh!.info(other)!.faces).toBe(faces)
    })

    test("a named part pasted into a mesh without that name keeps it", () => {
        const own = modelWithCube()
        cmd("c")
        cmd("v")
        // Pasted into the mesh it came from: counted on.
        expect(parts(own)).toEqual(["Cube: 6", "Cube 2: 6"])
        expect(selectedByPart(own)).toEqual([0, 6])
        expect(host.editor!.tool).toBe("move")
        expect(steps(SKELETON)).toEqual(["Add Cube", "Paste Cube 2"])
    })

    test("Cmd+V with nothing copied changes nothing", () => {
        const own = modelWithCube()
        cmd("v")
        expect(parts(own)).toEqual(["Cube: 6"])
        expect(steps(SKELETON)).toEqual(["Add Cube"])
    })
}, { platformGated: !MESH_VIEW })

describeIf(MESH_VIEW, "the Skeleton editor's title bar", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("in Model a divider stands between the modes and the Model pill, with the bar's spacing on each side", () => {
        mountSkeleton()
        doubleClick(`node-${SKELETON}`)
        settle()
        finishMotion()
        // Build shows no modes, so no divider for them.
        expect(elementExists("mesh-editor-mode-face")).toBe(false)
        expect(elementExists("skeleton-editor-views-divider")).toBe(false)
        click("skeleton-editor-view-model")
        settle()
        expectElement("skeleton-editor-views-divider").toBeVisible()
        const face = getRect("mesh-editor-mode-face")
        const divider = getRect("skeleton-editor-views-divider")
        const model = getRect("skeleton-editor-view-model")
        expect(divider.x - (face.x + face.width)).toBeGreaterThanOrEqual(6)
        expect(model.x - (divider.x + divider.width)).toBeGreaterThanOrEqual(6)
        expect(divider.height).toBeGreaterThan(0)
        expect(auditLayout("titlebar").filter(i => i.severity === "error" && i.testId !== "titlebar-playback-expand")).toEqual([])
    })
}, { platformGated: !MESH_VIEW })
