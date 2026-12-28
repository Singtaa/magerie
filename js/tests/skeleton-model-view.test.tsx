// The Skeleton editor's Model view (docs/design/3d-skeleton-mesh-ports.md
// section 5): the 3D editor's own body on the Skeleton node's own mesh, the
// mesh that holds its joints. A person opens the Skeleton, picks Model,
// starts from a shape, extrudes, undoes and redoes, and leaves with Done;
// the mesh is there when they come back, and Build shows it as glass.

import { describeIf, test, expect, afterEach, getRect, getText, elementExists, expectElement, auditLayout, click, pressKey, flushAll, primaryModifier, mountTestHarness, doubleClick, moveTo } from "./framework"
import React from "react"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { listSkeletonTemplates, noteMeshChanged, releaseAllMeshes, skeletonForNode } from "../src/mesh"
import { MESH_VIEW, Host, host, state, settle, finishMotion, openMenu, pickRow, pickMode, centre, clickIn, counts } from "./mesh-editor-harness"

const SKELETON = "s1"

function mount(): void {
    const nodes = [createGraphNode({ type: "skeleton", x: 80, y: 80, id: SKELETON, label: "Rig" })]
    registerUiIcons()
    mountTestHarness(<Host initial={{ nodes, connections: [] }} withBoard />)
    flushAll()
}

function open(): void {
    doubleClick(`node-${SKELETON}`)
    settle()
    finishMotion()
}

function own(): string {
    return skeletonForNode(SKELETON)!
}

function steps(): string[] {
    return host.log!.getActionsByScope(`node:${SKELETON}`).map(s => s.label)
}

/** The cube's top face (a new cube stands on the ground, top at y 1). */
function topFace(): number {
    const el = magerie.mesh!.elements(own())!
    const y = new Map(el.verts.map(v => [v.id, v.co[1]]))
    return el.faces.find(f => f.verts.every(v => y.get(v)! > 0.49))!.id
}

describeIf(MESH_VIEW, "the Skeleton editor's Model view", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("Model is the 3D editor on the Skeleton's own mesh: Add Shape, extrude, undo and redo, Done; it is there on the way back", () => {
        mount()
        open()
        // A new Skeleton has no mesh of its own: Build asks for a wire.
        expect(host.editor!.skeletonView).toBe("build")
        expect(getText("skeleton-editor-count")).toBe("No joints. Right-click for Add Skeleton, or press J and click to place joints. Wire a Mesh node in, or make a body in Model, to see it here.")
        expect(magerie.mesh!.info(own())!.faces).toBe(0)

        click("skeleton-editor-view-model")
        settle()
        expect(host.editor!.skeletonView).toBe("model")
        // The 3D editor's modes and the Skeleton's views, side by side.
        expectElement("mesh-editor-mode-object").toBeVisible()
        expectElement("skeleton-editor-view-model").toBeVisible()
        expectElement("skeleton-editor-view-build").toBeVisible()
        expect(elementExists("skeleton-editor-count")).toBe(false)
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)

        const rows = openMenu(centre())
        expect(rows.includes("Add Shape")).toBe(true)
        pickRow("Add Shape", "Cube")
        expect(counts(own())).toBe("8/12/6")
        expect(steps()).toEqual(["Add Cube"])

        pickMode("face")
        magerie.mesh!.apply(own(), { op: "select", mode: "set", faces: [topFace()] })
        settle()
        const c = centre()
        moveTo(c.x, c.y)
        pressKey("e", "KeyE", primaryModifier())
        expect(state().live?.name).toBe("extrude")
        moveTo(c.x, c.y - 200)
        settle()
        clickIn({ x: c.x, y: c.y - 200 })
        expect(counts(own())).toBe("12/20/10")
        expect(steps()).toEqual(["Add Cube", "Extrude 1 face"])
        pressKey("z", "KeyZ", primaryModifier())
        expect(counts(own())).toBe("8/12/6")
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift)
        expect(counts(own())).toBe("12/20/10")

        click("mesh-editor-done")
        finishMotion()
        expect(host.left?.nodeId).toBe(SKELETON)
        magerie.advanceTime(1000)
        settle()
        expect(elementExists("mesh-editor")).toBe(false)

        // Back in: Build shows the own mesh as glass, so the hint asks for
        // no wire; Model has it as it was left.
        open()
        expect(getText("skeleton-editor-count")).toBe("No joints. Right-click for Add Skeleton, or press J and click on the body.")
        click("skeleton-editor-view-model")
        settle()
        expect(counts(own())).toBe("12/20/10")
        expect(state().rendered).toBe(true)
    })

    test("a second shape stands beside the first, not inside it", () => {
        mount()
        open()
        click("skeleton-editor-view-model")
        settle()
        openMenu(centre())
        pickRow("Add Shape", "Cube")
        const cube = new Set(magerie.mesh!.elements(own())!.verts.map(v => v.id))
        openMenu(centre())
        pickRow("Add Shape", "Sphere")
        const verts = magerie.mesh!.elements(own())!.verts
        const xs = (inCube: boolean) => verts.filter(v => cube.has(v.id) === inCube).map(v => v.co[0])
        expect(Math.min(...xs(false))).toBeGreaterThan(Math.max(...xs(true)))
        expect(steps()).toEqual(["Add Cube", "Add Sphere"])
    })

    test("a shape added to a Skeleton with joints keeps every joint", () => {
        mount()
        magerie.mesh!.apply(own(), { op: "skeletonTemplate", joints: listSkeletonTemplates().find(t => t.id === "humanoid")!.joints, height: 1.7 })
        const joints = magerie.mesh!.info(own())!.skeleton!.map(j => j.name)
        open()
        click("skeleton-editor-view-model")
        settle()
        openMenu(centre())
        pickRow("Add Shape", "Sphere")
        expect(magerie.mesh!.info(own())!.faces).toBeGreaterThan(0)
        expect(magerie.mesh!.info(own())!.skeleton!.map(j => j.name)).toEqual(joints)
        // One step back: the joints alone again.
        pressKey("z", "KeyZ", primaryModifier())
        expect(magerie.mesh!.info(own())!.faces).toBe(0)
        expect(magerie.mesh!.info(own())!.skeleton!.map(j => j.name)).toEqual(joints)
    })

    // A lamp from an empty board: each shape added is a part of the lamp,
    // so Bind Submeshes must find each one apart.
    test("each added shape is a submesh of its own, named for it, so Bind Submeshes gives each a joint", () => {
        mount()
        open()
        click("skeleton-editor-view-model")
        settle()
        for (const shape of ["Cylinder", "Cube", "Cube"]) {
            openMenu(centre())
            pickRow("Add Shape", shape)
        }
        const names = () => (magerie.mesh!.info(own())!.parts ?? []).map(p => `${p.name}: ${p.faces}`)
        expect(names()).toEqual(["Cylinder: 26", "Cube: 6", "Cube 2: 6"])
        // The last shape is selected, in Face Mode, so Move and Scale take it alone.
        expect(host.editor!.mode).toBe("face")
        expect((magerie.mesh!.info(own())!.parts ?? []).map(p => p.selected)).toEqual([0, 0, 6])
        expect(steps()).toEqual(["Add Cylinder", "Add Cube", "Add Cube"])
        // One step back takes the last shape and its submesh.
        pressKey("z", "KeyZ", primaryModifier())
        expect(names()).toEqual(["Cylinder: 26", "Cube: 6"])

        magerie.mesh!.apply(own(), { op: "skeleton", joints: [{ name: "Base", at: [0, 0, 0] }, { name: "Arm", parent: "Base", at: [0, 0.5, 0] }] })
        noteMeshChanged(SKELETON)
        click("skeleton-editor-view-build")
        settle()
        finishMotion()
        const r = getRect("mesh-editor-viewport")
        const rows = openMenu({ x: r.x + 80, y: r.y + 160 })
        expect(rows.includes("Bind Submeshes")).toBe(true)
        pickRow("Bind Submeshes")
        expect(getText("mesh-editor-conform-title")).toBe("Bound 2 submeshes")
        click("mesh-editor-conform-ok")
        settle()
    })
})
