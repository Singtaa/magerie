// The Skeleton wire, Mesh nodes into the Skeleton
// (docs/design/3d-skeleton-wiring.md): the Skeleton takes Mesh 1..16 (a spare
// past the highest wired, as the Scene's Objects), its one output is the
// Character, and that wires into a Scene Object input as one object of all
// its meshes. The Mesh node has no Skeleton input. A Mesh wears one
// Skeleton: wired into a second, it moves, in one step. Bake refuses a
// Character on its Mesh input. Documents from before (schema 2.10.0) turn
// each wire round as they open; the starters open the same (their copies,
// from a private folder: SKELETON_WIRING_STARTERS, with the numbers the
// build before the turn read from them, SKELETON_WIRING_BEFORE).

import React from "react"
import { describe, describeIf, test, expect, skip, optIn, afterEach, beforeEach, mountTestHarness, flushAll, advanceFrames, findText, expectElement, readTexture } from "./framework"
import { getNodeRegistry, wireRules } from "../src/nodes"
import { arePortTypesCompatible, wireTypeError, registerAllNodeTypeSchemas, syncGraphToNativeShadow, getRootGraphHandle } from "../src/graph-model"
import type { Connection } from "../src/graph-model"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { meshForNode, skeletonForNode, releaseAllMeshes, listSkeletonTemplates, SKELETON_MAX_MESHES, skeletonMeshPort, skeletonMeshesChange, skeletonWearers, skeletonWiresMoved, wearSkeleton, wearersOf } from "../src/mesh"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import { encodeNodeOutputToNative, translateNativeOutputToNodeOutput } from "../src/pipeline/nativeOutputCodec"
import { peekSceneForNode, releaseAllScenes, sceneObjectPort } from "../src/scene"
import { migrateDocument, openDocumentForEdit, CURRENT_SCHEMA_VERSION } from "../src/document"
import { restoreMeshes } from "../src/app"
import { planGraphVerb } from "../src/mcp/graphVerbs"
import type { MeshOp } from "../src/magerie"
import { createMockContext } from "./test-helpers"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { connectPorts, dragPortTo, releaseDrag, cancelDrag, getPortCenter, getNodeGraphDebugState } from "./node-graph-utils"

const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): Connection =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

describe("the Skeleton's ports: Mesh nodes in, the Character out", () => {
    test("Mesh 1..16 in, all past the first gated on the count; two outputs, Skeleton and Mesh; the Mesh node has no Skeleton input", () => {
        const def = getNodeRegistry().get("skeleton")!
        expect(SKELETON_MAX_MESHES).toBe(16)
        // The Mesh inputs, then a Skeleton to build on (skeleton-fed-input.test.tsx).
        expect(def.ports.inputs.map(p => `${p.id}:${p.name}:${p.type}`)).toEqual(
            [...Array.from({ length: 16 }, (_, i) => `in-mesh-${i + 1}:Mesh ${i + 1}:mesh`), "in-skeleton:Skeleton:skeleton"])
        const meshes = def.ports.inputs.filter(p => p.type === "mesh")
        expect(meshes[0].visibleWhen).toBeUndefined()
        expect(meshes[1].visibleWhen).toEqual({ param: "meshes", min: 2 })
        expect(meshes[15].visibleWhen).toEqual({ param: "meshes", min: 16 })
        expect(skeletonMeshPort(3)).toBe("in-mesh-3")
        expect(def.ports.outputs).toEqual([{ id: "out-skeleton", name: "Skeleton", type: "skeleton" }, { id: "out-mesh", name: "Mesh", type: "mesh" }])
        const mesh = getNodeRegistry().get("mesh")!
        expect(mesh.ports.inputs.filter(p => p.type === "skeleton")).toEqual([])
        expect(mesh.ports.inputs.some(p => p.id === "in-skeleton")).toBe(false)
    })

    test("the type table keeps a Character to itself (JS and native): only a Scene takes one in a mesh input, below; a mesh never into a Character", () => {
        expect(arePortTypesCompatible("skeleton", "mesh")).toBe(false)
        expect(arePortTypesCompatible("mesh", "skeleton")).toBe(false)
        expect(arePortTypesCompatible("skeleton", "skeleton")).toBe(true)
        const g = magerie.graph!.create()!
        expect(g.arePortTypesCompatible("skeleton", "mesh")).toBe(false)
        expect(g.arePortTypesCompatible("mesh", "skeleton")).toBe(false)
        g.release()
    })

    test("the Mesh inputs show one spare past the highest wired, as the Scene's Objects do", () => {
        const to = (port: string) => ({ toNodeId: "s", toPortId: port })
        expect(skeletonMeshesChange(undefined, [], "s")).toBeNull()
        expect(skeletonMeshesChange(undefined, [to("s-in-mesh-1")], "s")).toEqual({ value: 2 })
        expect(skeletonMeshesChange({ meshes: 2 }, [to("s-in-mesh-1"), to("s-in-mesh-2")], "s")).toEqual({ value: 3 })
        expect(skeletonMeshesChange({ meshes: 4 }, [to("in-mesh-1")], "s")).toEqual({ value: 2 })
        expect(skeletonMeshesChange({ meshes: 3 }, [], "s")).toEqual({ value: undefined })
        // Another node's, and a Scene's own inputs, count for nothing.
        expect(skeletonMeshesChange(undefined, [{ toNodeId: "x", toPortId: "in-mesh-5" }, to("s-in-object-1")], "s")).toBeNull()
        expect(skeletonMeshesChange(undefined, [to(skeletonMeshPort(SKELETON_MAX_MESHES))], "s")).toEqual({ value: SKELETON_MAX_MESHES })
    })

    test("a Skeleton's wearers are the Mesh nodes wired into it, by input number, not by wire order", () => {
        const connections = [
            wire("c3", "cape", "out-mesh", "rig", "in-mesh-3"),
            wire("c1", "body", "out-mesh", "rig", "in-mesh-1"),
            wire("cx", "body", "out-mesh", "stage", "in-object-1"),
            wire("co", "other", "out-mesh", "rig2", "in-mesh-1"),
        ]
        expect(skeletonWearers(connections, "rig")).toEqual(["body", "cape"])
        expect(skeletonWearers(connections, "rig2")).toEqual(["other"])
        expect(skeletonWearers(connections, "stage")).toEqual([])
    })
})

describe("a Mesh wears one Skeleton: wired into a second, it moves", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        releaseAllMeshes()
    })

    test("the rule, pure: the Mesh's wire into another Skeleton goes; its Scene wires and a second Mesh's stay", () => {
        const connections = [
            wire("old", "body", "out-mesh", "a", "in-mesh-1"),
            wire("scene", "body", "out-mesh", "stage", "in-object-1"),
            wire("other", "cape", "out-mesh", "a", "in-mesh-2"),
        ]
        const into = (to: string, port: string) => ({ fromNodeId: "body", fromPortId: "body-out-mesh", toNodeId: to, toPortId: `${to}-${port}` })
        expect(skeletonWiresMoved(connections, into("b", "in-mesh-1")).map(c => c.id)).toEqual(["old"])
        // Into another input of the same Skeleton: the old input empties, as a move.
        expect(skeletonWiresMoved(connections, into("a", "in-mesh-3")).map(c => c.id)).toEqual(["old"])
        // Into a Scene: nothing moves.
        expect(skeletonWiresMoved(connections, into("stage", "in-object-2")).map(c => c.id)).toEqual([])
    })

    test("on the board: the drop moves the Body to the second Skeleton in one step, wears it, and says what it unplugged; one undo puts it back", () => {
        const rig = (id: string, label: string, x: number, y: number) => createGraphNode({ type: "skeleton", id, x, y, label })
        const graph: Graph = {
            nodes: [
                createGraphNode({ type: "mesh", id: "body", x: 60, y: 200, label: "Body" }),
                rig("a", "Rig A", 480, 40),
                rig("b", "Rig B", 480, 420),
            ],
            connections: [wire("w1", "body", "out-mesh", "a", "in-mesh-1")],
            annotations: { strokes: [], paths: [], texts: [] },
        } as Graph
        for (const id of ["a", "b"]) magerie.mesh!.apply(skeletonForNode(id)!, { op: "skeleton", joints: [{ name: "root", at: [0, 0, 0] }, { name: "top", parent: "root", at: [0, 1, 0] }] })
        const log: NodeGraphAction[] = []
        const applied = { current: null as Graph | null }, undo = { current: null as (() => void) | null }
        mountTestHarness(<GraphContentAreaBoard graph={graph} activeTool="pointer" onAction={a => log.push(a)} appliedRef={applied} undoRef={undo} />)
        advanceFrames(2)
        const body = meshForNode("body")!
        expect(magerie.mesh!.wornFrom(body), "wears Rig A as the board opens").toBe("a")
        const before = log.length
        expect(connectPorts("body", "body-out-mesh", "b", "b-in-mesh-1")).toBe(true)
        flushAll()
        expect(log.slice(before).map(a => a.type).join(","), "one move: the old wire out, the new in").toBe("removeConnections,addConnection")
        const wires = () => (applied.current ?? graph).connections.map(c => `${c.fromNodeId}>${c.toNodeId}`)
        expect(wires()).toEqual(["body>b"])
        expect(magerie.mesh!.wornFrom(body)).toBe("b")
        expect(findText("drop-refusal-notice-text")).toBe("Disconnected Body > Rig A")
        expectElement("drop-refusal-notice-text").toMeetWCAG("AA")
        expectElement("drop-refusal-notice").toBeInsideOf("node-graph")
        undo.current!()
        flushAll()
        expect(magerie.mesh!.wornFrom(body), "one undo: Rig A again").toBe("a")
    })

    test("a wired body whose shape is replaced or cleared still wears its Skeleton: joints added after reach it, and Bind runs", () => {
        const graph: Graph = {
            nodes: [
                createGraphNode({ type: "mesh", id: "body", x: 60, y: 200, label: "Body" }),
                createGraphNode({ type: "skeleton", id: "a", x: 480, y: 40, label: "Rig A" }),
            ],
            connections: [wire("w1", "body", "out-mesh", "a", "in-mesh-1")],
            annotations: { strokes: [], paths: [], texts: [] },
        } as Graph
        mountTestHarness(<GraphContentAreaBoard graph={graph} activeTool="pointer" />)
        advanceFrames(2)
        const body = meshForNode("body")!
        expect(magerie.mesh!.wornFrom(body), "wears the empty Rig A as the board opens").toBe("a")
        // The board's shape picker and an agent run this same op.
        for (const op of [{ op: "primitive", shape: "sphere" }, { op: "clear" }, { op: "primitive", shape: "cylinder" }] as MeshOp[]) {
            expect(magerie.mesh!.apply(body, op)?.edit).toBe(true)
            expect(magerie.mesh!.wornFrom(body), `after ${JSON.stringify(op)}`).toBe("a")
        }
        // Modelling steps rebuild the mesh: it wears the skeleton through each.
        const faces = () => magerie.mesh!.elements(body)!.faces.map(f => f.id)
        for (const op of [{ op: "subdivide", faces: [...faces()] }, { op: "triangulate", faces: [...faces()] }] as MeshOp[]) {
            const all = { ...op, faces: [...faces()] } as MeshOp
            expect(magerie.mesh!.apply(body, all)?.edit ? "ran" : magerie.mesh!.lastError()).toBe("ran")
            expect(magerie.mesh!.wornFrom(body), `after ${op.op}`).toBe("a")
        }
        const one = faces()[0]
        expect(magerie.mesh!.apply(body, { op: "extrude", faces: [one], distance: 0.1 })?.edit).toBe(true)
        expect(magerie.mesh!.wornFrom(body), "after extrude").toBe("a")
        expect(magerie.mesh!.apply(body, { op: "delete", faces: [faces()[1]] })?.edit).toBe(true)
        expect(magerie.mesh!.wornFrom(body), "after delete").toBe("a")
        expect(wearersOf("a")).toEqual(["body"])
        // The skeleton gets its joints after: the body takes them and binds.
        magerie.mesh!.apply(skeletonForNode("a")!, { op: "skeleton", joints: [{ name: "root", at: [0, -0.5, 0] }, { name: "top", parent: "root", at: [0, 0.5, 0] }] })
        for (const id of wearersOf("a")) wearSkeleton(id, "a")
        expect(magerie.mesh!.info(body)!.skeleton?.length).toBe(2)
        const bound = magerie.mesh!.apply(body, { op: "bind" })
        expect(bound?.edit ? "bound" : magerie.mesh!.lastError()).toBe("bound")
        // One undo of the replace keeps the wire's wear too.
        magerie.mesh!.undo(body)
        expect(magerie.mesh!.wornFrom(body)).toBe("a")
    })

    test("Bind on a body with no skeleton says how to get one, in today's wiring", () => {
        const id = magerie.mesh!.create()!
        try {
            magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
            expect(magerie.mesh!.apply(id, { op: "bind" })).toBe(null)
            expect(magerie.mesh!.lastError()).toBe("bind: the mesh has no skeleton; wire it into a Skeleton node's Mesh input first")
        } finally {
            magerie.mesh!.release(id)
        }
    })

    test("an agent's addConnection moves it the same way, in one plan", () => {
        const graph = {
            nodes: [
                createGraphNode({ type: "mesh", id: "body", x: 0, y: 0, label: "Body" }),
                createGraphNode({ type: "skeleton", id: "a", x: 300, y: 0 }),
                createGraphNode({ type: "skeleton", id: "b", x: 300, y: 300 }),
            ],
            connections: [wire("w1", "body", "out-mesh", "a", "in-mesh-1")],
        } as unknown as Graph
        const plan = planGraphVerb(graph, { action: "addConnection", fromNode: "body", fromPort: "out-mesh", toNode: "b", toPort: "in-mesh-1" }, { connectionId: () => "w2" })
        if (!plan.ok) throw new Error(plan.error)
        expect(plan.actions.map(a => a.type)).toEqual(["removeConnections", "addConnection"])
        expect((plan.actions[0] as Extract<NodeGraphAction, { type: "removeConnections" }>).connectionIds).toEqual(["w1"])
    })
})

/** A tube on three joints with a "bend" clip, at `x` along the ground. */
function arm(x: number): MeshOp[] {
    const square = (y: number): Array<[number, number, number]> => [[x + 0.1, y, 0.1], [x + 0.1, y, -0.1], [x - 0.1, y, -0.1], [x - 0.1, y, 0.1]]
    const aboutZ = (angle: number): [number, number, number, number] => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]
    return [
        { op: "skeleton", joints: [
            { name: "root", at: [x, 0, 0] },
            { name: "mid", parent: "root", at: [x, 0.5, 0] },
            { name: "tip", parent: "mid", at: [x, 1, 0] },
        ] },
        { op: "loft", rings: [square(0), square(0.5), square(1)], caps: "both", weights: [[["root", 1]], [["mid", 1]], [["tip", 1]]] },
        { op: "clip", name: "bend", fps: 2, rotations: { mid: [aboutZ(0), aboutZ(Math.PI / 4), aboutZ(Math.PI / 2)] } },
    ]
}

describeIf(isGPUAvailable() && magerie.scene !== undefined, "a Character in a Scene is one object of all its meshes (GPU)", () => {
    const meshes: string[] = []
    const scenes: string[] = []
    const textures: string[] = []
    let engine: NativePipelineEngine | null = null

    afterEach(() => {
        engine?.dispose()
        engine = null
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
        for (const s of scenes.splice(0)) magerie.scene!.release(s)
        for (const m of meshes.splice(0)) magerie.mesh!.release(m)
        releaseAllScenes()
        releaseAllMeshes()
    })

    function node(id: string, type: string): ExecutableNode {
        const def = getNodeRegistry().get(type)!
        return {
            id, type, x: 0, y: 0, label: id,
            inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
            outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
            params: { ...def.getDefaultParams() },
        } as unknown as ExecutableNode
    }

    test("Mesh nodes into a Skeleton, its Character into the Scene: one object, both meshes, drawn; a Mesh unwired from the Skeleton leaves it", async () => {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        const nodes = [node("body", "mesh"), node("cape", "mesh"), node("rig", "skeleton"), node("stage", "scene")]
        magerie.mesh!.apply(meshForNode("cape")!, { op: "primitive", shape: "sphere" })
        const plain = [
            { id: "m1", fromNodeId: "body", fromPortId: "out-mesh", toNodeId: "rig", toPortId: skeletonMeshPort(1) },
            { id: "m2", fromNodeId: "cape", fromPortId: "out-mesh", toNodeId: "rig", toPortId: skeletonMeshPort(2) },
            { id: "c1", fromNodeId: "rig", fromPortId: "out-skeleton", toNodeId: "stage", toPortId: sceneObjectPort(1) },
        ]
        engine.setGraph(nodes, plain)
        await engine.execute()
        const scene = peekSceneForNode("stage")!
        const objects = magerie.scene!.objects(scene)!
        expect(objects.length).toBe(1)
        expect(objects[0].kind).toBe("mesh")
        expect(objects[0].sources.length).toBe(2)
        expect(magerie.scene!.info(scene)!.shownTriangles).toBe(12 + 528)
        const r = magerie.scene!.render(scene, { width: 32, height: 32, supersample: 1, camera: { yaw: 0, pitch: 0 } })!
        textures.push(r.textureId)
        expect(r.stats.triangles).toBe(12 + 528)
        // The Cape's wire out of the Skeleton: the object keeps its place, the Body alone.
        engine.setGraph(nodes, [plain[0], plain[2]])
        await engine.execute()
        const after = magerie.scene!.objects(scene)!
        expect(after.length).toBe(1)
        expect(after[0].id).toBe(objects[0].id)
        expect(after[0].sources.length).toBe(1)
        expect(magerie.scene!.info(scene)!.shownTriangles).toBe(12)
    })

    test("its output holds a reference to each mesh and lets go of them all as the pipeline does", async () => {
        const def = getNodeRegistry().get("skeleton")!
        const a = magerie.mesh!.create()!, b = magerie.mesh!.create()!
        meshes.push(a, b)
        magerie.mesh!.apply(a, { op: "primitive", shape: "cube" })
        magerie.mesh!.apply(b, { op: "primitive", shape: "sphere" })
        // The test holds one reference to each, released at the end.
        const sa = magerie.mesh!.snapshot(a)!, sb = magerie.mesh!.snapshot(b)!
        const inputs: Record<string, unknown> = { "in-mesh-1": { type: "mesh", handle: sa }, "in-mesh-2": { type: "mesh", handle: sb } }
        const ctx = createMockContext({ nodeId: "rig-out", getInput: ((port: string) => inputs[port]) as never })
        magerie.mesh!.apply(skeletonForNode("rig-out")!, { op: "skeletonTemplate", joints: listSkeletonTemplates().find(t => t.id === "humanoid")!.joints })
        const count = magerie.mesh!.snapshotCount()
        const outs = await def.execute({}, ctx)
        const out = outs[0].output
        if (out.type !== "skeleton") throw new Error(JSON.stringify(out))
        expect(out.meshes!.map(m => m.handle)).toEqual([sa, sb])
        // The Mesh output: the two merged, a snapshot of its own.
        const merged = outs[1].output
        if (merged.type !== "mesh") throw new Error(JSON.stringify(merged))
        expect([sa, sb, out.handle].includes(merged.handle)).toBe(false)
        // The rig's snapshot, the merged mesh, and one more reference to each mesh.
        expect(magerie.mesh!.snapshotCount()).toBe(count + 2)
        const native = encodeNodeOutputToNative(outs[0])
        expect(native.filter(e => e.handleKind === "mesh").map(e => e.handleId)).toEqual([out.handle, sa, sb])
        expect(translateNativeOutputToNodeOutput(native[0], "skeleton")).toEqual(out)
        native.push(...encodeNodeOutputToNative(outs[1]))
        // The pipeline releases each entry's handle on eviction: the meshes stay held by their own.
        for (const e of native) if (e.handleKind === "mesh") magerie.mesh!.releaseSnapshot(e.handleId!)
        // The rig's snapshot went; the meshes live on the test's own references.
        expect(magerie.mesh!.snapshotCount()).toBe(count)
        magerie.mesh!.releaseSnapshot(sa)
        magerie.mesh!.releaseSnapshot(sb)
        expect(magerie.mesh!.snapshotCount()).toBe(count - 2)
    })

    test("one object of two arms: drawn and picked as one, and a clip block on it bends both", () => {
        const ids = [0, 0.5].map(x => {
            const id = magerie.mesh!.create()!
            meshes.push(id)
            for (const op of arm(x)) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
            const snap = magerie.mesh!.snapshot(id)!
            meshes.push(snap)
            return snap
        })
        const scene = magerie.scene!.create()!
        scenes.push(scene)
        expect(magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Arms", mesh: ids[0], albedos: [], others: [{ mesh: ids[1], albedos: [] }] }])).toBe(true)
        const rows = magerie.scene!.objects(scene)!
        expect(rows.length).toBe(1)
        expect(rows[0].sources.length).toBe(2)
        const object = rows[0].id
        const camera = { yaw: 0, pitch: 0, distance: 3, target: [0, 0.5, 0] as [number, number, number], fovY: 40 }
        const picture = () => {
            const r = magerie.scene!.render(scene, { width: 160, height: 160, supersample: 1, camera })!
            textures.push(r.textureId)
            return readTexture(r.textureId).data
        }
        // The object stands centred: the first arm left of the middle, the
        // second right of it; each picks the one object.
        const at = (x: number) => magerie.scene!.pick(scene, { width: 160, height: 160, x, y: 70, camera })
        const hits = Array.from({ length: 160 }, (_, x) => x).filter(x => at(x)?.object === object)
        expect(hits.some(x => x < 80), "the first arm picks the object").toBe(true)
        expect(hits.some(x => x > 80), "the second arm picks the object").toBe(true)
        const rest = picture()
        magerie.scene!.addClipBlock(scene, { object, clip: "bend", start: 0, length: 2 })
        magerie.scene!.setTime(scene, 1)
        const bent = picture()
        const moved = (from: number, to: number) => {
            let n = 0
            for (let y = 0; y < 160; y++) for (let x = from; x < to; x++) if (rest[(y * 160 + x) * 4 + 3] !== bent[(y * 160 + x) * 4 + 3]) n++
            return n
        }
        // The first arm stands left of the middle, the second right; both bend.
        expect(moved(0, 80), "the first arm bent").toBeGreaterThan(50)
        expect(moved(80, 160), "the second arm bent").toBeGreaterThan(50)
    })
})

const BAKE = "Bake takes one Mesh, not a Skeleton. Wire the Skeleton's Mesh output here."
const SKELETON = "A Mesh input takes a Mesh. Wire the Skeleton into this node's Skeleton input."

function world(): { nodes: GraphNode[]; meshInput: (id: string) => string } {
    const nodes = [
        createGraphNode({ type: "skeleton", id: "rig", x: 0, y: 0 }),
        createGraphNode({ type: "scene", id: "scene", x: 400, y: 0 }),
        createGraphNode({ type: "bake", id: "bake", x: 400, y: 300 }),
        createGraphNode({ type: "skeleton", id: "rig2", x: 400, y: 600 }),
    ]
    const meshInput = (id: string) => nodes.find(n => n.id === id)!.inputs.find(p => p.type === "mesh")!.id
    return { nodes, meshInput }
}

const character = { fromNodeId: "rig", fromPortId: "rig-out-skeleton" }

// A Character goes into a Scene, and nowhere else (port review B5), by a
// node capability. Scene declares `takesCharacter`: one rule on both sides
// (the board and an agent through the JS rule, a script through native
// canConnect), and a refusal says why in words. A board saved before keeps
// its wire; Bake then says why when it runs (the "Bake takes one Mesh node"
// suite below). What a Character drag is offered: omni-menu.test.tsx, "Wire
// search".
describe("a Character goes into a Scene only (port review B5)", () => {
    test("Scene says it takes a Character; no other node does", () => {
        const takers = getNodeRegistry().getAll().filter(d => d.capabilities?.takesCharacter === true).map(d => String(d.type))
        expect(takers).toEqual(["scene"])
    })

    test("the board's rule: Scene takes it; Bake and a Skeleton refuse it, each in its own words", () => {
        const { nodes, meshInput } = world()
        const into = (id: string) => wireTypeError(nodes, [], { ...character, toNodeId: id, toPortId: meshInput(id) }, wireRules)
        expect(into("scene")).toBeNull()
        expect(into("bake")).toBe(BAKE)
        expect(into("rig2")).toBe(SKELETON)
        // Its Skeleton input takes it.
        expect(wireTypeError(nodes, [], { ...character, toNodeId: "rig2", toPortId: "rig2-in-skeleton" }, wireRules)).toBeNull()
    })

    test("an agent's graph_action: Scene wires, Bake and a Skeleton are refused with the reason", () => {
        const { nodes, meshInput } = world()
        const graph = { nodes, connections: [] }
        const plan = (id: string) => planGraphVerb(graph, { action: "addConnection", fromNode: "rig", fromPort: "out-skeleton", toNode: id, toPort: meshInput(id).slice(id.length + 1) }, { connectionId: () => "w" })
        expect(plan("scene").ok).toBe(true)
        const bake = plan("bake"), rig2 = plan("rig2")
        expect(bake.ok ? "wired" : bake.error.endsWith(`: ${BAKE}`)).toBe(true)
        expect(rig2.ok ? "wired" : rig2.error.endsWith(`: ${SKELETON}`)).toBe(true)
        expect(planGraphVerb(graph, { action: "addConnection", fromNode: "rig", fromPort: "out-skeleton", toNode: "rig2", toPort: "in-skeleton" }, { connectionId: () => "w" }).ok).toBe(true)
    })

    test("native canConnect (a script, an extension): the same rule", () => {
        const { nodes, meshInput } = world()
        const g = magerie.graph!.create()!
        try {
            registerAllNodeTypeSchemas(g)
            for (const n of nodes) g.addNode({ id: n.id, type: n.type, x: n.x, y: n.y, params: {}, ports: { inputs: n.inputs, outputs: n.outputs } })
            const can = (id: string) => g.canConnect("rig", "rig-out-skeleton", id, meshInput(id)).ok
            expect([can("scene"), can("bake"), can("rig2")]).toEqual([true, false, false])
            expect(g.canConnect("rig", "rig-out-skeleton", "rig2", "rig2-in-skeleton").ok).toBe(true)
            // Liveness: a plain mesh still goes into Bake natively.
            g.addNode({ id: "m", type: "mesh", x: 0, y: 300, params: {}, ports: { inputs: [], outputs: [{ id: "m-out-mesh", name: "Mesh", type: "mesh" }] } })
            expect(g.canConnect("m", "m-out-mesh", "bake", meshInput("bake")).ok).toBe(true)
        } finally {
            g.release()
        }
    })

    test("on the board: a Character is offered Scene's object only; let go on Bake it makes nothing and Bake says why; on the Scene it wires", () => {
        releaseBoard()
        const { nodes } = world()
        const graph = { nodes, connections: [], annotations: { strokes: [], paths: [], texts: [] } } as Graph
        const log: NodeGraphAction[] = []
        const applied = { current: null as Graph | null }, undo = { current: null as (() => void) | null }
        try {
            mountTestHarness(<GraphContentAreaBoard graph={graph} activeTool="pointer" onAction={a => log.push(a)} appliedRef={applied} undoRef={undo} />)
            advanceFrames(2)
            const at = (id: string, port: string) => {
                const p = getPortCenter(id, port)
                expect(!!p, `port ${port} on screen`).toBe(true)
                return p!
            }
            const bake = at("bake", "bake-in-mesh")
            expect(dragPortTo("rig", "rig-out-skeleton", bake.x, bake.y)).toBe(true)
            const state = getNodeGraphDebugState()
            expect(state.dragType, "a wire drag").toBe("connection")
            const offered = (id: string, port: string) => state.validDropTargets.some(t => t.nodeId === id && t.portId === port)
            expect([offered("scene", `scene-${sceneObjectPort(1)}`), offered("bake", "bake-in-mesh"), offered("rig2", "rig2-in-mesh-1")]).toEqual([true, false, false])
            const before = log.length
            releaseDrag(bake.x, bake.y)
            flushAll()
            expect(log.slice(before).map(a => a.type).join(","), "nothing made on Bake").toBe("")
            expect(findText("drop-refusal-notice-text")).toBe(BAKE)
            expectElement("drop-refusal-notice").toBeVisible()
            expectElement("drop-refusal-notice").toBeInsideOf("node-graph")
            expectElement("drop-refusal-notice-text").toMeetWCAG("AA")
            expectElement("drop-refusal-notice-text").toNotBeTruncated()
            const scene = at("scene", `scene-${sceneObjectPort(1)}`)
            expect(dragPortTo("rig", "rig-out-skeleton", scene.x, scene.y)).toBe(true)
            const mid = log.length
            releaseDrag(scene.x, scene.y)
            flushAll()
            expect(log.slice(mid).map(a => a.type).join(","), "the Scene takes it").toBe("addConnection")
            expect((applied.current ?? graph).connections.map(c => `${c.fromNodeId}>${c.toNodeId}`)).toEqual(["rig>scene"])
        } finally {
            cancelDrag()
            releaseBoard()
        }
    })

    test("an old board with a Character wired into Bake opens with the wire (Bake still says why when it runs)", () => {
        const { nodes, meshInput } = world()
        const wire = { id: "old", ...character, toNodeId: "bake", toPortId: meshInput("bake") }
        try {
            expect(syncGraphToNativeShadow({ nodes, connections: [wire] })).toBe(true)
            expect(getRootGraphHandle()!.connectionCount()).toBe(1)
        } finally {
            syncGraphToNativeShadow({ nodes: [], connections: [] })
        }
    })
})

describe("Bake takes one Mesh node", () => {
    test("a Character on its Mesh input: each map says so, nothing baked", async () => {
        const def = getNodeRegistry().get("bake")!
        const ctx = createMockContext({ nodeId: "bake-c", getInput: (() => ({ type: "skeleton", handle: "mesh_0", meshes: [] })) as never })
        const outs = await def.execute(def.getDefaultParams() as never, ctx)
        expect(outs.length).toBe(7)
        for (const o of outs) expect(o.output).toEqual({ type: "error", message: BAKE })
    })
})

/** A document as the build before the turn saved it (schema 2.10.0): a Rig
 *  wired into a Body and a Cape, each of them wired into a Stage. */
function oldDocument(): Record<string, unknown> {
    const node = (id: string, type: string, inputs: string[], outputs: Array<[string, string, string]>, params: Record<string, unknown> = {}) => ({
        id, type, x: 0, y: 0, label: id[0].toUpperCase() + id.slice(1),
        inputs: inputs.map(p => ({ id: `${id}-${p}`, name: p, type: p.startsWith("in-skeleton") ? "skeleton" : "mesh" })),
        outputs: outputs.map(([p, name, type]) => ({ id: `${id}-${p}`, name, type })),
        params,
    })
    const meshPorts = ["in-material", "in-skeleton"]
    return {
        schemaVersion: "2.10.0",
        meta: { name: "Two wearers", author: null, createdAt: "2026-11-17T00:00:00Z", modifiedAt: "2026-11-17T00:00:00Z" },
        graph: {
            nodes: [
                node("rig", "skeleton", [], [["out-skeleton", "Skeleton", "skeleton"]]),
                node("body", "mesh", meshPorts, [["out-mesh", "Mesh", "mesh"]]),
                node("cape", "mesh", meshPorts, [["out-mesh", "Mesh", "mesh"]]),
                node("stage", "scene", ["in-object-1", "in-object-2", "in-object-3"], [], { objects: 3 }),
            ],
            connections: [
                wire("w-body", "rig", "out-skeleton", "body", "in-skeleton"),
                wire("w-cape", "rig", "out-skeleton", "cape", "in-skeleton"),
                wire("s-body", "body", "out-mesh", "stage", "in-object-1"),
                wire("s-cape", "cape", "out-mesh", "stage", "in-object-2"),
            ],
        },
        assets: [],
    }
}

describe("documents from before the turn (schema 2.10.0) open turned round", () => {
    type Doc = { schemaVersion: string; graph: { nodes: Array<{ id: string; type: string; inputs: Array<{ id: string; name: string; type: string; visibleWhen?: unknown }>; outputs: Array<{ id: string; name: string; type: string }>; params: Record<string, unknown>; subgraph?: unknown }>; connections: Connection[] } }
    const migrate = (raw: unknown) => migrateDocument(raw as never) as unknown as Doc
    const arrows = (d: Doc) => d.graph.connections.map(c => `${c.id}: ${c.fromPortId} > ${c.toPortId}`)

    test("each Skeleton wire turns round into the Skeleton's Mesh inputs; the Scene takes the Character once", () => {
        expect(CURRENT_SCHEMA_VERSION).toBe("2.11.0")
        const d = migrate(oldDocument())
        expect(d.schemaVersion).toBe("2.11.0")
        expect(arrows(d)).toEqual([
            "w-body: body-out-mesh > rig-in-mesh-1",
            "w-cape: cape-out-mesh > rig-in-mesh-2",
            "s-body: rig-out-skeleton > stage-in-object-1",
        ])
        const rig = d.graph.nodes.find(n => n.id === "rig")!
        expect(rig.params.meshes).toBe(3)
        expect(rig.inputs.map(p => p.id)).toEqual(Array.from({ length: 16 }, (_, i) => `rig-in-mesh-${i + 1}`))
        expect(rig.inputs[1]).toEqual({ id: "rig-in-mesh-2", name: "Mesh 2", type: "mesh", visibleWhen: { param: "meshes", min: 2 } })
        expect(rig.outputs).toEqual([{ id: "rig-out-skeleton", name: "Character", type: "skeleton" }])
        for (const id of ["body", "cape"]) expect(d.graph.nodes.find(n => n.id === id)!.inputs.map(p => p.id)).toEqual([`${id}-in-material`])
        // The spare past Object 1, the highest wired.
        expect(d.graph.nodes.find(n => n.id === "stage")!.params.objects).toBe(2)
    })

    test("a wire held inside a Subgraph turns round too; a document with no Skeleton wire only changes version", () => {
        const outer = oldDocument() as { graph: { nodes: Array<Record<string, unknown>>; connections: unknown[] } }
        const inner = oldDocument().graph
        outer.graph.nodes.push({ id: "group", type: "subgraph", x: 0, y: 0, inputs: [], outputs: [], params: {}, subgraph: inner })
        const d = migrate(outer)
        const sub = (d.graph.nodes.find(n => n.id === "group")!.subgraph as Doc["graph"])
        expect(sub.connections.map(c => `${c.fromPortId} > ${c.toPortId}`)).toEqual([
            "body-out-mesh > rig-in-mesh-1", "cape-out-mesh > rig-in-mesh-2", "rig-out-skeleton > stage-in-object-1",
        ])
        const plain = { schemaVersion: "2.10.0", meta: oldDocument().meta, graph: { nodes: [], connections: [] }, assets: [] }
        expect(JSON.stringify(migrate(plain).graph)).toBe(JSON.stringify(plain.graph))
    })

    test("a Mesh that wore a Skeleton and fed no Scene keeps only its turned wire; a Mesh with no Skeleton keeps its Scene wire", () => {
        const raw = oldDocument() as { graph: { connections: Connection[] } }
        raw.graph.connections = [raw.graph.connections[0], wire("s-prop", "cape", "out-mesh", "stage", "in-object-2")]
        const d = migrate(raw)
        expect(arrows(d)).toEqual(["w-body: body-out-mesh > rig-in-mesh-1", "s-prop: cape-out-mesh > stage-in-object-2"])
        expect(d.graph.nodes.find(n => n.id === "rig")!.params.meshes).toBe(2)
    })
})

const STARTERS = magerie.getenv?.("SKELETON_WIRING_STARTERS") ?? ""
const BEFORE = magerie.getenv?.("SKELETON_WIRING_BEFORE") ?? ""

const STARTERS_RUN = STARTERS !== "" && BEFORE !== ""

describe("the starters v1 to v3.1 open the same (private copies)", () => {
    afterEach(releaseAllMeshes)

    if (!STARTERS_RUN) test("each starter opens as before the turn", () => skip(optIn("SKELETON_WIRING_STARTERS", "the private folder of starters, with SKELETON_WIRING_BEFORE, the numbers the build before the turn read from them")))
    for (const name of STARTERS_RUN ? ["HumanFemale_starter", "HumanFemale_starter_v2", "HumanFemale_starter_v3", "HumanFemale_starter_v3.1"] : []) {
        test(`${name}: the wire turned round, the body wears its Skeleton, weights, clips and Pose Check as before`, () => {
            const read = magerie.fs.readFile(BEFORE)
            if (!read.ok) throw new Error(read.error.message)
            const was = (JSON.parse(read.value) as Record<string, { body: Record<string, unknown> }>)[name]
            const opened = openDocumentForEdit(`${STARTERS}/${name}.mage`, getNodeRegistry())
            if (!opened.ok) throw new Error(opened.error.message)
            try {
                const g = opened.value.document.graph
                restoreMeshes(opened.value.document, opened.value)
                const mesh = g.nodes.find(n => n.type === "mesh")!, skel = g.nodes.find(n => n.type === "skeleton")!
                const skeletonWires = g.connections.filter(c => c.fromNodeId === skel.id || c.toNodeId === skel.id)
                expect(skeletonWires.map(c => `${c.fromPortId} > ${c.toPortId}`)).toEqual([`${mesh.id}-out-mesh > ${skel.id}-in-mesh-1`])
                expect(mesh.inputs.some(p => p.id.endsWith("in-skeleton"))).toBe(false)
                expect(skel.outputs.map(p => p.name)).toEqual(["Character"])
                expect(skeletonWearers(g.connections, skel.id)).toEqual([mesh.id])
                wearSkeleton(mesh.id, skel.id, true)
                const id = meshForNode(mesh.id)!
                const info = magerie.mesh!.info(id)!
                const a = magerie.mesh!.arrays(id)!
                const poses = listSkeletonTemplates().find(t => t.id === "humanoid")!.poses
                const now = {
                    wornFrom: magerie.mesh!.wornFrom(id), joints: info.skeleton?.length ?? 0, clips: (info.clips ?? []).map(c => c.name),
                    vertices: info.vertices, weights: hash(a.weights, 1e6), weightJoints: hash(a.joints, 1),
                    poseCheckFaults: magerie.mesh!.poseCheck(id, poses)?.faults ?? null,
                }
                expect(now as Record<string, unknown>).toEqual(was.body)
            } finally {
                opened.value.close()
            }
        })
    }
})

/** The before build's hash of the weights (the scratch that read them). */
function hash(values: ArrayLike<number> | undefined, scale: number): string {
    if (!values) return "none"
    let h = 2166136261 >>> 0
    for (let i = 0; i < values.length; i++) {
        const v = Math.round(values[i] * scale) | 0
        h = Math.imul(h ^ (v & 0xffff), 16777619) >>> 0
        h = Math.imul(h ^ (v >>> 16), 16777619) >>> 0
    }
    return h.toString(16)
}
