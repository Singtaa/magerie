// The Hierarchy panel's inspector: a mesh object's values are tweaked exactly
// and accurately there, Apply Transforms included. One submesh selected whole
// shows its name, counts, Position, Rotation and Scale; a typed value or a
// drag changes the part as one undo step, and the view draws it there; Apply
// Transforms keeps the points and zeroes the numbers. The frame model's own
// tests: mesh-part-frame.test.tsx.

import {
    describeIf, test, expect, afterEach, click, clickAt, rightClick, drag, getText, getRect, elementExists, expectElement, auditLayout, pressKey, type, clearInput, readRegion,
    mountTestHarness, doubleClick, flushAll, pointerSequence, primaryModifier, moveTo,
} from "./framework"
import React from "react"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { releaseAllMeshes, skeletonForNode } from "../src/mesh"
import type { MeshOp, MeshPartFrame } from "../src/magerie"
import { MESH_VIEW, Host, host, mountBoard, openEditor, settle, finishMotion, view, flyoutRow, pickRow, openMenu, centre } from "./mesh-editor-harness"

const EDITOR = "property-number-edit"
type V3 = [number, number, number]

function partVerts(meshId: string, part: number): number[] {
    const ids = new Set<number>()
    for (const f of magerie.mesh!.elements(meshId)!.faces) if ((f.part ?? 0) === part) for (const v of f.verts) ids.add(v)
    return [...ids]
}

/** "Other" (part 2) at (-1.5, 0, 0), "Cube" (part 1) at (1.5, 0, 0): the middle between them empty. */
function twoCubes(meshId: string): void {
    const run = (op: MeshOp) => expect(magerie.mesh!.apply(meshId, op) === null ? magerie.mesh!.lastError() : "ok").toBe("ok")
    run({ op: "primitive", shape: "cube" })
    run({ op: "part", part: 2, name: "Other" })
    run({ op: "transform", translate: [-1.5, -0.5, 0] })
    const before = new Set(magerie.mesh!.elements(meshId)!.verts.map(v => v.id))
    run({ op: "primitive", shape: "cube", add: true })
    const fresh = magerie.mesh!.elements(meshId)!.faces.filter(f => f.verts.every(v => !before.has(v))).map(f => f.id)
    run({ op: "part", part: 1, faces: fresh, name: "Cube" })
    run({ op: "transform", verts: partVerts(meshId, 1), translate: [1.5, -0.5, 0] })
}

function frame(meshId: string, part: number): MeshPartFrame {
    return magerie.mesh!.info(meshId)!.parts!.find(p => p.part === part)!.frame!
}

function said(f: MeshPartFrame): string {
    const n = (v: number[]) => v.map(x => (Math.abs(x) < 5e-4 ? 0 : x).toFixed(3)).join(",")
    return `${n(f.origin)} | ${n(f.turn)} | ${n(f.size)}`
}

const undoDepth = (meshId: string) => magerie.mesh!.history(meshId)!.undo

/** The board, the two cubes, the editor open facing front with the Hierarchy open and the view framed. */
function openTwoCubes(): string {
    const meshId = mountBoard()
    twoCubes(meshId)
    openEditor()
    view().turnTo("z")
    settle()
    flyoutRow("mesh-editor-parts")
    view().frame(true)
    settle()
    return meshId
}

/** Whether the element's rect shows a glyph: some pixel well off its corner's. */
function inked(testId: string): boolean {
    magerie.forceRender()
    const r = getRect(testId)
    const px = readRegion({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) })
    const c = px.at(0, 0)
    for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
        const p = px.at(x, y)
        if (Math.abs(p.r - c.r) + Math.abs(p.g - c.g) + Math.abs(p.b - c.b) > 60) return true
    }
    return false
}

/** A world point on screen (the view's camera). */
function screenAt(p: V3): { x: number; y: number } {
    const c = view().paintCamera()!
    const d: V3 = [p[0] - c.eye[0], p[1] - c.eye[1], p[2] - c.eye[2]]
    const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const s = c.ortho ? c.distance : dot(d, c.forward)
    const x = (dot(d, c.right) / (s * c.tanHalfY * c.width / c.height) + 1) * c.width / 2
    const y = (1 - dot(d, c.up) / (s * c.tanHalfY)) * c.height / 2
    const r = getRect("mesh-editor-viewport")
    return { x: r.x + x, y: r.y + y }
}

/** How much of a small square about a world point is lit model, not the view's backdrop (0 to 1).
 *  Points off the axes and the floor line, which cross the middle. */
function modelAt(p: V3): number {
    magerie.forceRender()
    const at = screenAt(p)
    const R = 6
    const px = readRegion({ x: Math.round(at.x) - R, y: Math.round(at.y) - R, width: R * 2, height: R * 2 })
    const v = getRect("mesh-editor-viewport")
    // The backdrop at the same height, at the view's left edge, where no model is (the backdrop is a gradient).
    const back = readRegion({ x: Math.round(v.x) + 4, y: Math.round(at.y), width: 1, height: 1 }).at(0, 0)
    let lit = 0
    for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
        const c = px.at(x, y)
        if (Math.abs(c.r - back.r) + Math.abs(c.g - back.g) + Math.abs(c.b - back.b) > 30) lit++
    }
    return lit / (px.width * px.height)
}

/** Types a value into one of the inspector's numbers, as a click and Enter. */
function typeInto(id: string, text: string): void {
    click(id)
    settle()
    expect(elementExists(EDITOR)).toBe(true)
    clearInput(EDITOR)
    type(EDITOR, text)
    pressKey("Enter", "Enter")
    settle()
}

describeIf(MESH_VIEW, "3D editor - the Hierarchy's inspector", () => {
    afterEach(() => { releaseAllMeshes() })

    test("one submesh selected shows its name, counts and frame, inside the panel and readable; two, or none, show no inspector", () => {
        const meshId = openTwoCubes()
        // Liveness: the panel is up with both rows, and nothing is selected.
        expectElement("mesh-editor-parts-panel").toBeVisible()
        expectElement("mesh-editor-part-1").toBeVisible()
        expect(elementExists("mesh-editor-inspector")).toBe(false)
        click("mesh-editor-part-1")
        settle()
        expectElement("mesh-editor-inspector").toBeVisible()
        expect(getText("mesh-editor-inspector-title")).toBe("Cube")
        expect(getText("mesh-editor-inspector-counts")).toBe("6 faces, 12 triangles")
        expect(["x", "y", "z"].map(a => getText(`mesh-editor-inspector-position-${a}-text`))).toEqual(["1.5", "0", "0"])
        expect(["x", "y", "z"].map(a => getText(`mesh-editor-inspector-rotation-${a}-text`))).toEqual(["0°", "0°", "0°"])
        expect(["x", "y", "z"].map(a => getText(`mesh-editor-inspector-scale-${a}-text`))).toEqual(["1", "1", "1"])
        for (const id of ["mesh-editor-inspector-title", "mesh-editor-inspector-counts", "mesh-editor-inspector-position-label", "mesh-editor-inspector-scale-z-text", "mesh-editor-inspector-apply"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("mesh-editor-parts-panel")
            expectElement(id).toMeetWCAG("AA", "mesh-editor-parts-panel")
        }
        expectElement("mesh-editor-inspector-position-x-text").toNotBeTruncated()
        expectElement("mesh-editor-inspector").toBeInsideOf("mesh-editor-parts-panel")
        expect(auditLayout("mesh-editor-parts-panel").filter(i => i.severity === "error")).toHaveLength(0)
        // The rows keep their room above it.
        expect(getRect("mesh-editor-part-2").y + getRect("mesh-editor-part-2").height).toBeLessThanOrEqual(getRect("mesh-editor-inspector").y)
        // Shift adds the other part: two selected, no inspector.
        const other = getRect("mesh-editor-part-name-2")
        clickAt(other.x + other.width / 2, other.y + other.height / 2, { modifiers: magerie.Modifier.Shift })
        settle()
        expect(magerie.mesh!.info(meshId)!.parts!.filter(p => p.selected > 0).length).toBe(2)
        expect(elementExists("mesh-editor-inspector")).toBe(false)
    })

    test("a typed Position, Rotation and Scale move the part, one undo step each; the view draws it there; Cmd+Z brings it back", () => {
        const meshId = openTwoCubes()
        click("mesh-editor-part-1")
        settle()
        // The cube is drawn where it is, and nothing is drawn where it goes.
        expect(modelAt([1.75, 0.25, 0]) > 0.9).toBe(true)
        expect(modelAt([0.25, 0.25, 0]) < 0.1).toBe(true)
        const steps = undoDepth(meshId)
        typeInto("mesh-editor-inspector-position-x", "0")
        expect(said(frame(meshId, 1))).toBe("0.000,0.000,0.000 | 0.000,0.000,0.000 | 1.000,1.000,1.000")
        expect(undoDepth(meshId)).toBe(steps + 1)
        expect(getText("mesh-editor-inspector-position-x-text")).toBe("0")
        expect(modelAt([0.25, 0.25, 0]) > 0.9).toBe(true)
        expect(modelAt([1.75, 0.25, 0]) < 0.1).toBe(true)
        typeInto("mesh-editor-inspector-rotation-z", "45")
        expect(said(frame(meshId, 1))).toBe("0.000,0.000,0.000 | 0.000,0.000,45.000 | 1.000,1.000,1.000")
        typeInto("mesh-editor-inspector-scale-y", "2")
        expect(said(frame(meshId, 1))).toBe("0.000,0.000,0.000 | 0.000,0.000,45.000 | 1.000,2.000,1.000")
        expect(undoDepth(meshId)).toBe(steps + 3)
        // Still the selection after each change: the inspector stays.
        expectElement("mesh-editor-inspector").toBeVisible()
        expect(getText("mesh-editor-inspector-scale-y-text")).toBe("2")
        // The same value again is no step.
        typeInto("mesh-editor-inspector-scale-y", "2")
        expect(undoDepth(meshId)).toBe(steps + 3)
        for (let i = 0; i < 3; ++i) expect(magerie.mesh!.undo(meshId)).toBe(true)
        settle()
        expect(said(frame(meshId, 1))).toBe("1.500,0.000,0.000 | 0.000,0.000,0.000 | 1.000,1.000,1.000")
        expect(modelAt([1.75, 0.25, 0]) > 0.9).toBe(true)
    })

    test("a drag on a number moves the part as it goes (live, like Blender), drawn there mid-drag, one board step at release", () => {
        const meshId = openTwoCubes()
        click("mesh-editor-part-1")
        settle()
        const above: V3 = [1.75, 1.25, 0]
        expect(modelAt(above) < 0.1).toBe(true)
        const board = () => host.log!.getActionsByScope("node:m1").length
        const steps = board()
        const r = getRect("mesh-editor-inspector-position-y")
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        const moves: Parameters<typeof pointerSequence>[0] = [{ type: "down", x, y, button: 0, buttons: 1 }]
        for (let i = 1; i <= 8; i++) moves.push({ type: "move", x: x + 12 * i, y, button: 0, buttons: 1 })
        pointerSequence(moves)
        settle()
        // Held: the part is there already and drawn there; the number shows it; no step yet.
        const mid = frame(meshId, 1).origin[1]
        // Lifted about one unit: the cube spans the point above it.
        expect(`${mid > 0.8 && mid < 1.7} ${mid}`).toBe(`true ${mid}`)
        expect(getText("mesh-editor-inspector-position-y-text")).toBe(String(Number(mid.toFixed(3))))
        expect(modelAt(above) > 0.9).toBe(true)
        expect(board()).toBe(steps)
        pointerSequence([{ type: "up", x: x + 96, y, button: 0, buttons: 0 }])
        settle()
        expect(frame(meshId, 1).origin[1].toFixed(3)).toBe(mid.toFixed(3))
        const log = host.log!.getActionsByScope("node:m1")
        expect(log.length).toBe(steps + 1)
        expect(log[log.length - 1].label).toBe("Move Cube")
        // One Cmd+Z takes the whole drag back.
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(said(frame(meshId, 1))).toBe("1.500,0.000,0.000 | 0.000,0.000,0.000 | 1.000,1.000,1.000")
        expect(modelAt(above) < 0.1).toBe(true)
        expect(modelAt([1.75, 0.25, 0]) > 0.9).toBe(true)
    })

    test("a drag on a number scrubs it and lands once, as one undo step", () => {
        const meshId = openTwoCubes()
        click("mesh-editor-part-1")
        settle()
        const steps = undoDepth(meshId)
        drag("mesh-editor-inspector-scale-x", 40, 0, { steps: 5 })
        settle()
        const size = frame(meshId, 1).size[0]
        expect(size > 1.05).toBe(true)
        expect(undoDepth(meshId)).toBe(steps + 1)
        expect(getText("mesh-editor-inspector-scale-x-text")).toBe(String(Number(size.toFixed(3))))
    })

    test("in a Skeleton's Model view, a shape just added is the inspector's; a typed Position is one step of the board's undo", () => {
        registerUiIcons()
        mountTestHarness(<Host initial={{ nodes: [createGraphNode({ type: "skeleton", x: 80, y: 80, id: "s1", label: "Lamp" })], connections: [] }} withBoard />)
        flushAll()
        doubleClick("node-s1")
        settle()
        finishMotion()
        click("skeleton-editor-view-model")
        settle()
        openMenu(centre())
        pickRow("Add Shape", "Cube")
        const meshId = skeletonForNode("s1")!
        flyoutRow("mesh-editor-parts")
        expectElement("mesh-editor-inspector").toBeVisible()
        expect(getText("mesh-editor-inspector-title")).toBe("Cube")
        const part = magerie.mesh!.info(meshId)!.parts!.find(p => p.name === "Cube")!.part
        const y = frame(meshId, part).origin[1]
        const steps = host.log!.getActionsByScope("node:s1").length
        typeInto("mesh-editor-inspector-position-y", String(y + 1))
        expect(frame(meshId, part).origin[1].toFixed(3)).toBe((y + 1).toFixed(3))
        const log = host.log!.getActionsByScope("node:s1")
        expect(log.length).toBe(steps + 1)
        expect(log[log.length - 1].label).toBe("Move Cube")
        expectElement("mesh-editor-inspector").toBeInsideOf("mesh-editor-parts-panel")
    })

    test("a row's apply mark shows on hover and applies that row alone; a row at rest has none", () => {
        const meshId = openTwoCubes()
        click("mesh-editor-part-1")
        settle()
        typeInto("mesh-editor-inspector-rotation-z", "30")
        typeInto("mesh-editor-inspector-scale-x", "1.5")
        const cos = JSON.stringify(magerie.mesh!.elements(meshId)!.verts.map(v => v.co))
        // Away from the rows: each mark is there but not drawn.
        const away = getRect("mesh-editor-inspector-title")
        moveTo(away.x + 2, away.y + 2)
        expect(inked("mesh-editor-inspector-rotation-apply")).toBe(false)
        const row = getRect("mesh-editor-inspector-rotation-label")
        moveTo(row.x + 2, row.y + row.height / 2)
        expect(inked("mesh-editor-inspector-rotation-apply")).toBe(true)
        expect(inked("mesh-editor-inspector-scale-apply")).toBe(false)
        expectElement("mesh-editor-inspector-rotation-apply").toBeInsideOf("mesh-editor-inspector")
        const steps = undoDepth(meshId)
        click("mesh-editor-inspector-rotation-apply")
        settle()
        expect(undoDepth(meshId)).toBe(steps + 1)
        expect(said(frame(meshId, 1))).toBe("1.500,0.000,0.000 | 0.000,0.000,0.000 | 1.500,1.000,1.000")
        expect(JSON.stringify(magerie.mesh!.elements(meshId)!.verts.map(v => v.co))).toBe(cos)
        // Rotation is at rest now: no mark; Scale's is still there.
        expect(elementExists("mesh-editor-inspector-rotation-apply")).toBe(false)
        expect(elementExists("mesh-editor-inspector-scale-apply")).toBe(true)
    })

    test("Apply: All Transforms keeps the points and zeroes the numbers; the row menu applies Rotation alone", () => {
        const meshId = openTwoCubes()
        click("mesh-editor-part-1")
        settle()
        typeInto("mesh-editor-inspector-rotation-z", "30")
        typeInto("mesh-editor-inspector-scale-x", "1.5")
        const cos = JSON.stringify(magerie.mesh!.elements(meshId)!.verts.map(v => v.co))
        // The row menu first: Rotation alone.
        rightClick("mesh-editor-part-1")
        settle()
        pickRow("Apply Transforms", "Rotation")
        expect(said(frame(meshId, 1))).toBe("1.500,0.000,0.000 | 0.000,0.000,0.000 | 1.500,1.000,1.000")
        expect(getText("mesh-editor-inspector-rotation-z-text")).toBe("0°")
        // Then the inspector's Apply: All Transforms.
        const steps = undoDepth(meshId)
        click("mesh-editor-inspector-apply")
        settle()
        expect(undoDepth(meshId)).toBe(steps + 1)
        expect(said(frame(meshId, 1))).toBe("0.000,0.000,0.000 | 0.000,0.000,0.000 | 1.000,1.000,1.000")
        expect(["x", "y", "z"].map(a => getText(`mesh-editor-inspector-position-${a}-text`))).toEqual(["0", "0", "0"])
        expect(JSON.stringify(magerie.mesh!.elements(meshId)!.verts.map(v => v.co))).toBe(cos)
        // All at rest: the button does nothing more, and no row has a mark.
        click("mesh-editor-inspector-apply")
        settle()
        expect(undoDepth(meshId)).toBe(steps + 1)
        for (const r of ["position", "rotation", "scale"]) expect(elementExists(`mesh-editor-inspector-${r}-apply`)).toBe(false)
    })
})
