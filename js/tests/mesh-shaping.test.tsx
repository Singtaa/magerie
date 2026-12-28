// The shaping tools, for tweaking proportions and topology a lot
// (src/core/mesh/MeshShaping.h), by Blender's and Maya's names: soft
// selection over move, rotate and scale (falloff curves, Connected Only,
// symmetry), Shrink/Fatten, Smooth Vertices, Relax and Slide Vertex; the
// gizmo on the selection's normal or a custom frame. Each keeps a body's UVs,
// parts, weights and hard edges. Every mesh here is made by the test.

import {
    describe, describeIf, test, expect, afterEach, click, rightClick, pressKey, getText, elementExists, expectElement, getRect, auditLayout,
    moveTo, pointerSequence, flushAll, primaryModifier, wallSleep,
} from "./framework"
import { createMCPServer, getAllTools } from "../src/mcp"
import type { MCPContext } from "../src/mcp"
import type { MeshElements, MeshOp } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"
import { noteMeshChanged, releaseAllMeshes } from "../src/mesh"
import {
    MESH_VIEW, host, mountBoard, openEditor, settle, centre, openMenu, pickRow, submenuRows, state, view, pickMode, findHandle, flyoutRow,
    titleMenuRow,
} from "./mesh-editor-harness"

const made: string[] = []

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function make(shape: "cube" | "plane" | "sphere", settings: Record<string, number>, id = magerie.mesh!.create()!): string {
    if (!made.includes(id)) made.push(id)
    expect(run(id, { op: "primitive", shape, settings })).not.toContain("error")
    centreOnOrigin(id)
    return id
}

function co(id: string): Map<number, [number, number, number]> {
    return new Map(els(id).verts.map(v => [v.id, v.co]))
}

function near(a: number[], b: number[], eps = 1e-5): boolean {
    return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps && Math.abs(a[2] - b[2]) < eps
}

function dist(a: number[], b: number[]): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/** A vertex at exactly this point. */
function vertAt(id: string, p: number[]): number {
    const v = els(id).verts.find(w => near(w.co, p))
    if (!v) throw new Error(`no vertex at ${p.join(", ")}`)
    return v.id
}

/** The neighbours of each vertex, by the edges. */
function neighbours(el: MeshElements): Map<number, number[]> {
    const out = new Map<number, number[]>()
    for (const e of el.edges) {
        out.set(e.verts[0], [...(out.get(e.verts[0]) ?? []), e.verts[1]])
        out.set(e.verts[1], [...(out.get(e.verts[1]) ?? []), e.verts[0]])
    }
    return out
}

/** A fixed nudge (the same each run). */
function jitter(i: number, k: number): number {
    const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453
    return (s - Math.floor(s) - 0.5) * 0.06
}

/** A body's stand-in: a cube cut 4 ways with box UVs, three parts (Body,
 *  Glove_L on +X up top, Glove_R on -X up top), a skeleton, weights by side,
 *  and its top ring of edges hard. */
function body(id?: string): string {
    const m = make("cube", { subdivisions: 4 }, id)
    run(m, { op: "uv", projection: "box" })
    run(m, { op: "skeleton", joints: [
        { name: "Spine", at: [0, 0, 0] },
        { name: "LeftArm", parent: "Spine", at: [0.5, 0, 0] }, { name: "RightArm", parent: "Spine", at: [-0.5, 0, 0] },
    ] })
    const el = els(m)
    run(m, { op: "weights", verts: el.verts.filter(v => v.co[0] > 1e-6).map(v => v.id), weights: [["LeftArm", 0.7], ["Spine", 0.3]] })
    run(m, { op: "weights", verts: el.verts.filter(v => v.co[0] < -1e-6).map(v => v.id), weights: [["RightArm", 0.7], ["Spine", 0.3]] })
    run(m, { op: "weights", verts: el.verts.filter(v => Math.abs(v.co[0]) <= 1e-6).map(v => v.id), weights: [["Spine", 1]] })
    const at = co(m)
    const cx = (f: { verts: number[] }) => f.verts.reduce((s, v) => s + at.get(v)![0], 0) / f.verts.length
    const top = (f: { verts: number[] }) => f.verts.every(v => at.get(v)![1] > 0.49)
    run(m, { op: "part", part: 1, faces: el.faces.map(f => f.id) })
    run(m, { op: "part", part: 2, faces: el.faces.filter(f => top(f) && cx(f) > 0).map(f => f.id) })
    run(m, { op: "part", part: 3, faces: el.faces.filter(f => top(f) && cx(f) < 0).map(f => f.id) })
    run(m, { op: "parts", set: [{ part: 1, name: "Body" }, { part: 2, name: "Glove_L" }, { part: 3, name: "Glove_R" }] })
    const ring = el.edges.filter(e => e.verts.every(v => at.get(v)![1] > 0.49 && (Math.abs(at.get(v)![0]) > 0.49 || Math.abs(at.get(v)![2]) > 0.49)))
    run(m, { op: "shade", sharp: ring.map(e => e.id) })
    return m
}

/** Everything but the positions: UVs, parts, smooth flags, weights, hard edges, seams. */
function carried(id: string): string {
    const el = els(id)
    return JSON.stringify({
        faces: el.faces.map(f => [f.id, f.verts, f.part ?? 0, f.smooth, f.uvs]),
        weights: el.verts.map(v => [v.id, v.weights]),
        edges: el.edges.map(e => [e.id, e.verts, e.sharp ?? false, e.seam ?? false]),
        info: magerie.mesh!.info(id)!.faces,
    })
}

describe("Shaping - soft selection", () => {
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    test("a soft move: the selection moves the whole way, each vertex within the radius by the falloff's share, the rest stays", () => {
        for (const [falloff, share] of [
            ["smooth", (t: number) => t * t * (3 - 2 * t)], ["linear", (t: number) => t], ["sharp", (t: number) => t * t],
            ["root", (t: number) => Math.sqrt(t)], ["sphere", (t: number) => Math.sqrt(2 * t - t * t)], ["inverseSquare", (t: number) => t * (2 - t)],
            ["constant", (t: number) => t > 0 ? 1 : 0],
        ] as const) {
            const id = make("plane", { size: 2, subdivisions: 8 })
            const before = co(id)
            const seed = vertAt(id, [0, 0, 0])
            run(id, { op: "transform", verts: [seed], translate: [0, 0.2, 0], soft: { radius: 0.6, falloff } })
            const after = co(id)
            for (const [v, p] of before) {
                const d = Math.hypot(p[0], p[2])
                const expected = d >= 0.6 ? 0 : 0.2 * share(1 - d / 0.6)
                expect(after.get(v)![1] - p[1]).toBeCloseTo(expected, 5)
                expect(after.get(v)![0]).toBeCloseTo(p[0], 6)
            }
        }
    })

    test("Connected Only: a second piece within the radius but not joined stays put; without it, it moves", () => {
        const id = make("plane", { size: 1, subdivisions: 2 })
        // A second plane added beside it, a hand's breadth above: near, not joined.
        const first = new Set(els(id).verts.map(v => v.id))
        run(id, { op: "primitive", shape: "plane", settings: { size: 1, subdivisions: 2 }, add: true })
        run(id, { op: "transform", verts: els(id).verts.filter(v => !first.has(v.id)).map(v => v.id), translate: [0, 0.1, 0] })
        const seed = vertAt(id, [0, 0, 0])
        const lifted = vertAt(id, [0, 0.1, 0])
        run(id, { op: "transform", verts: [seed], translate: [0, -0.2, 0], soft: { radius: 0.5, connected: true } })
        expect(co(id).get(lifted)![1]).toBeCloseTo(0.1, 6)
        expect(co(id).get(vertAt(id, [0.5, 0, 0]))![1]).toBeCloseTo(0, 6)
        expect(co(id).get(seed)![1]).toBeCloseTo(-0.2, 6)
        run(id, { op: "transform", verts: [seed], translate: [0, 0.2, 0] })
        run(id, { op: "transform", verts: [seed], translate: [0, -0.2, 0], soft: { radius: 0.5 } })
        expect(co(id).get(lifted)![1]).toBeLessThan(0.05)
    })

    test("a soft move with symmetry X stays symmetric: the twins' reach mirrors the selection's", () => {
        const id = make("cube", { subdivisions: 4 })
        const seed = vertAt(id, [0.5, 0.25, 0.5])
        expect(run(id, { op: "transform", verts: [seed], translate: [0.1, 0.05, 0.1], soft: { radius: 0.6 }, symmetry: "x" })).toMatch(/^Move \d+ vertices$/)
        expect(magerie.mesh!.check(id, "x")!.unpaired).toBe(0)
        expect(near(co(id).get(seed)!, [0.6, 0.3, 0.6])).toBe(true)
        // The twin went the mirrored way.
        expect(vertAt(id, [-0.6, 0.3, 0.6])).toBeGreaterThanOrEqual(0)
    })

    test("a soft turn twists by share and a soft scale spreads by share; the selection takes the whole of each", () => {
        const id = make("plane", { size: 2, subdivisions: 8 })
        const before = co(id)
        const sel = [vertAt(id, [0, 0, 0]), vertAt(id, [0.25, 0, 0])]
        // A quarter turn about Y through the origin.
        const c = 0, s = 1
        run(id, { op: "transform", verts: sel, matrix: [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1], pivot: [0, 0, 0], soft: { radius: 0.5, falloff: "linear" } })
        let after = co(id)
        expect(near(after.get(sel[1])!, [0, 0, -0.25], 1e-5) || near(after.get(sel[1])!, [0, 0, 0.25], 1e-5)).toBe(true)
        // Within the reach each turns part way about Y, its distance from the axis kept; past it nothing moves.
        let turned = 0
        for (const [v, p] of before) {
            const d = Math.min(dist(p, [0, 0, 0]), dist(p, [0.25, 0, 0]))
            if (d >= 0.5) expect(after.get(v)).toEqual(p)
            else {
                expect(Math.hypot(after.get(v)![0], after.get(v)![2])).toBeCloseTo(Math.hypot(p[0], p[2]), 5)
                if (!near(after.get(v)!, p)) turned++
            }
        }
        expect(turned).toBeGreaterThan(4)
        // A scale: doubled at the selection, between at the reach.
        const id2 = make("plane", { size: 2, subdivisions: 8 })
        const b2 = co(id2)
        const seed = vertAt(id2, [0.25, 0, 0])
        const nb = vertAt(id2, [0.5, 0, 0])
        run(id2, { op: "transform", verts: [seed], matrix: [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], pivot: [0, 0, 0], soft: { radius: 0.5, falloff: "linear" } })
        after = co(id2)
        expect(after.get(seed)![0]).toBeCloseTo(0.5, 6)
        // 0.25 from the seed, share 0.5: x scaled by 1.5.
        expect(after.get(nb)![0]).toBeCloseTo(0.75, 5)
        expect(after.get(vertAt(id2, [-0.5, 0, 0]))).toEqual(b2.get(vertAt(id2, [-0.5, 0, 0])))
    })
})

describe("Shaping - the ops", () => {
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    test("Shrink/Fatten: each vertex along its own normal, a face's middle out flat, a corner out on its diagonal", () => {
        const id = make("cube", { subdivisions: 2 })
        const before = co(id)
        const all = [...before.keys()]
        expect(run(id, { op: "shrinkFatten", verts: all, distance: 0.1 })).toBe(`Fatten ${all.length} vertices`)
        const after = co(id)
        // The +X face's middle, straight out.
        expect(vertAt(id, [0.6, 0, 0])).toBeGreaterThanOrEqual(0)
        const corner = [...before].find(([, p]) => near(p, [0.5, 0.5, 0.5]))![0]
        const k = 0.1 / Math.sqrt(3)
        expect(near(after.get(corner)!, [0.5 + k, 0.5 + k, 0.5 + k], 1e-5)).toBe(true)
        expect(run(id, { op: "shrinkFatten", verts: all, distance: -0.1 })).toBe(`Shrink ${all.length} vertices`)
        expect(Math.max(...co(id).get(corner)!)).toBeLessThan(0.5 + k)
    })

    test("Shrink/Fatten soft: the selection the whole distance, its reach by share", () => {
        const id = make("plane", { size: 2, subdivisions: 8 })
        const seed = vertAt(id, [0, 0, 0])
        const nb = vertAt(id, [0.25, 0, 0])
        const far = vertAt(id, [0.75, 0, 0])
        run(id, { op: "shrinkFatten", verts: [seed], distance: 0.2, soft: { radius: 0.5, falloff: "linear" } })
        const at = co(id)
        expect(Math.abs(at.get(seed)![1])).toBeCloseTo(0.2, 6)
        expect(Math.abs(at.get(nb)![1])).toBeCloseTo(0.1, 5)
        expect(at.get(far)![1]).toBe(0)
    })

    test("Smooth Vertices on a rough sphere: smoother, and Taubin keeps its size (a plain average shrinks it)", () => {
        const id = make("sphere", { radius: 1, segments: 24, rings: 12 })
        const all = els(id).verts.map(v => v.id)
        els(id).verts.forEach((v, i) => run(id, { op: "transform", verts: [v.id], translate: [jitter(i, 0), jitter(i, 1), jitter(i, 2)] }))
        // How far the surface strays from round: the spread of the radii.
        const roughness = () => {
            const r = els(id).verts.map(v => Math.hypot(...v.co))
            const mean = r.reduce((a, b) => a + b, 0) / r.length
            return Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length)
        }
        const r0 = roughness()
        expect(run(id, { op: "smooth", verts: all, factor: 0.5, repeat: 10 })).toBe(`Smooth ${all.length} vertices`)
        expect(roughness()).toBeLessThan(r0 * 0.5)
        // Ten plain averages at half strength would take a 24-sided sphere
        // in by about 16%; Taubin's step back out keeps it within 2%.
        const clean = make("sphere", { radius: 1, segments: 24, rings: 12 })
        const sizeOf = () => els(clean).verts.reduce((s, v) => s + Math.hypot(...v.co), 0) / els(clean).verts.length
        const size0 = sizeOf()
        run(clean, { op: "smooth", verts: els(clean).verts.map(v => v.id), factor: 0.5, repeat: 10 })
        expect(Math.abs(sizeOf() - size0) / size0).toBeLessThan(0.02)
    })

    test("Smooth keeps an open border on its line and its corners pinned; a hard-edged cube keeps its box", () => {
        const id = make("plane", { size: 2, subdivisions: 6 })
        // Inside nudged both ways, a border vertex along its border only.
        els(id).verts.forEach((v, i) => {
            const onX = Math.abs(Math.abs(v.co[0]) - 1) < 1e-6, onZ = Math.abs(Math.abs(v.co[2]) - 1) < 1e-6
            if (onX && onZ) return
            run(id, { op: "transform", verts: [v.id], translate: [onX ? 0 : jitter(i, 0) * 0.5, 0, onZ ? 0 : jitter(i, 2) * 0.5] })
        })
        const before = co(id)
        const isEdge = (p: number[]) => Math.abs(Math.abs(p[0]) - 1) < 0.02 || Math.abs(Math.abs(p[2]) - 1) < 0.02
        const all = [...before.keys()]
        run(id, { op: "smooth", verts: all, factor: 0.5, repeat: 5 })
        const after = co(id)
        for (const [v, p] of before) {
            const q = after.get(v)!
            expect(q[1]).toBeCloseTo(0, 6)
            if (Math.abs(Math.abs(p[0]) - 1) < 0.02 && Math.abs(Math.abs(p[2]) - 1) < 0.02) expect(near(q, p, 1e-6)).toBe(true)
            else if (Math.abs(Math.abs(p[0]) - 1) < 0.02) expect(q[0]).toBeCloseTo(p[0], 6)
            else if (Math.abs(Math.abs(p[2]) - 1) < 0.02) expect(q[2]).toBeCloseTo(p[2], 6)
            else expect(isEdge(q)).toBe(false)
        }
        const box = make("cube", { subdivisions: 3 })
        run(box, { op: "shade", angle: 30 })
        const b0 = magerie.mesh!.info(box)!.bounds!
        run(box, { op: "smooth", verts: els(box).verts.map(v => v.id), factor: 1, repeat: 10 })
        const b1 = magerie.mesh!.info(box)!.bounds!
        for (let k = 0; k < 3; k++) {
            expect(b1.min[k]).toBeCloseTo(b0.min[k], 5)
            expect(b1.max[k]).toBeCloseTo(b0.max[k], 5)
        }
    })

    test("Relax evens the spacing and keeps every vertex on the surface it was on", () => {
        const id = make("cube", { subdivisions: 6 })
        // Crowd a face's vertices toward one corner, within the face.
        els(id).verts.forEach(v => {
            if (v.co[0] > 0.49 && Math.abs(v.co[1]) < 0.49 && Math.abs(v.co[2]) < 0.49) {
                run(id, { op: "transform", verts: [v.id], translate: [0, (v.co[1] + 0.5) * -0.3 + 0.0, (v.co[2] + 0.5) * -0.3] })
            }
        })
        const spread = () => {
            const el = els(id)
            const at = new Map(el.verts.map(v => [v.id, v.co]))
            const lens = el.edges.filter(e => e.verts.every(v => at.get(v)![0] > 0.49)).map(e => dist(at.get(e.verts[0])!, at.get(e.verts[1])!))
            const mean = lens.reduce((s, l) => s + l, 0) / lens.length
            return Math.sqrt(lens.reduce((s, l) => s + (l - mean) ** 2, 0) / lens.length) / mean
        }
        const s0 = spread()
        const all = els(id).verts.map(v => v.id)
        expect(run(id, { op: "relax", verts: all, factor: 0.5, repeat: 10 })).toBe(`Relax ${all.length} vertices`)
        expect(spread()).toBeLessThan(s0 * 0.7)
        for (const v of els(id).verts) expect(Math.max(...v.co.map(Math.abs))).toBeCloseTo(0.5, 4)
    })

    test("Slide Vertex: along the edge to the neighbour named, the factor of the way; a vertex not joined is refused", () => {
        const id = make("plane", { size: 2, subdivisions: 2 })
        const v = vertAt(id, [0, 0, 0])
        const to = vertAt(id, [1, 0, 0])
        expect(run(id, { op: "vertexSlide", verts: [v], toward: [to], factor: 0.25 })).toBe("Slide 1 vertex")
        expect(near(co(id).get(v)!, [0.25, 0, 0])).toBe(true)
        expect(run(id, { op: "vertexSlide", verts: [v], toward: [vertAt(id, [1, 0, 1])], factor: 0.5 })).toContain("error")
    })

    test("on a skinned body in parts: every tool keeps the UVs, parts, weights and hard edges, with symmetry and soft", () => {
        const id = body()
        const keep = carried(id)
        const all = els(id).verts.map(v => v.id)
        const side = els(id).verts.filter(v => v.co[0] > 0.2).map(v => v.id)
        for (const op of [
            { op: "transform", verts: side.slice(0, 3), translate: [0.05, 0.02, 0], soft: { radius: 0.4 }, symmetry: "x" },
            { op: "transform", verts: side.slice(0, 3), matrix: [1.2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], soft: { radius: 0.4, connected: true } },
            { op: "shrinkFatten", verts: side, distance: 0.03, symmetry: "x" },
            { op: "shrinkFatten", verts: side.slice(0, 2), distance: -0.03, soft: { radius: 0.3 } },
            { op: "smooth", verts: all, factor: 0.5, repeat: 3, symmetry: "x" },
            { op: "relax", verts: all, factor: 0.5, repeat: 3 },
        ] as MeshOp[]) {
            expect(run(id, op)).not.toContain("error")
            expect(carried(id)).toBe(keep)
        }
        const el = els(id)
        const nb = neighbours(el).get(side[0])!
        expect(run(id, { op: "vertexSlide", verts: [side[0]], toward: [nb[0]], factor: 0.3 })).toBe("Slide 1 vertex")
        expect(carried(id)).toBe(keep)
        expect(magerie.mesh!.check(id)).toMatchObject({ open: 0, nonManifold: 0 })
    })
})

describeIf(MESH_VIEW, "Shaping - in the editor", () => {
    afterEach(() => { made.splice(0); releaseAllMeshes() })

    function steps(): string[] {
        return host.log!.getActionsByScope("node:m1").map(s => s.label)
    }

    /** The default cube cut 8 ways (an eighth of a metre apart, inside the
     *  default quarter metre reach), a vertex on its +X face selected in
     *  Vertex Mode. */
    function cutCube(meshId: string): number {
        make("cube", { subdivisions: 8 }, meshId)
        noteMeshChanged("m1")
        settle()
        pickMode("vertex")
        const v = vertAt(meshId, [0.5, 0, 0])
        magerie.mesh!.apply(meshId, { op: "select", verts: [v] })
        settle()
        return v
    }

    test("Transform's Soft Select... row opens its panel; its On row turns it on and off; the reach shows; the Transform button carries a dot while it is on", () => {
        const meshId = mountBoard()
        openEditor()
        cutCube(meshId)
        expectElement("mesh-editor-tool-transform").toBeInsideOf("titlebar-tools-pill")
        expect(elementExists("mesh-editor-soft-mark")).toBe(false)
        expect(state().soft).toMatchObject({ on: false, falloff: "smooth", connected: false, reached: 0 })
        flyoutRow("mesh-editor-soft")
        for (const id of ["mesh-editor-soft-panel", "mesh-editor-soft-on-row-switch", "mesh-editor-soft-radius", "mesh-editor-soft-falloff-toggle", "mesh-editor-soft-connected-row-switch"]) {
            expectElement(id).toBeVisible()
        }
        expectElement("mesh-editor-soft-radius").toBeInsideOf("mesh-editor-soft-panel")
        expect(auditLayout("mesh-editor-soft-panel").filter(i => i.severity === "error")).toHaveLength(0)
        click("mesh-editor-soft-on-row")
        settle()
        expect(state().soft.on).toBe(true)
        expect(state().soft.reached).toBeGreaterThan(0)
        // On, and out of sight in the flyout: the Transform button says so.
        expectElement("mesh-editor-soft-mark").toBeVisible()
        expectElement("mesh-editor-soft-mark").toBeInsideOf("mesh-editor-tool-transform")
        click("mesh-editor-soft-connected-row")
        settle()
        expect(state().soft.connected).toBe(true)
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("mesh-editor-soft-panel")).toBe(false)
        expect(state().mode).toBe("vertex")
        flyoutRow("mesh-editor-soft")
        click("mesh-editor-soft-on-row")
        settle()
        expect(state().soft.on).toBe(false)
        expect(elementExists("mesh-editor-soft-mark")).toBe(false)
        click("mesh-editor-soft-on-row")
        settle()
        expect(state().soft.on).toBe(true)
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("mesh-editor-soft-panel")).toBe(false)
    })

    test("a soft gizmo drag pulls the neighbours part way, the wheel mid-drag widens the reach, and it is one undo step", () => {
        const meshId = mountBoard()
        openEditor()
        const v = cutCube(meshId)
        flyoutRow("mesh-editor-soft")
        click("mesh-editor-soft-on-row")
        settle()
        pressKey("Escape", "Escape")
        settle()
        expect(state().soft.on).toBe(true)
        const before = co(meshId)
        const at = findHandle("x", 70)
        const pivot = state().pivot!
        const r = getRect("mesh-editor-viewport")
        const dir = { x: at.x - (r.x + pivot.x), y: at.y - (r.y + pivot.y) }
        const len = Math.hypot(dir.x, dir.y)
        const events: Parameters<typeof pointerSequence>[0] = [{ type: "down", x: at.x, y: at.y, button: 0, buttons: 1 }]
        for (let i = 1; i <= 6; i++) events.push({ type: "move", x: at.x + dir.x / len * 8 * i, y: at.y + dir.y / len * 8 * i, button: 0, buttons: 1 })
        pointerSequence(events)
        expect(state().drag).toBe("gizmo")
        const reached = state().soft.reached
        const radius = state().soft.radius
        magerie.injectScrollOnElement("mesh-editor-viewport", 0, -20, { wheel: true })
        flushAll()
        settle()
        expect(state().soft.radius).toBeGreaterThan(radius)
        expect(state().soft.reached).toBeGreaterThan(reached)
        const end = { x: at.x + dir.x / len * 48, y: at.y + dir.y / len * 48 }
        pointerSequence([{ type: "move", x: end.x, y: end.y, button: 0, buttons: 1 }, { type: "up", x: end.x, y: end.y, button: 0, buttons: 0 }])
        settle()
        const after = co(meshId)
        const moved = after.get(v)![0] - before.get(v)![0]
        expect(moved).toBeGreaterThan(0.05)
        const partial = [...before].filter(([id, p]) => id !== v && Math.abs(after.get(id)![0] - p[0]) > 1e-4)
        expect(partial.length).toBeGreaterThan(4)
        for (const [id, p] of partial) expect(after.get(id)![0] - p[0]).toBeLessThan(moved)
        expect(steps().length).toBe(1)
        expect(steps()[0]).toMatch(/^Move \d+ vertices$/)
        pressKey("z", "KeyZ", primaryModifier())
        for (const [id, p] of before) expect(near(co(meshId).get(id)!, p, 1e-6)).toBe(true)
    })

    /** The MCP ui tools (what `magerie ui` runs): a gesture is a call an
     *  event, each from the OS queue between frames, as a person's arrives. */
    function uiTools() {
        const server = createMCPServer({
            listWindows: () => [],
            getActiveWindowId: () => "main",
            getGraph: () => ({ nodes: [], connections: [], viewport: { x: 0, y: 0, scale: 1, width: 100, height: 100 } }),
            getUserGraphPath: () => [],
            on: () => () => {},
        } as unknown as MCPContext)
        for (const t of getAllTools()) server.registerTool(t)
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
        let id = 10
        return async (name: string, args: Record<string, unknown>): Promise<string> => {
            const r = await server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } })
            const result = (r as { result?: { isError?: boolean; content?: Array<{ text?: string }> } }).result
            expect(result?.isError).toBe(undefined)
            await wallSleep(30)
            settle()
            return result?.content?.[0]?.text ?? ""
        }
    }

    /** The body stand-in at a real body's size (1.3 m tall, parts, a skin),
     *  symmetry X on, a vertex on its +X side selected, and Soft Select turned
     *  on in its panel, the panel left open. */
    function softBody(meshId: string): number {
        body(meshId)
        run(meshId, { op: "transform", verts: els(meshId).verts.map(v => v.id), matrix: [0.9, 0, 0, 0, 0, 1.3, 0, 0, 0, 0, 0.6, 0, 0, 0.65, 0, 1] })
        noteMeshChanged("m1")
        settle()
        pickMode("vertex")
        titleMenuRow("mesh-editor-symmetry", "X")
        const v = els(meshId).verts.find(w => w.co[0] > 0.4 && Math.abs(w.co[1] - 0.65) < 0.1 && w.co[2] > 0.1)!.id
        magerie.mesh!.apply(meshId, { op: "select", verts: [v] })
        settle()
        flyoutRow("mesh-editor-soft")
        click("mesh-editor-soft-on-row")
        settle()
        expect(state().soft).toMatchObject({ on: true, radius: 0.25 })
        expect(state().symmetry).toBe("x")
        expect(elementExists("mesh-editor-soft-panel")).toBe(true)
        return v
    }

    // On an imported body: with Soft Select on, the white circle showed but
    // no gizmo could be dragged, and the wheel did not change the radius,
    // though the Soft Select panel did. The panel's backdrop took the first
    // press on the gizmo (it only closed the panel), and the wheel sized the
    // reach only mid-drag. Now the panel stays open under a drag, and its
    // slider follows the wheel.
    test("with the Soft Select panel open, a person's gizmo drag moves at once, and a wheel notch mid-drag widens the reach the panel shows", async () => {
        const meshId = mountBoard()
        openEditor()
        const v = softBody(meshId)
        const ui = uiTools()
        const before = co(meshId)
        const at = findHandle("x", 60)
        const pivot = state().pivot!
        const r = getRect("mesh-editor-viewport")
        const dir = { x: at.x - (r.x + pivot.x), y: at.y - (r.y + pivot.y) }
        const len = Math.hypot(dir.x, dir.y)
        const point = (k: number) => ({ x: at.x + dir.x / len * k, y: at.y + dir.y / len * k })
        await ui("ui_pointer", { type: "down", x: at.x, y: at.y, os: true })
        for (let i = 1; i <= 4; i++) await ui("ui_pointer", { type: "move", ...point(8 * i), os: true })
        expect(state().drag).toBe("gizmo")
        expect(elementExists("mesh-editor-soft-panel")).toBe(true)
        const reached = state().soft.reached
        // A wheel notch toward the person (Windows' 40 a notch), mid-drag.
        expect(await ui("ui_wheel", { ...point(32), dy: -40, os: true })).toContain("runs between frames")
        expect(state().soft.radius).toBeGreaterThan(0.25 * 1.5)
        expect(state().soft.reached).toBeGreaterThan(reached)
        expect(state().drag).toBe("gizmo")
        expect(getText("mesh-editor-soft-radius-text")).toBe(`${state().soft.radius.toFixed(2)} m`)
        await ui("ui_pointer", { type: "move", ...point(48), os: true })
        await ui("ui_pointer", { type: "up", ...point(48), os: true })
        const after = co(meshId)
        const moved = after.get(v)![0] - before.get(v)![0]
        expect(moved).toBeGreaterThan(0.05)
        const partial = [...before].filter(([id, p]) => id !== v && Math.abs(after.get(id)![0] - p[0]) > 1e-4 && Math.abs(after.get(id)![0] - p[0]) < moved - 1e-4)
        expect(partial.length).toBeGreaterThan(4)
        // Symmetric: the selection's twin went the mirror way.
        const p0 = before.get(v)!
        const twin = vertAt(meshId, [-after.get(v)![0], after.get(v)![1], after.get(v)![2]])
        expect(near(before.get(twin)!, [-p0[0], p0[1], p0[2]])).toBe(true)
        expect(steps().length).toBe(1)
        expect(steps()[0]).toMatch(/^Move \d+ vertices$/)
    })

    // The white circle is a handle: hovered it turns gold, a drag on it sizes
    // the reach, and the wheel over it sizes it too. Off it, the wheel moves
    // the camera as ever.
    test("the soft circle: hovered it lights, the wheel over it and a drag on it size the reach; the wheel elsewhere still dollies", async () => {
        const meshId = mountBoard()
        openEditor()
        softBody(meshId)
        const ui = uiTools()
        const hash = magerie.mesh!.info(meshId)!.hash
        const r = getRect("mesh-editor-viewport")
        const ring = () => state().soft.ring!
        const onRing = () => ({ x: r.x + ring().x, y: r.y + ring().y - ring().r })
        expect(ring().r).toBeGreaterThan(20)
        await ui("ui_hover", onRing())
        expect(state().soft.ringHot).toBe(true)
        expect(state().handle).toBe("none")
        // The wheel over the circle: the reach, not the camera.
        const distance = state().camera.distance
        await ui("ui_wheel", { ...onRing(), dy: -40, os: true })
        expect(state().soft.radius).toBeGreaterThan(0.25 * 1.5)
        expect(state().camera.distance).toBe(distance)
        // A drag on it: the circle follows the pointer, no jump at the press.
        const r0 = ring().r, radius0 = state().soft.radius
        const top = onRing()
        await ui("ui_pointer", { type: "down", ...top, os: true })
        expect(state().drag).toBe("softRing")
        expect(state().soft.radius).toBe(radius0)
        await ui("ui_pointer", { type: "move", x: top.x, y: top.y - 15, os: true })
        await ui("ui_pointer", { type: "move", x: top.x, y: top.y - 30, os: true })
        expect(ring().r).toBeCloseTo(r0 + 30, 0)
        expect(getText("mesh-editor-soft-radius-text")).toBe(`${state().soft.radius.toFixed(2)} m`)
        await ui("ui_pointer", { type: "up", x: top.x, y: top.y - 30, os: true })
        expect(state().drag).toBe("none")
        expect(state().soft.radius).toBeGreaterThan(radius0)
        // Sizing the reach changes nothing in the mesh, and no undo step.
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        expect(steps()).toEqual([])
        // Off the circle the wheel dollies the camera, the reach kept.
        const radius1 = state().soft.radius
        await ui("ui_hover", { x: r.x + 40, y: r.y + r.height - 40 })
        expect(state().soft.ringHot).toBe(false)
        await ui("ui_wheel", { x: r.x + 40, y: r.y + r.height - 40, dy: -40, os: true })
        expect(state().camera.distance).not.toBe(distance)
        expect(state().soft.radius).toBe(radius1)
    })

    test("Axes: Normal turns the gizmo to the selection's normal; Set Custom from Selection keeps a frame", () => {
        const meshId = mountBoard()
        openEditor()
        cutCube(meshId)
        // Transform's flyout: the tools, the axes, Set Custom while something is selected.
        rightClick("mesh-editor-tool-transform")
        settle()
        for (const id of ["mesh-editor-tool-move", "mesh-editor-tool-rotate", "mesh-editor-tool-scale", "mesh-editor-orientation-global",
                          "mesh-editor-orientation-normal", "mesh-editor-orientation-custom", "mesh-editor-orientation-set", "mesh-editor-soft"]) {
            expectElement(id).toBeInsideOf("mesh-editor-transform-flyout")
        }
        expect(getText("mesh-editor-tool-move-key")).toBe("W")
        click("mesh-editor-orientation-normal")
        settle()
        expect(elementExists("mesh-editor-transform-flyout")).toBe(false)
        expect(state().orientation).toBe("normal")
        // The +X face's normal is X: the gizmo's Z arrow now moves along X.
        const before = co(meshId)
        const v = state().selected[0]
        const at = findHandle("z", 70)
        const pivot = state().pivot!
        const r = getRect("mesh-editor-viewport")
        const dir = { x: at.x - (r.x + pivot.x), y: at.y - (r.y + pivot.y) }
        const len = Math.hypot(dir.x, dir.y)
        pointerSequence([
            { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
            { type: "move", x: at.x + dir.x / len * 20, y: at.y + dir.y / len * 20, button: 0, buttons: 1 },
            { type: "move", x: at.x + dir.x / len * 40, y: at.y + dir.y / len * 40, button: 0, buttons: 1 },
            { type: "up", x: at.x + dir.x / len * 40, y: at.y + dir.y / len * 40, button: 0, buttons: 0 },
        ])
        settle()
        const p = co(meshId).get(v)!
        expect(Math.abs(p[0] - before.get(v)![0])).toBeGreaterThan(0.02)
        expect(p[1]).toBeCloseTo(before.get(v)![1], 5)
        expect(p[2]).toBeCloseTo(before.get(v)![2], 5)
        flyoutRow("mesh-editor-orientation-set")
        expect(state().orientation).toBe("custom")
    })

    test("Transform in the right-click menu: Vertex Mode has Slide Vertex, Shrink/Fatten, Smooth Vertices and Relax; Face Mode the last three", () => {
        const meshId = mountBoard()
        openEditor()
        cutCube(meshId)
        openMenu(centre())
        expect(submenuRows("Transform")).toEqual(["Slide Vertex", "Shrink/Fatten", "Smooth Vertices", "Relax"])
        pressKey("Escape", "Escape")
        settle()
        magerie.mesh!.apply(meshId, { op: "select", verts: "all" })
        settle()
        openMenu(centre())
        pickRow("Transform", "Smooth Vertices")
        expect(steps()[0]).toMatch(/^Smooth \d+ vertices$/)
        pickMode("face")
        openMenu(centre())
        expect(submenuRows("Transform")).toEqual(["Shrink/Fatten", "Smooth Vertices", "Relax"])
    })

    test("Shrink/Fatten from the menu runs live: a typed 0.1 fattens by exactly that, Enter applies one step", () => {
        const meshId = mountBoard()
        openEditor()
        const v = cutCube(meshId)
        const before = co(meshId)
        moveTo(centre().x, centre().y)
        openMenu(centre())
        pickRow("Transform", "Shrink/Fatten")
        expect(state().live?.name).toBe("shrinkFatten")
        for (const [ch, code] of [["0", "Digit0"], [".", "Period"], ["1", "Digit1"]]) pressKey(ch, code)
        expect(state().typed).toBe("0.1")
        expect(getText("mesh-editor-readout-text")).toBe("Shrink/Fatten  0.1 m")
        pressKey("Enter", "Enter")
        settle()
        expect(state().live).toBe(null)
        expect(co(meshId).get(v)![0]).toBeCloseTo(before.get(v)![0] + 0.1, 5)
        expect(steps()).toEqual(["Fatten 1 vertex"])
    })
})
