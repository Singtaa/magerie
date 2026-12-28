// A wire is stored in one form, "{nodeId}-{localPortId}", the one the board's
// own drag stores (port review). A dropped .glb wrote its picture -> Material
// -> Mesh wires bare, and on main any later param write on that Mesh node
// (its material slot count following a slot made or deleted) cut them, since
// the hidden-port prune compared the node's prefixed ids with the bare wire.
// B1 fixed the prune; this fixes the writer and makes the reducer store every
// wire that enters the board in the one form, whoever made it (a paste, an
// agent, a drop). A loaded document's wires are left as they were saved.
//
// The drive: the real drop (magerie.injectFileDrop) on GraphContentArea, as
// App mounts it, with a document to embed the pictures in; then the slot
// count write the app's mesh-change sync sends (useGraphPipelineSync's
// onMeshChange: paramChange materialSlots, transient). Red on main: every
// Material wire into the Mesh is gone after either write.
//
// That half is by construction: the slot count is sent as the action the
// App-level sync sends, not by editing a mesh in the 3D editor, since the
// sync is mounted by App and not by GraphContentArea. When a cheap App-level
// drive exists, edit the mesh's slots there instead.

import React from "react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, fileDrop, settle, advanceFrames } from "./framework"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { applyGraphAction, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { toLocalPortId } from "../src/graph-model"
import type { Connection } from "../src/graph-model"
import { releaseAllMeshes } from "../src/mesh"
import { standinGlb, realPng, STANDIN_PARTS } from "./glb-standin"
import "../src/nodes"

const HAS_DROP = typeof magerie.injectFileDrop === "function" && magerie.mesh !== undefined

function twoNodes(): Graph {
    return {
        nodes: [createGraphNode({ type: "noise", id: "src", x: 0, y: 0 }), createGraphNode({ type: "blur", id: "b", x: 300, y: 0 })],
        connections: [],
    }
}
const bare = (id: string): Connection => ({ id, fromNodeId: "src", fromPortId: "out-image", toNodeId: "b", toPortId: "in-image" })
const ends = (g: Graph) => g.connections.map(c => [c.id, c.fromPortId, c.toPortId])

describe("a wire entering the board is stored in the board's one form", () => {
    test("addConnection, replaceConnection, addNodes and addNodeWithConnection store '<node>-<port>' for a bare end", () => {
        let g = applyGraphAction(twoNodes(), { type: "addConnection", connection: bare("c1") })
        expect(ends(g)).toEqual([["c1", "src-out-image", "b-in-image"]])
        g = applyGraphAction(g, { type: "replaceConnection", removeConnectionId: "c1", connection: bare("c2") })
        expect(ends(g)).toEqual([["c2", "src-out-image", "b-in-image"]])
        const b2 = createGraphNode({ type: "blur", id: "b2", x: 600, y: 0 })
        g = applyGraphAction(g, { type: "addNodes", nodes: [b2], connections: [{ ...bare("c3"), toNodeId: "b2" }] })
        expect(ends(g)[1]).toEqual(["c3", "src-out-image", "b2-in-image"])
        const b3 = createGraphNode({ type: "blur", id: "b3", x: 900, y: 0 })
        g = applyGraphAction(g, { type: "addNodeWithConnection", node: b3, connection: { ...bare("c4"), toNodeId: "b3" } })
        expect(ends(g)[2]).toEqual(["c4", "src-out-image", "b3-in-image"])
    })

    test("a wire already in the one form is kept as the same object", () => {
        const wire: Connection = { id: "c1", fromNodeId: "src", fromPortId: "src-out-image", toNodeId: "b", toPortId: "b-in-image" }
        const g = applyGraphAction(twoNodes(), { type: "addConnection", connection: wire })
        expect(g.connections[0]).toBe(wire)
    })

    test("setGraph (a document opening, an undo walk) keeps a saved wire's form", () => {
        const g = applyGraphAction(twoNodes(), { type: "setGraph", graph: { ...twoNodes(), connections: [bare("c1")] } })
        expect(ends(g)).toEqual([["c1", "out-image", "in-image"]])
    })
})

describeIf(HAS_DROP, "a dropped .glb keeps its Material wires when its slot count changes", () => {
    let doc: DocumentHandle | null = null
    beforeEach(() => releaseBoard())
    afterEach(() => {
        releaseBoard()
        releaseAllMeshes()
        doc?.close()
        doc = null
    })

    function makeDoc(): DocumentHandle {
        const dir = magerie.fs.join(magerie.fs.tempDir, `glb material wires ${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
        return created.value
    }

    /** Three materials, each with a picture the GPU reads, each on a part. */
    function threeMaterialGlb(dir: string): string {
        const parts = STANDIN_PARTS.map((p, i) => ({ ...p, material: i < 3 ? i : 0 }))
        const bytes = standinGlb(parts, { uvs: true, materials: [
            { name: "skin", picture: realPng(0) }, { name: "hair", picture: realPng(1) }, { name: "cape", picture: realPng(0) },
        ] })
        const path = magerie.fs.join(dir, "villager.glb")
        const w = magerie.fs.writeFileBuffer(path, bytes)
        if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
        return path
    }

    async function dropped() {
        doc = makeDoc()
        const dispatchRef: React.MutableRefObject<((action: NodeGraphAction) => void) | null> = { current: null }
        const appliedRef: React.MutableRefObject<Graph | null> = { current: null }
        mountTestHarness(
            <DocumentProvider handle={doc}>
                <GraphContentAreaBoard graph={{ nodes: [], connections: [] }} activeTool="pointer" dispatchRef={dispatchRef} appliedRef={appliedRef} />
            </DocumentProvider>
        )
        advanceFrames(3)
        const dir = magerie.fs.join(magerie.fs.tempDir, `glb material wires ${Date.now()}`, "models")
        magerie.fs.mkdir(dir, true)
        expect(fileDrop("node-graph", [threeMaterialGlb(dir)])).toBe(true)
        await settle("the drop's Mesh node on the board", () => !!appliedRef.current?.nodes.some(n => n.type === "mesh"))
        const graph = () => appliedRef.current!
        const mesh = graph().nodes.find(n => n.type === "mesh")!
        /** The Mesh node's Material inputs that have a wire, by local id. */
        const wired = () => graph().connections.filter(c => c.toNodeId === mesh.id).map(c => toLocalPortId(mesh.id, c.toPortId)).sort()
        const albedos = () => graph().connections.filter(c => toLocalPortId(c.toNodeId, c.toPortId) === "in-albedo").length
        const slots = (value: number | undefined) => dispatchRef.current!({ type: "paramChange", nodeId: mesh.id, paramKey: "materialSlots", value, interim: false, transient: true })
        return { graph, mesh, wired, albedos, slots }
    }

    test("the drop stores its wires as the board's drag does", async () => {
        const board = await dropped()
        expect(board.mesh.params?.materialSlots).toBe(3)
        const into = board.graph().connections.filter(c => c.toNodeId === board.mesh.id)
        expect(into.map(c => c.toPortId).sort()).toEqual(["in-material", "in-material-2", "in-material-3"].map(p => `${board.mesh.id}-${p}`))
        expect(into.every(c => c.fromPortId === `${c.fromNodeId}-out-material`)).toBe(true)
        expect(board.albedos()).toBe(3)
    })

    test("a slot made: all three Material wires stay", async () => {
        const board = await dropped()
        expect(board.wired()).toEqual(["in-material", "in-material-2", "in-material-3"])
        board.slots(4)
        expect(board.graph().nodes.find(n => n.id === board.mesh.id)!.params?.materialSlots).toBe(4)
        expect(board.wired()).toEqual(["in-material", "in-material-2", "in-material-3"])
        expect(board.albedos()).toBe(3)
    })

    test("a slot deleted: its own input's wire goes, the other two stay", async () => {
        const board = await dropped()
        expect(board.wired()).toEqual(["in-material", "in-material-2", "in-material-3"])
        board.slots(2)
        expect(board.graph().nodes.find(n => n.id === board.mesh.id)!.params?.materialSlots).toBe(2)
        expect(board.wired()).toEqual(["in-material", "in-material-2"])
    })
})
