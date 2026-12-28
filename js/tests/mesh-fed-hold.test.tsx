// A wired Mesh node: an edit holds it (#1449, docs/design/3d-mesh.md 8.4).
// The engine's fed record (the hash of the mesh last taken from the input,
// and whether it was edited since) is saved with the mesh and stepped with
// undo; wearing a Skeleton is not an edit. On the real pipeline, the issue's
// path: a Terrain fed to a Mesh node, rocks added (a vertex raised), the
// document saved and opened again: the edit is there and the node holds it
// while the Terrain changes, its new mesh waiting until Take Input. A file
// from before the record holds a mesh that differs from its input and
// follows one that matches. An agent takes the input with the op
// {op:"takeInput"}, one step on the board's history.

import { describe, describeIf, test, expect, afterEach, settle } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { meshInputWaiting, parkMeshBytes, peekMeshForNode, releaseAllMeshes, takeMeshInputNow } from "../src/mesh"
import { meshStep } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import type { MeshOp } from "../src/magerie"
import { bodyOps } from "./made-body"

const made: string[] = []
const snapshots: string[] = []

function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function snapshot(id: string): string {
    const s = magerie.mesh!.snapshot(id)!
    snapshots.push(s)
    return s
}

function cleanup(): void {
    for (const s of snapshots.splice(0)) magerie.mesh!.releaseSnapshot(s)
    for (const id of made.splice(0)) magerie.mesh!.release(id)
    releaseAllMeshes()
}

const info = (id: string) => magerie.mesh!.info(id)!
const shapeOf = (id: string) => magerie.mesh!.elements(id)!.verts.map(v => [...v.co])

/** Vertex `index` raised `dy` metres: one edit step. */
function raise(id: string, dy: number, index = 0): void {
    const v = magerie.mesh!.elements(id)!.verts[index]
    expect(magerie.mesh!.apply(id, { op: "transform", verts: [v.id], translate: [0, dy, 0] })).not.toBe(null)
}

/** A sphere engine standing in for an upstream node's output. */
function upstream(shape: "sphere" | "cylinder" = "sphere"): string {
    const id = engine()
    expect(magerie.mesh!.apply(id, { op: "primitive", shape })).not.toBe(null)
    return id
}

describe("Mesh engine: the fed record", () => {
    afterEach(cleanup)

    test("a feed records the input's hash, unedited; an edit marks it edited; both come back from the saved bytes", () => {
        const source = upstream()
        const input = snapshot(source)
        const node = engine()
        expect(magerie.mesh!.feed(node, input)).toBe(true)
        expect(magerie.mesh!.snapshotHash(input)).toBe(info(source).hash)
        expect(info(node).fed).toEqual({ hash: info(source).hash, edited: false })
        expect(magerie.mesh!.history(node)!.undo).toBe(0)
        const unedited = engine()
        expect(magerie.mesh!.load(unedited, magerie.mesh!.toBytes(node)!)).toBe(true)
        expect(info(unedited).fed).toEqual({ hash: info(source).hash, edited: false })
        raise(node, 0.25)
        expect(info(node).fed).toEqual({ hash: info(source).hash, edited: true })
        const reopened = engine()
        expect(magerie.mesh!.load(reopened, magerie.mesh!.toBytes(node)!)).toBe(true)
        expect(info(reopened).fed).toEqual({ hash: info(source).hash, edited: true })
        expect(shapeOf(reopened)).toEqual(shapeOf(node))
        expect(shapeOf(reopened)).not.toEqual(shapeOf(source))
    })

    test("undo past the edit is unedited again, redo edited; a mesh never fed has no record", () => {
        const source = upstream()
        const node = engine()
        expect(magerie.mesh!.feed(node, snapshot(source))).toBe(true)
        raise(node, 0.25)
        expect(magerie.mesh!.undo(node)).toBe(true)
        expect(info(node).fed!.edited).toBe(false)
        expect(magerie.mesh!.redo(node)).toBe(true)
        expect(info(node).fed!.edited).toBe(true)
        expect(info(source).fed).toBeUndefined()
        const copy = engine()
        expect(magerie.mesh!.copyFrom(copy, snapshot(source))).toBe(true)
        expect(info(copy).fed).toBeUndefined()
    })

    test("Take Input is one undo step: the input's mesh, unedited; undo brings the edits and the old record back", () => {
        const source = upstream()
        const node = engine()
        expect(magerie.mesh!.feed(node, snapshot(source))).toBe(true)
        const firstHash = info(node).fed!.hash
        raise(node, 0.25)
        const edited = shapeOf(node)
        const next = upstream("cylinder")
        expect(magerie.mesh!.feed(node, snapshot(next), true)).toBe(true)
        expect(magerie.mesh!.history(node)!.undoLabel).toBe("Take Input")
        expect(info(node).fed).toEqual({ hash: info(next).hash, edited: false })
        expect(shapeOf(node)).toEqual(shapeOf(next))
        expect(magerie.mesh!.undo(node)).toBe(true)
        expect(shapeOf(node)).toEqual(edited)
        expect(info(node).fed).toEqual({ hash: firstHash, edited: true })
        expect(magerie.mesh!.redo(node)).toBe(true)
        expect(info(node).fed).toEqual({ hash: info(next).hash, edited: false })
    })

    test("wearing a Skeleton is not an edit: a fed rigged mesh wearing one still follows", () => {
        const body = engine()
        for (const op of bodyOps()) expect(magerie.mesh!.apply(body, op)).not.toBe(null)
        const node = engine()
        expect(magerie.mesh!.feed(node, snapshot(body))).toBe(true)
        expect(magerie.mesh!.wear(node, body, "mesh-fed-hold-skeleton")).not.toBe(null)
        expect(info(node).fed!.edited).toBe(false)
        raise(node, 0.1)
        expect(info(node).fed!.edited).toBe(true)
    })
})

function execNode(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...def.getDefaultParams(), ...params },
    } as unknown as ExecutableNode
}

const SRC = "fh-src", TERRAIN = "fh-terrain", MESH = "fh-mesh"
const WIRES: Connection[] = [
    { id: "fh-w1", fromNodeId: SRC, fromPortId: "out-image", toNodeId: TERRAIN, toPortId: "in-height" },
    { id: "fh-w2", fromNodeId: TERRAIN, fromPortId: "out-mesh", toNodeId: MESH, toPortId: "in-mesh" },
]

describeIf(isGPUAvailable(), "A Terrain fed to a Mesh node: the edit is kept through a reopen and an upstream change (#1449)", () => {
    let pipe: NativePipelineEngine | null = null

    afterEach(() => {
        pipe?.dispose()
        pipe = null
        cleanup()
    })

    function open(color: string): NativePipelineEngine {
        pipe?.dispose()
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        pipe = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        pipe.setGraph([
            execNode(SRC, "solidColor", { color, width: 64, height: 64 }),
            execNode(TERRAIN, "terrain", { grid: 8, size: 10, height: 2 }),
            execNode(MESH, "mesh", {}),
        ], WIRES)
        return pipe
    }

    /** Every node run, the Terrain's late mesh landed and the Mesh node run
     *  on it (the landing marks it; the app's next pass runs it). */
    async function run(why: string): Promise<void> {
        const p = pipe!
        for (const pass of ["", " (landed)"]) {
            await p.execute()
            await settle(why + pass, () => p.getState().executingNodes.size === 0, { pump: "frames", budgetMs: 10000 })
        }
    }

    const mine = () => peekMeshForNode(MESH)!
    const terrainShape = () => shapeOf(peekMeshForNode(TERRAIN)!)

    /** The document closed and opened again: every mesh released, the Mesh
     *  node's saved bytes parked as restoreMeshes parks them. */
    async function reopen(bytes: ArrayBuffer, color: string): Promise<void> {
        pipe?.dispose()
        pipe = null
        releaseAllMeshes()
        parkMeshBytes(MESH, () => bytes)
        open(color)
        await run("reopened")
    }

    test("edited, saved, opened again: the edit is there, held; a new Terrain waits until Take Input", async () => {
        open("#808080")
        await run("first terrain")
        expect(shapeOf(mine())).toEqual(terrainShape())
        // The rocks: the middle vertex of the 9 x 9 grid raised a metre.
        raise(mine(), 1, 40)
        const edited = shapeOf(mine())
        expect(edited).not.toEqual(terrainShape())
        await reopen(magerie.mesh!.toBytes(mine())!, "#808080")
        expect(shapeOf(mine())).toEqual(edited)
        expect(info(mine()).fed?.edited).toBe(true)
        expect(meshInputWaiting(MESH)).toBe(false)
        // The Terrain changes: the edit stays, the new mesh waits.
        pipe!.updateNodeParams(SRC, { color: "#ffffff" })
        await run("brighter terrain")
        expect(terrainShape()).not.toEqual(edited)
        expect(shapeOf(mine())).toEqual(edited)
        expect(meshInputWaiting(MESH)).toBe(true)
        expect(takeMeshInputNow(MESH)).toBe(true)
        expect(shapeOf(mine())).toEqual(terrainShape())
        expect(meshInputWaiting(MESH)).toBe(false)
        // Taken, unedited: it follows the next change by itself.
        pipe!.updateNodeParams(SRC, { color: "#404040" })
        await run("darker terrain")
        expect(shapeOf(mine())).toEqual(terrainShape())
        expect(takeMeshInputNow(MESH)).toBe(false)
    })

    test("an unedited node saved and opened follows the Terrain as before", async () => {
        open("#808080")
        await run("first terrain")
        await reopen(magerie.mesh!.toBytes(mine())!, "#808080")
        expect(info(mine()).fed?.edited).toBe(false)
        pipe!.updateNodeParams(SRC, { color: "#ffffff" })
        await run("brighter terrain")
        expect(shapeOf(mine())).toEqual(terrainShape())
        expect(meshInputWaiting(MESH)).toBe(false)
    })

    test("its input is a node this build does not have: opened, it keeps its saved mesh, edited or not, and saves it again", async () => {
        open("#808080")
        await run("first terrain")
        const plain = magerie.mesh!.toBytes(mine())!
        raise(mine(), 1, 40)
        const edited = magerie.mesh!.toBytes(mine())!
        for (const saved of [plain, edited]) {
            pipe?.dispose()
            releaseAllMeshes()
            const registry = getNodeRegistry()
            pipe = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, { getDefinition: type => registry.get(type) })
            const gone = {
                id: "fh-gone", type: "futureRig", x: 0, y: 0, label: "Rig", inputs: [], params: {},
                outputs: [{ id: "out-mesh", name: "Mesh", type: "mesh" }],
            } as unknown as ExecutableNode
            parkMeshBytes(MESH, () => saved)
            pipe.setGraph([gone, execNode(MESH, "mesh", {})], [{ id: "fh-w3", fromNodeId: "fh-gone", fromPortId: "out-mesh", toNodeId: MESH, toPortId: "in-mesh" }])
            await run("opened without its input's node")
            const kept = magerie.mesh!.create()!
            made.push(kept)
            expect(magerie.mesh!.load(kept, saved)).toBe(true)
            expect(shapeOf(mine())).toEqual(shapeOf(kept))
            expect(info(mine()).fed).toEqual(info(kept).fed)
            expect(meshInputWaiting(MESH)).toBe(false)
        }
    })

    test("a file from before the record: a mesh that differs from its input holds, one that matches follows", async () => {
        open("#808080")
        await run("first terrain")
        // Bytes as an older build wrote them: the Terrain's mesh copied, no fed record.
        const old = engine()
        expect(magerie.mesh!.copyFrom(old, peekMeshForNode(TERRAIN)!)).toBe(true)
        const matching = magerie.mesh!.toBytes(old)!
        raise(old, 1, 40)
        const differing = magerie.mesh!.toBytes(old)!
        const edited = shapeOf(old)
        expect(info(old).fed).toBeUndefined()
        await reopen(differing, "#808080")
        expect(shapeOf(mine())).toEqual(edited)
        expect(meshInputWaiting(MESH)).toBe(true)
        // An agent's takeInput: the input, one step Undo takes back.
        const log = new ActionLog()
        const take = [{ op: "takeInput" } as unknown as MeshOp]
        expect(meshStep(log, MESH, take)).toEqual({ applied: [{ op: "takeInput", label: "Take Input", made: { verts: [], edges: [], faces: [] }, edit: true }] })
        expect(shapeOf(mine())).toEqual(terrainShape())
        expect(meshStep(log, MESH, take).error).toContain("Nothing waits")
        expect(log.undo()).not.toBe(null)
        expect(shapeOf(mine())).toEqual(edited)
        expect(meshInputWaiting(MESH)).toBe(true)
        await reopen(matching, "#808080")
        pipe!.updateNodeParams(SRC, { color: "#ffffff" })
        await run("brighter terrain")
        expect(shapeOf(mine())).toEqual(terrainShape())
        expect(meshInputWaiting(MESH)).toBe(false)
    })
}, { platformGated: !isGPUAvailable() })
