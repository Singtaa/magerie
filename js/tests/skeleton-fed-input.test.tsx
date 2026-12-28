// A Skeleton node takes a Skeleton, as an Image
// node can feed into another Image node. A wired Skeleton, a rigged
// mesh's or another Skeleton node's, becomes the node's rig and mesh by a
// wired Mesh node's rule (#1449): unedited it follows, an edit holds it and a
// changed input waits for Take Input, the wire gone it keeps what it has. Its
// own Skeleton output goes on to a Scene as before, so Skeleton into Skeleton
// into Scene shows the body the first Skeleton gave.

import { describe, describeIf, test, expect, beforeEach, afterEach, settle } from "./framework"
import { getNodeRegistry } from "../src/nodes"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { portTakesType, portTakerOf } from "../src/graph-model"
import { wireRules } from "../src/nodes"
import { meshInputWaiting, peekMeshForNode, releaseAllMeshes, takeMeshInputNow } from "../src/mesh"
import { RIG_SOURCE, registerRigSource, unregisterRigSource } from "./rig-source"
import { peekSceneForNode, releaseAllScenes, sceneObjectPort } from "../src/scene"

function execNode(id: string, type: string, params: Record<string, unknown> = {}): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...def.getDefaultParams(), ...params },
    } as unknown as ExecutableNode
}

function wire(from: string, fromPort: string, to: string, toPort: string): Connection {
    return { id: `${from}.${fromPort}-${to}.${toPort}`, fromNodeId: from, fromPortId: fromPort, toNodeId: to, toPortId: toPort }
}

const info = (nodeId: string) => magerie.mesh!.info(peekMeshForNode(nodeId)!)!
const jointsOf = (nodeId: string) => (info(nodeId).skeleton ?? []).map(j => j.name)
const shapeOf = (nodeId: string) => magerie.mesh!.elements(peekMeshForNode(nodeId)!)!.verts.map(v => [...v.co])

describe("the Skeleton node's Skeleton input", () => {
    test("last of its inputs, Mesh 1 staying first (port-labels.test.tsx); a Skeleton output wires into it, a Mesh does not", () => {
        const skeletonNode = getNodeRegistry().get("skeleton")!
        const inputs = skeletonNode.ports.inputs.map(p => `${p.id} ${p.type}`)
        expect([inputs[0], inputs[inputs.length - 1]]).toEqual(["in-mesh-1 mesh", "in-skeleton skeleton"])
        const taker = portTakerOf(wireRules, "skeleton")
        expect(portTakesType("skeleton", "skeleton", taker)).toBe(true)
        expect(portTakesType("mesh", "skeleton", taker)).toBe(false)
        // Its Mesh inputs still refuse a Character, and say where it goes.
        expect(portTakesType("skeleton", "mesh", taker)).toBe(false)
        expect(skeletonNode.capabilities?.characterRefusal).toBe("A Mesh input takes a Mesh. Wire the Skeleton into this node's Skeleton input.")
    })
})

describeIf(isGPUAvailable() && magerie.mesh !== undefined && magerie.scene !== undefined, "a Skeleton fed to a Skeleton node (GPU)", () => {
    let pipe: NativePipelineEngine | null = null

    beforeEach(registerRigSource)

    afterEach(() => {
        unregisterRigSource()
        pipe?.dispose()
        pipe = null
        releaseAllScenes()
        releaseAllMeshes()
    })

    function open(nodes: ExecutableNode[], wires: Connection[]): NativePipelineEngine {
        pipe?.dispose()
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        pipe = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        pipe.setGraph(nodes, wires)
        return pipe
    }

    async function run(why: string): Promise<void> {
        const p = pipe!
        for (const pass of ["", " (landed)"]) {
            await p.execute()
            await settle(why + pass, () => p.getState().executingNodes.size === 0, { pump: "frames", budgetMs: 10000 })
        }
        expect([...p.getState().errors.entries()].map(([id, e]) => `${id}: ${String(e)}`)).toEqual([])
    }

    const triangles = (sceneNodeId: string) => magerie.scene!.info(peekSceneForNode(sceneNodeId)!)!

    test("a body's Skeleton in: the node holds the body's joints and mesh, fed and unedited; into a Scene it shows the body", async () => {
        open([execNode("body", RIG_SOURCE), execNode("rig", "skeleton"), execNode("stage", "scene"), execNode("direct", "scene")], [
            wire("body", "out-skeleton", "rig", "in-skeleton"),
            wire("rig", "out-skeleton", "stage", sceneObjectPort(1)),
            wire("body", "out-skeleton", "direct", sceneObjectPort(1)),
        ])
        await run("body into a Skeleton")
        expect(jointsOf("rig").length).toBeGreaterThan(10)
        expect(jointsOf("rig")).toEqual(jointsOf("body"))
        expect(info("rig").faces).toBe(info("body").faces)
        expect(info("rig").fed?.edited).toBe(false)
        expect(meshInputWaiting("rig")).toBe(false)
        const through = triangles("stage"), direct = triangles("direct")
        expect(through.objects).toBe(1)
        expect(through.shownTriangles).toBeGreaterThan(0)
        expect(through.shownTriangles).toBe(direct.shownTriangles)
    })

    test("Skeleton into Skeleton into Scene: the second holds the first's rig and mesh, and the Scene shows the body", async () => {
        open([execNode("body", RIG_SOURCE), execNode("first", "skeleton"), execNode("second", "skeleton"), execNode("stage", "scene"), execNode("direct", "scene")], [
            wire("body", "out-skeleton", "first", "in-skeleton"),
            wire("first", "out-skeleton", "second", "in-skeleton"),
            wire("second", "out-skeleton", "stage", sceneObjectPort(1)),
            wire("body", "out-skeleton", "direct", sceneObjectPort(1)),
        ])
        await run("a chain of two Skeletons")
        expect(jointsOf("second")).toEqual(jointsOf("body"))
        expect(shapeOf("second")).toEqual(shapeOf("body"))
        expect(triangles("stage").objects).toBe(1)
        expect(triangles("stage").shownTriangles).toBe(triangles("direct").shownTriangles)
    })

    test("unedited it follows the body; an edit holds it, the changed body waits for Take Input; the wire gone it keeps what it has", async () => {
        const wires = [wire("body", "out-skeleton", "rig", "in-skeleton")]
        open([execNode("body", RIG_SOURCE), execNode("rig", "skeleton")], wires)
        await run("first body")
        const first = shapeOf("body")
        // Unedited: a taller body is followed.
        pipe!.updateNodeParams("body", { length: 1.3 })
        await run("taller body")
        expect(shapeOf("body")).not.toEqual(first)
        expect(shapeOf("rig")).toEqual(shapeOf("body"))
        // An edit on top: a vertex raised.
        const rigId = peekMeshForNode("rig")!
        const v = magerie.mesh!.elements(rigId)!.verts[0]
        expect(magerie.mesh!.apply(rigId, { op: "transform", verts: [v.id], translate: [0, 0.05, 0] })).not.toBe(null)
        const edited = shapeOf("rig")
        expect(info("rig").fed?.edited).toBe(true)
        // The body changes again: the edit holds, the new one waits.
        pipe!.updateNodeParams("body", { length: 0.8 })
        await run("shorter body")
        expect(shapeOf("rig")).toEqual(edited)
        expect(meshInputWaiting("rig")).toBe(true)
        expect(takeMeshInputNow("rig")).toBe(true)
        expect(shapeOf("rig")).toEqual(shapeOf("body"))
        expect(jointsOf("rig")).toEqual(jointsOf("body"))
        // The wire pulled: the node keeps the body it took, nothing waits.
        const kept = shapeOf("rig")
        pipe!.setGraph([execNode("body", RIG_SOURCE, { length: 0.8 }), execNode("rig", "skeleton")], [])
        await run("wire pulled")
        expect(shapeOf("rig")).toEqual(kept)
        expect(jointsOf("rig")).toEqual(jointsOf("body"))
        expect(meshInputWaiting("rig")).toBe(false)
    })

    test("a Skeleton with two meshes wired in: the next Skeleton holds them as one mesh, both bodies' faces", async () => {
        open([execNode("left", RIG_SOURCE), execNode("right", RIG_SOURCE, { length: 1.2 }), execNode("first", "skeleton", { meshes: 3 }), execNode("second", "skeleton")], [
            wire("left", "out-mesh", "first", "in-mesh-1"),
            wire("right", "out-mesh", "first", "in-mesh-2"),
            wire("first", "out-skeleton", "second", "in-skeleton"),
        ])
        await run("two bodies into one Skeleton, on to the next")
        expect(info("second").faces).toBe(info("left").faces + info("right").faces)
        expect(jointsOf("second")).toEqual(jointsOf("left"))
    })
})
