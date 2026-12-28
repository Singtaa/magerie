// A rig made from nothing (bones and rigging for a robot arm or arm lamp):
// joints clicked in on a mesh of rigid submeshes, each submesh bound whole to
// one joint (bindParts, src/core/mesh/MeshBindParts.h), a joint moved alone as
// a pivot (Cmd-drag), reparented from the menu, and Mirror off for a skeleton
// with no sides. The op's guess first, on its own meshes; then the Skeleton
// editor, a desk lamp rigged by clicks as a person would.

import { describeIf, test, expect, afterEach, getRect, getText, elementExists, expectElement, auditLayout, click, pressKey, flushAll, mountTestHarness, doubleClick, primaryModifier, readRegion } from "./framework"
import React from "react"
import type { MeshOp, MeshOpOutcome } from "../src/magerie"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { meshForNode, releaseAllMeshes, skeletonForNode } from "../src/mesh"
import { MESH_VIEW, Host, host, state, view, settle, finishMotion, openMenu, pickRow, submenuRows, closeMenu, clickIn, dragIn } from "./mesh-editor-harness"

type V3 = [number, number, number]

/** Column-major: scale, then move. */
function scaleMove(s: V3, t: V3): number[] {
    return [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, t[0], t[1], t[2], 1]
}

function apply(id: string, op: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, op)
    if (!out) throw new Error(`${op.op}: ${magerie.mesh!.lastError()}`)
    return out
}

/** A box submesh beside what is there, a cube scaled and moved (a cube rests on y = 0, centred in x and z). */
function addBox(id: string, name: string, size: V3, at: V3): void {
    const made = apply(id, { op: "primitive", shape: "cube", add: true, settings: { size: 1 } }).made
    apply(id, { op: "transform", verts: made.verts, matrix: scaleMove(size, at), pivot: [0, 0, 0] })
    apply(id, { op: "part", part: "new", faces: made.faces, name })
}

/** A desk lamp in four submeshes: a disc, two arms standing on each other, a head. */
function buildLamp(id: string): void {
    apply(id, { op: "primitive", shape: "cylinder", settings: { radius: 0.15, height: 0.04, segments: 16 } })
    apply(id, { op: "parts", set: [{ part: 0, name: "Base" }] })
    addBox(id, "Lower Arm", [0.03, 0.4, 0.03], [0, 0.04, 0])
    addBox(id, "Upper Arm", [0.03, 0.35, 0.03], [0, 0.44, 0])
    addBox(id, "Head", [0.16, 0.1, 0.16], [0, 0.79, 0])
}

/** Its joints as a person places them: the base, a hinge low on the lower arm, the elbow, the head's hinge.
 *  The Shoulder sits 6 cm up the 3 cm arm: a click any lower can land on the disc on another pixel grid. */
const LAMP_JOINTS = [
    { name: "Base", at: [0, 0.02, 0] as V3 },
    { name: "Shoulder", parent: "Base", at: [0, 0.1, 0] as V3 },
    { name: "Elbow", parent: "Shoulder", at: [0, 0.44, 0] as V3 },
    { name: "Head Hinge", parent: "Elbow", at: [0, 0.79, 0] as V3 },
]

/** Each submesh's joints by name: "Base: Base" when every vertex rides that one joint alone. */
function partJoints(id: string): Record<string, string> {
    const info = magerie.mesh!.info(id)!
    const names = info.skeleton!.map(j => j.name)
    const partName = new Map((info.parts ?? []).map(p => [p.part, p.name]))
    const els = magerie.mesh!.elements(id)!
    const vertsOf = new Map<string, Set<number>>()
    for (const f of els.faces) {
        const name = partName.get(f.part ?? 0) ?? String(f.part)
        if (!vertsOf.has(name)) vertsOf.set(name, new Set())
        for (const v of f.verts) vertsOf.get(name)!.add(v)
    }
    const byId = new Map(els.verts.map(v => [v.id, v]))
    const out: Record<string, string> = {}
    for (const [name, verts] of vertsOf) {
        const kinds = new Set<string>()
        for (const v of verts) kinds.add((byId.get(v)!.weights ?? []).map(([j, w]) => w > 0.999 ? names[j] : `${names[j]} ${w.toFixed(2)}`).join(" + "))
        out[name] = [...kinds].join(" | ")
    }
    return out
}

function withMesh(body: (id: string) => void): void {
    const id = magerie.mesh!.create()!
    try {
        body(id)
    } finally {
        magerie.mesh!.release(id)
    }
}

describeIf(typeof magerie !== "undefined" && !!magerie.mesh, "bind submeshes (the op)", () => {
    test("a lamp's submeshes each follow the joint whose bone runs inside them; the head follows its hinge, past the last bone", () => {
        withMesh(id => {
            buildLamp(id)
            apply(id, { op: "skeleton", joints: LAMP_JOINTS })
            const out = apply(id, { op: "bindParts" })
            expect(out.bindParts!.parts.map(p => `${p.name}: ${p.joint}${p.guessed ? "" : " (named)"}`)).toEqual([
                "Base: Base", "Lower Arm: Shoulder", "Upper Arm: Elbow", "Head: Head Hinge",
            ])
            // Rigid: every vertex of a submesh on its one joint, weight 1.
            expect(partJoints(id)).toEqual({ "Base": "Base", "Lower Arm": "Shoulder", "Upper Arm": "Elbow", "Head": "Head Hinge" })
            expect(`${out.edit} ${out.label}`).toBe("true Bind 4 submeshes")
        })
    })

    test("smooth Bind blends across the lamp's parts, which is why it needs Bind Submeshes", () => {
        withMesh(id => {
            buildLamp(id)
            apply(id, { op: "skeleton", joints: LAMP_JOINTS })
            apply(id, { op: "bind" })
            const smooth = partJoints(id)
            expect(Object.values(smooth).some(kinds => kinds.includes(" + ") || kinds.includes("|"))).toBe(true)
        })
    })

    test("named submeshes go to the named joints, by name or id; the rest keep their weights; one undo step puts them back", () => {
        withMesh(id => {
            buildLamp(id)
            apply(id, { op: "skeleton", joints: LAMP_JOINTS })
            apply(id, { op: "bindParts" })
            const elbow = magerie.mesh!.info(id)!.skeleton!.find(j => j.name === "Elbow")!.id
            const out = apply(id, { op: "bindParts", parts: [{ part: 3, joint: elbow }, { part: 0, joint: "Shoulder" }] })
            expect(out.bindParts!.parts.map(p => `${p.name}: ${p.joint} ${p.guessed}`)).toEqual(["Head: Elbow false", "Base: Shoulder false"])
            expect(out.label).toBe("Bind 2 submeshes")
            expect(partJoints(id)).toEqual({ "Base": "Shoulder", "Lower Arm": "Shoulder", "Upper Arm": "Elbow", "Head": "Elbow" })
            magerie.mesh!.undo(id)
            expect(partJoints(id)).toEqual({ "Base": "Base", "Lower Arm": "Shoulder", "Upper Arm": "Elbow", "Head": "Head Hinge" })
            // One submesh: the label names it.
            expect(apply(id, { op: "bindParts", parts: [{ part: 2, joint: "Base" }] }).label).toBe("Bind Upper Arm to Base")
        })
    })

    test("a hidden submesh is left as it is, and naming one says to show it; no skeleton, no submesh or no joint say so", () => {
        withMesh(id => {
            buildLamp(id)
            expect(magerie.mesh!.apply(id, { op: "bindParts" })).toBe(null)
            expect(magerie.mesh!.lastError()).toBe("bindParts: the mesh has no skeleton; wire it into a Skeleton node's Mesh input first")
            apply(id, { op: "skeleton", joints: LAMP_JOINTS })
            apply(id, { op: "parts", set: [{ part: 3, visible: false }] })
            const out = apply(id, { op: "bindParts" })
            expect(out.bindParts!.parts.map(p => p.name)).toEqual(["Base", "Lower Arm", "Upper Arm"])
            // A mesh with no weights before: what no shown submesh took rides the root.
            expect(partJoints(id)["Head"]).toBe("Base")
            expect(magerie.mesh!.apply(id, { op: "bindParts", parts: [{ part: 3, joint: "Base" }] })).toBe(null)
            expect(magerie.mesh!.lastError()).toBe("bindParts: Head is hidden or locked; show and unlock it first")
            expect(magerie.mesh!.apply(id, { op: "bindParts", parts: [{ part: 9, joint: "Base" }] })).toBe(null)
            expect(magerie.mesh!.lastError()).toBe("bindParts: no faces in submesh 9")
            expect(magerie.mesh!.apply(id, { op: "bindParts", parts: [{ part: 1, joint: "Wrist" }] })).toBe(null)
            expect(magerie.mesh!.lastError()).toBe("bindParts: no joint \"Wrist\"")
        })
    })

    test("a robot arm: the turret turns with the turntable, each arm with its own joint, the gripper past the wrist", () => {
        withMesh(id => {
            apply(id, { op: "primitive", shape: "cylinder", settings: { radius: 0.2, height: 0.1, segments: 16 } })
            apply(id, { op: "parts", set: [{ part: 0, name: "Base" }] })
            addBox(id, "Turret", [0.16, 0.15, 0.16], [0, 0.1, 0])
            addBox(id, "Upper Arm", [0.08, 0.5, 0.08], [0, 0.25, 0])
            addBox(id, "Forearm", [0.5, 0.08, 0.08], [0.25, 0.71, 0])
            addBox(id, "Gripper", [0.1, 0.12, 0.12], [0.55, 0.69, 0])
            apply(id, {
                op: "skeleton", joints: [
                    { name: "Stand", at: [0, 0.02, 0] },
                    { name: "Turntable", parent: "Stand", at: [0, 0.1, 0] },
                    { name: "Shoulder", parent: "Turntable", at: [0, 0.2, 0] },
                    { name: "Elbow", parent: "Shoulder", at: [0, 0.75, 0] },
                    { name: "Wrist", parent: "Elbow", at: [0.5, 0.75, 0] },
                ],
            })
            const out = apply(id, { op: "bindParts" })
            expect(out.bindParts!.parts.map(p => `${p.name}: ${p.joint}`)).toEqual([
                "Base: Stand", "Turret: Turntable", "Upper Arm: Shoulder", "Forearm: Elbow", "Gripper: Wrist",
            ])
        })
    })

    test("a part no bone enters and no joint sits in stays still; joint null unbinds a named part; it stays still in a clip", () => {
        withMesh(id => {
            buildLamp(id)
            // A tile on the floor beside the lamp: no joint near it, so the bottom plate should not be bound.
            addBox(id, "Tile", [0.2, 0.01, 0.2], [0.6, 0, 0])
            apply(id, { op: "skeleton", joints: LAMP_JOINTS })
            const out = apply(id, { op: "bindParts" })
            expect(out.bindParts!.parts.map(p => `${p.name}: ${p.joint ?? "stays still"}`)).toEqual([
                "Base: Base", "Lower Arm: Shoulder", "Upper Arm: Elbow", "Head: Head Hinge", "Tile: stays still",
            ])
            expect(partJoints(id)).toEqual({ "Base": "Base", "Lower Arm": "Shoulder", "Upper Arm": "Elbow", "Head": "Head Hinge", "Tile": "" })
            // Named with joint null: that part stays still too, one undo step, the label says so.
            const steps = magerie.mesh!.info(id)!.contentRevision
            const off = apply(id, { op: "bindParts", parts: [{ part: 0, joint: null }] })
            expect(`${off.label} | ${off.bindParts!.parts.map(p => `${p.name}: ${p.joint} ${p.guessed}`).join()}`).toBe("Unbind Base | Base: null false")
            expect(magerie.mesh!.info(id)!.contentRevision).toBeGreaterThan(steps)
            expect(partJoints(id)["Base"]).toBe("")
            magerie.mesh!.undo(id)
            expect(partJoints(id)["Base"]).toBe("Base")
            magerie.mesh!.redo(id)
            // A quarter turn of the Base joint: the arms swing, the unbound Base and Tile stay where they are.
            const s = Math.SQRT1_2
            apply(id, { op: "clip", name: "tip", fps: 1, rotations: { Base: [[0, 0, 0, 1], [0, 0, s, s]] } })
            const els = magerie.mesh!.elements(id)!
            const info = magerie.mesh!.info(id)!
            const partOf = new Map<number, string>()
            const names = new Map((info.parts ?? []).map(p => [p.part, p.name]))
            for (const f of els.faces) for (const v of f.verts) partOf.set(v, names.get(f.part ?? 0)!)
            const posed = magerie.mesh!.posed(id, "tip", 1)!.positions
            const moved: Record<string, boolean> = {}
            els.verts.forEach((v, i) => {
                const d = Math.hypot(posed[i * 3] - v.co[0], posed[i * 3 + 1] - v.co[1], posed[i * 3 + 2] - v.co[2])
                const name = partOf.get(v.id)!
                moved[name] = (moved[name] ?? false) || d > 1e-4
            })
            expect(moved).toEqual({ "Base": false, "Lower Arm": true, "Upper Arm": true, "Head": true, "Tile": false })
        })
    })
})

const SKELETON = "s1"
const LAMP = "m1"

function mountLamp(): void {
    const nodes = [
        createGraphNode({ type: "skeleton", x: 80, y: 80, id: SKELETON, label: "Lamp Rig" }),
        createGraphNode({ type: "mesh", x: 420, y: 80, id: LAMP, label: "Desk Lamp" }),
    ]
    const connections = [{ id: "c1", fromNodeId: LAMP, fromPortId: `${LAMP}-out-mesh`, toNodeId: SKELETON, toPortId: `${SKELETON}-in-mesh-1` }]
    registerUiIcons()
    mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
    flushAll()
    buildLamp(meshForNode(LAMP)!)
}

function openRig(): void {
    doubleClick(`node-${SKELETON}`)
    settle()
    finishMotion()
}

function rigJoints() {
    return magerie.mesh!.info(skeletonForNode(SKELETON)!)!.skeleton ?? []
}

function rigJoint(name: string) {
    const j = rigJoints().find(x => x.name === name)
    if (!j) throw new Error(`no joint ${name} (${rigJoints().map(x => x.name).join(", ")})`)
    return j
}

/** A world point on screen, by the view's camera (MeshViewElement.paintCamera). */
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

/** Where a joint is drawn now. */
function jointOnScreen(name: string): { x: number; y: number } {
    const at = state().joints!.at[String(rigJoint(name).id)]
    if (!at) throw new Error(`${name} is off screen`)
    const r = getRect("mesh-editor-viewport")
    return { x: r.x + at.x, y: r.y + at.y }
}

function rename(name: string): void {
    const field = magerie.findElementByTestId("skeleton-editor-name") as unknown as { setText(t: string): void }
    field.setText(name)
    flushAll()
    magerie.setFocusByTestId("skeleton-editor-name")
    pressKey("Enter", "Enter", 0, { expectTaken: true })
    settle()
}

/** The lamp rigged by clicks: J, a click on each hinge from the base up (each the child of the last), named as it goes;
 *  then back to the viewport (the name field kept the keys), Escape out of the tool and Escape the selection. */
function clickLampJoints(): void {
    pressKey("j", "KeyJ", 0, { expectTaken: true })
    settle()
    for (const j of LAMP_JOINTS) {
        clickIn(screenAt(j.at))
        settle()
        rename(j.name)
    }
    magerie.setFocusByTestId("mesh-editor-viewport")
    pressKey("Escape", "Escape", 0, { expectTaken: true })
    settle()
    expect(state().joints!.tool).toBe("select")
    pressKey("Escape", "Escape", 0, { expectTaken: true })
    settle()
    expect(`${state().joints!.selected.length} ${host.left === null}`).toBe("0 true")
}

describeIf(MESH_VIEW, "a rig made from nothing (the Skeleton editor)", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("Mirror starts off on a skeleton with no sides: four clicks make four joints, a chain, each the child of the last", () => {
        mountLamp()
        openRig()
        expect(host.editor!.mirrorJoints).toBe(false)
        expect(state().joints!.selected).toEqual([])
        clickLampJoints()
        expect(rigJoints().map(j => `${j.name} < ${j.parent ?? "none"}`)).toEqual([
            "Base < none", "Shoulder < Base", "Elbow < Shoulder", "Head Hinge < Elbow",
        ])
        // Near the lamp's middle line at the height clicked: the middle of the body along the ray, so a
        // joint in the wide head sits a little off the line, toward the camera's side.
        for (const j of LAMP_JOINTS) {
            const at = rigJoint(j.name).at
            expect(`${j.name} ${Math.abs(at[0]) < 0.05 && Math.abs(at[2]) < 0.05 && Math.abs(at[1] - j.at[1]) < 0.03} ${at.map(n => n.toFixed(3)).join(",")}`).toBe(`${j.name} true ${at.map(n => n.toFixed(3)).join(",")}`)
        }
        expect(getText("skeleton-editor-count")).toBe("4 joints. Click one to select it, drag to move it, Cmd-drag to move it alone.".replace("Cmd", magerie.platform === "windows" ? "Ctrl" : "Cmd"))
        expectElement("skeleton-editor-count").toMeetWCAG("AA", "skeleton-editor-card")
        expectElement("skeleton-editor-card").toBeInsideOf("mesh-editor")
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Bind Submeshes: each lamp part follows its joint, the card says which; right-click a part with a joint selected binds it there", () => {
        mountLamp()
        openRig()
        clickLampJoints()
        const r = getRect("mesh-editor-viewport")
        const rows = openMenu({ x: r.x + 80, y: r.y + 160 })
        expect(rows.includes("Bind") && rows.includes("Bind Submeshes")).toBe(true)
        pickRow("Bind Submeshes")
        const lamp = meshForNode(LAMP)!
        expect(partJoints(lamp)).toEqual({ "Base": "Base", "Lower Arm": "Shoulder", "Upper Arm": "Elbow", "Head": "Head Hinge" })
        expectElement("mesh-editor-conform-report").toBeVisible()
        expect(getText("mesh-editor-conform-title")).toBe("Bound 4 submeshes")
        expect(getText("mesh-editor-conform-line-0")).toBe("Each follows one joint whole; Details names them.")
        expect(getText("mesh-editor-conform-line-1")).toBe("To change one, select a joint and right-click the submesh.")
        expectElement("mesh-editor-conform-line-1").toMeetWCAG("AA", "mesh-editor-conform-report")
        click("mesh-editor-conform-ok")
        settle()
        // The head to the elbow: select the Elbow, right-click the head.
        clickIn(jointOnScreen("Elbow"))
        settle()
        expect(state().joints!.selected).toEqual([rigJoint("Elbow").id])
        const steps = host.log!.getState().undoCount
        const head = screenAt([0.07, 0.86, 0])
        const over = openMenu(head)
        expect(over[0]).toBe("Bind Head to Elbow")
        pickRow("Bind Head to Elbow")
        expect(partJoints(lamp)["Head"]).toBe("Elbow")
        expect(partJoints(lamp)["Base"]).toBe("Base")
        expect(host.log!.getState().undoCount).toBe(steps + 1)
        // A part can stay still: right-click it, Unbind; the arms still follow their joints.
        const base = screenAt([0.11, 0.02, 0])
        expect(openMenu(base)).toContain("Unbind Base (stays still)")
        pickRow("Unbind Base (stays still)")
        expect(partJoints(lamp)["Base"]).toBe("")
        expect(partJoints(lamp)["Lower Arm"]).toBe("Shoulder")
        expect(host.log!.getState().undoCount).toBe(steps + 2)
        // Over empty board there is no part to bind or unbind.
        const empty = openMenu({ x: r.x + 80, y: r.y + 160 })
        expect(empty.some(row => row.startsWith("Unbind") || row.startsWith("Bind Head"))).toBe(false)
        expect(empty.includes("Bind Submeshes")).toBe(true)
        closeMenu()
    })

    test("Cmd-drag moves a joint alone, its children staying; a plain drag takes them along; one undo step each", () => {
        mountLamp()
        openRig()
        clickLampJoints()
        const elbow = rigJoint("Elbow").at, hinge = rigJoint("Head Hinge").at
        clickIn(jointOnScreen("Elbow"))
        settle()
        const steps = host.log!.getState().undoCount
        dragIn(jointOnScreen("Elbow"), 0, -30, 0, primaryModifier())
        settle()
        expect(host.log!.getState().undoCount > steps).toBe(true)
        expect(rigJoint("Elbow").at[1] > elbow[1] + 0.01).toBe(true)
        expect(rigJoint("Head Hinge").at).toEqual(hinge)
        const moved = rigJoint("Elbow").at
        dragIn(jointOnScreen("Elbow"), 0, 30)
        settle()
        const dy = rigJoint("Elbow").at[1] - moved[1]
        expect(dy < -0.01).toBe(true)
        expect(Math.abs(rigJoint("Head Hinge").at[1] - (hinge[1] + dy)) < 1e-4).toBe(true)
    })

    test("Parent To moves a joint under another, never under its own children; No Parent makes it a root", () => {
        mountLamp()
        openRig()
        clickLampJoints()
        clickIn(jointOnScreen("Head Hinge"))
        settle()
        const r = getRect("mesh-editor-viewport")
        openMenu({ x: r.x + 80, y: r.y + 160 })
        expect(submenuRows("Parent To")).toEqual(["No Parent", "Base", "Shoulder", "Elbow"])
        closeMenu()
        openMenu({ x: r.x + 80, y: r.y + 160 })
        pickRow("Parent To", "Shoulder")
        expect(rigJoint("Head Hinge").parent).toBe("Shoulder")
        // The Shoulder's own children are left out of its list.
        clickIn(jointOnScreen("Shoulder"))
        settle()
        openMenu({ x: r.x + 80, y: r.y + 160 })
        expect(submenuRows("Parent To")).toEqual(["No Parent", "Base"])
        closeMenu()
        openMenu({ x: r.x + 80, y: r.y + 160 })
        pickRow("Parent To", "No Parent")
        expect(rigJoint("Shoulder").parent).toBe(null)
    })

    test("UV seams (each submesh unwrapped alone) draw red in the Mesh editor, not on the Skeleton editor's glass", () => {
        mountLamp()
        const lamp = meshForNode(LAMP)!
        apply(lamp, { op: "seam", mark: magerie.mesh!.elements(lamp)!.edges.map(e => e.id) })
        /** Strongly red pixels over the arms and head, away from the grid's red X axis on the ground. */
        const redOverLamp = (): number => {
            settle()
            magerie.forceRender()
            const corners: V3[] = []
            for (const x of [-0.1, 0.1]) for (const y of [0.3, 0.9]) for (const z of [-0.1, 0.1]) corners.push([x, y, z])
            const pts = corners.map(screenAt)
            const x0 = Math.floor(Math.min(...pts.map(p => p.x))), y0 = Math.floor(Math.min(...pts.map(p => p.y)))
            const area = { x: x0, y: y0, width: Math.ceil(Math.max(...pts.map(p => p.x))) - x0, height: Math.ceil(Math.max(...pts.map(p => p.y))) - y0 }
            const px = readRegion(area)
            let red = 0
            for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
                const c = px.at(x, y)
                if (c.r > 150 && c.r > 2 * c.g && c.r > 2 * c.b) red++
            }
            return red
        }
        // Liveness: the read sees the seams where they belong, in the Mesh editor.
        doubleClick(`node-${LAMP}`)
        settle()
        finishMotion()
        expect(redOverLamp() > 20).toBe(true)
        click("mesh-editor-done")
        finishMotion()
        expect(elementExists("mesh-editor")).toBe(false)
        openRig()
        expect(redOverLamp()).toBe(0)
    })

    test("Animate on a rig with no IK leaves arms and legs out of its hint", () => {
        mountLamp()
        openRig()
        clickLampJoints()
        const r = getRect("mesh-editor-viewport")
        openMenu({ x: r.x + 80, y: r.y + 160 })
        pickRow("Bind Submeshes")
        click("mesh-editor-conform-ok")
        settle()
        click("skeleton-editor-view-animate")
        settle()
        finishMotion()
        expect(getText("skeleton-editor-count")).toBe("Animate: click a control or the body to pick it. E rotates, W moves, Shift+R resets.")
    })
})
