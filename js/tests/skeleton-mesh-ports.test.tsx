// A Skeleton is bones plus the meshes that wear them
// (docs/design/3d-skeleton-mesh-ports.md): the native merge behind the
// Skeleton node's Mesh output (submeshes under a folder each, slots shared
// or added, hidden ones kept hidden, past 32 slots a plain error), the
// node's own mesh standing as Mesh 1 until a Mesh 1 is wired, the rigged
// outputs a body part takes from one helper, and a board saved with a
// Character wire opening unchanged.

import { describe, test, expect, afterEach } from "./framework"
import { getNodeRegistry } from "../src/nodes"
import { RIGGED_OUTPUTS, riggedOutputs } from "../src/nodes/3d/skeleton"
import { listSkeletonTemplates, skeletonForNode, releaseAllMeshes } from "../src/mesh"
import { documentNodesToGraphNodes } from "../src/node-graph"
import { encodeNodeOutputToNative } from "../src/pipeline/nativeOutputCodec"
import type { PortOutput } from "../src/pipeline"
import { createMockContext } from "./test-helpers"

const made: string[] = []
const held: string[] = []

function mesh(shape: "cube" | "sphere"): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape })
    return id
}

function snap(id: string): string {
    const s = magerie.mesh!.snapshot(id)!
    held.push(s)
    return s
}

/** A snapshot's info, read through a mesh of the test's own. */
function infoOf(snapshot: string) {
    const id = magerie.mesh!.create()!
    made.push(id)
    expect(magerie.mesh!.copyFrom(id, snapshot)).toBe(true)
    return magerie.mesh!.info(id)!
}

/** Every mesh handle the outputs hold, released as the pipeline's eviction does. */
function releaseOutputs(outs: PortOutput[]): void {
    for (const o of outs) for (const e of encodeNodeOutputToNative(o)) if (e.handleKind === "mesh") magerie.mesh!.releaseSnapshot(e.handleId!)
}

const HUMANOID = () => listSkeletonTemplates().find(t => t.id === "humanoid")!.joints

function cleanUp(): void {
    for (const s of held.splice(0)) magerie.mesh!.releaseSnapshot(s)
    for (const id of made.splice(0)) magerie.mesh!.release(id)
    releaseAllMeshes()
}

describe("merge: several meshes as one, each one's submeshes kept", () => {
    afterEach(cleanUp)

    test("each mesh's submeshes under a folder of its name, the second's after the first's; an unnamed one takes the mesh's name; hidden stays hidden", () => {
        const a = mesh("cube"), b = mesh("cube")
        magerie.mesh!.apply(a, { op: "part", part: 1, faces: magerie.mesh!.elements(a)!.faces.slice(0, 2).map(f => f.id), name: "Lid" })
        magerie.mesh!.apply(b, { op: "parts", set: [{ part: 0, name: "Shell" }] })
        magerie.mesh!.apply(b, { op: "part", part: 1, faces: magerie.mesh!.elements(b)!.faces.slice(0, 3).map(f => f.id), name: "Hatch" })
        magerie.mesh!.apply(b, { op: "parts", set: [{ part: 1, visible: false }] })
        const merged = magerie.mesh!.merge([{ snapshot: snap(a), name: "Box" }, { snapshot: snap(b), name: "Crate" }])!
        held.push(merged.snapshot)
        expect(`${merged.vertices} ${merged.faces}`).toBe("16 12")
        const parts = infoOf(merged.snapshot).parts!.map(p => `${p.part} ${p.name} [${p.group}] ${p.visible ? "shown" : "hidden"} ${p.faces}`)
        expect(parts).toEqual(["1 Lid [Box] shown 2", "0 Box 1 [Box] shown 4", "2 Shell [Crate] shown 3", "3 Hatch [Crate] hidden 3"])
    })

    test("slots: an equal slot with the same picture is shared, else added; slotOf maps each one", () => {
        const a = mesh("cube"), b = mesh("cube")
        magerie.mesh!.apply(b, { op: "slots", set: [{ slot: 1, name: "Glass", mode: "alphaBlend" }] })
        magerie.mesh!.apply(b, { op: "parts", set: [{ part: 0, slot: 1 }] })
        const merged = magerie.mesh!.merge([
            { snapshot: snap(a), name: "A", pictures: ["tex_a"] },
            { snapshot: snap(b), name: "B", pictures: ["tex_a", ""] },
        ])!
        held.push(merged.snapshot)
        // B's slot 0 is A's (equal, same picture); its Glass is added.
        expect(merged.slotOf).toEqual([[0], [0, 1]])
        const info = infoOf(merged.snapshot)
        expect(info.slots.map(s => `${s.name} ${s.mode}`)).toEqual(["Material opaque", "Glass alphaBlend"])
        expect(info.parts!.find(p => p.group === "B")!.slot).toBe(1)
        // The same slot with another picture stays a slot of its own.
        const other = magerie.mesh!.merge([{ snapshot: snap(a), name: "A", pictures: ["tex_a"] }, { snapshot: snap(a), name: "C", pictures: ["tex_c"] }])!
        held.push(other.snapshot)
        expect(other.slotOf).toEqual([[0], [1]])
    })

    test("past 32 slots it fails, and says what to do", () => {
        const a = mesh("cube")
        const s = snap(a)
        const pieces = Array.from({ length: 33 }, (_, i) => ({ snapshot: s, name: `Piece ${i + 1}`, pictures: [`tex_${i}`] }))
        expect(magerie.mesh!.merge(pieces)).toBeNull()
        expect(magerie.mesh!.lastError()).toBe("These meshes use more than 32 materials between them, so Piece 33 does not fit. Give the meshes fewer materials, or let them share one.")
    })

    test("weights come across by joint name onto the first mesh's skeleton", () => {
        const a = mesh("cube"), b = mesh("cube")
        for (const id of [a, b]) magerie.mesh!.apply(id, { op: "skeletonTemplate", joints: HUMANOID() })
        const verts = magerie.mesh!.elements(b)!.verts.map(v => v.id)
        expect(magerie.mesh!.apply(b, { op: "weights", verts, weights: [[HUMANOID()[1].name, 1]] }) !== null).toBe(true)
        const merged = magerie.mesh!.merge([{ snapshot: snap(a), name: "A" }, { snapshot: snap(b), name: "B" }])!
        held.push(merged.snapshot)
        const id = magerie.mesh!.create()!
        made.push(id)
        magerie.mesh!.copyFrom(id, merged.snapshot)
        const weights = Array.from(magerie.mesh!.arrays(id)!.weights ?? [])
        // The first cube's 8 vertices carry none, the second's 8 sum to 1 each.
        const sums = Array.from({ length: 16 }, (_, v) => weights.slice(v * 4, v * 4 + 4).reduce((x, y) => x + y, 0))
        expect(sums.map(x => Math.round(x * 100) / 100)).toEqual([...Array(8).fill(0), ...Array(8).fill(1)])
    })
})

describe("the Skeleton node's two outputs", () => {
    afterEach(cleanUp)

    test("its own mesh stands as Mesh 1: the Skeleton output wears it, the Mesh output is it", async () => {
        const def = getNodeRegistry().get("skeleton")!
        const id = skeletonForNode("own-1")!
        magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
        magerie.mesh!.apply(id, { op: "skeletonTemplate", joints: HUMANOID() })
        const count = magerie.mesh!.snapshotCount()
        const outs = await def.execute({}, createMockContext({ nodeId: "own-1" }))
        const [skeleton, meshOut] = [outs[0].output, outs[1].output]
        if (skeleton.type !== "skeleton" || meshOut.type !== "mesh") throw new Error(JSON.stringify(outs))
        expect(skeleton.meshes!.map(m => m.handle)).toEqual([skeleton.handle])
        expect(meshOut.handle).toBe(skeleton.handle)
        // One snapshot, three references (rig, wearer, Mesh output).
        expect(magerie.mesh!.snapshotCount()).toBe(count + 1)
        releaseOutputs(outs)
        expect(magerie.mesh!.snapshotCount()).toBe(count)
    })

    test("a wired Mesh 1 stands in for the own mesh; Mesh 2 is merged after it", async () => {
        const def = getNodeRegistry().get("skeleton")!
        const id = skeletonForNode("own-2")!
        magerie.mesh!.apply(id, { op: "primitive", shape: "sphere" })
        magerie.mesh!.apply(id, { op: "skeletonTemplate", joints: HUMANOID() })
        const a = mesh("cube"), b = mesh("cube")
        const sa = snap(a), sb = snap(b)
        const inputs: Record<string, unknown> = { "in-mesh-1": { type: "mesh", handle: sa }, "in-mesh-2": { type: "mesh", handle: sb } }
        const names: Record<string, string> = { "in-mesh-1": "Body", "in-mesh-2": "Coat" }
        const ctx = createMockContext({ nodeId: "own-2", getInput: ((p: string) => inputs[p]) as never, getInputName: ((p: string) => names[p] ?? null) as never })
        const outs = await def.execute({}, ctx)
        const [skeleton, meshOut] = [outs[0].output, outs[1].output]
        if (skeleton.type !== "skeleton" || meshOut.type !== "mesh") throw new Error(JSON.stringify(outs))
        // The sphere is left out while Mesh 1 is wired.
        expect(skeleton.meshes!.map(m => m.handle)).toEqual([sa, sb])
        const info = infoOf(meshOut.handle)
        expect(`${info.vertices} ${info.parts!.map(p => `${p.name}[${p.group}]`).join(",")}`).toBe("16 Body[Body],Coat[Coat]")
        releaseOutputs(outs)
        // Mesh 1 cut: the own mesh is back.
        delete inputs["in-mesh-1"]
        const again = await def.execute({}, ctx)
        const back = again[0].output
        if (back.type !== "skeleton") throw new Error(JSON.stringify(back))
        expect(back.meshes!.map(m => m.handle)).toEqual([back.handle, sb])
        releaseOutputs(again)
    })

    test("no joints, no own mesh, nothing wired: both outputs empty", async () => {
        const outs = await getNodeRegistry().get("skeleton")!.execute({}, createMockContext({ nodeId: "own-3" }))
        expect(outs.map(o => `${o.portId} ${o.output.type}`)).toEqual(["out-mesh empty", "out-skeleton empty"])
    })
})

describe("the rigged outputs a body part takes", () => {
    afterEach(cleanUp)

    test("Mesh then Skeleton; the Skeleton holds the mesh as its one wearer, with references of its own", () => {
        expect(RIGGED_OUTPUTS.map(p => `${p.id}:${p.name}:${p.type}`)).toEqual(["out-mesh:Mesh:mesh", "out-skeleton:Skeleton:skeleton"])
        const a = mesh("cube")
        magerie.mesh!.apply(a, { op: "skeletonTemplate", joints: HUMANOID() })
        const s = magerie.mesh!.snapshot(a)!
        const count = magerie.mesh!.snapshotCount()
        const outs = riggedOutputs(s, 512)
        expect(outs.map(o => `${o.portId} ${o.output.type}`)).toEqual(["out-mesh mesh", "out-skeleton skeleton"])
        const skeleton = outs[1].output
        if (skeleton.type !== "skeleton") throw new Error("no skeleton")
        expect(`${skeleton.handle === s} ${skeleton.meshes!.map(m => m.handle === s)}`).toBe("true true")
        releaseOutputs(outs)
        expect(magerie.mesh!.snapshotCount()).toBe(count - 1)
    })
})

describe("a board saved with a Character wire opens unchanged", () => {
    afterEach(cleanUp)

    test("the wire into the Scene stays; the output reads Skeleton, and the new Mesh output is there unwired", () => {
        const doc = {
            nodes: [
                { id: "s", type: "skeleton", x: 0, y: 0, params: {}, inputs: [{ id: "s-in-mesh-1", name: "Mesh 1", type: "mesh" }], outputs: [{ id: "s-out-skeleton", name: "Character", type: "skeleton" }] },
                { id: "sc", type: "scene", x: 400, y: 0, params: { objects: 2 }, inputs: [{ id: "sc-in-object-1", name: "Object 1", type: "mesh" }], outputs: [] },
            ],
        }
        const nodes = documentNodesToGraphNodes(doc.nodes as never)
        const s = nodes.find(n => n.id === "s")!
        expect(s.outputs.map(p => `${p.id}:${p.name}:${p.type}`)).toEqual(["s-out-skeleton:Skeleton:skeleton", "s-out-mesh:Mesh:mesh"])
        expect(nodes.find(n => n.id === "sc")!.inputs.some(p => p.id === "sc-in-object-1")).toBe(true)
    })
})
