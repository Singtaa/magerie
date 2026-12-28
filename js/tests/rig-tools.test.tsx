// The 3D editor's rig rows: on a body rigged elsewhere (a made body with
// Mixamo's joint names), Use Template Skeleton puts it on the humanoid in one
// undo step and says what it did in two lines, the whole card under Details;
// Pose Check > a stock pose shows the body posed with its faults marked,
// Escape back to rest; the Skeleton editor's Conform fits the Skeleton node's
// joints to a wearer's own skeleton; a clip on joints that map one to one
// plays the same on the new skeleton.

import { describe, describeIf, test, expect, afterEach, getRect, getText, elementExists, expectElement, auditLayout, click, pressKey, flushAll, moveTo, mountTestHarness, doubleClick, readRegion, stubNative, primaryModifier } from "./framework"
import React from "react"
import type { MeshOp, MeshViewElement, MeshWeights } from "../src/magerie"
import { registerUiIcons } from "../src/components"
import { createGraphNode, meshStep } from "../src/node-graph"
import { CLIP_DRIFT, POSE_FLOOR, conformSummary, conformToTemplate, templateForBody, listSkeletonMaps, listSkeletonTemplates, embeddedTemplate, meshForNode, peekMeshForNode, releaseAllMeshes, skeletonForNode } from "../src/mesh"
import { saveSettingsKeys } from "../src/settings"
import { MESH_VIEW, Host, host, mountBoard, openEditor, settle, finishMotion, centre, openMenu, submenuRows, pickRow, state, clickIn, dragIn, findHandle } from "./mesh-editor-harness"

import { P, bodyOps } from "./made-body"

/** The node's Cube replaced by the made body, no undo step. */
function makeBody(meshId: string): void {
    const engine = magerie.mesh!
    const scratch = engine.create()!
    for (const op of bodyOps()) if (!engine.apply(scratch, op)) throw new Error(engine.lastError())
    engine.load(meshId, engine.toBytes(scratch)!)
    engine.release(scratch)
}

/** A template file of the person's own in a scratch folder: the humanoid
 *  named "Test Body", one more joint (a shield socket on the left forearm)
 *  and one stock pose. The Open dialog is stubbed to pick it. Returns its
 *  path and a cleanup that deletes the folder and forgets the file. */
function templateFile(): { path: string; done: () => void } {
    const fs = magerie.fs!
    const dir = fs.join(fs.tempDir, `magerie-template-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
    fs.mkdir(dir)
    const path = fs.join(dir, "test-body.json")
    const humanoid = listSkeletonTemplates().find(t => t.id === "humanoid")!
    const text = JSON.stringify({
        name: "Test Body", description: "a test", orient: humanoid.orient,
        joints: [...humanoid.joints, { name: "socket.shield", parent: "forearm.L", at: [0.15, 0.6, -0.01], aim: null }],
        poses: [{ name: "Wave", turns: { "arm.L": [0, 0, 60] } }],
    })
    expect(fs.writeFile(path, text).ok).toBe(true)
    stubNative(magerie.dialog, "showOpenDialog", ((_o: unknown, cb: (paths: string[]) => void) => cb([path])) as typeof magerie.dialog.showOpenDialog)
    return {
        path,
        done: () => {
            fs.deleteRecursive(dir)
            saveSettingsKeys({ skeletonTemplateFiles: [] })
        },
    }
}

function undoSteps(): number {
    return host.log!.getState().undoCount
}

/** Pixels in the viewport in the marks' red. */
function marked(): number {
    const px = readRegion("mesh-editor-viewport")
    let n = 0
    for (let i = 0; i < px.data.length; i += 4) if (px.data[i] > 235 && px.data[i + 1] < 100 && px.data[i + 2] < 110) ++n
    return n
}

// Pose Check's amber: the faults a body had before its conform.
function amber(): number {
    const px = readRegion("mesh-editor-viewport")
    let n = 0
    for (let i = 0; i < px.data.length; i += 4) if (px.data[i] > 235 && px.data[i + 1] > 160 && px.data[i + 1] < 205 && px.data[i + 2] < 80) ++n
    return n
}

describeIf(MESH_VIEW, "rig tools - the 3D editor", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("Use Template Skeleton: the humanoid by the Mixamo map, one undo step, two lines, the whole card under Details", () => {
        const meshId = mountBoard()
        makeBody(meshId)
        openEditor()
        const rows = openMenu(centre())
        // One row: no map or template pickers (preparing a map is an agent's work).
        expect(rows.filter(r => /Conform|Template|Map/.test(r))).toEqual(["Use Template Skeleton"])
        const before = undoSteps()
        pickRow("Use Template Skeleton")
        expect(magerie.mesh!.info(meshId)!.skeleton!.length).toBe(78)
        expect(undoSteps()).toBe(before + 1)
        expectElement("mesh-editor-conform-report").toBeVisible()
        expect(getText("mesh-editor-conform-title")).toBe("On the Humanoid skeleton")
        expect(getText("mesh-editor-conform-line-0")).toBe("23 joints mapped by the Mixamo map; 0 clips carried.")
        expect(getText("mesh-editor-conform-line-1")).toBe("No faults: the weights and clips came across.")
        expect(elementExists("mesh-editor-conform-line-2")).toBe(false)
        expect(elementExists("mesh-editor-conform-detail-0")).toBe(false)
        for (const id of ["mesh-editor-conform-title", "mesh-editor-conform-line-0", "mesh-editor-conform-line-1"]) {
            expectElement(id).toMeetWCAG("AA", "mesh-editor-conform-report")
            expectElement(id).toBeInsideOf("mesh-editor-conform-report")
            expectElement(id).toNotBeTruncated()
        }
        expect(auditLayout("mesh-editor-conform-report").filter(i => i.severity === "error")).toHaveLength(0)
        // Details: the whole card under the two lines; Less folds it.
        click("mesh-editor-conform-details")
        settle()
        expect(getText("mesh-editor-conform-detail-0")).toBe("23 joints mapped, 55 placed by proportion.")
        expect(getText("mesh-editor-conform-detail-1")).toBe("Weights moved for 560 vertices, none lost.")
        expect(getText("mesh-editor-conform-details-label")).toBe("Less")
        for (const id of ["mesh-editor-conform-detail-0", "mesh-editor-conform-detail-1"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toMeetWCAG("AA", "mesh-editor-conform-report")
            expectElement(id).toBeInsideOf("mesh-editor-conform-report")
        }
        expect(auditLayout("mesh-editor-conform-report").filter(i => i.severity === "error")).toHaveLength(0)
        click("mesh-editor-conform-details")
        settle()
        expect(elementExists("mesh-editor-conform-detail-0")).toBe(false)
        click("mesh-editor-conform-ok")
        settle()
        expect(elementExists("mesh-editor-conform-report")).toBe(false)
        // Undo brings the body's own skeleton back.
        host.editor!.undo()
        settle()
        expect(magerie.mesh!.info(meshId)!.skeleton!.length).toBe(25)
    })

    test("Use Template Skeleton on a body no shipped map fits (Unreal's names): the map proposed from its joints, said so", () => {
        const meshId = mountBoard()
        const ue: Record<string, string> = { Hips: "pelvis", Spine: "spine_01", Spine1: "spine_02", Spine2: "spine_03", Neck: "neck_01", Head: "head", HeadTop_End: "head_end" }
        for (const [side, x] of [["Left", "l"], ["Right", "r"]] as const) {
            Object.assign(ue, {
                [`${side}Shoulder`]: `clavicle_${x}`, [`${side}Arm`]: `upperarm_${x}`, [`${side}ForeArm`]: `lowerarm_${x}`, [`${side}Hand`]: `hand_${x}`,
                [`${side}HandMiddle1`]: `middle_01_${x}`, [`${side}UpLeg`]: `thigh_${x}`, [`${side}Leg`]: `calf_${x}`, [`${side}Foot`]: `foot_${x}`, [`${side}ToeBase`]: `ball_${x}`,
            })
        }
        const scratch = magerie.mesh!.create()!
        for (const op of bodyOps(n => ue[n] ?? n)) if (!magerie.mesh!.apply(scratch, op)) throw new Error(magerie.mesh!.lastError())
        magerie.mesh!.load(meshId, magerie.mesh!.toBytes(scratch)!)
        magerie.mesh!.release(scratch)
        openEditor()
        openMenu(centre())
        pickRow("Use Template Skeleton")
        expect(magerie.mesh!.info(meshId)!.skeleton!.length).toBe(78)
        expect(getText("mesh-editor-conform-line-0")).toBe("23 joints mapped from the body's joint names; 0 clips carried.")
        expectElement("mesh-editor-conform-line-1").toMeetWCAG("AA", "mesh-editor-conform-report")
        click("mesh-editor-conform-ok")
        settle()
    })

    test("Pose Check > Squat shows the body posed, faults marked and counted; Escape returns to rest and keeps nothing", () => {
        const meshId = mountBoard()
        makeBody(meshId)
        expect(conformToTemplate(meshId, listSkeletonMaps().find(m => m.id === "mixamo")!).ok).toBe(true)
        openEditor()
        const hash = magerie.mesh!.info(meshId)!.hash
        const steps = undoSteps()
        // The red already there (the X axis) is the baseline.
        const atRest = marked()
        openMenu(centre())
        expect(submenuRows("Pose Check")).toEqual(["Arms up", "Reach forward", "Squat", "Blink", "Open jaw", "Twist arms and legs", "Twist and look", "Look 30", "Look 60", "Nod", "Tilt", "Fists"])
        click("context-menu-submenu-item-2")
        settle()
        // The view draws the posed copy, not the node's mesh.
        expect(host.editor!.viewRef.current!.viewState()!.mode).toBe("object")
        const text = getText("mesh-editor-pose-text")
        expect(text.startsWith("Squat: ")).toBe(true)
        expect(/(\d+) faults? .*, (\d+) vert/.test(text)).toBe(true)
        expectElement("mesh-editor-pose-card").toBeVisible()
        expectElement("mesh-editor-pose-text").toMeetWCAG("AA", "mesh-editor-pose-card")
        expectElement("mesh-editor-pose-hint").toBeInsideOf("mesh-editor-pose-card")
        // The card takes the triangle readout's corner: the readout stands down.
        expect(elementExists("mesh-editor-triangles")).toBe(false)
        // The faults are drawn on the body: the same posed frame without
        // its marks has fewer red pixels (the posed body hides some of the
        // X axis, so the rest frame is no baseline here).
        const withMarks = marked()
        const squat = templateForBody(meshId)!.poses.find(p => p.name === "Squat")!
        const again = magerie.mesh!.posePreview(meshId, squat, { floor: POSE_FLOOR })!
        magerie.mesh!.release(again.mesh)
        const marks = again.marks
        const viewport = magerie.findElementByTestId("mesh-editor-viewport") as unknown as MeshViewElement
        expect(marks.length).toBe(Number(/, (\d+) vert/.exec(text)![1]) * 3)
        viewport.setMarks([])
        magerie.forceRender()
        expect(withMarks - marked()).toBeGreaterThan(10)
        viewport.setMarks(marks)
        magerie.forceRender()
        // While it shows, the menu offers poses and the way back only.
        const rows = openMenu(centre())
        expect(rows).toEqual(["Show Joints", "Show Weights", "Use Template Skeleton", "Bind", "Pose Check", "Back to Rest Pose"])
        // The first Escape closes the menu, the second ends the pose.
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("mesh-editor-pose-card")).toBe(true)
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("mesh-editor-pose-card")).toBe(false)
        expect(marked()).toBe(atRest)
        expectElement("mesh-editor-triangles").toBeVisible()
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        expect(undoSteps()).toBe(steps)
        // The editor is still open: Escape went to the pose first.
        expect(elementExists("mesh-editor-viewport")).toBe(true)
    })

    test("Pose Check after a Conform here compares: the faults the conform added red, the body's own amber, counted by part", () => {
        const meshId = mountBoard()
        makeBody(meshId)
        openEditor()
        openMenu(centre())
        pickRow("Use Template Skeleton")
        click("mesh-editor-conform-ok")
        settle()
        const atRest = amber()
        openMenu(centre())
        pickRow("Pose Check", "Squat")
        const text = getText("mesh-editor-pose-text")
        const parts = getText("mesh-editor-pose-parts")
        console.log(`compare: ${text} | ${parts} | amber ${amber()} (rest ${atRest})`)
        // The Mixamo map is exact on this body: what is at fault in the
        // squat was at fault on the old skeleton too.
        expect(text.startsWith("Squat: the conform added no faults; ")).toBe(true)
        expect(/; \d+ vert(ex|ices) at fault before it too, amber\.$/.test(text)).toBe(true)
        expect(parts.startsWith("By part: ")).toBe(true)
        expect(parts.includes(" 0 added, ")).toBe(true)
        expect(getText("mesh-editor-pose-hint").startsWith("Shown parts only; a fault counts 25% past its line.")).toBe(true)
        expect(amber()).toBeGreaterThan(atRest + 10)
        for (const id of ["mesh-editor-pose-text", "mesh-editor-pose-parts", "mesh-editor-pose-hint"]) {
            expectElement(id).toBeInsideOf("mesh-editor-pose-card")
            expectElement(id).toMeetWCAG("AA", "mesh-editor-pose-card")
        }
        expect(auditLayout("mesh-editor-pose-card").filter(i => i.severity === "error")).toHaveLength(0)
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("mesh-editor-pose-card")).toBe(false)
        expect(amber()).toBe(atRest)
    })

    test("Show Joints: on after a Conform, the body's own joints drawn over it; a click names one, a hover too; Rotate bends the body there, shown and never kept", () => {
        const meshId = mountBoard()
        makeBody(meshId)
        openEditor()
        const off = openMenu(centre())
        expect(off.indexOf("Show Joints")).toBe(off.indexOf("Use Template Skeleton") - 2)
        // A Conform turns it on: the result is seen at once.
        pickRow("Use Template Skeleton")
        click("mesh-editor-conform-ok")
        settle()
        const joints = state().joints!
        expect(joints.own).toBe(true)
        expect(Object.keys(joints.at).length).toBeGreaterThan(40)
        const skeleton = () => magerie.mesh!.info(meshId)!.skeleton!
        const idOf = (name: string) => String(skeleton().find(j => j.name === name)!.id)
        const screenOf = (name: string) => {
            const at = state().joints!.at[idOf(name)]
            const r = getRect("mesh-editor-viewport")
            return { x: r.x + at.x, y: r.y + at.y }
        }
        // A left joint's ball is drawn blue over the body (left blue, right red, as the controls).
        const elbow = screenOf("forearm.L")
        const px = readRegion({ x: elbow.x, y: elbow.y, width: 1, height: 1 }).data
        expect(px[2] > 200 && px[2] - px[0] > 60).toBe(true)
        // Hovering names it; a click selects it and the card names it too.
        moveTo(elbow.x, elbow.y)
        settle()
        expect(getText("mesh-editor-joint-hover")).toBe("forearm.L")
        clickIn(elbow)
        settle()
        expect(state().joints!.selected).toEqual([Number(idOf("forearm.L"))])
        expect(getText("mesh-editor-joint-name")).toBe("forearm.L, under arm.L")
        for (const id of ["mesh-editor-joint-name", "mesh-editor-joint-hint"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("mesh-editor-joint-card")
            expectElement(id).toMeetWCAG("AA", "mesh-editor-joint-card")
        }
        expect(auditLayout("mesh-editor-joint-card").filter(i => i.severity === "error")).toHaveLength(0)
        // Rotate puts the gizmo on the joint; a drag on a ring bends the arm.
        const hash = magerie.mesh!.info(meshId)!.hash
        const steps = undoSteps()
        const hand = screenOf("hand.L")
        const before = readRegion("mesh-editor-viewport").data
        pressKey("e", "KeyE")
        settle()
        expect(Math.hypot(state().pivot!.x + getRect("mesh-editor-viewport").x - elbow.x, state().pivot!.y + getRect("mesh-editor-viewport").y - elbow.y)).toBeLessThan(1.5)
        dragIn(findHandle("z", 70), 0, 45)
        settle()
        expect(state().joints!.bent).toBe(1)
        const bentHand = screenOf("hand.L")
        expect(Math.hypot(bentHand.x - hand.x, bentHand.y - hand.y)).toBeGreaterThan(4)
        // The skin bends with it: the picture changed.
        const after = readRegion("mesh-editor-viewport").data
        let changed = 0
        for (let i = 0; i < after.length; i += 4) if (Math.abs(after[i] - before[i]) + Math.abs(after[i + 1] - before[i + 1]) > 40) ++changed
        expect(changed).toBeGreaterThan(200)
        // Never kept: the mesh and the history are as they were.
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        expect(undoSteps()).toBe(steps)
        // Escape: back to rest, the joint still selected; again: it lets go.
        pressKey("Escape", "Escape")
        settle()
        expect(state().joints!.bent).toBe(0)
        const rest = screenOf("hand.L")
        expect(Math.hypot(rest.x - hand.x, rest.y - hand.y)).toBeLessThan(0.5)
        expect(elementExists("mesh-editor-joint-card")).toBe(true)
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("mesh-editor-joint-card")).toBe(false)
        expect(elementExists("mesh-editor-viewport")).toBe(true)
        // Off again from the menu: no joints drawn.
        openMenu(centre())
        pickRow("Show Joints")
        expect(state().joints).toBe(undefined)
    })

    test("Show Joints over Pose Check: the joints stand where the pose puts them", () => {
        const meshId = mountBoard()
        makeBody(meshId)
        expect(conformToTemplate(meshId, listSkeletonMaps().find(m => m.id === "mixamo")!).ok).toBe(true)
        openEditor()
        openMenu(centre())
        pickRow("Show Joints")
        const id = String(magerie.mesh!.info(meshId)!.skeleton!.find(j => j.name === "hand.L")!.id)
        const rest = state().joints!.at[id]
        openMenu(centre())
        pickRow("Pose Check", "Arms up")
        const up = state().joints!.at[id]
        // Arms up: the hand rises on screen.
        expect(rest.y - up.y).toBeGreaterThan(20)
    })

    test("a joint pick in Pose Check is the posed copy's: no step in the mesh, and the board's redo is kept", () => {
        // The editor still notes the pick as a selection; the board ends
        // its mesh redo only when the mesh itself has none (meshHistory's
        // endMeshRedo), and the posed copy's pick leaves the mesh's.
        const meshId = mountBoard()
        makeBody(meshId)
        expect(conformToTemplate(meshId, listSkeletonMaps().find(m => m.id === "mixamo")!).ok).toBe(true)
        openEditor()
        // An edit, undone: the board can redo it.
        const hash = magerie.mesh!.info(meshId)!.hash
        meshStep(host.log!, "m1", [{ op: "transform", verts: [magerie.mesh!.elements(meshId)!.verts[0].id], translate: [0, 0.05, 0] }])
        settle()
        const edited = magerie.mesh!.info(meshId)!.hash
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        const selectionSteps = magerie.mesh!.history(meshId)!.selectionUndo
        openMenu(centre())
        pickRow("Show Joints")
        openMenu(centre())
        pickRow("Pose Check", "Arms up")
        const elbowId = magerie.mesh!.info(meshId)!.skeleton!.find(j => j.name === "forearm.L")!.id
        const at = state().joints!.at[String(elbowId)]
        const r = getRect("mesh-editor-viewport")
        clickIn({ x: r.x + at.x, y: r.y + at.y })
        settle()
        // Liveness: the pick landed, in the posed copy.
        expect(state().joints!.selected).toEqual([elbowId])
        expect(magerie.mesh!.history(meshId)!.selectionUndo).toBe(selectionSteps)
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("mesh-editor-pose-card")).toBe(false)
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift, { expectTaken: true })
        settle()
        expect(magerie.mesh!.info(meshId)!.hash).toBe(edited)
    })

    test("Show Joints: a joint pick is a step in the mesh's own history, in order with a vertex edit; Cmd+Z twice takes the edit, then the pick, and the card goes", () => {
        const meshId = mountBoard()
        makeBody(meshId)
        expect(conformToTemplate(meshId, listSkeletonMaps().find(m => m.id === "mixamo")!).ok).toBe(true)
        openEditor()
        openMenu(centre())
        pickRow("Show Joints")
        const elbowId = magerie.mesh!.info(meshId)!.skeleton!.find(j => j.name === "forearm.L")!.id
        const at = state().joints!.at[String(elbowId)]
        const r = getRect("mesh-editor-viewport")
        const actions = host.log!.getActions().length
        clickIn({ x: r.x + at.x, y: r.y + at.y })
        settle()
        expect(state().joints!.selected).toEqual([elbowId])
        expect(elementExists("mesh-editor-joint-card")).toBe(true)
        // The pick is no board step.
        expect(host.log!.getActions().length).toBe(actions)
        const v = magerie.mesh!.elements(meshId)!.verts[0]
        const hash = magerie.mesh!.info(meshId)!.hash
        meshStep(host.log!, "m1", [{ op: "transform", verts: [v.id], translate: [0, 0.05, 0] }])
        settle()
        expect(magerie.mesh!.info(meshId)!.hash).not.toBe(hash)
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        expect(state().joints!.selected).toEqual([elbowId])
        expect(elementExists("mesh-editor-joint-card")).toBe(true)
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(state().joints!.selected).toEqual([])
        expect(elementExists("mesh-editor-joint-card")).toBe(false)
        // And forward: the pick, then the edit.
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift, { expectTaken: true })
        settle()
        expect(state().joints!.selected).toEqual([elbowId])
        expect(elementExists("mesh-editor-joint-card")).toBe(true)
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift, { expectTaken: true })
        settle()
        expect(magerie.mesh!.info(meshId)!.hash).not.toBe(hash)
    })
}, { platformGated: !MESH_VIEW })

describeIf(MESH_VIEW, "rig tools - the Skeleton editor", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("Use Template Skeleton fits the Skeleton node's joints to the wearer's own skeleton, frames kept, one step; the body is left alone", () => {
        const nodes = [
            createGraphNode({ type: "skeleton", x: 80, y: 80, id: "s1", label: "Rig" }),
            createGraphNode({ type: "mesh", x: 420, y: 80, id: "m1", label: "Body" }),
        ]
        const connections = [{ id: "c1", fromNodeId: "m1", fromPortId: "m1-out-mesh", toNodeId: "s1", toPortId: "s1-in-mesh-1" }]
        registerUiIcons()
        mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
        flushAll()
        const body = peekMeshForNode("m1") ?? meshForNode("m1")!
        makeBody(body)
        const bodyHash = magerie.mesh!.info(body)!.hash
        doubleClick("node-s1")
        settle()
        finishMotion()
        const steps = undoSteps()
        openMenu(centre())
        pickRow("Use Template Skeleton")
        settle()
        const joints = magerie.mesh!.info(skeletonForNode("s1")!)!.skeleton!
        expect(joints.length).toBe(78)
        expect(undoSteps()).toBe(steps + 1)
        // Placed on the body: the hand where the body's hand is, its frame the template's.
        const hand = joints.find(j => j.name === "hand.L")!
        expect(Math.abs(hand.at[0] - 0.31) < 1e-3 && Math.abs(hand.at[1] - 0.92) < 1e-3).toBe(true)
        expect(hand.orient.some((c, k) => Math.abs(c - [0, 0, 0, 1][k]) > 1e-3)).toBe(true)
        // Symmetric: a middle joint on the middle, each pair mirrored.
        const off: string[] = []
        for (const j of joints) {
            if (j.name.endsWith(".R")) {
                const twin = joints.find(t => t.name === j.name.slice(0, -2) + ".L")!
                if (Math.abs(j.at[0] + twin.at[0]) > 1e-3 || Math.abs(j.at[1] - twin.at[1]) > 1e-3 || Math.abs(j.at[2] - twin.at[2]) > 1e-3) off.push(j.name)
            } else if (!j.name.endsWith(".L") && Math.abs(j.at[0]) > 1e-3) off.push(`${j.name} x=${j.at[0].toFixed(3)}`)
        }
        expect(off).toEqual([])
        expect(getText("mesh-editor-conform-title")).toBe("Fitted the Humanoid skeleton to the body")
        expect(getText("mesh-editor-conform-line-0")).toBe("23 joints mapped by the Mixamo map; 0 clips carried.")
        expect(getText("mesh-editor-conform-line-1")).toBe("The body's own weights are left as they are: open it and Use Template Skeleton there to move them.")
        expectElement("mesh-editor-conform-line-1").toMeetWCAG("AA", "mesh-editor-conform-report")
        expect(magerie.mesh!.info(body)!.hash).toBe(bodyHash)
    })

    test("Add Skeleton > Choose Template File...: the skeleton carries the template, so the board lists it where the file is gone, and its copy keeps it", () => {
        const file = templateFile()
        try {
            const nodes = [createGraphNode({ type: "skeleton", x: 80, y: 80, id: "s1", label: "Rig" })]
            registerUiIcons()
            mountTestHarness(<Host initial={{ nodes, connections: [] }} withBoard />)
            flushAll()
            doubleClick("node-s1")
            settle()
            finishMotion()
            const steps = undoSteps()
            openMenu(centre())
            expect(submenuRows("Add Skeleton")).toEqual(["Humanoid", "Choose Template File..."])
            click("context-menu-submenu-item-1")
            settle()
            const skeleton = skeletonForNode("s1")!
            expect(magerie.mesh!.info(skeleton)!.skeleton!.length).toBe(79)
            expect(undoSteps()).toBe(steps + 1)
            const carried = embeddedTemplate(skeleton)!
            expect(carried.name).toBe("Test Body")
            expect(carried.poses.map(p => p.name)).toEqual(["Wave"])
            // The path stays on this machine: the board carries the file's name only.
            expect(magerie.mesh!.info(skeleton)!.settings!.includes(file.path)).toBe(false)
            // Listed after the shipped one; still listed with the file gone.
            openMenu(centre())
            expect(submenuRows("Replace with Skeleton")).toEqual(["Humanoid", "Test Body", "Choose Template File..."])
            pressKey("Escape", "Escape")
            settle()
            magerie.fs!.delete(file.path)
            openMenu(centre())
            expect(submenuRows("Replace with Skeleton")).toEqual(["Humanoid", "Test Body", "Choose Template File..."])
            // Replaced by the shipped one: nothing carried any more.
            click("context-menu-submenu-item-0")
            settle()
            expect(magerie.mesh!.info(skeleton)!.skeleton!.length).toBe(78)
            expect(embeddedTemplate(skeleton)).toBe(undefined)
            // Undo brings the carried template back with the joints; a copy
            // of the skeleton (a saved board opened elsewhere) keeps it.
            host.editor!.undo()
            settle()
            expect(embeddedTemplate(skeleton)!.name).toBe("Test Body")
            const copy = magerie.mesh!.create()!
            magerie.mesh!.load(copy, magerie.mesh!.toBytes(skeleton)!)
            expect(embeddedTemplate(copy)!.joints.length).toBe(embeddedTemplate(skeleton)!.joints.length)
            magerie.mesh!.release(copy)
        } finally {
            file.done()
        }
    })
}, { platformGated: !MESH_VIEW })

describe("rig tools - clips across the conform", () => {
    afterEach(() => releaseAllMeshes())

    test("a clip on joints that map one to one moves the body the same after; a weighted joint with no heir that moves is kept, one at rest is not named", () => {
        const engine = magerie.mesh!
        const id = engine.create()!
        for (const op of bodyOps()) if (!engine.apply(id, op)) throw new Error(engine.lastError())
        const s = Math.sin(0.3), c = Math.cos(0.3)
        engine.apply(id, {
            op: "clip", name: "wave", fps: 30,
            rotations: {
                [`${P}Hips`]: [[0, 0, 0, 1], [0, s, 0, c]],
                [`${P}LeftArm`]: [[0, 0, 0, 1], [0, 0, s, c]],
                // Spine1 has no one-to-one heir in Mixamo's map; it carries
                // weight and turns, so it stays a joint of its own. Spine2's
                // track never leaves rest: nothing to name.
                [`${P}Spine1`]: [[0, 0, 0, 1], [s * 0.5, 0, 0, Math.sqrt(1 - s * s * 0.25)]],
                [`${P}Spine2`]: [[0, 0, 0, 1], [0, 0, 0, 1]],
            },
            translations: { [`${P}Hips`]: [[0, 0.95, 0], [0.1, 0.9, 0]] },
        })
        const before = engine.posed(id, "wave", 1 / 30)!.positions
        const result = conformToTemplate(id, listSkeletonMaps().find(m => m.id === "mixamo")!)
        if (!result.ok) throw new Error(result.error)
        expect(result.report.clips.carried).toBe(1)
        expect(result.report.clips.composedFrom).toEqual([])
        expect(result.report.kept.forMotion).toBe(1)
        console.log(`wave: ${conformSummary(result.report).join(" | ")}`)
        expect(result.report.clips.lost).toBe(0)
        expect(result.report.clips.drift.worst < CLIP_DRIFT).toBe(true)
        expect(result.report.dropped.clips).toBe(0)
        const after = engine.posed(id, "wave", 1 / 30)!.positions
        let worst = 0
        for (let i = 0; i < before.length; i++) worst = Math.max(worst, Math.abs(before[i] - after[i]))
        expect(worst < 1e-3).toBe(true)
    })
})
