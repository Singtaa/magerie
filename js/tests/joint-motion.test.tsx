// How a custom joint may turn (a desk lamp's arm bends one way within its
// range and a robot arm's joints turn on their own axes): a hinge about one
// axis of the joint's frame or a ball, each within min and max degrees (the
// jointMotion op, MeshRig.h JointMotion). Posing holds a joint in it (the
// pose op, the kept pose, a keyed clip), the IK solver too, and the file
// keeps it. The op first, on a lamp's skeleton and the humanoid; then the
// Skeleton editor's joint card.

import React from "react"
import { describeIf, test, expect, afterEach, mountTestHarness, flushAll, getRect, getText, elementExists, expectElement, auditLayout, click, pressKey, primaryModifier, doubleClick, clearInput, type, pointerSequence, moveTo, readRegion } from "./framework"
import type { MeshOp, MeshOpOutcome } from "../src/magerie"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { listSkeletonTemplates, meshForNode, noteMeshChanged, releaseAllMeshes, skeletonForNode } from "../src/mesh"
import { MESH_VIEW, Host, host, state, settle, finishMotion, pickRow, clickIn, findHandle } from "./mesh-editor-harness"

type P = [number, number, number]
type Q = [number, number, number, number]

const LAMP: Array<{ name: string; parent?: string; at: P }> = [
    { name: "Base", at: [0, 0.02, 0] },
    { name: "Shoulder", parent: "Base", at: [0, 0.1, 0] },
    { name: "Elbow", parent: "Shoulder", at: [0, 0.44, 0] },
    { name: "Head Hinge", parent: "Elbow", at: [0, 0.79, 0] },
]

const DEG = Math.PI / 180
const about = (axis: P, degrees: number): Q => {
    const s = Math.sin(degrees * DEG / 2)
    return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(degrees * DEG / 2)]
}
const X: P = [1, 0, 0]
const Z: P = [0, 0, 1]
const mul = (a: Q, b: Q): Q => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
]
/** A turn as "about x 120.0" when it is about one axis, else its four numbers. */
function said(q: Q | undefined): string {
    if (!q) return "rest"
    const s = q[3] < 0 ? -1 : 1
    const v = [q[0] * s, q[1] * s, q[2] * s]
    const k = v.findIndex(c => Math.abs(c) > 1e-5)
    if (k < 0) return "rest"
    if (v.some((c, i) => i !== k && Math.abs(c) > 1e-5)) return q.map(c => c.toFixed(4)).join(" ")
    return `about ${"xyz"[k]} ${(2 * Math.atan2(v[k], q[3] * s) / DEG).toFixed(1)}`
}

const made: string[] = []
function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}
function op(id: string, o: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, o)
    if (!out) throw new Error(`${o.op}: ${magerie.mesh!.lastError()}`)
    return out
}
function lamp(): string {
    const id = engine()
    op(id, { op: "skeleton", joints: LAMP })
    return id
}
const jointId = (id: string, name: string) => magerie.mesh!.info(id)!.skeleton!.find(j => j.name === name)!.id
const motion = (id: string, name: string) => magerie.mesh!.info(id)!.skeleton!.find(j => j.name === name)!.motion ?? null
/** The kept pose's turn of a joint, said. */
const kept = (id: string, name: string) => said(magerie.mesh!.info(id)!.pose?.find(p => p.name === name)?.turn as Q | undefined)
function cleanup(): void {
    for (const id of made.splice(0)) magerie.mesh!.release(id)
}

describeIf(typeof magerie !== "undefined" && !!magerie.mesh, "joint motion (the op)", () => {
    afterEach(cleanup)

    test("a hinge is set on a joint by id: info says it, one undo step, the label names the joint", () => {
        const id = lamp()
        const elbow = jointId(id, "Elbow")
        const out = op(id, { op: "jointMotion", joint: elbow, motion: "hinge", axis: "x", min: -10, max: 120 })
        expect(`${out.edit} ${out.label}`).toBe("true Hinge Elbow")
        expect(motion(id, "Elbow")).toEqual({ kind: "hinge", axis: "x", min: -10, max: 120 })
        expect(motion(id, "Shoulder")).toBe(null)
        // A ball within its channels; then free again, info saying nothing.
        op(id, { op: "jointMotion", joint: elbow, motion: "ball", min: [-30, -5, -45], max: [30, 5, 45] })
        expect(motion(id, "Elbow")).toEqual({ kind: "ball", min: [-30, -5, -45], max: [30, 5, 45] })
        op(id, { op: "jointMotion", joint: elbow, motion: "ball" })
        expect(motion(id, "Elbow")).toBe(null)
        magerie.mesh!.undo(id)
        magerie.mesh!.undo(id)
        expect(motion(id, "Elbow")).toEqual({ kind: "hinge", axis: "x", min: -10, max: 120 })
        magerie.mesh!.undo(id)
        expect(motion(id, "Elbow")).toBe(null)
    })

    test("a motion past its range, a bad axis, no such joint or no change say so", () => {
        const id = lamp()
        const elbow = jointId(id, "Elbow")
        const fails = (o: MeshOp) => {
            expect(magerie.mesh!.apply(id, o)).toBe(null)
            return magerie.mesh!.lastError()
        }
        expect(fails({ op: "jointMotion", joint: elbow, motion: "hinge", min: 40, max: 10 })).toBe("jointMotion: min is past max")
        expect(fails({ op: "jointMotion", joint: elbow, motion: "hinge", min: -200 })).toBe("jointMotion: a hinge's min and max are degrees from -180 to 180")
        expect(fails({ op: "jointMotion", joint: elbow, motion: "hinge", axis: "w" as "x" })).toBe("jointMotion: axis is \"x\", \"y\" or \"z\"")
        expect(fails({ op: "jointMotion", joint: 99, motion: "hinge" })).toBe("jointMotion: joint is the id of a joint of this skeleton")
        expect(fails({ op: "jointMotion", joint: elbow, motion: "ball" })).toBe("jointMotion: Elbow moves so already")
    })

    test("posing a hinged joint keeps its turn about the axis alone, within its range", () => {
        const id = lamp()
        op(id, { op: "jointMotion", joint: jointId(id, "Elbow"), motion: "hinge", axis: "x", min: -10, max: 120 })
        // Past the range: held at its end.
        op(id, { op: "pose", set: [{ joint: "Elbow", turn: about(X, 150) }] })
        expect(kept(id, "Elbow")).toBe("about x 120.0")
        op(id, { op: "pose", set: [{ joint: "Elbow", turn: about(X, -40) }] })
        expect(kept(id, "Elbow")).toBe("about x -10.0")
        // Off the axis: the swing goes, the turn about x stays.
        op(id, { op: "pose", set: [{ joint: "Elbow", turn: mul(about(X, 60), about(Z, 25)) }] })
        expect(kept(id, "Elbow")).toBe("about x 60.0")
        // A joint with no motion turns freely.
        op(id, { op: "pose", set: [{ joint: "Shoulder", turn: mul(about(X, 60), about(Z, 25)) }] })
        expect(kept(id, "Shoulder")).not.toBe("about x 60.0")
        expect(kept(id, "Shoulder")).not.toBe("rest")
    })

    test("a ball holds each channel within its range", () => {
        const id = lamp()
        op(id, { op: "jointMotion", joint: jointId(id, "Head Hinge"), motion: "ball", min: [-20, -90, -5], max: [20, 90, 5] })
        op(id, { op: "pose", set: [{ joint: "Head Hinge", turn: about(X, 50) }] })
        expect(kept(id, "Head Hinge")).toBe("about x 20.0")
        op(id, { op: "pose", set: [{ joint: "Head Hinge", turn: about(Z, -30) }] })
        expect(kept(id, "Head Hinge")).toBe("about z -5.0")
    })

    test("a limit set after a pose holds the pose, in the same undo step", () => {
        const id = lamp()
        op(id, { op: "pose", set: [{ joint: "Elbow", turn: about(X, 150) }] })
        op(id, { op: "jointMotion", joint: jointId(id, "Elbow"), motion: "hinge", axis: "x", min: 0, max: 90 })
        expect(kept(id, "Elbow")).toBe("about x 90.0")
        magerie.mesh!.undo(id)
        expect(kept(id, "Elbow")).toBe("about x 150.0")
    })

    test("a keyed clip keyed before the limit plays within it", () => {
        const id = lamp()
        op(id, { op: "newClip", name: "Nod", frames: 31 })
        op(id, { op: "key", clip: "Nod", at: 30, set: [{ joint: "Elbow", turn: about(X, 150) }] })
        const head = LAMP.findIndex(j => j.name === "Head Hinge")
        const headAt = (frame: number): P => {
            const w = magerie.mesh!.keyedPose(id, "Nod", frame)!
            return [w[head * 16 + 12], w[head * 16 + 13], w[head * 16 + 14]]
        }
        // The upper arm 0.35 long about the elbow at y 0.44: 150 degrees puts the head below it.
        expect(headAt(30)[1]).toBeLessThan(0.44)
        op(id, { op: "jointMotion", joint: jointId(id, "Elbow"), motion: "hinge", axis: "x", min: 0, max: 90 })
        const held = headAt(30)
        expect(held[1]).toBeCloseTo(0.44, 3)
        expect(Math.abs(held[2])).toBeCloseTo(0.35, 3)
    })

    test("the file keeps a joint's motion; a skeleton with none saves as before", () => {
        const id = lamp()
        const before = magerie.mesh!.toBytes(id)!
        op(id, { op: "jointMotion", joint: jointId(id, "Elbow"), motion: "hinge", axis: "z", min: -45, max: 30 })
        op(id, { op: "jointMotion", joint: jointId(id, "Head Hinge"), motion: "ball", min: [-20, -90, -5], max: [20, 90, 5] })
        const copy = engine()
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(motion(copy, "Elbow")).toEqual({ kind: "hinge", axis: "z", min: -45, max: 30 })
        expect(motion(copy, "Head Hinge")).toEqual({ kind: "ball", min: [-20, -90, -5], max: [20, 90, 5] })
        expect(motion(copy, "Shoulder")).toBe(null)
        // Freed again: the bytes are the ones before.
        op(id, { op: "jointMotion", joint: jointId(id, "Elbow"), motion: "ball" })
        op(id, { op: "jointMotion", joint: jointId(id, "Head Hinge"), motion: "ball" })
        const after = magerie.mesh!.toBytes(id)!
        expect(after.byteLength).toBe(before.byteLength)
        expect(new Uint8Array(after).every((b, i) => b === new Uint8Array(before)[i])).toBe(true)
    })

    test("IK holds a limb's joints in their motion: a forearm held straight leaves the hand short of its target", () => {
        const t = listSkeletonTemplates().find(x => x.id === "humanoid")!
        const id = engine()
        op(id, { op: "skeletonTemplate", joints: t.joints, height: 1.7, orient: t.orient, rotateOrder: t.rotateOrder, controls: t.controls })
        const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name)
        const place = (name: string): P => {
            const w = magerie.mesh!.keptPose(id)!
            const j = names.indexOf(name) * 16
            return [w[j + 12], w[j + 13], w[j + 14]]
        }
        const bend = (): number => {
            const [a, b, c] = ["arm.L", "forearm.L", "hand.L"].map(place)
            const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]]
            const dot = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / Math.hypot(...u) / Math.hypot(...v)
            return Math.acos(Math.min(1, dot)) / DEG
        }
        op(id, { op: "pose", ikfk: { control: "hand.L.ik", to: "ik" } })
        const straight = bend()
        // The hand pulled in toward the shoulder: free, the elbow bends.
        op(id, { op: "pose", set: [{ control: "hand.L.ik", move: [-0.15, 0.1, 0.1] }] })
        expect(bend()).toBeGreaterThan(straight + 20)
        // The forearm held to its rest turn: the arm stays as straight as at rest.
        op(id, { op: "jointMotion", joint: jointId(id, "forearm.L"), motion: "ball", min: [0, 0, 0], max: [0, 0, 0] })
        expect(Math.abs(bend() - straight)).toBeLessThan(0.5)
    })
})

const SKELETON = "s1"
const BODY = "m1"
const EDITOR = "property-number-edit"

/** A Skeleton node with the lamp's joints, a tall box wearing it, the editor open on it. */
function openLampRig(): void {
    const nodes = [
        createGraphNode({ type: "skeleton", x: 80, y: 80, id: SKELETON, label: "Lamp Rig" }),
        createGraphNode({ type: "mesh", x: 420, y: 80, id: BODY, label: "Desk Lamp" }),
    ]
    const connections = [{ id: "c1", fromNodeId: BODY, fromPortId: `${BODY}-out-mesh`, toNodeId: SKELETON, toPortId: `${SKELETON}-in-mesh-1` }]
    registerUiIcons()
    mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
    flushAll()
    const body = meshForNode(BODY)!
    const made = op(body, { op: "primitive", shape: "cube", settings: { size: 1 } }).made
    op(body, { op: "transform", verts: made.verts, matrix: [0.06, 0, 0, 0, 0, 0.85, 0, 0, 0, 0, 0.06, 0, 0, 0, 0, 1], pivot: [0, 0, 0] })
    op(skeletonForNode(SKELETON)!, { op: "skeleton", joints: LAMP })
    noteMeshChanged(SKELETON)
    doubleClick(`node-${SKELETON}`)
    settle()
    finishMotion()
}

const rigId = () => skeletonForNode(SKELETON)!

function jointOnScreen(name: string): { x: number; y: number } {
    const at = state().joints!.at[String(jointId(rigId(), name))]
    if (!at) throw new Error(`${name} is off screen`)
    const r = getRect("mesh-editor-viewport")
    return { x: r.x + at.x, y: r.y + at.y }
}

/** A joint picked in Animate: a click on its control. */
function pickControl(name: string): void {
    const shown = state().joints!.controls ?? []
    const c = shown.find(x => x.name === name)
    if (!c) throw new Error(`no control ${name} shown (${shown.map(x => x.name).join(", ")})`)
    const r = getRect("mesh-editor-viewport")
    clickIn({ x: r.x + c.x, y: r.y + c.y })
    settle()
}

/** Types degrees into a range field (a click opens it for typing). */
function typeDegrees(field: string, value: string): void {
    click(field)
    clearInput(EDITOR)
    type(EDITOR, value)
    pressKey("Enter", "Enter")
    settle()
}

/** Every Rotate handle the pointer finds on circles about the pivot, 30 to 150 px out. */
function rotateHandles(): string[] {
    const pivot = state().pivot
    if (!pivot) throw new Error("no pivot")
    const r = getRect("mesh-editor-viewport")
    const found = new Set<string>()
    for (let radius = 30; radius <= 150; radius += 6) {
        for (let a = 0; a < 360; a += 6) {
            moveTo(r.x + pivot.x + radius * Math.cos(a * DEG), r.y + pivot.y + radius * Math.sin(a * DEG))
            found.add(state().handle)
        }
    }
    found.delete("none")
    return [...found].sort()
}

describeIf(MESH_VIEW, "joint motion (the Skeleton editor)", () => {
    afterEach(() => {
        mountTestHarness(null)
        host.left = null
        releaseAllMeshes()
    })

    test("the joint card sets a hinge (starting at a real stop, 0 to 90), its axis and its range on the selected joint, one undo step each", () => {
        openLampRig()
        clickIn(jointOnScreen("Elbow"))
        settle()
        expect(state().joints!.selected).toEqual([jointId(rigId(), "Elbow")])
        expect(getText("skeleton-editor-motion-kind-value-text")).toBe("Ball")
        click("skeleton-editor-motion-kind-value")
        settle()
        pickRow("Hinge")
        // A stop at once: a hinge free all the way round looks like no hinge.
        expect(motion(rigId(), "Elbow")).toEqual({ kind: "hinge", axis: "x", min: 0, max: 90 })
        expect(`${getText("skeleton-editor-motion-range-min-text")} ${getText("skeleton-editor-motion-range-max-text")}`).toBe("0° 90°")
        expect(getText("skeleton-editor-motion-axis-value-text")).toBe("X")
        click("skeleton-editor-motion-axis-value")
        settle()
        pickRow("Z")
        expect(motion(rigId(), "Elbow")).toEqual({ kind: "hinge", axis: "z", min: 0, max: 90 })
        typeDegrees("skeleton-editor-motion-range-max", "120")
        typeDegrees("skeleton-editor-motion-range-min", "-10")
        expect(motion(rigId(), "Elbow")).toEqual({ kind: "hinge", axis: "z", min: -10, max: 120 })
        expect(`${getText("skeleton-editor-motion-range-min-text")} ${getText("skeleton-editor-motion-range-max-text")}`).toBe("-10° 120°")
        // The card shows it, inside the card, readable.
        for (const id of ["skeleton-editor-motion-kind-value", "skeleton-editor-motion-axis-value", "skeleton-editor-motion-range-min", "skeleton-editor-motion-range-max"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("skeleton-editor-card")
        }
        expectElement("skeleton-editor-motion-range-max-text").toMeetWCAG("AA", "skeleton-editor-card")
        expectElement("skeleton-editor-motion-kind-label").toMeetWCAG("AA", "skeleton-editor-card")
        expect(auditLayout("skeleton-editor-card").filter(i => i.severity === "error")).toHaveLength(0)
        // Undo takes the last step alone.
        magerie.setFocusByTestId("mesh-editor-viewport")
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(motion(rigId(), "Elbow")).toEqual({ kind: "hinge", axis: "z", min: 0, max: 120 })
        // Back to Ball: the rows are the three axes' ranges.
        click("skeleton-editor-motion-kind-value")
        settle()
        pickRow("Ball")
        expect(motion(rigId(), "Elbow")).toBe(null)
        expect(elementExists("skeleton-editor-motion-x-min")).toBe(true)
        typeDegrees("skeleton-editor-motion-y-max", "30")
        expect(motion(rigId(), "Elbow")).toEqual({ kind: "ball", min: [-180, -180, -180], max: [180, 30, 180] })
    })

    test("a selected hinge draws its axis and range in the axis's ring colour, in Build and in Animate; a ball joint draws none", () => {
        openLampRig()
        op(rigId(), { op: "jointMotion", joint: jointId(rigId(), "Elbow"), motion: "hinge", axis: "z", min: 0, max: 90 })
        noteMeshChanged(SKELETON)
        settle()
        /** Gizmo-blue pixels (the Z ring's) within 120 points of the Elbow. */
        const blueNearElbow = (): number => {
            settle()
            const at = jointOnScreen("Elbow")
            const r = getRect("mesh-editor-viewport")
            const x0 = Math.max(r.x, Math.floor(at.x - 120)), y0 = Math.max(r.y, Math.floor(at.y - 120))
            const px = readRegion({ x: x0, y: y0, width: Math.min(240, r.x + r.width - x0), height: Math.min(240, r.y + r.height - y0) })
            let blue = 0
            for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
                const c = px.at(x, y)
                if (c.b > 200 && c.b > 2 * c.r && c.b > 1.5 * c.g) blue++
            }
            return blue
        }
        // Build: the Shoulder (a ball) first, the liveness of the read; then the hinged Elbow.
        clickIn(jointOnScreen("Shoulder"))
        settle()
        expect(state().joints!.selected).toEqual([jointId(rigId(), "Shoulder")])
        const none = blueNearElbow()
        clickIn(jointOnScreen("Elbow"))
        settle()
        expect(state().joints!.selected).toEqual([jointId(rigId(), "Elbow")])
        const build = blueNearElbow()
        expect(`${none} ${build > none + 40}`).toBe(`${none} true`)
        // Animate: the same guide on the picked control.
        pressKey("Tab", "Tab", 0, { expectTaken: true })
        settle()
        expect(state().joints!.view).toBe("animate")
        pickControl("Shoulder")
        const posedNone = blueNearElbow()
        pickControl("Elbow")
        expect(state().joints!.selected).toEqual([jointId(rigId(), "Elbow")])
        expect(`${posedNone} ${blueNearElbow() > posedNone + 40}`).toBe(`${posedNone} true`)
    })

    test("Animate: a hinged joint's Rotate gizmo is its axis's ring alone; a drag past its range stops at the end", () => {
        openLampRig()
        op(rigId(), { op: "jointMotion", joint: jointId(rigId(), "Elbow"), motion: "hinge", axis: "x", min: -10, max: 120 })
        noteMeshChanged(SKELETON)
        settle()
        pressKey("Tab", "Tab", 0, { expectTaken: true })
        settle()
        expect(state().joints!.view).toBe("animate")
        // A free joint first: every ring and the view ring.
        pickControl("Shoulder")
        pressKey("e", "KeyE", 0, { expectTaken: true })
        settle()
        expect(rotateHandles()).toEqual(["view", "x", "y", "z"])
        pickControl("Elbow")
        expect(state().joints!.selected).toEqual([jointId(rigId(), "Elbow")])
        expect(rotateHandles()).toEqual(["x"])
        // Round the ring the long way: the pose stops at an end of the range.
        const at = findHandle("x", 110)
        const pivot = state().pivot!
        const r = getRect("mesh-editor-viewport")
        const cx = r.x + pivot.x, cy = r.y + pivot.y
        const start = Math.atan2(at.y - cy, at.x - cx)
        const events: Parameters<typeof pointerSequence>[0] = [{ type: "down", x: at.x, y: at.y, button: 0, buttons: 1 }]
        for (let i = 1; i <= 24; i++) {
            const a = start + i * 7 * DEG
            events.push({ type: "move", x: cx + 110 * Math.cos(a), y: cy + 110 * Math.sin(a), button: 0, buttons: 1 })
        }
        const end = start + 168 * DEG
        events.push({ type: "up", x: cx + 110 * Math.cos(end), y: cy + 110 * Math.sin(end), button: 0, buttons: 0 })
        pointerSequence(events)
        settle()
        expect(["about x 120.0", "about x -10.0"]).toContain(kept(rigId(), "Elbow"))
    })
})
