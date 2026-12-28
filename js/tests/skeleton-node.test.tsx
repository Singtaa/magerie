// The Skeleton node (docs/design/3d-rigging-plan.md section 2): a 3D node
// whose joints live in a rig-only engine mesh by node id, starting empty;
// Mesh nodes wire into it (docs/design/3d-skeleton-wiring.md); its Character
// output is a snapshot that rides the native round trip; its joints save with the
// document as a Mesh node's mesh does and copy with a duplicate; its body
// draws the joints from the front and counts them.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, getText, expectElement, auditLayout, getPathBounds, getRect, elementExists, inkBounds, readRegion } from "./framework"
import { getNodeRegistry, wireRules } from "../src/nodes"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { arePortTypesCompatible, portTakesType, portTakerOf } from "../src/graph-model"
import { listSkeletonTemplates, skeletonForNode, peekMeshForNode, releaseAllMeshes, copyMeshToNode, noteMeshChanged } from "../src/mesh"
import { meshNodeBaker, restoreMeshes } from "../src/app"
import { createDocument, openDocumentForEdit, meshAssetId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { encodeNodeOutputToNative, translateNativeOutputToNodeOutput } from "../src/pipeline/nativeOutputCodec"
import { createMockContext } from "./test-helpers"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
const docPath = `${magerie.fs?.tempDir}/skeleton-node-${stamp}.mage`
const handles: DocumentHandle[] = []

function jointNames(meshId: string): string[] {
    return (magerie.mesh!.info(meshId)!.skeleton ?? []).map((j) => j.name)
}

describe("skeleton node", () => {
    afterEach(() => {
        releaseAllMeshes()
        for (const h of handles.splice(0)) h.close()
        magerie.fs?.delete(docPath)
    })

    test("type, 3D category, Skeleton and Mesh inputs, Skeleton and Mesh outputs; it starts with no joints and no undo step", () => {
        const def = getNodeRegistry().get("skeleton")!
        expect(def === undefined ? "unregistered" : `${def.displayName} ${def.category}`).toBe("Skeleton 3D")
        expect(def.ports.inputs.filter((p) => !p.visibleWhen)).toEqual([{ id: "in-mesh-1", name: "Mesh 1", type: "mesh" }, { id: "in-skeleton", name: "Skeleton", type: "skeleton" }])
        expect(def.ports.outputs).toEqual([{ id: "out-skeleton", name: "Skeleton", type: "skeleton" }, { id: "out-mesh", name: "Mesh", type: "mesh" }])
        const id = skeletonForNode("skel-fresh")!
        const info = magerie.mesh!.info(id)!
        expect(`${info.vertices} ${info.skeleton?.length ?? 0} undo ${magerie.mesh!.history(id)!.undo}`).toBe("0 0 undo 0")
    })

    test("a Character wires into a Scene Object input (Scene's own rule, port review B5), or into a Skeleton; the Mesh node takes none", () => {
        expect(arePortTypesCompatible("skeleton", "skeleton")).toBe(true)
        expect(arePortTypesCompatible("skeleton", "mesh")).toBe(false)
        expect(portTakesType("skeleton", "mesh", portTakerOf(wireRules, "scene"))).toBe(true)
        expect(portTakesType("skeleton", "mesh", portTakerOf(wireRules, "bake"))).toBe(false)
        expect(arePortTypesCompatible("mesh", "skeleton")).toBe(false)
        expect(arePortTypesCompatible("skeleton", "any")).toBe(true)
        const mesh = getNodeRegistry().get("mesh")!
        expect(mesh.ports.inputs.filter((p) => p.type === "skeleton").map((p) => p.id)).toEqual([])
    })

    test("its output is empty with no joints, then a snapshot that survives the native round trip", async () => {
        const def = getNodeRegistry().get("skeleton")!
        const ctx = createMockContext({ nodeId: "skel-exec" })
        expect((await def.execute({}, ctx))[0].output).toEqual({ type: "empty" })
        magerie.mesh!.apply(skeletonForNode("skel-exec")!, { op: "skeletonTemplate", joints: listSkeletonTemplates().find((t) => t.id === "humanoid")!.joints })
        const before = magerie.mesh!.snapshotCount()
        const outs = await def.execute({}, ctx)
        const out = outs[0].output
        expect(out.type === "skeleton" && out.handle.startsWith("mesh_") ? "snapshot" : JSON.stringify(out)).toBe("snapshot")
        const native = encodeNodeOutputToNative(outs[0])
        expect(native[0].handleKind).toBe("mesh")
        expect(translateNativeOutputToNodeOutput(native[0], "skeleton")).toEqual(out)
        magerie.mesh!.releaseSnapshot((out as { handle: string }).handle)
        expect(magerie.mesh!.snapshotCount()).toBe(before)
    })

    test("its joints save as the node's mesh asset and come back on open, ids and all; a copy shares them", () => {
        const NODE = "skel-save"
        const made = createDocument(docPath, "Skeleton Save")
        if (!made.ok) throw new Error("create failed")
        handles.push(made.value)
        made.value.updateGraph({ nodes: [createGraphNode({ type: "skeleton", id: NODE, x: 0, y: 0, label: "Skeleton" })], connections: [], annotations: [] } as never)
        const id = skeletonForNode(NODE)!
        magerie.mesh!.apply(id, { op: "skeletonTemplate", joints: listSkeletonTemplates().find((t) => t.id === "humanoid")!.joints, height: 1.7 })
        magerie.mesh!.apply(id, { op: "removeJoints", joints: [magerie.mesh!.info(id)!.skeleton![0].id + 6] })
        const saved = JSON.stringify(magerie.mesh!.info(id)!.skeleton)
        expect(made.value.save(() => meshNodeBaker(made.value)(NODE)).ok).toBe(true)
        expect(made.value.hasAsset(meshAssetId(NODE))).toBe(true)
        releaseAllMeshes()
        const opened = openDocumentForEdit(docPath, getNodeRegistry())
        if (!opened.ok) throw new Error("reopen failed")
        handles.push(opened.value)
        restoreMeshes(opened.value.document, opened.value)
        expect(peekMeshForNode(NODE)).toBe(undefined)
        const back = skeletonForNode(NODE)!
        expect(JSON.stringify(magerie.mesh!.info(back)!.skeleton)).toBe(saved)
        // A duplicate shares the joints until either changes.
        expect(copyMeshToNode("skel-copy", NODE)).toBe(true)
        expect(jointNames(skeletonForNode("skel-copy")!)).toEqual(jointNames(back))
    })

    test("the body draws the joints inside the node and counts them; it follows an edit", () => {
        const NODE = "skel-body"
        const graph: Graph = { nodes: [createGraphNode({ type: "skeleton", x: 60, y: 60, id: NODE, label: "Rig" })], connections: [] }
        function Board() {
            const { graph: g, handleAction, actionLog } = useGraphActions(graph)
            return <NodeGraphTestWrapper initialGraph={g} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)} initialViewport={{ x: 0, y: 0, scale: 1 }} />
        }
        mountTestHarness(<Board />)
        flushAll()
        expect(getText(`skeleton-count-${NODE}`)).toBe("No joints. Double-click to add.")
        expectElement(`skeleton-count-${NODE}`).toBeInsideOf(`node-${NODE}`)
        expectElement(`skeleton-count-${NODE}`).toMeetWCAG("AA")
        const id = skeletonForNode(NODE)!
        magerie.mesh!.apply(id, { op: "skeletonTemplate", joints: listSkeletonTemplates().find((t) => t.id === "humanoid")!.joints })
        noteMeshChanged(NODE)
        flushAll()
        const count = magerie.mesh!.info(id)!.skeleton!.length
        expect(getText(`skeleton-count-${NODE}`)).toBe(`${count} joints`)
        expectElement(`skeleton-balls-${NODE}`).toBeVisible()
        // The figure stands inside the node: taller than wide, as a person is.
        const figure = getPathBounds(`skeleton-balls-${NODE}`)!
        const node = getRect(`node-${NODE}`)!
        expect(figure.width > 10 && figure.height > figure.width).toBe(true)
        // Path bounds are the path's own: it fills the body inside the border.
        expect(figure.x >= 0 && figure.y >= 0 && figure.x + figure.width <= node.width && figure.y + figure.height <= node.height).toBe(true)
        expect(auditLayout(`node-${NODE}`).filter((i) => i.severity === "error")).toHaveLength(0)
    })

    test("a Skeleton holding its own mesh draws it, not 'No joints'; a wired Mesh 1 stands in for it there too", () => {
        const NODE = "skel-own"
        const nodes = [createGraphNode({ type: "skeleton", x: 60, y: 60, id: NODE, label: "Rig" }), createGraphNode({ type: "mesh", x: -300, y: 60, id: "body", label: "Body" })]
        const wire = { id: "w1", fromNodeId: "body", fromPortId: "body-out-mesh", toNodeId: NODE, toPortId: `${NODE}-in-mesh-1` }
        let act: ((a: NodeGraphAction) => void) | null = null
        function Board() {
            const { graph: g, handleAction, actionLog } = useGraphActions({ nodes, connections: [] } as Graph)
            act = handleAction
            return <NodeGraphTestWrapper initialGraph={g} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)} initialViewport={{ x: 400, y: 0, scale: 1 }} />
        }
        mountTestHarness(<Board />)
        flushAll()
        expect(getText(`skeleton-count-${NODE}`)).toBe("No joints. Double-click to add.")
        magerie.mesh!.apply(skeletonForNode(NODE)!, { op: "primitive", shape: "sphere" })
        noteMeshChanged(NODE)
        flushAll()
        expectElement(`skeleton-mesh-${NODE}`).toBeVisible()
        expectElement(`skeleton-mesh-${NODE}`).toBeInsideOf(`node-${NODE}`)
        expect(elementExists(`skeleton-count-${NODE}`)).toBe(false)
        // The sphere is drawn: ink in the middle of the body, none at its corner.
        const ink = inkBounds(readRegion(`skeleton-mesh-${NODE}`), { tolerance: 8 })!
        const box = getRect(`skeleton-mesh-${NODE}`)!
        expect(ink.width > box.width / 4 && ink.height > box.height / 4).toBe(true)
        expect(Math.abs(ink.x + ink.width / 2 - box.width / 2)).toBeLessThan(box.width / 4)

        act!({ type: "addConnection", connection: wire })
        flushAll()
        expect(elementExists(`skeleton-mesh-${NODE}`)).toBe(false)
        expect(getText(`skeleton-count-${NODE}`)).toBe("No joints. Double-click to add.")
        expect(auditLayout(`node-${NODE}`).filter((i) => i.severity === "error")).toHaveLength(0)
    })
})
