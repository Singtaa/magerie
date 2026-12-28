// The Skeleton editor (docs/design/3d-rigging-plan.md section 2): a Skeleton
// node opens by a double-click as a Mesh node does, with the same Done and
// Escape; the Mesh node wired to it shows as the glass body; Add Skeleton
// puts a template in, fitted to the body; a click selects a joint, a drag
// moves it (children follow, the twin mirrored), the Joint tool clicks joints
// in at the middle of the body, the card renames one, Delete removes them
// (twins too under Mirror); each edit is one step in the board's history.

import { describeIf, test, expect, afterEach, getRect, getText, elementExists, expectElement, auditLayout, click, pressKey, flushAll, primaryModifier, mountTestHarness, doubleClick } from "./framework"
import React from "react"
import type { TextInputElement } from "../src/magerie"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { peekMeshForNode, releaseAllMeshes, skeletonForNode } from "../src/mesh"
import { MESH_VIEW, Host, host, state, settle, finishMotion, openMenu, pickRow, clickIn, dragIn } from "./mesh-editor-harness"

const SKELETON = "s1"
const WEARER = "m1"

function mount(): void {
    const nodes = [
        createGraphNode({ type: "skeleton", x: 80, y: 80, id: SKELETON, label: "Rig" }),
        createGraphNode({ type: "mesh", x: 420, y: 80, id: WEARER, label: "Body" }),
    ]
    // As the board stores a wire it drew: the ports carry their node's id.
    const connections = [{ id: "c1", fromNodeId: WEARER, fromPortId: `${WEARER}-out-mesh`, toNodeId: SKELETON, toPortId: `${SKELETON}-in-mesh-1` }]
    registerUiIcons()
    mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
    flushAll()
}

function open(): void {
    doubleClick(`node-${SKELETON}`)
    settle()
    finishMotion()
}

function joints() {
    return magerie.mesh!.info(skeletonForNode(SKELETON)!)!.skeleton ?? []
}

function joint(name: string) {
    const j = joints().find(x => x.name === name)
    if (!j) throw new Error(`no joint ${name} (${joints().map(x => x.name).join(", ")})`)
    return j
}

/** Where a joint is on screen now. */
function screenOf(name: string): { x: number; y: number } {
    const at = state().joints!.at[String(joint(name).id)]
    if (!at) throw new Error(`${name} is off screen`)
    const r = getRect("mesh-editor-viewport")
    return { x: r.x + at.x, y: r.y + at.y }
}

function undoSteps(): number {
    return host.log!.getState().undoCount
}

/** A skeleton step's actions: its own and its wearer's, which wears it
 *  again in the same step (one Cmd+Z walks both). */
const STEP = 2

function addHumanoid(): void {
    const r = getRect("mesh-editor-viewport")
    const rows = openMenu({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
    expect(rows.includes("Add Skeleton")).toBe(true)
    pickRow("Add Skeleton", "Humanoid")
    settle()
}

describeIf(MESH_VIEW, "skeleton editor", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("a double-click opens it: the name and Done, no mesh modes, the wired mesh as glass; Escape leaves", () => {
        mount()
        open()
        expect(host.editor!.session?.kind).toBe("skeleton")
        expect(getText("mesh-editor-node-name")).toBe("Rig")
        expect(elementExists("mesh-editor-mode-object")).toBe(false)
        expectElement("mesh-editor-done").toBeVisible()
        expectElement("mesh-editor-tool-joint").toBeVisible()
        const s = state()
        expect(`${s.rendered} xray ${s.xray} joints ${s.joints?.selected.length}`).toBe("true xray true joints 0")
        // The glass is a mesh of its own, the wearer's cube: the node's mesh is untouched.
        const bodyId = peekMeshForNode(WEARER)!
        expect(magerie.mesh!.info(bodyId)!.vertices).toBe(8)
        // The wired cube is the glass: the hint does not ask for a wire.
        expect(getText("skeleton-editor-count")).toBe("No joints. Right-click for Add Skeleton, or press J and click on the body.")
        expectElement("skeleton-editor-card").toBeVisible()
        expectElement("skeleton-editor-card").toBeInsideOf("mesh-editor")
        expectElement("skeleton-editor-count").toMeetWCAG("AA", "skeleton-editor-card")
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
        pressKey("Escape", "Escape", 0, { expectTaken: true })
        expect(host.left?.nodeId).toBe(SKELETON)
        finishMotion()
        // The picture shrinks into the node's figure, then goes.
        magerie.advanceTime(1000)
        settle()
        expect(elementExists("mesh-editor")).toBe(false)
        expect(elementExists("mesh-editor-closing")).toBe(false)
    })

    test("Add Skeleton > Humanoid fits the template to the body, as one undo step", () => {
        mount()
        open()
        const before = undoSteps()
        addHumanoid()
        expect(undoSteps()).toBe(before + STEP)
        expect(joints().some(j => j.name === "hand.R")).toBe(true)
        // Fitted to the cube: from its floor to its top, standing on its centre.
        const b = magerie.mesh!.info(peekMeshForNode(WEARER)!)!.bounds!
        const ys = joints().map(j => j.at[1])
        expect(Math.abs(Math.min(...ys) - b.min[1]) < 1e-3 && Math.max(...ys) <= b.max[1] + 1e-3).toBe(true)
        expect(Math.max(...ys) > b.min[1] + 0.8 * (b.max[1] - b.min[1])).toBe(true)
        expect(getText("skeleton-editor-count").startsWith(`${joints().length} joints.`)).toBe(true)
        expect((magerie.mesh!.info(peekMeshForNode(WEARER)!)!.skeleton ?? []).length).toBe(joints().length)
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(joints().length).toBe(0)
        // The one undo took the wearer's joints back too.
        expect((magerie.mesh!.info(peekMeshForNode(WEARER)!)!.skeleton ?? []).length).toBe(0)
    })

    test("a click selects a joint and the card names it; Shift adds; a click on empty glass clears; Escape clears before it leaves", () => {
        mount()
        open()
        addHumanoid()
        clickIn(screenOf("hand.L"))
        settle()
        expect(state().joints!.selected).toEqual([joint("hand.L").id])
        expect((magerie.findElementByTestId("skeleton-editor-name") as unknown as TextInputElement).getText()).toBe("hand.L")
        expect(getText("skeleton-editor-side")).toBe("Left")
        expectElement("skeleton-editor-side").toMeetWCAG("AA", "skeleton-editor-card")
        clickIn(screenOf("head"), magerie.Modifier.Shift)
        settle()
        expect(state().joints!.selected).toEqual([joint("hand.L").id, joint("head").id])
        const r = getRect("mesh-editor-viewport")
        clickIn({ x: r.x + 60, y: r.y + 140 })
        settle()
        expect(state().joints!.selected).toEqual([])
        clickIn(screenOf("hand.L"))
        settle()
        pressKey("Escape", "Escape", 0, { expectTaken: true })
        expect(`${state().joints!.selected.length} ${host.left === null}`).toBe("0 true")
    })

    test("a drag moves the joint and its children; Mirror moves the twin the other way; one undo step", () => {
        mount()
        open()
        addHumanoid()
        pressKey("`", "Backquote", 0, { expectTaken: true })
        pressKey("1", "Digit1", 0, { expectTaken: true })
        settle()
        const hand = joint("hand.L").at, twin = joint("hand.R").at, finger = joint("index1.L").at, forearm = joint("forearm.L").at
        const before = undoSteps()
        dragIn(screenOf("hand.L"), 40, 0)
        settle()
        expect(undoSteps()).toBe(before + STEP)
        const dx = joint("hand.L").at[0] - hand[0]
        expect(dx > 0.01).toBe(true)
        expect(Math.abs((joint("hand.R").at[0] - twin[0]) + dx) < 1e-4).toBe(true)
        expect(Math.abs((joint("index1.L").at[0] - finger[0]) - dx) < 1e-4).toBe(true)
        expect(joint("forearm.L").at).toEqual(forearm)
        // Picked out of the selection: the dragged joint is selected after.
        expect(state().joints!.selected).toEqual([joint("hand.L").id])
    })

    test("the Joint tool clicks a joint into the middle of the body, then a mirrored child that continues the chain", () => {
        mount()
        open()
        // Mirror starts off on a skeleton with no sides (skeleton-custom-rig.test.tsx): turned on here.
        expect(host.editor!.mirrorJoints).toBe(false)
        click("mesh-editor-mirror")
        settle()
        expect(host.editor!.mirrorJoints).toBe(true)
        pressKey("`", "Backquote", 0, { expectTaken: true })
        pressKey("1", "Digit1", 0, { expectTaken: true })
        pressKey("j", "KeyJ", 0, { expectTaken: true })
        settle()
        expect(state().joints!.tool).toBe("joint")
        const r = getRect("mesh-editor-viewport")
        const centre = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        const before = undoSteps()
        clickIn(centre)
        settle()
        expect(undoSteps()).toBe(before + STEP)
        expect(joints().length).toBe(1)
        const first = joints()[0]
        const b = magerie.mesh!.info(peekMeshForNode(WEARER)!)!.bounds!
        // In the middle of the cube along the view, on the centre line.
        expect(`${first.at[0]} ${Math.abs(first.at[2] - (b.min[2] + b.max[2]) / 2) < 0.02}`).toBe("0 true")
        clickIn({ x: centre.x + 80, y: centre.y - 30 })
        settle()
        const kids = joints().filter(j => j.parentId === first.id)
        expect(kids.length).toBe(2)
        expect(Math.abs(kids[0].at[0] + kids[1].at[0]) < 1e-4 && Math.abs(kids[0].at[0]) > 0.05).toBe(true)
        // The one under the pointer is selected: the next click continues from it.
        const right = kids.find(k => k.at[0] > 0)!
        expect(state().joints!.selected).toEqual([right.id])
        pressKey("Escape", "Escape", 0, { expectTaken: true })
        expect(`${state().joints!.tool} ${host.left === null}`).toBe("select true")
    })

    test("the card renames the selected joint on Enter; Delete removes it and its twin, children kept; Mirror off keeps the twin", () => {
        mount()
        open()
        addHumanoid()
        clickIn(screenOf("forearm.L"))
        settle()
        const field = magerie.findElementByTestId("skeleton-editor-name") as unknown as TextInputElement
        field.setText("elbow.L")
        flushAll()
        magerie.setFocusByTestId("skeleton-editor-name")
        pressKey("Enter", "Enter", 0, { expectTaken: true })
        settle()
        expect(joints().some(j => j.name === "elbow.L")).toBe(true)
        expect(joints().some(j => j.name === "forearm.L")).toBe(false)
        const upper = joint("arm.L").id
        clickIn(screenOf("hand.L"))
        settle()
        const count = joints().length
        pressKey("Delete", "Delete", 0, { expectTaken: true })
        settle()
        expect(joints().length).toBe(count - 2)
        expect(joint("index1.L").parentId).toBe(joint("elbow.L").id)
        expect(state().joints!.selected).toEqual([])
        click("mesh-editor-mirror")
        settle()
        clickIn(screenOf("foot.L"))
        settle()
        pressKey("Delete", "Delete", 0, { expectTaken: true })
        settle()
        expect(`${joints().some(j => j.name === "foot.L")} ${joints().some(j => j.name === "foot.R")}`).toBe("false true")
        expect(upper).toBe(joint("arm.L").id)
    })
    test("joint picks are selection steps: Cmd+Z walks them back in order, then the edit before them; redo brings them back; the board gains no step", () => {
        mount()
        open()
        addHumanoid()
        const actions = host.log!.getActions().length
        const id = (name: string) => joint(name).id
        const undoKey = () => { pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true }); settle() }
        const redoKey = () => { pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift, { expectTaken: true }); settle() }
        clickIn(screenOf("hand.L"))
        settle()
        clickIn(screenOf("foot.L"), magerie.Modifier.Shift)
        settle()
        const r = getRect("mesh-editor-viewport")
        clickIn({ x: r.x + 8, y: r.y + r.height - 8 })
        settle()
        expect(state().joints!.selected).toEqual([])
        expect(host.log!.getActions().length).toBe(actions)
        undoKey()
        expect(state().joints!.selected).toEqual([id("hand.L"), id("foot.L")])
        undoKey()
        expect(state().joints!.selected).toEqual([id("hand.L")])
        expect(elementExists("skeleton-editor-card")).toBe(true)
        undoKey()
        expect(state().joints!.selected).toEqual([])
        // Past the picks: the Add Skeleton itself.
        expect(joints().length).toBeGreaterThan(0)
        undoKey()
        expect(joints().length).toBe(0)
        redoKey()
        expect(joints().length).toBeGreaterThan(0)
        redoKey()
        expect(state().joints!.selected).toEqual([id("hand.L")])
        redoKey()
        expect(state().joints!.selected).toEqual([id("hand.L"), id("foot.L")])
    })

    test("a joint moved comes back with the selection it had: the move undone first, then the pick before it", () => {
        mount()
        open()
        addHumanoid()
        const id = (name: string) => joint(name).id
        const undoKey = () => { pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true }); settle() }
        clickIn(screenOf("hand.L"))
        settle()
        const at: [number, number, number] = [...joint("foot.L").at]
        // A drag on a joint outside the selection picks it, then moves it.
        dragIn(screenOf("foot.L"), 30, 0)
        settle()
        expect(state().joints!.selected).toEqual([id("foot.L")])
        expect(joint("foot.L").at).not.toEqual(at)
        undoKey()
        expect(joint("foot.L").at).toEqual(at)
        expect(state().joints!.selected).toEqual([id("foot.L")])
        undoKey()
        expect(state().joints!.selected).toEqual([id("hand.L")])
    })
}, { platformGated: !MESH_VIEW })
