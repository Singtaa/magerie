// A save writes no saved thumbnails, and a file saved with them loses them
// at its next save.
//
// Every save wrote a 128 px PNG per node with an image output and named
// them in workspace.thumbnails, for the skeleton-first mount to show at open
// (AGR P4.2/P4.3). That mount never engaged (the board's first effect pass
// hydrated every node), so the pictures were never shown: the encode and the
// write cost every save the main thread, and the read cost every open. Both
// are gone. The map pinned each blob against the save's asset GC, so a file
// that has them must drop the map and let the GC take the blobs (after
// #915), or they stay in it for good.
//
// Driven through useGraphActions (the board's history) and useDocumentSave's
// Cmd+S against a real .mage, reopened to read what the file holds.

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

const IMG = "img-thumbs"
const BRUSH = "brush-thumbs"
const BRUSH_PREVIEW = "thumbnail-brush-preview.png"
const thumbnailOf = (nodeId: string) => `thumbnail-${nodeId}.png`
const SOME_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).buffer as ArrayBuffer

interface World {
    dispatch: (action: NodeGraphAction) => void
    graph: () => Graph
    save: UseDocumentSaveResult
    saves: () => number
}

function imageNode(): Graph["nodes"][number] {
    return {
        id: IMG, type: "image", x: 0, y: 0, width: 200, height: 200, label: "Picture",
        params: {},
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
    } as unknown as Graph["nodes"][number]
}

/** A brush whose picker preview is a "thumbnail" asset too, named by its
 *  params: the GC keeps it, saved thumbnails or not. */
function brushNode(): Graph["nodes"][number] {
    return {
        id: BRUSH, type: "brush", x: 400, y: 0, width: 200, height: 200, label: "Brush",
        params: { previewThumbnail: `assets/${BRUSH_PREVIEW}` },
        inputs: [], outputs: [],
    } as unknown as Graph["nodes"][number]
}

const board = (): Graph => ({ nodes: [imageNode(), brushNode()], connections: [] } as unknown as Graph)

describe("a file saved with thumbnails loses them at its next save", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function newPath(tag: string): string {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-thumbs-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        magerie.fs.mkdir(dir, true)
        return magerie.fs.join(dir, "doc.mage")
    }

    function mount(path: string, handle: DocumentHandle, initial: Graph): World {
        handles.push(handle)
        const handleRef = { current: handle as DocumentHandle | null }
        let saves = 0
        let api: Omit<World, "saves"> | undefined
        function Harness() {
            const { graph, handleAction, actionLog } = useGraphActions(initial)
            const graphRef = React.useRef(graph)
            graphRef.current = graph
            const logRef = React.useRef<ActionLog | null>(actionLog)
            logRef.current = actionLog
            const save = useDocumentSave({
                graphRef,
                reconstructRootGraph: () => graphRef.current,
                subgraphPathRef: { current: [] },
                docHandleRef: handleRef,
                setDocHandle: (h) => { handleRef.current = h },
                documentNameRef: { current: "Thumbnails" },
                filePathRef: { current: path },
                setFilePath: () => {},
                setIsDirty: (dirty) => { if (!dirty) saves++ },
                addRecentDocument: () => {},
                markGraphSavedRef: { current: null },
                getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [],
                setNodeInstanceState: () => {},
                historyLogRef: logRef,
            })
            api = { dispatch: handleAction, graph: () => graphRef.current, save }
            return <View />
        }
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness never rendered")
        const a = api
        return {
            saves: () => saves,
            dispatch: (action) => { a.dispatch(action); flushAll() },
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

    /** What the file on disk holds: its "thumbnail" assets and the map. */
    function onDisk(path: string): { thumbnails: string[]; named: string[] } {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        try {
            const doc = opened.value.document
            return {
                thumbnails: doc.assets.filter(a => a.type === "thumbnail").map(a => a.id).sort(),
                named: Object.keys(doc.workspace?.thumbnails ?? {}).sort(),
            }
        } finally {
            opened.value.close()
        }
    }

    /** A file as a save before this change left it: the board, the brush's
     *  preview, and a saved thumbnail named in the map. */
    function savedWithThumbnail(path: string): void {
        const made = createDocument(path, "Thumbnails")
        if (!made.ok) throw new Error(made.error.message)
        const doc = made.value
        expect(doc.writeAsset(BRUSH_PREVIEW, "thumbnail", SOME_PNG)).toBe(true)
        expect(doc.writeAsset(thumbnailOf(IMG), "thumbnail", SOME_PNG)).toBe(true)
        doc.updateGraph(board() as never)
        doc.updateWorkspace({ thumbnails: { [IMG]: thumbnailOf(IMG) } })
        expect(doc.save().ok).toBe(true)
        doc.close()
    }

    test("a file saved with them holds none after its next save; the brush's preview stays", async () => {
        const path = newPath("old")
        savedWithThumbnail(path)
        // Liveness: the file holds the map and its blob.
        expect(onDisk(path)).toEqual({ thumbnails: [BRUSH_PREVIEW, thumbnailOf(IMG)].sort(), named: [IMG] })

        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        const w = mount(path, opened.value, board())
        w.dispatch({ type: "moveNodes", nodeIds: [IMG], dx: 10, dy: 0, interim: false })
        await cmdS(w)
        expect(onDisk(path)).toEqual({ thumbnails: [BRUSH_PREVIEW], named: [] })
    })
})
