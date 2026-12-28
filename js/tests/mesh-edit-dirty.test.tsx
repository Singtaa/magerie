// An edit in the 3D editor leaves the board unsaved.
//
// The bug: a body reshaped for a quarter of an hour in the 3D editor never
// showed the board unsaved in the title bar, so it was taken as saved and
// nothing was on disk. The editor's edits go straight into the board's
// journal (meshStep), past handleActionApplied, which is where a board edit
// sets the dirty flag. App's own wiring for the editor, useAppMeshEditor,
// mounted as App mounts it.

import React, { useRef } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { useAppMeshEditor } from "../src/app"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { DocumentHandle } from "../src/document"
import type { MeshEditorController } from "../src/mesh-editor"
import { PlaybackStore } from "../src/pipeline"

const host: { editor: MeshEditorController | null; dirtied: number; steps: () => number } = { editor: null, dirtied: 0, steps: () => 0 }

function Host({ initial }: { initial: Graph }) {
    const { graph, actionLog } = useGraphActions(initial)
    const graphRef = useRef(graph)
    graphRef.current = graph
    const store = useRef(new PlaybackStore()).current
    const mesh = useAppMeshEditor({
        dispatchGraphActionRef: useRef<((action: NodeGraphAction) => void) | null>(null),
        graphUndoRef: useRef<(() => void) | null>(() => actionLog.undo()),
        graphRedoRef: useRef<(() => void) | null>(() => actionLog.redo()),
        historyLogRef: useRef(actionLog),
        graphRef,
        graphBridgeRef: useRef<GraphCommandBridge | null>(null),
        getNodeOutput: () => null,
        docHandleRef: useRef<DocumentHandle | null>(null),
        markDirty: () => { host.dirtied++ },
    }, "Board", store)
    host.editor = mesh.editor
    host.steps = () => actionLog.getState().undoCount
    return <View style={{ width: 200, height: 200 }} />
}

describe("3D editor: an edit leaves the board unsaved", () => {
    test("each edit made in the editor marks the board unsaved, as a board edit does", () => {
        const node = createGraphNode({ type: "mesh", x: 0, y: 0, id: "woman", label: "woman-body" })
        host.dirtied = 0
        mountTestHarness(<Host initial={{ nodes: [node], connections: [] }} />)
        host.editor!.editNode({ id: node.id, type: "mesh", label: "woman-body", params: node.params })
        flushAll()
        const before = host.steps()
        host.editor!.recordEdit("Move 2 vertices")
        flushAll()
        expect(host.steps()).toBe(before + 1)
        expect(host.dirtied).toBeGreaterThan(0)
    })

    test("an op run on the node from the editor (a menu's or an agent's) marks it unsaved", () => {
        const node = createGraphNode({ type: "mesh", x: 0, y: 0, id: "cube", label: "Cube" })
        mountTestHarness(<Host initial={{ nodes: [node], connections: [] }} />)
        host.editor!.editNode({ id: node.id, type: "mesh", label: "Cube", params: node.params })
        flushAll()
        host.dirtied = 0
        const ran = host.editor!.runOnNodes([node.id], { op: "primitive", shape: "cube" })
        expect(ran.error).toBeUndefined()
        expect(host.dirtied).toBeGreaterThan(0)
    })
})
