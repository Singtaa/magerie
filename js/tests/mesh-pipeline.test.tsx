// A Mesh node through the real engine (NativePipelineEngine and the native
// cache). A Mesh node has no params and no inputs: what it puts out is its
// own mesh, which lives outside the graph. So its cache entry is its own
// (the key carries the node's id): two Mesh nodes never answer for each
// other, and an edit's refresh reaches the entry and whatever reads it.

import { test, expect, describeIf } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { meshForNode, releaseAllMeshes } from "../src/mesh"

function node(id: string, type: string): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...def.getDefaultParams() },
    } as unknown as ExecutableNode
}

describeIf(isGPUAvailable(), "a Mesh node's output is its own mesh", () => {
    let engine: NativePipelineEngine

    function setup(nodes: ExecutableNode[], connections: Connection[] = []): void {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph(nodes, connections)
    }

    function done(): void {
        engine.dispose()
        releaseAllMeshes()
    }

    /** How many triangles the mesh a node puts out has. */
    function triangles(nodeId: string): number {
        const out = engine.getNodeOutput(nodeId, "out-mesh")
        if (!out || out.type !== "mesh") throw new Error(`${nodeId} put out ${out?.type ?? "nothing"}`)
        const data = magerie.mesh!.bakeData(out.handle)
        if (!data) throw new Error(magerie.mesh!.lastError())
        magerie.gpu!.releaseTexture(data.textureId)
        return data.triangles
    }

    /** The Part map's red byte at the middle of a Bake node's picture. */
    function partAt(nodeId: string): number {
        const out = engine.getNodeOutput(nodeId, "out-part")
        if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`${nodeId} put out ${out?.type ?? "nothing"}`)
        const rb = magerie.gpu!.readbackTexture(out.handle.textureId)!
        const px = new Uint8Array(rb.data)
        const at = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width / 2)) * 4
        return px[at]
    }

    test("two Mesh nodes put out their own meshes, not the first one's", async () => {
        setup([node("mp-a", "mesh"), node("mp-b", "mesh")])
        magerie.mesh!.apply(meshForNode("mp-b")!, { op: "primitive", shape: "sphere" })
        await engine.execute()
        expect(triangles("mp-a")).toBe(12)
        expect(triangles("mp-b")).toBe(528)
        done()
    })

    test("an edit's refresh reaches the node's output, and the other node keeps its own", async () => {
        setup([node("mp-c", "mesh"), node("mp-d", "mesh")])
        await engine.execute()
        expect(`${triangles("mp-c")} ${triangles("mp-d")}`).toBe("12 12")
        magerie.mesh!.apply(meshForNode("mp-d")!, { op: "primitive", shape: "plane" })
        engine.invalidateNodeOutput("mp-d")
        await engine.execute()
        expect(`${triangles("mp-c")} ${triangles("mp-d")}`).toBe("12 2")
        done()
    })

    test("a Bake node bakes the mesh as it is now, after an edit", async () => {
        const bake = node("mp-bake", "bake")
        bake.params = { ...bake.params, size: "256", samples: 1 } as ExecutableNode["params"]
        setup([node("mp-first", "mesh"), node("mp-e", "mesh"), bake], [
            { id: "mp-w", fromNodeId: "mp-e", fromPortId: "out-mesh", toNodeId: "mp-bake", toPortId: "in-mesh" },
        ])
        await engine.execute()
        expect(partAt("mp-bake")).toBe(0)
        magerie.mesh!.apply(meshForNode("mp-e")!, { op: "part", part: 200 })
        engine.invalidateNodeOutput("mp-e")
        await engine.execute()
        expect(partAt("mp-bake")).toBe(200)
        done()
    })

    test("the Bake node's Size options say their unit: a select shows the option alone", () => {
        const size = getNodeRegistry().get("bake")!.parameters.size
        const options = size.type === "select" ? size.options : []
        expect(options.map(o => `${o.label}=${o.value}`)).toEqual(["256 px=256", "512 px=512", "1024 px=1024", "2048 px=2048", "4096 px=4096"])
    })
})
