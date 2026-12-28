// The gaps a headless clean-up of two real 60-part bodies found in the mesh
// tools, each on a made mesh: check() reads the shown parts and sees seams
// across parts welded (5), flags a centre point off the plane (6), the mesh
// tool answers each op's counts (7), an agent's undo of one node never undoes
// another node's call (8), and mirror pairs joints by every naming a body
// uses, else by rest place (1), and Symmetrize with a selection touches only
// it, never a hidden part (2); trisToQuads joins a pair and its mirror
// together or neither (3); and our own .glb comes back with its quads and
// welds (4).

import { describe, test, expect, afterEach } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs, MeshEditResult } from "../src/mcp/types"
import { ActionLog } from "../src/actions"
import { createGraphNode, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { meshForNode, releaseAllMeshes } from "../src/mesh"
import type { MeshOp } from "../src/magerie"

const created: string[] = []

function made(): string {
    const id = magerie.mesh!.create()!
    created.push(id)
    return id
}

function run(id: string, op: MeshOp) {
    const out = magerie.mesh!.apply(id, op)
    if (!out) throw new Error(`${op.op} refused: ${magerie.mesh!.lastError()}`)
    return out
}

type Quad = [number, number, number][]

/** Three quads in three parts, each its own vertices, all on one edge
 *  place (0,0,0)-(0,1,0): two flat either side, the third standing up. */
function threeOnOneEdge(): string {
    const id = made()
    const quads: Quad[] = [
        [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
        [[0, 0, 0], [0, 1, 0], [-1, 1, 0], [-1, 0, 0]],
        [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]],
    ]
    quads.forEach((verts, i) => {
        const out = run(id, { op: "build", verts, faces: [[0, 1, 2, 3]] })
        run(id, { op: "part", part: i + 1, faces: out.made.faces })
    })
    return id
}

describe("mesh check: shown parts, welded across parts, centre points off the plane", () => {
    afterEach(() => {
        for (const id of created.splice(0)) magerie.mesh!.release(id)
    })

    test("welded across parts: three parts' faces on one edge place are a non-manifold edge there, seen nowhere as held", () => {
        const id = threeOnOneEdge()
        const c = magerie.mesh!.check(id)!
        // As held: three separate quads, every edge a border.
        expect(c.open).toBe(12)
        expect(c.nonManifold).toBe(0)
        // Welded: the shared place has three faces; the other nine sides stay open.
        expect(c.welded.nonManifold).toBe(1)
        expect(c.welded.nonManifoldIds.length).toBe(1)
        expect(c.welded.open).toBe(9)
        expect(c.ok).toBe(false)
    })

    test("a hidden part is left out unless asked for, and the answer says how many faces it left", () => {
        const id = threeOnOneEdge()
        run(id, { op: "parts", set: [{ part: 3, visible: false }] })
        const shown = magerie.mesh!.check(id)!
        expect(shown.hiddenFaces).toBe(1)
        expect(shown.faces).toBe(2)
        expect(shown.open).toBe(8)
        expect(shown.welded.open).toBe(6)
        expect(shown.welded.nonManifold).toBe(0)
        expect(shown.ok).toBe(true)
        const all = magerie.mesh!.check(id, undefined, true)!
        expect(all.hiddenFaces).toBe(0)
        expect(all.faces).toBe(3)
        expect(all.welded.nonManifold).toBe(1)
    })

    test("a centre point half a millimetre off the plane is flagged offPlane, with the largest distance", () => {
        const id = made()
        // Two quads across X; the middle column 0.5 mm off the plane, within
        // the pairing tolerance, so each is its own twin.
        run(id, {
            op: "build",
            verts: [[-1, 0, 0], [0.0005, 0, 0], [1, 0, 0], [1, 1, 0], [0.0005, 1, 0], [-1, 1, 0]],
            faces: [[0, 1, 4, 5], [1, 2, 3, 4]],
        })
        const c = magerie.mesh!.check(id, "x")!
        expect(c.unpaired).toBe(0)
        expect(c.offPlane).toBe(2)
        expect(c.offPlaneIds!.length).toBe(2)
        expect(c.offPlaneLargest!).toBeCloseTo(0.0005, 6)
        expect(c.ok).toBe(false)
        // Snapped onto the plane, it is clean.
        run(id, { op: "snapSymmetry", axis: "x" })
        const after = magerie.mesh!.check(id, "x")!
        expect(after.offPlane).toBe(0)
        expect(after.ok).toBe(true)
    })
})

/** A cube of 4 x 4 faces a side, centred on the origin, with a skeleton
 *  whose sides are named every way a real body names them, plus one joint
 *  with no twin at all; its +X vertices weighted to the left side. */
function riggedBody(): string {
    const id = made()
    run(id, { op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
    const b = magerie.mesh!.info(id)!.bounds!
    run(id, { op: "transform", translate: [0, 0, 0].map((_, a) => -(b.min[a] + b.max[a]) / 2) as [number, number, number] })
    run(id, { op: "skeleton", joints: [
        { name: "Spine", at: [0, 0, 0] },
        { name: "ThighL", parent: "Spine", at: [0.3, -0.3, 0] }, { name: "ThighR", parent: "Spine", at: [-0.3, -0.3, 0] },
        { name: "EXP_L1_Brow", parent: "Spine", at: [0.1, 0.4, 0.2] }, { name: "EXP_R1_Brow", parent: "Spine", at: [-0.1, 0.4, 0.2] },
        { name: "Head.01", parent: "Spine", at: [0.05, 0.45, 0] }, { name: "Head.02", parent: "Spine", at: [-0.05, 0.45, 0] },
        { name: "Stray", parent: "Spine", at: [0.4, 0, 0] },
    ] })
    const verts = magerie.mesh!.elements(id)!.verts
    run(id, { op: "weights", verts: verts.filter(v => v.co[0] > 1e-6).map(v => v.id), weights: [["ThighL", 0.4], ["EXP_L1_Brow", 0.3], ["Head.01", 0.3]] })
    run(id, { op: "weights", verts: verts.filter(v => Math.abs(v.co[0]) <= 1e-6).map(v => v.id), weights: [["Spine", 1]] })
    run(id, { op: "weights", verts: verts.filter(v => v.co[0] < -1e-6).map(v => v.id), weights: [["Spine", 1]] })
    return id
}

describe("mirror pairs joints by name every way a body names them, else by rest place, and says what it could not", () => {
    afterEach(() => {
        for (const id of created.splice(0)) magerie.mesh!.release(id)
    })

    for (const op of ["mirror", "symmetrize"] as const) {
        test(`${op}: ThighL, EXP_L1_Brow by name, Head.01 by place; the far side's weights land on the other side's joints`, () => {
            const id = riggedBody()
            const out = run(id, { op, axis: "x", side: "+" })
            expect(out.pairs).toEqual({ byName: 4, byPosition: 2, centre: 1, unpaired: 1, unpairedNames: ["Stray"], tolerance: out.pairs!.tolerance })
            expect(out.pairs!.tolerance).toBeCloseTo(0.0015, 6)
            expect(out.label).toContain("1 joint unpaired")
            const names = ["Spine", "ThighL", "ThighR", "EXP_L1_Brow", "EXP_R1_Brow", "Head.01", "Head.02", "Stray"]
            let far = 0
            for (const v of magerie.mesh!.elements(id)!.verts) {
                if (v.co[0] >= -1e-6) continue
                const w = v.weights!.map(([j, x]) => `${names[j]} ${x.toFixed(1)}`).sort()
                expect(w).toEqual(["EXP_R1_Brow 0.3", "Head.02 0.3", "ThighR 0.4"])
                far++
            }
            expect(far).toBeGreaterThan(0)
        })
    }
})

describe("Symmetrize with a face selection touches only the selection, and never a hidden part", () => {
    afterEach(() => {
        for (const id of created.splice(0)) magerie.mesh!.release(id)
    })

    test("a strap outside the selection and a hidden helmet keep their points a hair off the plane; the selection's own is snapped", () => {
        const id = made()
        run(id, { op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
        const b = magerie.mesh!.info(id)!.bounds!
        run(id, { op: "transform", translate: [0, 0, 0].map((_, a) => -(b.min[a] + b.max[a]) / 2) as [number, number, number] })
        const body = magerie.mesh!.elements(id)!
        run(id, { op: "part", part: 1, faces: body.faces.map(f => f.id) })
        // One centre point of the body 0.5 mm off the plane.
        const centre = body.verts.find(v => Math.abs(v.co[0]) < 1e-6 && v.co[1] > 0.4 && Math.abs(v.co[2]) < 1e-6)!
        run(id, { op: "transform", verts: [centre.id], translate: [0.0005, 0, 0] })
        const quad = (y: number) => [[0.0005, y, 0], [1, y, 0], [1, y + 1, 0], [0.0005, y + 1, 0]] as [number, number, number][]
        const strap = run(id, { op: "build", verts: quad(2), faces: [[0, 1, 2, 3]] }).made
        run(id, { op: "part", part: 2, faces: strap.faces })
        const helmet = run(id, { op: "build", verts: quad(4), faces: [[0, 1, 2, 3]] }).made
        run(id, { op: "part", part: 3, faces: helmet.faces })
        run(id, { op: "parts", set: [{ part: 1, name: "Body" }, { part: 2, name: "Strap" }, { part: 3, name: "Helmet", visible: false }] })
        const co = new Map(magerie.mesh!.elements(id)!.verts.map(v => [v.id, v.co]))
        const plusFaces = body.faces.filter(f => f.verts.reduce((s, v) => s + co.get(v)![0], 0) / f.verts.length > 0).map(f => f.id)
        // The helmet is hidden, so naming its face does not put it in the selection.
        const out = run(id, { op: "symmetrize", axis: "x", side: "+", faces: [...plusFaces, ...helmet.faces] })
        expect(out.symmetrize!.snapped).toBe(1)
        const after = new Map(magerie.mesh!.elements(id)!.verts.map(v => [v.id, v.co]))
        expect(after.get(centre.id)![0]).toBe(0)
        for (const v of [...strap.verts, ...helmet.verts]) expect(after.get(v)).toEqual(co.get(v))
    })
})

describe("trisToQuads with symmetry: a pair and its mirror together or neither", () => {
    afterEach(() => {
        for (const id of created.splice(0)) magerie.mesh!.release(id)
    })

    test("a copy of a corner at one place (another part's point) does not let one side join alone", () => {
        const id = made()
        // Another part's triangle, made first, with a point at the -X square's corner.
        run(id, { op: "build", verts: [[-2, 1, 0], [-3, 1, 0], [-3, 2, 0]], faces: [[0, 2, 1]] })
        // Two squares mirrored across X, each cut along its mirrored diagonal.
        run(id, { op: "build", verts: [[1, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0]], faces: [[0, 1, 2], [0, 2, 3]] })
        run(id, { op: "build", verts: [[-1, 0, 0], [-2, 0, 0], [-2, 1, 0], [-1, 1, 0]], faces: [[0, 2, 1], [0, 3, 2]] })
        const out = run(id, { op: "trisToQuads", symmetry: "x" })
        expect(out.quads).toEqual({ joined: 2, left: 1 })
        const quads = magerie.mesh!.elements(id)!.faces.filter(f => f.verts.length === 4).length
        expect(quads).toBe(2)
    })
})

describe("a .glb of our own comes back as it went out", () => {
    afterEach(() => {
        for (const id of created.splice(0)) magerie.mesh!.release(id)
    })

    test("quads stay quads, and a vertex is welded where it was one and only there, across parts too", () => {
        const id = made()
        run(id, { op: "primitive", shape: "cube" })
        run(id, { op: "uv", projection: "box" })
        const cube = magerie.mesh!.elements(id)!
        run(id, { op: "part", part: 1, faces: cube.faces.map(f => f.id) })
        const corner = cube.verts.reduce((a, v) => (v.co[0] + v.co[1] + v.co[2] > a.co[0] + a.co[1] + a.co[2] ? v : a))
        const [x, y, z] = corner.co
        // A patch with its own vertex at the cube's corner: two vertices at one place.
        const patch = run(id, { op: "build", verts: [[x, y, z], [x + 1, y, z], [x + 1, y + 1, z], [x, y + 1, z]], faces: [[0, 1, 2, 3]] }).made
        run(id, { op: "part", part: 2, faces: patch.faces })
        // A fin sharing the cube's own corner: one vertex in two parts.
        const fin = run(id, { op: "build", verts: [[x, y + 1, z + 1], [x, y, z + 1]], faces: [[2, 1, 0]], join: [corner.id] }).made
        run(id, { op: "part", part: 3, faces: fin.faces })
        run(id, { op: "parts", set: [{ part: 1, name: "Body" }, { part: 2, name: "Patch" }, { part: 3, name: "Fin", visible: false }] })
        // A file carries what shows by default (Set as Default), not what the view shows now.
        run(id, { op: "parts", setDefault: true })
        const before = magerie.mesh!.elements(id)!
        const corners = (el: typeof before) => el.faces.map(f => f.verts.length).sort()

        const glb = magerie.mesh!.toGlb(id, "Body")!
        const back = made()
        run(back, { op: "import", data: magerie.crypto.base64Encode(glb.bytes) })
        const after = magerie.mesh!.elements(back)!
        expect(corners(after)).toEqual(corners(before))
        expect(after.verts.length).toBe(before.verts.length)
        expect(magerie.mesh!.info(back)!.parts!.map(p => [p.name, p.visible])).toEqual([["Body", true], ["Patch", true], ["Fin", false]])
        // As many vertices at the corner's place as went out: two.
        const at = (el: typeof before) => el.verts.filter(v => v.co.every((c, k) => Math.abs(c - corner.co[k]) < 1e-6)).length
        expect(at(after)).toBe(2)
        const c = magerie.mesh!.check(back, undefined, true)!
        const c0 = magerie.mesh!.check(id, undefined, true)!
        expect([c.open, c.nonManifold, c.welded.open]).toEqual([c0.open, c0.nonManifold, c0.welded.open])
        // Another reader sees triangles: the file's own count says so.
        expect(glb.triangles).toBe(6 * 2 + 2 + 1)
    })
})

/** The MCP server over a board of Mesh nodes, wired as the app wires it
 *  (app/useMCPServer: meshOps through meshStep, peekHistory from the log). */
function board(ids: string[]) {
    const graph: Graph = { nodes: ids.map((id, i) => createGraphNode({ type: "mesh", x: i * 400, y: 0, id, label: id })), connections: [] }
    const log = new ActionLog()
    const step = (a: { scope: string; label: string } | null) => a ? { scope: a.scope, label: a.label } : null
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        peekHistory: () => ({ undo: step(log.peekUndo()), redo: step(log.peekRedo()) }),
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        meshOps: (nodeId, ops) => meshStep(log, nodeId, ops),
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let n = 1
    const call = (name: string, args: Record<string, unknown>) => {
        const res = server.handleMessage({ jsonrpc: "2.0", id: n++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse
        const r = res.result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown> }
        return { isError: r.isError === true, text: r.content.map(c => c.text).join("\n"), data: r.structuredContent ?? {} }
    }
    const faces = (id: string) => magerie.mesh!.info(meshForNode(id)!)!.faces
    return { log, call, faces }
}

describe("undo_redo keeps to one node", () => {
    afterEach(() => releaseAllMeshes())

    test("a node's undo never undoes another node's call: it refuses, naming whose step is next", () => {
        const b = board(["a", "b"])
        // Each node starts as a Cube; each call cuts it into 12 triangles.
        expect(b.call("mesh", { nodeId: "a", ops: [{ op: "triangulate" }] }).isError).toBe(false)
        expect(b.call("mesh", { nodeId: "b", ops: [{ op: "triangulate" }] }).isError).toBe(false)
        expect(b.faces("a")).toBe(12)
        expect(b.faces("b")).toBe(12)
        // a's undo: b's call is next, so nothing runs.
        const refused = b.call("undo_redo", { direction: "undo", nodeId: "a" })
        expect(refused.isError).toBe(true)
        expect(refused.text).toContain("node b's")
        expect(b.faces("a")).toBe(12)
        expect(b.faces("b")).toBe(12)
        // b's own undo runs, and stops at a's step though more were asked.
        const ofB = b.call("undo_redo", { direction: "undo", nodeId: "b", steps: 5 })
        expect(ofB.isError).toBe(false)
        expect(ofB.data.stepsApplied).toBe(1)
        expect((ofB.data.stoppedAt as { scope: string }).scope).toBe("node:a")
        expect(b.faces("b")).toBe(6)
        expect(b.faces("a")).toBe(12)
        // Now a's undo runs: its whole call, one step.
        const ofA = b.call("undo_redo", { direction: "undo", nodeId: "a" })
        expect(ofA.data.stepsApplied).toBe(1)
        expect(b.faces("a")).toBe(6)
        // Redo keeps to the node the same way: a's step is next, so b's redo refuses.
        expect(b.call("undo_redo", { direction: "redo", nodeId: "b" }).isError).toBe(true)
        expect(b.call("undo_redo", { direction: "redo", nodeId: "a" }).data.stepsApplied).toBe(1)
        expect(b.faces("a")).toBe(12)
        // Without nodeId it is the board's undo, as before.
        expect(b.call("undo_redo", { direction: "undo" }).data.stepsApplied).toBe(1)
        expect(b.faces("a")).toBe(6)
        expect(b.faces("b")).toBe(6)
    })
})

describe("the mesh tool answers each op's counts", () => {
    afterEach(() => releaseAllMeshes())

    test("results carries each op's label and counts: triangulate, trisToQuads, snapSymmetry", () => {
        const graph: Graph = { nodes: [createGraphNode({ type: "mesh", x: 0, y: 0, id: "box", label: "Box" })], connections: [] }
        const log = new ActionLog()
        const refs: MCPAppRefs = {
            getGraph: () => graph,
            getDocumentName: () => "Board",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => null,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => { log.undo() },
            redo: () => { log.redo() },
            getCanUndo: () => log.getState().canUndo,
            getCanRedo: () => log.getState().canRedo,
            meshOps: (nodeId, ops) => meshStep(log, nodeId, ops),
        }
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 1, method: "tools/call",
            params: { name: "mesh", arguments: { nodeId: "box", ops: [
                { op: "primitive", shape: "cube" },
                { op: "triangulate" },
                { op: "trisToQuads" },
                { op: "transform", translate: [0.0005, 0, 0] },
                { op: "snapSymmetry", axis: "x", tolerance: 0.01 },
            ] } },
        } as JSONRPCRequest) as JSONRPCResponse
        const data = (res.result as { structuredContent: MeshEditResult }).structuredContent
        expect(data.success).toBe(true)
        expect(data.results.map(r => r.op)).toEqual(["primitive", "triangulate", "trisToQuads", "transform", "snapSymmetry"])
        expect(data.results[1].triangulated).toEqual({ faces: 6, triangles: 12 })
        expect(data.results[2].quads).toEqual({ joined: 6, left: 0 })
        expect(data.results[4].snapped).toBe(8)
        expect(data.results[4].largest!).toBeCloseTo(0.0005, 6)
        expect(typeof data.results[4].label).toBe("string")
    })
})
