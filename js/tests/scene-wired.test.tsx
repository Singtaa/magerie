// The wired stage (docs/design/3d-scene-stage.md 3, phase 1): a Mesh node
// wired into one of the Scene node's Objects inputs stands in its scene,
// live. Through the real engine (NativePipelineEngine): a wire stands an
// object on the ground, a mesh edit reaches it, a new picture swaps without
// a rebuild, a second wire stands beside the first, and an unwire takes it
// away. The saved tables keep a wired object's place and port, never its
// mesh (that is the Mesh node's, saved with it).

import { test, expect, describe, describeIf, afterEach, readTexture } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { meshForNode, releaseAllMeshes, skeletonForNode, skeletonMeshPort } from "../src/mesh"
import { peekSceneForNode, releaseAllScenes, sceneObjectsChange, sceneObjectPort, setSceneWired, SCENE_MAX_OBJECTS } from "../src/scene"

function node(id: string, type: string, params: object = {}): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...def.getDefaultParams(), ...params },
    } as unknown as ExecutableNode
}

const wire = (id: string, from: string, n: number): Connection => ({ id, fromNodeId: from, fromPortId: "out-mesh", toNodeId: "stage", toPortId: sceneObjectPort(n) })

describe("the Objects inputs show one spare past the highest wired", () => {
    const to = (port: string) => ({ toNodeId: "s", toPortId: port })

    test("none wired: the lone first; wiring it shows a second; a gap keeps the highest", () => {
        expect(sceneObjectsChange(undefined, [], "s")).toBeNull()
        expect(sceneObjectsChange(undefined, [to("in-object-1")], "s")).toEqual({ value: 2 })
        expect(sceneObjectsChange({ objects: 2 }, [to("in-object-1")], "s")).toBeNull()
        expect(sceneObjectsChange({ objects: 2 }, [to("in-object-3")], "s")).toEqual({ value: 4 })
        // Unwired again: back to the lone first (stored as absent).
        expect(sceneObjectsChange({ objects: 4 }, [], "s")).toEqual({ value: undefined })
    })

    test("a wire made on the board names the port with its node's id in front, and counts the same", () => {
        expect(sceneObjectsChange(undefined, [to("s-in-object-1")], "s")).toEqual({ value: 2 })
        expect(sceneObjectsChange({ objects: 2 }, [to("s-in-object-1"), to("s-in-object-2")], "s")).toEqual({ value: 3 })
    })

    test("another node's wires and other ports count for nothing; the last input has no spare", () => {
        expect(sceneObjectsChange(undefined, [{ toNodeId: "other", toPortId: "in-object-5" }, to("in-image")], "s")).toBeNull()
        expect(sceneObjectsChange(undefined, [to(sceneObjectPort(SCENE_MAX_OBJECTS))], "s")).toEqual({ value: SCENE_MAX_OBJECTS })
    })

    test("the Scene node declares every Objects input, all past the first gated on the count", () => {
        const inputs = getNodeRegistry().get("scene")!.ports.inputs
        expect(inputs.length).toBe(SCENE_MAX_OBJECTS)
        expect(inputs.every(p => p.type === "mesh")).toBe(true)
        expect(inputs[0].visibleWhen).toBeUndefined()
        expect(inputs[1].visibleWhen).toEqual({ param: "objects", min: 2 })
    })
})

describeIf(isGPUAvailable() && magerie.scene !== undefined, "a Mesh node wired into the Scene node stands in its scene (GPU)", () => {
    let engine: NativePipelineEngine | null = null
    const textures: string[] = []

    afterEach(() => {
        engine?.dispose()
        engine = null
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
        releaseAllScenes()
        releaseAllMeshes()
    })

    function setup(nodes: ExecutableNode[], connections: Connection[]): NativePipelineEngine {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph(nodes, connections)
        return engine
    }

    const scene = () => peekSceneForNode("stage")!

    /** The middle pixel of the stage, framed. */
    function middle() {
        const r = magerie.scene!.render(scene(), { width: 32, height: 32, supersample: 1, camera: { yaw: 0, pitch: 0 } })!
        textures.push(r.textureId)
        return { px: readTexture(r.textureId)!.at(16, 16), stats: r.stats }
    }

    function picture(r: number, g: number, b: number): string {
        const t = magerie.gpu!.createBlankTexture(4, 4, r, g, b, 1)
        textures.push(t)
        return t
    }

    test("a wire stands the mesh on the ground, drawn; a mesh edit reaches it; an unwire takes it away", async () => {
        const e = setup([node("cube", "mesh"), node("stage", "scene")], [wire("w1", "cube", 1)])
        await e.execute()
        const info = magerie.scene!.info(scene())!
        expect(info.objects).toBe(1)
        expect(info.shownTriangles).toBe(12)
        const sources = magerie.scene!.sources(scene())!
        expect(sources.length).toBe(1)
        expect(sources[0].wired).toBe(true)
        // On the ground: its box starts at height 0.
        expect(Math.abs(info.bounds!.min[1])).toBeLessThan(1e-4)
        const drawn = middle()
        expect(drawn.px.a).toBe(255)
        expect(drawn.stats.triangles).toBe(12)

        magerie.mesh!.apply(meshForNode("cube")!, { op: "primitive", shape: "sphere" })
        e.invalidateNodeOutput("cube")
        await e.execute()
        expect(magerie.scene!.info(scene())!.shownTriangles).toBe(528)
        expect(middle().stats.triangles).toBe(528)

        e.setGraph([node("cube", "mesh"), node("stage", "scene")], [])
        await e.execute()
        expect(magerie.scene!.info(scene())!.objects).toBe(0)
        expect(magerie.scene!.sources(scene())!.length).toBe(0)
    })

    test("a second wire stands beside the first, not inside it (wired as the board names ports, the node id in front)", async () => {
        const boardWire = (id: string, from: string, n: number): Connection => ({ id, fromNodeId: from, fromPortId: `${from}-out-mesh`, toNodeId: "stage", toPortId: `stage-${sceneObjectPort(n)}` })
        const e = setup([node("a", "mesh"), node("b", "mesh"), node("stage", "scene")], [boardWire("w1", "a", 1), boardWire("w2", "b", 2)])
        await e.execute()
        const rows = magerie.scene!.objects(scene())!
        expect(rows.length).toBe(2)
        const box = (id: number) => magerie.scene!.bounds(scene(), id)!
        const first = box(rows[0].id), second = box(rows[1].id)
        expect(second.min[0]).toBeGreaterThan(first.max[0])
        expect(Math.abs(second.min[1])).toBeLessThan(1e-4)
    })

    test("a new picture swaps the texture without a rebuild; a held object keeps its place across a re-wire", () => {
        const mesh = magerie.mesh!.create()!
        magerie.mesh!.apply(mesh, { op: "primitive", shape: "cube" })
        const snapshot = magerie.mesh!.snapshot(mesh)!
        expect(setSceneWired("stage", [{ port: "in-object-1", name: "Card", mesh: snapshot, albedos: [picture(0.9, 0.08, 0.08)] }])).toBe(true)
        const content = magerie.scene!.info(scene())!.contentRevision
        const draw = () => middle().px
        const red = draw()
        expect(red.r).toBeGreaterThan(red.b + 60)
        expect(setSceneWired("stage", [{ port: "in-object-1", name: "Card", mesh: snapshot, albedos: [picture(0.08, 0.08, 0.9)] }])).toBe(true)
        expect(magerie.scene!.info(scene())!.contentRevision).toBe(content)
        const blue = draw()
        expect(blue.b).toBeGreaterThan(blue.r + 60)
        // Nothing new: no change.
        expect(setSceneWired("stage", [{ port: "in-object-1", name: "Card", mesh: snapshot, albedos: [textures[textures.length - 2]] }])).toBe(false)
        magerie.mesh!.release(mesh)
    })

    test("the saved tables keep a wired object's place and port, not its mesh; wired again it stands where it stood", async () => {
        const e = setup([node("a", "mesh"), node("b", "mesh"), node("stage", "scene")], [wire("w1", "a", 1), wire("w2", "b", 2)])
        await e.execute()
        const second = magerie.scene!.objects(scene())![1].id
        const placed = magerie.scene!.bounds(scene(), second)!
        const bytes = magerie.scene!.toBytes(scene())!
        const again = magerie.scene!.create()!
        expect(magerie.scene!.load(again, bytes)).toBe(true)
        // The objects come back, with no source: their meshes come by wire.
        expect(magerie.scene!.objects(again)!.length).toBe(2)
        expect(magerie.scene!.sources(again)!.length).toBe(0)
        const snapshot = magerie.mesh!.snapshot(meshForNode("b")!)!
        expect(magerie.scene!.setWired(again, [{ port: "in-object-2", name: "b", mesh: snapshot, albedos: [] }])).toBe(true)
        // Port 1 had no row: its object went; port 2's kept its place.
        const rows = magerie.scene!.objects(again)!
        expect(rows.length).toBe(1)
        const back = magerie.scene!.bounds(again, rows[0].id)!
        expect(back.min[0]).toBeCloseTo(placed.min[0], 4)
        expect(back.max[2]).toBeCloseTo(placed.max[2], 4)
        magerie.scene!.release(again)
    })

    // #1483: the glow through the whole chain, the Material's Emissive colour
    // with nothing wired into the Material at all.
    test("a Material that only glows lights the mesh in the Scene, through a Skeleton too", async () => {
        const lamp = (emissive: string) => node("lamp", "material", { emissive })
        const onCube: Connection = { id: "m", fromNodeId: "lamp", fromPortId: "out-material", toNodeId: "cube", toPortId: "in-material" }
        const e = setup([lamp("#00ff00"), node("cube", "mesh"), node("stage", "scene")], [onCube, wire("w1", "cube", 1)])
        await e.execute()
        const lit = middle().px
        expect(lit.g).toBe(255)
        expect(lit.r).toBeLessThan(250)

        // None: the Material waits, and the cube is lit by the light alone.
        e.setGraph([lamp("#00000000"), node("cube", "mesh"), node("stage", "scene")], [onCube, wire("w1", "cube", 1)])
        await e.execute()
        const dark = middle().px
        expect(Math.abs(dark.g - dark.r)).toBeLessThan(20)
        expect(dark.g).toBeLessThan(255)

        const intoSkel: Connection = { id: "s", fromNodeId: "cube", fromPortId: "out-mesh", toNodeId: "skel", toPortId: skeletonMeshPort(1) }
        const toStage: Connection = { id: "w1", fromNodeId: "skel", fromPortId: "out-mesh", toNodeId: "stage", toPortId: sceneObjectPort(1) }
        e.setGraph([lamp("#00ff00"), node("cube", "mesh"), node("skel", "skeleton"), node("stage", "scene")], [onCube, intoSkel, toStage])
        await e.execute()
        const worn = middle().px
        expect(worn.g).toBe(255)
        expect(worn.r).toBeLessThan(250)
    })

    // #1431: the Scene's work is setSceneWired, by its id. A wire going back
    // to what it held before brings back a key the cache has seen: the Scene
    // must run all the same, or it keeps the last mesh.
    test("a wire moved from A to B and back to A shows A again", async () => {
        const nodes = [node("cube", "mesh"), node("ball", "mesh"), node("stage", "scene")]
        const e = setup(nodes, [wire("w1", "cube", 1)])
        await e.execute()
        magerie.mesh!.apply(meshForNode("ball")!, { op: "primitive", shape: "sphere" })
        e.invalidateNodeOutput("ball")
        await e.execute()
        expect(magerie.scene!.info(scene())!.shownTriangles).toBe(12)
        e.setGraph(nodes, [wire("w2", "ball", 1)])
        await e.execute()
        expect(magerie.scene!.info(scene())!.shownTriangles).toBe(528)
        e.setGraph(nodes, [wire("w3", "cube", 1)])
        await e.execute()
        expect(magerie.scene!.info(scene())!.shownTriangles).toBe(12)
    })

    test("a Skeleton's Mesh 1 cut: the Scene shows the Skeleton's own mesh again", async () => {
        const nodes = [node("skel", "skeleton"), node("cube", "mesh"), node("stage", "scene")]
        const toStage: Connection = { id: "w1", fromNodeId: "skel", fromPortId: "out-mesh", toNodeId: "stage", toPortId: sceneObjectPort(1) }
        const intoSkel: Connection = { id: "w2", fromNodeId: "cube", fromPortId: "out-mesh", toNodeId: "skel", toPortId: skeletonMeshPort(1) }
        magerie.mesh!.apply(skeletonForNode("skel")!, { op: "primitive", shape: "sphere" })
        const e = setup(nodes, [toStage])
        await e.execute()
        expect(magerie.scene!.info(scene())!.shownTriangles).toBe(528)
        e.setGraph(nodes, [toStage, intoSkel])
        await e.execute()
        expect(magerie.scene!.info(scene())!.shownTriangles).toBe(12)
        e.setGraph(nodes, [toStage])
        await e.execute()
        expect(magerie.scene!.info(scene())!.shownTriangles).toBe(528)
    })
})
