// A node that comes onto a board from outside this session (a library drop,
// a paste, a file) brings no run state with it: a JavaScript node runs only
// on a Run or Play the person gives here, whatever its saved params say.
//
// Driven through the production wiring: a real User Library .mage loaded by
// loadUserLibraries, the drop's payload (buildAddMalAssetPayload, as
// useGraphFileDrop and the Omni Assets click build it), the addNodes action
// it emits, useGraphPipelineSync and the native engine running the
// Subgraph's interior on a trusted board.

import React, { useEffect, useRef } from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { UseGraphPipelineSyncResult } from "../src/app"
import { hasArchive, createDocument, type DocumentGraph, type AnyDocumentNode, type DocumentHandle } from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import { loadUserLibraries } from "../src/user-library"
import { buildAddMalAssetPayload } from "../src/node-graph/addMalAsset"
import { createGraphNode, convertSelectionToSubgraph, wrapDocumentAsSubgraph } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { clearAllJavaScriptArms, setJavaScriptDocumentTrusted, getNodeRegistry } from "../src/nodes"
import { javaScriptNode } from "../src/nodes/generators/javascript"
import { createMockContext } from "./test-helpers"

interface Api { sync: UseGraphPipelineSyncResult; pipe: UsePipelineResult; graphRef: { current: Graph } }

function Harness({ onReady }: { onReady: (api: Api) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>({ nodes: [], connections: [] })
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph([], [])
        onReady({ sync, pipe, graphRef })
    })
    return <View testID="library-drop-run-state-harness" style={{ width: 4, height: 4 }} />
}

function mount(): Api {
    let api: Api | null = null
    mountTestHarness(<Harness onReady={(a) => { api = a }} />)
    flushAll()
    if (!api) throw new Error("harness")
    return api
}

type Ran = { __libraryDropRan?: number }
const ranCount = (): number => (globalThis as Ran).__libraryDropRan ?? 0
const CODE = "globalThis.__libraryDropRan = (globalThis.__libraryDropRan || 0) + 1"

/** A library .mage whose one exported asset is a Subgraph holding a
 *  JavaScript node saved with a Run nonce, as a file from a session where it
 *  was Run (or one written by hand) carries it. */
function writeLibrary(dir: string): { path: string; wrapperId: string } {
    const fs = getFS()
    const board = createGraphNode({ type: "noise", id: "lib-noise", x: 0, y: 0 })
    const js = createGraphNode({ type: "javascript", id: "lib-js", x: 0, y: 0 })
    js.params = { ...(js.params as object), code: CODE, _runNonce: 4 } as never
    const grouped = convertSelectionToSubgraph({ nodes: [board, js], connections: [] }, new Set(["lib-js"]))
    if (!grouped) throw new Error("group")
    const wrapper = grouped.graph.nodes.find(n => n.id === grouped.wrapperId)!
    const path = fs.join(dir, "shared-tools.mage")
    const doc = createDocument(path, "shared-tools")
    if (!doc.ok) throw new Error(doc.error.message)
    const graph: DocumentGraph = { nodes: [{ ...wrapper, exported: true } as unknown as AnyDocumentNode], connections: [] }
    doc.value.updateGraph(graph)
    doc.value.save()
    doc.value.close()
    return { path, wrapperId: wrapper.id }
}

describeIf(hasArchive() && hasNativeFS(), "a node from outside the session brings no run state", () => {
    let dir = ""
    beforeEach(() => {
        _resetRootGraphHandleForTests()
        _resetChildGraphsForTests()
        clearAllJavaScriptArms()
        // A new board, or one the person trusted: no prompt stands in the way.
        setJavaScriptDocumentTrusted(true)
        delete (globalThis as Ran).__libraryDropRan
        const fs = getFS()
        dir = fs.join(fs.tempDir, `library-drop-run-state-${Date.now()}`)
        fs.mkdir(dir)
    })
    afterEach(async () => {
        delete (globalThis as Ran).__libraryDropRan
        clearAllJavaScriptArms()
        await getFS().deleteRecursive(dir)
    })

    test("a library Subgraph dropped on a trusted board runs its JavaScript only on a Run", async () => {
        const { wrapperId } = writeLibrary(dir)
        const loaded = loadUserLibraries({ dir })
        if (!loaded.ok) throw new Error(loaded.error)
        const registry = loaded.registries.find(r => r.libId === "shared-tools")
        if (!registry) throw new Error("the library did not load")
        try {
            const payload = buildAddMalAssetPayload(
                { type: "addAsset", assetType: "subgraph", ref: { kind: "userLib", libId: "shared-tools", id: wrapperId } },
                { world: { x: 0, y: 0 }, hasDocHandle: false, registry },
            )
            if (!payload) throw new Error("no payload")
            const { sync, pipe, graphRef } = mount()
            graphRef.current = { nodes: [...payload.nodes], connections: [...payload.connections] }
            sync.handleAction({ type: "addNodes", nodes: payload.nodes, connections: payload.connections } as NodeGraphAction)
            await pipe.engine.execute()
            flushAll()
            expect(`dropped, no Run: setup ran ${ranCount()} time(s)`).toBe("dropped, no Run: setup ran 0 time(s)")

            // Liveness: inside the Subgraph, the person's Run runs it.
            const wrapper = payload.nodes[0] as GraphNode & { subgraph?: Graph }
            const inside = wrapper.subgraph!
            const inner = inside.nodes.find(n => n.type === "javascript")!
            sync.setPipelineGraph(toExecutableNodes(inside.nodes), inside.connections)
            await pipe.engine.execute()
            flushAll()
            expect(`entered, no Run: setup ran ${ranCount()} time(s)`).toBe("entered, no Run: setup ran 0 time(s)")
            sync.handleAction({ type: "nodeButtonPress", nodeId: inner.id, nodeType: "javascript", buttonKey: "run" } as NodeGraphAction)
            await pipe.engine.execute()
            flushAll()
            expect(`after Run: setup ran ${ranCount()} time(s)`).toBe("after Run: setup ran 1 time(s)")
        } finally {
            for (const r of loaded.registries) r.close()
        }
    })

    /** A board-level JavaScript node whose saved params carry a Run nonce. */
    function savedRun(id: string): GraphNode {
        const js = createGraphNode({ type: "javascript", id, x: 0, y: 0 })
        js.params = { ...(js.params as object), code: CODE, _runNonce: 4 } as never
        return js
    }

    async function settle(pipe: UsePipelineResult): Promise<void> {
        await pipe.engine.execute()
        flushAll()
    }

    test("a .mage dropped on the board (Subgraph import) runs nothing until a Run", async () => {
        const fs = getFS()
        const path = fs.join(dir, "dropped.mage")
        const doc = createDocument(path, "dropped")
        if (!doc.ok) throw new Error(doc.error.message)
        const js = savedRun("drop-js")
        doc.value.updateGraph({ nodes: [js as unknown as AnyDocumentNode], connections: [] })
        doc.value.save()
        doc.value.close()
        const wrapped = wrapDocumentAsSubgraph(path, null, { x: 0, y: 0, registry: getNodeRegistry() })
        if (!wrapped.ok) throw new Error(wrapped.error.message)
        const { sync, pipe, graphRef } = mount()
        graphRef.current = { nodes: [wrapped.value.node], connections: [] }
        sync.handleAction({ type: "addNodes", nodes: [wrapped.value.node], connections: [] } as NodeGraphAction)
        await settle(pipe)
        expect(`dropped .mage, no Run: setup ran ${ranCount()} time(s)`).toBe("dropped .mage, no Run: setup ran 0 time(s)")
    })

    // A paste, a duplicate, an agent's addNode and a port drag all hand the
    // board a node as given: addNode / addNodes.
    test("a node added with a saved nonce (paste, duplicate, an agent's addNode) runs nothing", async () => {
        const { sync, pipe, graphRef } = mount()
        const one = savedRun("paste-one")
        const many = [savedRun("paste-a"), savedRun("paste-b")]
        graphRef.current = { nodes: [one, ...many], connections: [] }
        sync.handleAction({ type: "addNode", node: one } as NodeGraphAction)
        sync.handleAction({ type: "addNodes", nodes: many, connections: [] } as NodeGraphAction)
        await settle(pipe)
        expect(`added, no Run: setup ran ${ranCount()} time(s)`).toBe("added, no Run: setup ran 0 time(s)")
        // Liveness: the person's Run on one of them runs it, once.
        sync.handleAction({ type: "nodeButtonPress", nodeId: "paste-a", nodeType: "javascript", buttonKey: "run" } as NodeGraphAction)
        await settle(pipe)
        expect(`after Run: setup ran ${ranCount()} time(s)`).toBe("after Run: setup ran 1 time(s)")
    })

    // Undo and redo, an open and a level change push a whole graph.
    test("a graph pushed with a saved nonce (undo, redo, open, a level change) runs nothing", async () => {
        const { sync, pipe, graphRef } = mount()
        const js = savedRun("pushed")
        graphRef.current = { nodes: [js], connections: [] }
        sync.setPipelineGraph(toExecutableNodes([js]), [])
        await settle(pipe)
        sync.handleAction({ type: "setGraph", graph: { nodes: [js], connections: [] } } as NodeGraphAction)
        await settle(pipe)
        expect(`pushed, no Run: setup ran ${ranCount()} time(s)`).toBe("pushed, no Run: setup ran 0 time(s)")
    })

    test("an agent's write of _runNonce runs nothing", async () => {
        const { sync, pipe, graphRef } = mount()
        const js = createGraphNode({ type: "javascript", id: "agent-js", x: 0, y: 0 })
        js.params = { ...(js.params as object), code: CODE } as never
        graphRef.current = { nodes: [js], connections: [] }
        sync.handleAction({ type: "addNode", node: js } as NodeGraphAction)
        await settle(pipe)
        sync.handleAction({ type: "paramChange", nodeId: "agent-js", paramKey: "_runNonce", value: 9, interim: false } as NodeGraphAction)
        await settle(pipe)
        expect(`written, no Run: setup ran ${ranCount()} time(s)`).toBe("written, no Run: setup ran 0 time(s)")
    })

    test("an undo that brings back a deleted node does not run it again", async () => {
        const { sync, pipe, graphRef } = mount()
        const js = createGraphNode({ type: "javascript", id: "undo-js", x: 0, y: 0 })
        js.params = { ...(js.params as object), code: CODE } as never
        graphRef.current = { nodes: [js], connections: [] }
        sync.handleAction({ type: "addNode", node: js } as NodeGraphAction)
        sync.handleAction({ type: "nodeButtonPress", nodeId: "undo-js", nodeType: "javascript", buttonKey: "run" } as NodeGraphAction)
        await settle(pipe)
        // Liveness: the Run ran it.
        expect(`Run: setup ran ${ranCount()} time(s)`).toBe("Run: setup ran 1 time(s)")
        graphRef.current = { nodes: [], connections: [] }
        sync.handleAction({ type: "removeNodes", nodeIds: ["undo-js"] } as NodeGraphAction)
        await settle(pipe)
        graphRef.current = { nodes: [js], connections: [] }
        sync.handleAction({ type: "setGraph", graph: { nodes: [js], connections: [] } } as NodeGraphAction)
        await settle(pipe)
        expect(`undone: setup ran ${ranCount()} time(s)`).toBe("undone: setup ran 1 time(s)")
    })

    test("the executor arms on a Run request, never on params", async () => {
        const params = { code: CODE, _runNonce: 3 } as never
        await javaScriptNode.execute(params, createMockContext({ nodeId: "unit-js" }))
        expect(`params only: setup ran ${ranCount()} time(s)`).toBe("params only: setup ran 0 time(s)")
    })
})
