// A save's asset GC keeps what undo can still bring back (#78).
//
// Every person's save sweeps the asset blobs the saved graph no longer
// references (gcOrphanAssets, #105). It looked only at the CURRENT
// graph, but the undo history still holds graphs that reference those
// assets: delete an Image node that shows an embedded picture, Cmd+S, then
// Cmd+Z, and the node came back pointing at bytes the save had just deleted.
// The next save wrote that dangling ref into the file. The same for a cloned
// library brush whose add was undone and then redone across a save (the
// issue's case): the redo restores nodes whose textures were swept.
//
// Driven through useGraphActions (the board's history) and useDocumentSave's
// Cmd+S, against a real .mage, reopened to read what the file holds:
//  - delete, save, undo, save: the image's bytes are still in the file;
//  - add, undo, save, redo, save: the redone node's bytes are still there;
//  - once no history entry references the asset (a new edit drops the redo
//    land), the next save does delete it.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, wallSleep } from "./framework"
import { View } from "magerie-react"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { useDocumentSave } from "../src/app"
import type { UseDocumentSaveResult } from "../src/app"
import { useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import type { ActionLog } from "../src/actions"
import { getNodeRegistry } from "../src/nodes"

const ASSET = "picture-78.png"
const IMG = "img-78"
const OTHER = "note-78"

interface World {
    path: string
    handle: { current: DocumentHandle | null }
    dispatch: (action: NodeGraphAction) => void
    undo: () => boolean
    redo: () => boolean
    graph: () => Graph
    save: UseDocumentSaveResult
    saves: () => number
}

function imageNode(): Graph["nodes"][number] {
    return {
        id: IMG, type: "image", x: 0, y: 0, width: 200, height: 200, label: "Picture",
        params: { assetRef: `assets/${ASSET}` },
        inputs: [], outputs: [],
    } as unknown as Graph["nodes"][number]
}

function otherNode(): Graph["nodes"][number] {
    return {
        id: OTHER, type: "markdown", x: 300, y: 0, width: 200, height: 120, label: "Note",
        params: { text: "hello" },
        inputs: [], outputs: [],
    } as unknown as Graph["nodes"][number]
}

describe("a save's asset GC keeps what undo can bring back (#78)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function world(tag: string, initial: Graph): World {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-gc-undo-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        magerie.fs.mkdir(dir, true)
        const path = magerie.fs.join(dir, "doc.mage")
        const created = createDocument(path, "GC undo")
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        // The picture an image drop embeds (any bytes do: GC reads refs).
        expect(created.value.writeAsset(ASSET, "importedImage", new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]).buffer)).toBe(true)
        const handle = { current: created.value as DocumentHandle | null }
        let saves = 0
        let api: Omit<World, "path" | "handle" | "saves"> | undefined
        function Harness() {
            const { graph, handleAction, undo, redo, actionLog } = useGraphActions(initial)
            const graphRef = React.useRef(graph)
            graphRef.current = graph
            const logRef = React.useRef<ActionLog | null>(actionLog)
            logRef.current = actionLog
            const save = useDocumentSave({
                graphRef,
                reconstructRootGraph: () => graphRef.current,
                subgraphPathRef: { current: [] },
                docHandleRef: handle,
                setDocHandle: (h) => { handle.current = h },
                documentNameRef: { current: "GC undo" },
                filePathRef: { current: path },
                setFilePath: () => {},
                setIsDirty: (dirty) => { if (!dirty) saves++ },
                addRecentDocument: () => {},
                markGraphSavedRef: { current: null },
                getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [],
                setNodeInstanceState: () => {},
                // The board's undo history (GraphContentArea publishes it).
                historyLogRef: logRef,
            })
            api = { dispatch: handleAction, undo, redo, graph: () => graphRef.current, save }
            return <View />
        }
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness never rendered")
        const a = api
        return {
            path, handle, saves: () => saves,
            dispatch: (action) => { a.dispatch(action); flushAll() },
            undo: () => { const r = a.undo(); flushAll(); return r },
            redo: () => { const r = a.redo(); flushAll(); return r },
            graph: () => a.graph(),
            save: a.save,
        }
    }

    async function cmdS(w: World): Promise<void> {
        const saves0 = w.saves()
        w.save.handleSaveDocument()
        const start = Date.now()
        while (w.saves() === saves0) {
            if (Date.now() - start > 5000) throw new Error("the save never landed")
            await wallSleep(5)
        }
    }

    function fileHasAsset(w: World): boolean {
        const opened = openDocumentForEdit(w.path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        try {
            return opened.value.hasAsset(ASSET)
        } finally {
            opened.value.close()
        }
    }

    const hasNode = (w: World, id: string) => w.graph().nodes.some(n => n.id === id)

    test("delete, save, undo, save: the picture is still in the file", async () => {
        const w = world("delete", { nodes: [imageNode(), otherNode()], connections: [] } as unknown as Graph)
        await cmdS(w)
        expect(fileHasAsset(w)).toBe(true)

        w.dispatch({ type: "removeNodes", nodeIds: [IMG] })
        expect(hasNode(w, IMG)).toBe(false)
        await cmdS(w)
        expect(w.undo()).toBe(true)
        expect(hasNode(w, IMG)).toBe(true)
        await cmdS(w)
        expect(fileHasAsset(w)).toBe(true)
    })

    test("add, undo, save, redo, save: the redone node's picture is still in the file", async () => {
        const w = world("redo", { nodes: [otherNode()], connections: [] } as unknown as Graph)
        w.dispatch({ type: "addNode", node: imageNode() })
        expect(hasNode(w, IMG)).toBe(true)
        expect(w.undo()).toBe(true)
        expect(hasNode(w, IMG)).toBe(false)
        await cmdS(w)
        expect(w.redo()).toBe(true)
        expect(hasNode(w, IMG)).toBe(true)
        await cmdS(w)
        expect(fileHasAsset(w)).toBe(true)
    })

    test("once no history entry can bring it back, the save deletes it", async () => {
        const w = world("drop", { nodes: [otherNode()], connections: [] } as unknown as Graph)
        w.dispatch({ type: "addNode", node: imageNode() })
        expect(w.undo()).toBe(true)
        // A new edit drops the redo land, and the add with it.
        w.dispatch({ type: "moveNodes", nodeIds: [OTHER], dx: 10, dy: 0, interim: false })
        expect(w.redo()).toBe(false)
        await cmdS(w)
        expect(fileHasAsset(w)).toBe(false)
    })
})
