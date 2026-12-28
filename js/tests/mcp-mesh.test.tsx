// The agent's mesh verbs (docs/design/3d-mesh.md section 15, phase 1): the
// `mesh` tool runs a Mesh node's ops through the real server as ONE step in
// the document's undo log (node-graph meshStep, the app's wiring), stops at
// the first op the engine refuses, refuses a node that is no Mesh node, and
// the mesh resource reads counts, origin and, with ?full, every element.
// Phase 2b: the modeling ops go through the same call.

import { describe, test, expect, afterEach, scratchFolder, removeScratchFolder } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs, MeshEditResult, MeshSnapshot } from "../src/mcp/types"
import { ActionLog } from "../src/actions"
import { createGraphNode, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { listSkeletonMaps, listSkeletonTemplates, meshForNode, peekMeshForNode, releaseAllMeshes, settingsWithTemplate } from "../src/mesh"
import type { SkeletonTemplate } from "../src/mesh"
import type { MeshPoseCheck } from "../src/magerie"
import { loadAssetImage } from "../src/nodes"
import { createMockContext, createMockGPU } from "./test-helpers"

interface World {
    log: ActionLog
    call: (args: Record<string, unknown>) => { isError?: boolean; text: string; data: MeshEditResult }
    read: (uri: string) => MeshSnapshot & { error?: string }
    /** The mesh tool's description, as tools/list gives it. */
    description: () => string
}

function world(more: Partial<MCPAppRefs> = {}): World {
    const graph: Graph = {
        nodes: [
            createGraphNode({ type: "mesh", x: 0, y: 0, id: "tower", label: "Tower" }),
            createGraphNode({ type: "noise", x: 400, y: 0, id: "noise-1" }),
            createGraphNode({ type: "mesh", x: 0, y: 400, id: "tower-before", label: "Tower before" }),
        ],
        connections: [],
    }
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
        ...more,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const request = (method: string, params: Record<string, unknown>) =>
        server.handleMessage({ jsonrpc: "2.0", id: id++, method, params } as JSONRPCRequest) as JSONRPCResponse
    return {
        log,
        call: (args) => {
            const r = request("tools/call", { name: "mesh", arguments: args }).result as {
                isError?: boolean; content: Array<{ text: string }>; structuredContent?: MeshEditResult
            }
            return { isError: r.isError, text: r.content[0]?.text ?? "", data: r.structuredContent as MeshEditResult }
        },
        read: (uri) => JSON.parse((request("resources/read", { uri }).result as { contents: Array<{ text: string }> }).contents[0].text),
        description: () => {
            const tools = (request("tools/list", {}).result as { tools: Array<{ name: string; description: string }> }).tools
            return tools.find(t => t.name === "mesh")!.description
        },
    }
}

const hashOf = (nodeId: string) => magerie.mesh!.info(meshForNode(nodeId)!)!.hash

describe("mcp mesh tool", () => {
    afterEach(() => releaseAllMeshes())

    test("a call's ops are one undo step, and the reply carries the mesh after them", () => {
        const w = world()
        const cube = hashOf("tower")
        const firstVert = magerie.mesh!.elements(meshForNode("tower")!)!.verts[0].id
        const r = w.call({
            nodeId: "tower",
            ops: [
                { op: "transform", verts: [firstVert], translate: [0, 0.5, 0] },
                { op: "transform", translate: [2, 0, 0] },
            ],
        })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        expect(`${r.data.opsApplied} ops, ${r.data.undoSteps} step`).toBe("2 ops, 1 step")
        expect(r.data.mesh!.origin).toEqual({ kind: "edited" })
        expect(r.data.mesh!.bounds!.min[0]).toBeCloseTo(1.5, 4)
        expect(r.data.mesh!.hash === cube ? "unchanged" : "changed").toBe("changed")
        // One undo takes both back: the cube, still a primitive.
        expect(w.log.getActionsByScope("node:tower").map(a => a.kind)).toEqual(["mesh-edit", "mesh-edit"])
        w.log.undo()
        expect(hashOf("tower")).toBe(cube)
        expect(magerie.mesh!.info(peekMeshForNode("tower")!)!.origin).toMatchObject({ kind: "primitive", shape: "cube" })
        expect(w.log.getState().canUndo).toBe(false)
    })

    test("the modeling ops run through it: an extrude, then a bevel of an edge it made, as one step", () => {
        const w = world()
        const cube = hashOf("tower")
        const el = magerie.mesh!.elements(meshForNode("tower")!)!
        const co = new Map(el.verts.map(v => [v.id, v.co]))
        const top = el.faces.find(f => f.verts.every(v => co.get(v)![1] > 0.49))!.id
        const first = w.call({ nodeId: "tower", ops: [{ op: "extrude", faces: [top], distance: 0.5 }] })
        expect(first.isError === true ? first.text : "ok").toBe("ok")
        const wall = first.data.made.edges[0]
        const r = w.call({ nodeId: "tower", ops: [{ op: "bevel", edges: [wall], width: 0.05 }] })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        // Still closed and valid, with the chamfer (and a corner where four edges met).
        const m = r.data.mesh!
        const info = magerie.mesh!.info(meshForNode("tower")!)!
        expect(`euler ${m.vertices - m.edges + m.faces} valid=${info.valid}`).toBe("euler 2 valid=true")
        expect(m.faces).toBeGreaterThan(first.data.mesh!.faces)
        expect(w.log.getActionsByScope("node:tower").length).toBe(2)
        w.log.undo()
        w.log.undo()
        expect(hashOf("tower")).toBe(cube)
        // The agent learns them from the tool itself.
        const d = w.description()
        for (const op of ["extrude", "inset", "bevel", "loopCut", "merge", "bridge", "dissolve", "delete"]) {
            expect(d.includes(`op:"${op}"`) ? op : `no ${op} in the description`).toBe(op)
        }
    })

    test("a primitive replace reports the new ids by kind", () => {
        const w = world()
        const r = w.call({ nodeId: "tower", op: { op: "primitive", shape: "cylinder", settings: { segments: 12 } } })
        expect(`${r.data.made.faces.length} faces made, mesh ${r.data.mesh!.faces}`).toBe("14 faces made, mesh 14")
        expect(r.data.made.verts.length).toBe(r.data.mesh!.vertices)
        expect(r.data.mesh!.origin).toMatchObject({ kind: "primitive", shape: "cylinder" })
    })

    test("a selection alone is no undo step", () => {
        const w = world()
        const face = magerie.mesh!.elements(meshForNode("tower")!)!.faces[2].id
        const r = w.call({ nodeId: "tower", op: { op: "select", faces: [face] } })
        // Liveness: the selection took.
        expect(r.data.mesh!.selected.faces).toEqual([face])
        expect(r.data.undoSteps).toBe(0)
        expect(w.log.getState().canUndo).toBe(false)
    })

    test("it stops at the first op the engine refuses; the ones before stay, as one step", () => {
        const w = world()
        const cube = hashOf("tower")
        const r = w.call({ nodeId: "tower", ops: [{ op: "primitive", shape: "torus" }, { op: "explode" }, { op: "clear" }] })
        expect(r.isError === true ? "error result" : "partial result").toBe("partial result")
        expect(r.data.success).toBe(false)
        expect(r.data.opsApplied).toBe(1)
        expect(r.data.error).toContain("Op 1 (explode)")
        expect(r.data.mesh!.faces).toBe(288)
        w.log.undo()
        expect(hashOf("tower")).toBe(cube)
    })

    test("it refuses what is no Mesh node or no op, and changes nothing", () => {
        const w = world()
        const cube = hashOf("tower")
        const wrongKind = w.call({ nodeId: "noise-1", op: { op: "clear" } })
        expect(`${wrongKind.isError} ${wrongKind.text}`).toBe("true Node noise-1 is a noise, not a Mesh node.")
        const ghost = w.call({ nodeId: "ghost", op: { op: "clear" } })
        expect(`${ghost.isError} ${ghost.text}`).toBe("true Node not found: ghost")
        expect(w.call({ nodeId: "tower", ops: [] }).isError).toBe(true)
        expect(w.call({ nodeId: "tower", ops: [{ shape: "cube" }] }).text).toBe("Op 0 is not an object with a string \"op\".")
        // The twin: the same node takes a real op.
        expect(hashOf("tower")).toBe(cube)
        expect(w.call({ nodeId: "tower", op: { op: "clear" } }).data.mesh!.faces).toBe(0)
        // A non-mesh node never got a mesh made for it.
        expect(peekMeshForNode("noise-1")).toBe(undefined)
    })
})

describe("mcp mesh resource", () => {
    afterEach(() => releaseAllMeshes())

    test("a node never shown reads as the Cube it starts as", () => {
        const w = world()
        const m = w.read("magerie://window/main/mesh/tower")
        expect(`${m.vertices}/${m.edges}/${m.faces} ${m.origin.kind}`).toBe("8/12/6 primitive")
        // On the ground, not half under it, and still the Cube.
        expect(m.bounds).toEqual({ min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] })
        expect(m.elements).toBe(undefined)
    })

    test("?full adds every element by id", () => {
        const w = world()
        const m = w.read("magerie://window/main/mesh/tower?full")
        expect(`${m.elements!.verts.length} ${m.elements!.edges.length} ${m.elements!.faces.length}`).toBe("8 12 6")
        const ids = new Set(m.elements!.verts.map(v => v.id))
        expect(m.elements!.faces.every(f => f.verts.length === 4 && f.verts.every(v => ids.has(v)))).toBe(true)
    })

    test("a node that is no Mesh node reads as an error", () => {
        const w = world()
        expect(w.read("magerie://window/main/mesh/noise-1").error).toContain("not a Mesh node")
    })

    test("?poses counts a rigged mesh's weight faults through a template's stock poses", () => {
        const w = world()
        expect(w.read("magerie://window/main/mesh/tower?poses").error).toContain("no skeleton or no weights")
        expect(w.read("magerie://window/main/mesh/tower?poses&template=nope").error).toContain("No skeleton template nope")
        const ids = w.read("magerie://window/main/mesh/tower?full").elements!.verts.map(v => v.id)
        const humanoid = listSkeletonTemplates().find(t => t.id === "humanoid")!
        w.call({ nodeId: "tower", ops: [
            { op: "skeletonTemplate", joints: humanoid.joints, height: 1 },
            { op: "weights", verts: ids, weights: [["chest", 1]] },
        ] })
        const read = w.read("magerie://window/main/mesh/tower?poses") as unknown as { poses: { name: string }[]; rest: { unweighted: number }; faults: number }
        expect(read.poses.map(p => p.name)).toEqual(["Arms up", "Reach forward", "Squat", "Blink", "Open jaw", "Twist arms and legs", "Twist and look", "Look 30", "Look 60", "Nod", "Tilt", "Fists"])
        expect(read.rest.unweighted).toBe(0)
        expect(typeof read.faults).toBe("number")
    })

    test("?poses reads the template a skeleton carries by its file's name, and on a body's own skeleton skips the poses it cannot turn but still answers its rest", () => {
        const w = world()
        const ids = w.read("magerie://window/main/mesh/tower?full").elements!.verts.map(v => v.id)
        // Before a conform: the body's own skeleton, none of the Humanoid's joints.
        w.call({ nodeId: "tower", ops: [
            { op: "skeleton", joints: [{ name: "Bip_Pelvis", at: [0, 0.5, 0] }, { name: "Bip_Head", parent: "Bip_Pelvis", at: [0, 0.9, 0] }] },
            { op: "weights", verts: ids, weights: [["Bip_Pelvis", 1]] },
        ] })
        const before = w.read("magerie://window/main/mesh/tower?poses&template=humanoid") as unknown as MeshPoseCheck
        expect(before.rest.unweighted).toBe(0)
        expect(before.poses).toEqual([])
        expect(before.skipped.length).toBe(12)
        expect(before.skipped[0].missing.length > 0).toBe(true)
        // A skeleton from a template file of the person's own carries it.
        const humanoid = listSkeletonTemplates().find(t => t.id === "humanoid")!
        const own: SkeletonTemplate = {
            ...humanoid, id: "file:my-body.json", name: "My body", file: "/somewhere/my-body.json",
            poses: [{ name: "Wave", turns: { "arm.L": [0, 0, 40] } }, { name: "Tail up", turns: { tail: [30, 0, 0] } }],
        }
        w.call({ nodeId: "tower", ops: [
            { op: "skeletonTemplate", joints: humanoid.joints, height: 1, replace: true, settings: settingsWithTemplate(undefined, own) },
            { op: "weights", verts: ids, weights: [["chest", 1]] },
        ] })
        const read = w.read("magerie://window/main/mesh/tower?poses&template=my-body") as unknown as MeshPoseCheck
        expect(read.poses.map(p => p.name)).toEqual(["Wave"])
        expect(read.skipped).toEqual([{ name: "Tail up", missing: ["tail"], missingCount: 1 }])
        // Named nothing: the carried one.
        expect((w.read("magerie://window/main/mesh/tower?poses") as unknown as MeshPoseCheck).poses.map(p => p.name)).toEqual(["Wave"])
        expect(w.read("magerie://window/main/mesh/tower?poses&template=other").error).toContain("my-body (carried)")
    })

    test("the mesh tool answers a conformSkeleton op's report", () => {
        const w = world()
        const ids = w.read("magerie://window/main/mesh/tower?full").elements!.verts.map(v => v.id)
        w.call({ nodeId: "tower", ops: [
            { op: "skeleton", joints: [{ name: "mixamorig_Hips", at: [0, 0.5, 0] }, { name: "mixamorig_Head", parent: "mixamorig_Hips", at: [0, 0.9, 0] }] },
            { op: "weights", verts: ids, weights: [["mixamorig_Hips", 1]] },
        ] })
        const humanoid = listSkeletonTemplates().find(t => t.id === "humanoid")!
        const mixamo = listSkeletonMaps().find(m => m.id === "mixamo")!
        // A raw op (no settings) with a template of a person's own: the
        // skeleton carries it under its name, and ?poses finds it by the
        // name as a slug or as given.
        const r = w.call({ nodeId: "tower", op: { op: "conformSkeleton", template: { name: "My Studio humanoid", joints: humanoid.joints, orient: humanoid.orient, poses: humanoid.poses }, map: { prefix: mixamo.prefix, joints: mixamo.joints } } })
        expect(r.data.success).toBe(true)
        expect(r.data.conform!.fit.mapped).toBe(2)
        expect(r.data.mesh!.skeleton!.length).toBe(78)
        const read = w.read("magerie://window/main/mesh/tower?poses&template=my-studio-humanoid") as unknown as MeshPoseCheck & { error?: string }
        expect(read.error).toBe(undefined)
        expect(read.poses.length + read.skipped.length).toBe(humanoid.poses.length)
    })

    test("?poses headless: a raw op's template with no poses takes the shipped ones that fit (posesFrom); &before=<node>&map=<report.from> says which faults the conform added; &floor and &hidden as Pose Check's (no door for before)", () => {
        const w = world()
        const ids = w.read("magerie://window/main/mesh/tower?full").elements!.verts.map(v => v.id)
        w.call({ nodeId: "tower", ops: [
            { op: "skeleton", joints: [{ name: "mixamorig_Hips", at: [0, 0.5, 0] }, { name: "mixamorig_Head", parent: "mixamorig_Hips", at: [0, 0.9, 0] }] },
            { op: "weights", verts: ids, weights: [["mixamorig_Hips", 1]] },
        ] })
        // The body as it was, on another Mesh node.
        const engine = magerie.mesh!
        expect(engine.load(meshForNode("tower-before")!, engine.toBytes(meshForNode("tower")!)!)).toBeTruthy()
        const humanoid = listSkeletonTemplates().find(t => t.id === "humanoid")!
        const mixamo = listSkeletonMaps().find(m => m.id === "mixamo")!
        const r = w.call({ nodeId: "tower", op: { op: "conformSkeleton", template: { name: "Game humanoid", joints: humanoid.joints, orient: humanoid.orient }, map: { prefix: mixamo.prefix, joints: mixamo.joints } } })
        expect(r.data.success).toBe(true)
        const plain = w.read("magerie://window/main/mesh/tower?poses&template=game-humanoid") as unknown as MeshPoseCheck & { posesFrom?: string; error?: string }
        expect(plain.error).toBe(undefined)
        expect(plain.posesFrom).toBe("humanoid")
        expect(plain.poses.length).toBe(humanoid.poses.length)
        const from = r.data.conform!.from
        expect(Object.keys(from).length > 0).toBe(true)
        const uri = `magerie://window/main/mesh/tower?poses&template=game-humanoid&before=tower-before&map=${encodeURIComponent(JSON.stringify(from))}&floor=0.25&hidden=true`
        const compared = w.read(uri) as unknown as MeshPoseCheck & { error?: string }
        expect(compared.error).toBe(undefined)
        expect(compared.floor).toBe(0.25)
        expect(compared.hidden).toBe(true)
        for (const p of compared.poses) {
            expect(typeof p.added!.vertices).toBe("number")
            expect(typeof p.before!.vertices).toBe("number")
        }
        console.log(`poses headless: ${compared.poses.map(p => `${p.name} +${p.added!.vertices}/${p.before!.vertices}`).join(", ")}`)
        // Refusals say what is wanted.
        expect(w.read("magerie://window/main/mesh/tower?poses&before=tower-before").error).toContain("before needs &map=")
        expect(w.read("magerie://window/main/mesh/tower?poses&before=tower-before&map=%7Bnot").error).toContain("map is not URL-encoded JSON")
        expect(w.read("magerie://window/main/mesh/tower?poses&before=noise-1&map=%7B%7D").error).toContain("before: ")
        expect(w.read("magerie://window/main/mesh/tower?poses&floor=high").error).toContain("floor is a number")
    })
})

// File out (docs/design/3d-pipeline.md, rung 1): {op:"export"} writes the
// mesh as a binary glTF file a game engine loads. Read back here byte by
// byte: the container, the counts, and every triangle facing out.
describe("mcp mesh export", () => {
    const dir = scratchFolder("magerie-mesh-export-test")
    afterEach(() => {
        releaseAllMeshes()
        removeScratchFolder(dir)
    })

    type Exported = { filePath: string; bytes: number; vertices: number; triangles: number }
    const exported = (data: MeshEditResult) => (data as unknown as { exported: Exported[] }).exported

    /** A .glb's JSON, and its accessors read out of the binary chunk. */
    function readGlb(path: string) {
        const file = magerie.fs.readFileBuffer(path)
        if (!file.ok) throw new Error(file.error.message)
        const view = new DataView(file.value)
        const jsonLength = view.getUint32(12, true)
        const json = JSON.parse(String.fromCharCode(...new Uint8Array(file.value, 20, jsonLength))) as {
            asset: { version: string }
            nodes: Array<{ name: string; mesh: number }>
            meshes: Array<{ primitives: Array<{ attributes: { POSITION: number; NORMAL: number }; indices: number }> }>
            accessors: Array<{ bufferView: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] }>
            bufferViews: Array<{ byteOffset: number; byteLength: number }>
            buffers: Array<{ byteLength: number }>
        }
        const binAt = 20 + jsonLength + 8
        const floats = (accessor: number) => {
            const a = json.accessors[accessor], at = binAt + json.bufferViews[a.bufferView].byteOffset
            return Array.from({ length: a.count * 3 }, (_, i) => view.getFloat32(at + i * 4, true))
        }
        const prim = json.meshes[0].primitives[0]
        const ia = json.accessors[prim.indices], iAt = binAt + json.bufferViews[ia.bufferView].byteOffset
        const indices = Array.from({ length: ia.count }, (_, i) => ia.componentType === 5123 ? view.getUint16(iAt + i * 2, true) : view.getUint32(iAt + i * 4, true))
        return {
            json,
            magic: view.getUint32(0, true), version: view.getUint32(4, true), length: view.getUint32(8, true), fileBytes: file.value.byteLength,
            jsonLength, binLength: view.getUint32(20 + jsonLength, true),
            positions: floats(prim.attributes.POSITION), normals: floats(prim.attributes.NORMAL), indices, indexType: ia.componentType,
        }
    }

    test("a cube is a valid .glb: 24 corners, 12 triangles, every one facing out; the mesh and undo untouched", () => {
        const w = world()
        const cube = hashOf("tower")
        const path = magerie.fs.join(dir, "tower.glb")
        magerie.fs.mkdir(dir, true)
        const r = w.call({ nodeId: "tower", op: { op: "export", filePath: path } })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        expect(`${r.data.opsApplied} ops, ${r.data.undoSteps} step`).toBe("0 ops, 0 step")
        const out = exported(r.data)[0]
        expect(`${out.vertices} vertices, ${out.triangles} triangles`).toBe("24 vertices, 12 triangles")
        expect(r.data.mesh!.hash).toBe(cube)
        expect(w.log.getState().canUndo).toBe(false)

        const g = readGlb(path)
        expect(`${g.magic.toString(16)} v${g.version}`).toBe("46546c67 v2")
        expect(g.length).toBe(g.fileBytes)
        expect(out.bytes).toBe(g.fileBytes)
        expect(g.jsonLength % 4).toBe(0)
        expect(g.binLength).toBe(g.json.buffers[0].byteLength)
        expect(g.json.asset.version).toBe("2.0")
        expect(g.json.nodes[0].name).toBe("Tower")
        expect(g.indexType).toBe(5123)
        expect(g.json.accessors[0].min).toEqual([-0.5, 0, -0.5])
        expect(g.json.accessors[0].max).toEqual([0.5, 1, 0.5])
        expect(g.indices.length).toBe(36)
        // Counter-clockwise from outside: each triangle's own normal agrees
        // with the normal stored at its corners, and points away from the centre.
        let facingOut = 0
        for (let t = 0; t < g.indices.length; t += 3) {
            const [a, b, c] = [0, 1, 2].map(k => g.positions.slice(g.indices[t + k] * 3, g.indices[t + k] * 3 + 3))
            const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
            const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
            const stored = g.normals.slice(g.indices[t] * 3, g.indices[t] * 3 + 3)
            const withStored = n[0] * stored[0] + n[1] * stored[1] + n[2] * stored[2]
            // The centre is half a metre up: the cube rests on the ground.
            const awayFromCentre = n[0] * a[0] + n[1] * (a[1] - 0.5) + n[2] * a[2]
            if (withStored > 0 && awayFromCentre > 0) facingOut++
        }
        expect(facingOut).toBe(12)
    })

    test("an export read back by import: the same faces and UVs, its quads quads again, one undo step, refusals in words", () => {
        const w = world()
        const path = magerie.fs.join(dir, "round.glb")
        magerie.fs.mkdir(dir, true)
        const out = w.call({ nodeId: "tower", ops: [{ op: "transform", translate: [0, 2, 0] }, { op: "export", filePath: path }] })
        expect(out.isError === true ? out.text : "ok").toBe("ok")
        const before = hashOf("tower")
        w.call({ nodeId: "tower", op: { op: "clear" } })
        const r = w.call({ nodeId: "tower", op: { op: "import", filePath: path } })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        expect(`${r.data.opsApplied} ops, ${r.data.undoSteps} step`).toBe("1 ops, 1 step")
        // The cube's 24 split corners are 8 vertices again, and its 12
        // triangles its 6 quads (the file's own extras; another reader sees triangles).
        const m = r.data.mesh!
        expect(`${m.vertices} vertices, ${m.faces} faces, ${m.triangles} triangles`).toBe("8 vertices, 6 faces, 12 triangles")
        expect(magerie.mesh!.info(meshForNode("tower")!)!.valid).toBe(true)
        expect(m.bounds).toEqual({ min: [-0.5, 2, -0.5], max: [0.5, 3, 0.5] })
        const el = magerie.mesh!.elements(meshForNode("tower")!)!
        // Each side holds the whole picture, none mirrored.
        const areas = el.faces.map(f => {
            const uv = f.uvs!
            let twice = 0
            for (let i = 0; i < uv.length; i++) {
                const [a, b] = [uv[i], uv[(i + 1) % uv.length]]
                twice += a[0] * b[1] - b[0] * a[1]
            }
            return Math.round(twice / 2 * 1000) / 1000
        })
        expect(areas).toEqual(new Array(6).fill(1))
        // Its own export is the first file's surface again.
        const again = magerie.fs.join(dir, "again.glb")
        const second = w.call({ nodeId: "tower", op: { op: "export", filePath: again } })
        expect(`${exported(second.data)[0].vertices} vertices, ${exported(second.data)[0].triangles} triangles`).toBe("24 vertices, 12 triangles")
        w.log.undo()
        expect(magerie.mesh!.info(meshForNode("tower")!)!.faces).toBe(0)
        w.log.undo()
        expect(hashOf("tower")).toBe(before)

        expect(w.call({ nodeId: "tower", op: { op: "import" } }).text).toContain("needs filePath")
        expect(w.call({ nodeId: "tower", op: { op: "import", filePath: magerie.fs.join(dir, "missing.glb") } }).isError).toBe(true)
        const junk = magerie.fs.join(dir, "junk.glb")
        magerie.fs.writeFileBuffer(junk, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]).buffer as ArrayBuffer)
        expect(w.call({ nodeId: "tower", op: { op: "import", filePath: junk } }).text).toContain("not a .glb file")
        expect(hashOf("tower")).toBe(before)
    })

    test("an import brings the file's base colour picture: an Image node, through a Material node, into the material input", () => {
        // A 1 by 1 PNG, as a file's bytes.
        const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 252, 207, 192, 80, 15, 0, 4, 133, 1, 128, 132, 169, 140, 33, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])
        magerie.fs.mkdir(dir, true)
        const source = magerie.mesh!.create()!
        magerie.mesh!.apply(source, { op: "primitive", shape: "cube" })
        const textured = magerie.mesh!.toGlb(source, "Crate", png)!
        expect(textured.textured).toBe(true)
        const plain = magerie.mesh!.toGlb(source, "Crate")!
        magerie.mesh!.release(source)
        // The engine reads the picture back as the file it was.
        const read = magerie.mesh!.glbPicture(textured.bytes)!
        expect(read.extension).toBe("png")
        expect(Array.from(new Uint8Array(read.bytes))).toEqual(Array.from(png))
        expect(magerie.mesh!.glbPicture(plain.bytes)).toBe(null)
        expect(magerie.mesh!.glbPicture(new Uint8Array([1, 2, 3]))).toBe(null)

        const paintedPath = magerie.fs.join(dir, "painted.glb"), plainPath = magerie.fs.join(dir, "plain.glb")
        magerie.fs.writeFileBuffer(paintedPath, textured.bytes)
        magerie.fs.writeFileBuffer(plainPath, plain.bytes)
        const actions: Array<Record<string, unknown>> = []
        const embedded: number[][] = []
        // What the board's pass saw: the picture's node runs inside the import, decoding in the pass.
        const passes: string[] = []
        let blocking = false
        const w = world({
            pipeline: {
                getNodeOutput: () => null,
                execute: () => { passes.push(`pass ${actions.length} ${blocking}`) },
                setBlockingAssetLoads: on => { blocking = on },
            },
            dispatchAction: action => { actions.push(blocking ? action as unknown as Record<string, unknown> : { type: "late" }) },
            // The document takes the file's bytes while the file is there.
            embedFile: path => {
                const file = magerie.fs.readFileBuffer(path)
                if (!file.ok) return null
                embedded.push(Array.from(new Uint8Array(file.value)))
                return "asset://picture-1"
            },
        })
        const r = w.call({ nodeId: "tower", op: { op: "import", filePath: paintedPath } })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        expect(embedded).toEqual([Array.from(png)])
        expect(actions.map(a => a.type)).toEqual(["addNode", "addNode", "addConnection", "addConnection"])
        // One pass after the four are in, decoding in it; and the switch is off again after.
        expect(passes).toContain("pass 4 true")
        expect(blocking).toBe(false)
        const node = actions[0].node as { id: string; type: string; x: number; label: string; params: { assetRef: string } }
        expect(r.data.picture).toBe(node.id)
        expect(`${node.type} ${node.label} ${node.params.assetRef} ${node.x}`).toBe("image Tower picture asset://picture-1 -600")
        const material = actions[1].node as { id: string; type: string; x: number; label: string }
        expect(r.data.material).toBe(material.id)
        expect(`${material.type} ${material.label} ${material.x}`).toBe("material Tower material -300")
        // The Mesh node's port takes a material, not an image: picture to albedo, material to mesh.
        // In the board's own form, as its drag stores a wire.
        type Wire = { fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }
        const ends = (w: Wire) => [w.fromNodeId, w.fromPortId, w.toNodeId, w.toPortId]
        expect(ends(actions[2].connection as Wire)).toEqual([node.id, `${node.id}-out-image`, material.id, `${material.id}-in-albedo`])
        expect(ends(actions[3].connection as Wire)).toEqual([material.id, `${material.id}-out-material`, "tower", "tower-in-material"])

        // A file with no picture adds nothing.
        actions.length = 0
        const bare = w.call({ nodeId: "tower", op: { op: "import", filePath: plainPath } })
        expect(bare.isError === true ? bare.text : "ok").toBe("ok")
        expect(bare.data.picture).toBe(undefined)
        expect(actions).toEqual([])

        // A node with a material wired in keeps it: the mesh comes in, the
        // picture does not. Both shapes of the wire: bare, and as a wire
        // dragged on the board names the port ("tower-in-material").
        for (const toPortId of ["in-material", "tower-in-material"]) {
            const wired = world({
                dispatchAction: action => { actions.push(action as unknown as Record<string, unknown>) },
                embedFile: () => "asset://picture-2",
                getGraph: () => ({
                    nodes: [createGraphNode({ type: "mesh", x: 0, y: 0, id: "tower", label: "Tower" }), createGraphNode({ type: "noise", x: 400, y: 0, id: "noise-1" })],
                    connections: [{ id: "c1", fromNodeId: "noise-1", fromPortId: "out-image", toNodeId: "tower", toPortId }],
                }),
            })
            const kept = wired.call({ nodeId: "tower", op: { op: "import", filePath: paintedPath } })
            expect(kept.isError === true ? kept.text : "ok").toBe("ok")
            expect(kept.data.mesh!.faces).toBe(6)
            expect(kept.data.picture, toPortId).toBe(undefined)
            expect(actions, toPortId).toEqual([])
        }
    })

    test("an embedded picture is decoded in a tool call's pass, and on a worker in the board's own", async () => {
        const bytes = new Uint8Array([1, 2, 3]).buffer
        const calls: string[] = []
        const { gpu } = createMockGPU({
            loadImageFromBytes: () => { calls.push("now"); return { textureId: "now", width: 1, height: 1 } },
            loadImageFromBytesAsync: async () => { calls.push("worker"); return { textureId: "worker", width: 1, height: 1 } },
        })
        const board = createMockContext({ readAsset: () => bytes })
        expect((await loadAssetImage(gpu, board, "assets/a.png"))!.textureId).toBe("worker")
        const tool = createMockContext({ readAsset: () => bytes, blockingAssetLoads: true })
        expect((await loadAssetImage(gpu, tool, "assets/a.png"))!.textureId).toBe("now")
        expect(calls).toEqual(["worker", "now"])
        // Bytes the document cannot give now: the usual road, not a failure here.
        const missing = createMockContext({ readAsset: () => null, blockingAssetLoads: true })
        expect(await loadAssetImage(gpu, missing, "assets/a.png")).toBe(null)
    })

    test("edits then an export are one undo step, and the file is the mesh after them", () => {
        const w = world()
        const path = magerie.fs.join(dir, "moved.glb")
        magerie.fs.mkdir(dir, true)
        const r = w.call({ nodeId: "tower", ops: [{ op: "transform", translate: [2, 0, 0] }, { op: "export", filePath: path }] })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        expect(`${r.data.opsApplied} ops, ${r.data.undoSteps} step`).toBe("1 ops, 1 step")
        expect(readGlb(path).json.accessors[0].min).toEqual([1.5, 0, -0.5])
    })

    test("an edit after an export, a missing path, a hidden folder, another extension and an empty mesh are each refused in words", () => {
        const w = world()
        magerie.fs.mkdir(dir, true)
        const glb = magerie.fs.join(dir, "x.glb")
        const after = w.call({ nodeId: "tower", ops: [{ op: "export", filePath: glb }, { op: "clear" }] })
        expect(after.text).toContain("Op 1 (clear) comes after an export")
        expect(magerie.fs.exists(glb)).toBe(false)
        expect(w.call({ nodeId: "tower", op: { op: "export" } }).text).toContain("needs filePath")
        expect(w.call({ nodeId: "tower", op: { op: "export", filePath: magerie.fs.join(dir, ".hidden", "x.glb") } }).text).toContain(".hidden")
        expect(w.call({ nodeId: "tower", op: { op: "export", filePath: magerie.fs.join(dir, "x.obj") } }).isError).toBe(true)
        const empty = w.call({ nodeId: "tower", ops: [{ op: "clear" }, { op: "export", filePath: glb }] })
        expect(empty.data.success).toBe(false)
        expect(empty.data.error).toContain("no faces")
        expect(magerie.fs.exists(glb)).toBe(false)
    })
})
