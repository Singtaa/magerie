// The weight brush's rule and op (docs/design/3d-weight-brush.md sections 2
// and 3): one joint's share of a vertex set, the others scaled to fill the
// rest, the parent taking it when there is no other; one undo step; hidden
// and locked submeshes refused.

import React from "react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, pointerSequence, advanceFrames, flushAll, getRect, click, getText, elementExists, expectElement, auditLayout, pixelAt, pressKey, primaryModifier } from "./framework"
import { View } from "../src/components"
import type { MeshViewAction, MeshViewElement, MeshWeightBrush } from "../src/magerie"
import { MESH_VIEW, host, mountBoard, openEditor, settle, state, clickIn, dragIn, pickMode } from "./mesh-editor-harness"
import { releaseAllMeshes } from "../src/mesh"

const made: string[] = []

/** A unit cube with a three-joint chain: root, upper (child of root), lower
 *  (child of upper); every vertex on root. */
function rigged(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
    magerie.mesh!.apply(id, { op: "skeleton", joints: [
        { name: "root", at: [0, 0, 0] },
        { name: "upper", parent: "root", at: [0, 0.5, 0] },
        { name: "lower", parent: "upper", at: [0, 1, 0] },
    ] })
    const verts = magerie.mesh!.elements(id)!.verts.map(v => v.id)
    magerie.mesh!.apply(id, { op: "weights", verts, weights: [["root", 1]] })
    return id
}

/** A vertex's weights by joint name, rounded: "root 0.4, upper 0.6". */
function weightsOf(id: string, vert: number): string {
    const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name)
    const v = magerie.mesh!.elements(id)!.verts.find(x => x.id === vert)!
    return (v.weights ?? []).filter(([, w]) => w > 0).map(([j, w]) => `${names[j]} ${Math.round(w * 100) / 100}`).sort().join(", ")
}

function run(id: string, op: Parameters<NonNullable<typeof magerie.mesh>["apply"]>[1]): string {
    const out = magerie.mesh!.apply(id, op)
    return out ? out.label : `error: ${magerie.mesh!.lastError()}`
}

describe("paintWeights: one joint's share of a vertex", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a share set takes from the others in proportion, one undo step named for the joint", () => {
        const id = rigged()
        const [a, b] = magerie.mesh!.elements(id)!.verts.map(v => v.id)
        expect(run(id, { op: "paintWeights", joint: "upper", verts: [a], values: 0.6 })).toBe("Paint weights: upper, 1 vertex")
        expect(weightsOf(id, a)).toBe("root 0.4, upper 0.6")
        expect(weightsOf(id, b)).toBe("root 1")
        // A second joint in: upper and root give way in proportion.
        expect(run(id, { op: "paintWeights", joint: "lower", verts: [a], values: 0.5 })).toBe("Paint weights: lower, 1 vertex")
        expect(weightsOf(id, a)).toBe("lower 0.5, root 0.2, upper 0.3")
        expect(magerie.mesh!.history(id)!.undoLabel).toBe("Paint weights: lower, 1 vertex")
        magerie.mesh!.undo(id)
        expect(weightsOf(id, a)).toBe("root 0.4, upper 0.6")
    })

    test("a joint by id, values one each; down to 0 the joint leaves the vertex", () => {
        const id = rigged()
        const [a, b] = magerie.mesh!.elements(id)!.verts.map(v => v.id)
        const upper = magerie.mesh!.info(id)!.skeleton!.find(j => j.name === "upper")!.id
        expect(run(id, { op: "paintWeights", joint: upper, verts: [a, b], values: [1, 0.25] })).toBe("Paint weights: upper, 2 vertices")
        expect(weightsOf(id, a)).toBe("upper 1")
        expect(weightsOf(id, b)).toBe("root 0.75, upper 0.25")
        run(id, { op: "paintWeights", joint: "upper", verts: [b], values: 0 })
        expect(weightsOf(id, b)).toBe("root 1")
    })

    test("a vertex on the joint alone: what it gives up goes to the joint's parent", () => {
        const id = rigged()
        const [a] = magerie.mesh!.elements(id)!.verts.map(v => v.id)
        run(id, { op: "paintWeights", joint: "lower", verts: [a], values: 1 })
        expect(weightsOf(id, a)).toBe("lower 1")
        run(id, { op: "paintWeights", joint: "lower", verts: [a], values: 0.25 })
        expect(weightsOf(id, a)).toBe("lower 0.25, upper 0.75")
    })

    test("a stroke's record: each vertex's weights whole, named for the joint and its twin", () => {
        const id = rigged()
        const [a, b] = magerie.mesh!.elements(id)!.verts.map(v => v.id)
        const sk = magerie.mesh!.info(id)!.skeleton!
        const upper = sk.findIndex(j => j.name === "upper"), lower = sk.findIndex(j => j.name === "lower")
        const hash = magerie.mesh!.info(id)!.hash
        expect(run(id, { op: "paintWeights", joint: sk[upper].id, twin: sk[lower].id, verts: [a, b], values: 1, weights: [[[upper, 1]], [[lower, 1]]] })).toBe("error: paintWeights: values or weights, not both")
        expect(run(id, { op: "paintWeights", joint: sk[upper].id, verts: [a], weights: [[[9, 1]]] })).toBe("error: paintWeights: weights[0] is [[joint index, weight], ..] with a weight above 0")
        expect(run(id, { op: "paintWeights", joint: sk[upper].id, twin: 999, verts: [a], weights: [[[upper, 1]]] })).toBe("error: paintWeights: twin is one of the skeleton's joints, by id")
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
        expect(run(id, { op: "paintWeights", joint: sk[upper].id, twin: sk[lower].id, verts: [a, b], weights: [[[upper, 3], [0, 1]], [[lower, 1]]] })).toBe("Paint weights: upper and lower, 2 vertices")
        expect(weightsOf(id, a)).toBe("root 0.25, upper 0.75")
        expect(weightsOf(id, b)).toBe("lower 1")
    })

    test("refused, the mesh unchanged: no skeleton, an unknown joint or vertex, a share past 1, a hidden submesh's vertex", () => {
        const plain = magerie.mesh!.create()!
        made.push(plain)
        magerie.mesh!.apply(plain, { op: "primitive", shape: "cube" })
        const p0 = magerie.mesh!.elements(plain)!.verts[0].id
        expect(run(plain, { op: "paintWeights", joint: 0, verts: [p0], values: 1 })).toBe("error: paintWeights: the mesh has no skeleton to paint")
        const id = rigged()
        const els = magerie.mesh!.elements(id)!
        const a = els.verts[0].id
        const hash = magerie.mesh!.info(id)!.hash
        expect(run(id, { op: "paintWeights", joint: "elbow", verts: [a], values: 1 })).toBe("error: paintWeights: joint is one of the skeleton's joints, by id or name")
        expect(run(id, { op: "paintWeights", joint: "upper", verts: [99999], values: 1 })).toBe("error: paintWeights: verts[0] is not a vertex of the mesh")
        expect(run(id, { op: "paintWeights", joint: "upper", verts: [a], values: 1.5 })).toBe("error: paintWeights: values[0] is not a share from 0 to 1")
        expect(run(id, { op: "paintWeights", joint: "upper", verts: [a, a], values: [1] })).toBe("error: paintWeights: values is one share (0 to 1) for all, or one for each of the 2 vertices")
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
        // Every face in a hidden submesh: its vertices are not the brush's.
        run(id, { op: "part", part: 1, faces: els.faces.map(f => f.id) })
        run(id, { op: "parts", set: [{ part: 1, visible: false }] })
        const hidden = magerie.mesh!.info(id)!.hash
        expect(run(id, { op: "paintWeights", joint: "upper", verts: [a], values: 1 })).toBe(`error: paintWeights: vertex ${a} is in a hidden or locked submesh`)
        expect(magerie.mesh!.info(id)!.hash).toBe(hidden)
    })
})

// The view's stroke (section 3): a tube up y, a front camera, the brush on.
type P = [number, number, number]
const ring = (y: number): P[] => [[0.12, y, 0.12], [0.12, y, -0.12], [-0.12, y, -0.12], [-0.12, y, 0.12]]
// Square, so the stroke meets it off the middle whichever way the camera faces.
const wide = (y: number): P[] => [[0.5, y, 0.5], [0.5, y, -0.5], [-0.5, y, -0.5], [-0.5, y, 0.5]]
const BRUSH: MeshWeightBrush = { on: true, mode: "add", radius: 30, strength: 1, value: 1 }

function tube(joints: Array<{ name: string; parent?: string; at: P }>, rings: (y: number) => P[]): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    const ys = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]
    for (const op of [
        { op: "skeleton", joints },
        { op: "loft", rings: ys.map(rings), caps: "both", weights: ys.map(() => [["root", 1]]) },
    ] as const) if (!magerie.mesh!.apply(id, op as Parameters<NonNullable<typeof magerie.mesh>["apply"]>[1])) throw new Error(magerie.mesh!.lastError())
    return id
}

const actions: MeshViewAction[] = []
function mountView(meshId: string, brush: MeshWeightBrush, symmetry: "none" | "x" = "none"): MeshViewElement {
    actions.length = 0
    mountTestHarness(
        <View style={{ width: 460, height: 460 }}>
            <magerie-mesh-view testID="vp" meshId={meshId} showJoints weightBrush={brush} symmetry={symmetry}
                               camera={{ yaw: 0, pitch: 0, distance: 3, target: [0, 0.5, 0], fovY: 40 }}
                               onAction={a => { actions.push(a) }}
                               style={{ position: "absolute", left: 20, top: 20, width: 400, height: 400 }} />
        </View>,
    )
    advanceFrames(2)
    flushAll()
    return magerie.findElementByTestId("vp") as unknown as MeshViewElement
}

/** A press at the view's centre plus (dx, dy0), dragged to dy1, moves on the way. */
function stroke(dx: number, dy0: number, dy1: number, end = true): void {
    const r = getRect("vp")
    const x = r.x + r.width / 2 + dx, y = r.y + r.height / 2
    const events: Parameters<typeof pointerSequence>[0] = [{ type: "down", x, y: y + dy0, button: 0, buttons: 1, modifiers: 0 }]
    for (let i = 1; i <= 8; i++) events.push({ type: "move", x, y: y + dy0 + (dy1 - dy0) * i / 8, button: 0, buttons: 1, modifiers: 0 })
    if (end) events.push({ type: "up", x, y: y + dy1, button: 0, buttons: 0, modifiers: 0 })
    pointerSequence(events)
}

function share(id: string, name: string): Map<number, number> {
    const joint = magerie.mesh!.info(id)!.skeleton!.findIndex(j => j.name === name)
    const out = new Map<number, number>()
    for (const v of magerie.mesh!.elements(id)!.verts) {
        const w = (v.weights ?? []).find(([j]) => j === joint)?.[1] ?? 0
        if (w > 0) out.set(v.id, w)
    }
    return out
}

describeIf(MESH_VIEW, "the weight brush in the view: a drag paints the picked joint, one step", () => {
    afterEach(() => {
        mountTestHarness(null)
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a drag up the tube's upper half paints tip there, the bottom untouched; the stroke lands on release as one step; undo takes it back", () => {
        const id = tube([{ name: "root", at: [0, 0, 0] }, { name: "mid", parent: "root", at: [0, 0.5, 0] }, { name: "tip", parent: "mid", at: [0, 1, 0] }], ring)
        const vp = mountView(id, BRUSH)
        const tip = magerie.mesh!.info(id)!.skeleton!.find(j => j.name === "tip")!.id
        vp.selectJoints([tip])
        const before = magerie.mesh!.info(id)!.hash
        // Up from just above the centre (y 0.56) to y 0.71, clear of the joints' dots.
        stroke(0, -12, -38, false)
        expect(vp.viewState()!.drag).toBe("weightStroke")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)  // the draft only, till release
        const r = getRect("vp")
        pointerSequence([{ type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 - 38, button: 0, buttons: 0, modifiers: 0 }])
        expect(vp.viewState()!.drag).toBe("none")
        const label = magerie.mesh!.history(id)!.undoLabel
        expect(label).toMatch(/^Paint weights: tip, \d+ vertices$/)
        expect(actions.filter(a => a.type === "edit").length).toBe(1)
        const painted = share(id, "tip")
        const byId = new Map(magerie.mesh!.elements(id)!.verts.map(v => [v.id, v.co[1]]))
        const ys = [...painted.keys()].map(v => byId.get(v)!)
        expect(painted.size).toBeGreaterThan(3)
        expect(Math.min(...ys)).toBeGreaterThan(0.3)
        // Each painted vertex still sums to 1.
        for (const v of magerie.mesh!.elements(id)!.verts) {
            const sum = (v.weights ?? []).reduce((s, [, w]) => s + w, 0)
            expect(Math.abs(sum - 1)).toBeLessThan(1e-4)
        }
        magerie.mesh!.undo(id)
        expect(share(id, "tip").size).toBe(0)
    })

    test("no joint picked: a drag paints nothing and no step is added (the same drag with one paints)", () => {
        const id = tube([{ name: "root", at: [0, 0, 0] }, { name: "tip", parent: "root", at: [0, 1, 0] }], ring)
        const vp = mountView(id, BRUSH)
        const undo = magerie.mesh!.history(id)!.undo
        stroke(0, -12, -38)
        expect(magerie.mesh!.history(id)!.undo).toBe(undo)
        expect(share(id, "tip").size).toBe(0)
        vp.selectJoints([magerie.mesh!.info(id)!.skeleton!.find(j => j.name === "tip")!.id])
        stroke(0, -12, -38)
        expect(magerie.mesh!.history(id)!.undo).toBe(undo + 1)
        expect(share(id, "tip").size).toBeGreaterThan(0)
    })

    test("Symmetry X: a stroke on one side paints the twin joint on the mirrored vertices, the step named for both", () => {
        const id = tube([{ name: "root", at: [0, 0, 0] }, { name: "arm.L", parent: "root", at: [0.4, 0.6, 0] }, { name: "arm.R", parent: "root", at: [-0.4, 0.6, 0] }], wide)
        const vp = mountView(id, { ...BRUSH, radius: 40 }, "x")
        vp.selectJoints([magerie.mesh!.info(id)!.skeleton!.find(j => j.name === "arm.L")!.id])
        // Well off the middle, so one side's dab never reaches the other.
        // Near the slab's +x corners (about x 0.41 on its front face, the
        // brush about 0.18 there), clear of the view cube and of x 0.
        stroke(90, -35, -55)
        expect(magerie.mesh!.history(id)!.undoLabel).toMatch(/^Paint weights: arm\.L and arm\.R, \d+ vertices$/)
        const left = share(id, "arm.L"), right = share(id, "arm.R")
        expect(left.size).toBeGreaterThan(0)
        const verts = magerie.mesh!.elements(id)!.verts
        const at = (x: number, y: number, z: number) => verts.find(v => Math.abs(v.co[0] - x) < 1e-5 && Math.abs(v.co[1] - y) < 1e-5 && Math.abs(v.co[2] - z) < 1e-5)!.id
        const mirrored = [...left].map(([v, w]) => {
            const co = verts.find(x => x.id === v)!.co
            return Math.abs((right.get(at(-co[0], co[1], co[2])) ?? 0) - w) < 1e-4
        })
        expect(mirrored.every(Boolean)).toBe(true)
        expect(right.size).toBe(left.size)
    })
})

// The tool and its card in the editor (section 1): a person picks Weights,
// clicks a joint, drags on the model and undoes.
/** A box `s` across centred on `c`, its faces counter-clockwise from outside. */
function box(c: P, s: number, base: number): { verts: P[]; faces: number[][] } {
    const verts: P[] = []
    for (let i = 0; i < 8; i++) verts.push([c[0] + ((i & 1) - 0.5) * s, c[1] + (((i >> 1) & 1) - 0.5) * s, c[2] + (((i >> 2) & 1) - 0.5) * s])
    const faces = [[4, 5, 7, 6], [0, 2, 3, 1], [1, 3, 7, 5], [0, 4, 6, 2], [2, 6, 7, 3], [0, 1, 5, 4]].map(f => f.map(v => v + base))
    return { verts, faces }
}

/** Two boxes on a Mesh node, the upper all on "high", the lower all on "low";
 *  the editor open on it from the front. Returns the mesh and the boxes' verts. */
function openTwoBoxes(): { meshId: string; bottom: number[] } {
    const meshId = mountBoard()
    const engine = magerie.mesh!
    const upper = box([0, 1.1, 0], 0.6, 0), lower = box([0, 0.2, 0], 0.6, 8)
    expect(engine.apply(meshId, { op: "clear" })).not.toBe(null)
    expect(engine.apply(meshId, { op: "build", verts: [...upper.verts, ...lower.verts], faces: [...upper.faces, ...lower.faces] })).not.toBe(null)
    expect(engine.apply(meshId, { op: "skeleton", joints: [{ name: "low", at: [0, 0, 0] }, { name: "high", at: [0, 0.8, 0], parent: "low" }] })).not.toBe(null)
    const els = engine.elements(meshId)!
    const top = els.verts.filter(v => v.co[1] > 0.65).map(v => v.id)
    const bottom = els.verts.filter(v => v.co[1] < 0.65).map(v => v.id)
    expect(engine.apply(meshId, { op: "weights", verts: top, weights: [["high", 1]] })).not.toBe(null)
    expect(engine.apply(meshId, { op: "weights", verts: bottom, weights: [["low", 1]] })).not.toBe(null)
    engine.clearHistory(meshId)
    openEditor()
    const r = getRect("mesh-editor-viewport")
    const disc = state().cube.parts.z
    clickIn({ x: r.x + disc.x, y: r.y + disc.y })
    settle()
    return { meshId, bottom }
}

/** The Brush slot as a person uses it: a click takes Paint (its face), a
 *  second opens the flyout, whose Weights row takes the weight brush. */
function pickWeights(): void {
    click("mesh-editor-tool-paint")
    settle()
    expect(host.editor!.tool).toBe("paint")
    click("mesh-editor-tool-paint")
    settle()
    expectElement("mesh-editor-brush-flyout").toBeVisible()
    click("mesh-editor-brush-row-weights")
    settle()
    expect(host.editor!.tool).toBe("weights")
    expect(elementExists("mesh-editor-brush-flyout")).toBe(false)
}

describeIf(MESH_VIEW, "the Weights tool in the editor: pick a joint, drag, undo", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("Weights: the card asks for a joint, a click names it, a drag paints it as one step the heat shows, Cmd+Z takes it back", () => {
        const { meshId, bottom } = openTwoBoxes()
        pickWeights()
        expect(host.editor!.tool).toBe("weights")
        expectElement("mesh-editor-weights-card").toBeVisible()
        expectElement("mesh-editor-weights-card").toBeInsideOf("mesh-editor-viewport")
        expect(getText("mesh-editor-weights-joint")).toBe("Click a joint to paint its weights.")
        expectElement("mesh-editor-weights-joint").toMeetWCAG("AA", "mesh-editor-weights-card")
        expectElement("mesh-editor-weights-hint").toMeetWCAG("AA", "mesh-editor-weights-card")
        expect(elementExists("mesh-editor-weights-value")).toBe(false)
        // The card holds the low left: the triangle count steps aside, as for a pose.
        expect(elementExists("mesh-editor-triangles")).toBe(false)
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
        // The joints show while the tool is up.
        expect(state().joints).not.toBe(undefined)

        const r = getRect("mesh-editor-viewport")
        const highId = String(magerie.mesh!.info(meshId)!.skeleton!.find(j => j.name === "high")!.id)
        const dot = state().joints!.at[highId]
        clickIn({ x: r.x + dot.x, y: r.y + dot.y })
        settle()
        expect(getText("mesh-editor-weights-joint")).toBe("Painting high, under low")

        // The lower box's front top right corner (weights are the corners'),
        // a little inside its front face: all on "low", so the heat for
        // "high" is dark there.
        const corner = magerie.mesh!.elements(meshId)!.verts.find(v => bottom.includes(v.id) && v.co[0] > 0 && v.co[1] > 0.4 && v.co[2] > 0)!.id
        // In Vertex mode the pivot is the selected corner's place on screen.
        pickMode("vertex")
        magerie.mesh!.apply(meshId, { op: "select", verts: [corner] })
        settle()
        const p = state().pivot!
        magerie.mesh!.apply(meshId, { op: "select", verts: [] })
        settle()
        const at = { x: Math.round(r.x + p.x - 8), y: Math.round(r.y + p.y + 8) }
        const before = pixelAt(at.x, at.y)
        expect(Math.max(before.r, before.g, before.b)).toBeLessThan(90)
        const undo = magerie.mesh!.history(meshId)!.undo
        dragIn(at, -4, 4)
        settle()
        expect(magerie.mesh!.history(meshId)!.undo).toBe(undo + 1)
        expect(magerie.mesh!.history(meshId)!.undoLabel).toMatch(/^Paint weights: high, (1 vertex|\d+ vertices)$/)
        const highOnBottom = () => [...share(meshId, "high")].filter(([v]) => bottom.includes(v)).length
        expect(highOnBottom()).toBeGreaterThan(0)
        // The heat redraws: the painted place is brighter than the dark of none.
        const after = pixelAt(at.x, at.y)
        expect(Math.max(after.r, after.g, after.b) - Math.max(before.r, before.g, before.b)).toBeGreaterThan(30)

        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(highOnBottom()).toBe(0)
        expect(magerie.mesh!.history(meshId)!.undo).toBe(undo)
    })

    test("the brush keys size the weight brush while Weights is up, and the board's brush with another tool; Replace shows its Value", () => {
        openTwoBoxes()
        const editor = () => host.editor!
        // Move: the keys are the board brush's.
        expect(editor().nudgeWeightBrush(true)).toBe(false)
        expect(editor().weightBrush.radius).toBe(40)
        pickWeights()
        expect(editor().nudgeWeightBrush(true)).toBe(true)
        settle()
        expect(editor().weightBrush.radius).toBe(48)
        expect(editor().nudgeWeightBrush(false)).toBe(true)
        settle()
        expect(editor().weightBrush.radius).toBe(38)

        click("mesh-editor-weights-mode-toggle")
        settle()
        click("mesh-editor-weights-mode-menu-option-replace")
        settle()
        expect(editor().weightBrush.mode).toBe("replace")
        expectElement("mesh-editor-weights-value").toBeVisible()
        expectElement("mesh-editor-weights-value").toBeInsideOf("mesh-editor-weights-card")
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a mesh with no joints: the card says how to get some, and a drag paints nothing", () => {
        const meshId = mountBoard()
        openEditor()
        pickWeights()
        expect(getText("mesh-editor-weights-joint")).toBe("This mesh has no joints. Wear a Skeleton, or Bind, to paint weights.")
        const undo = magerie.mesh!.history(meshId)!.undo
        const r = getRect("mesh-editor-viewport")
        dragIn({ x: r.x + r.width / 2 + 10, y: r.y + r.height / 2 }, 0, 10)
        settle()
        expect(magerie.mesh!.history(meshId)!.undo).toBe(undo)
    })
})
