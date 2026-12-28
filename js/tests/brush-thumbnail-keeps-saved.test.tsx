// A brush's new preview thumbnail must not delete the one the saved file names
// (#791 sweep).
//
// BrushNode re-captures `previewThumbnail` 600 ms after its preview stroke
// changes, and once after it mounts with one (every open of a saved brush),
// writing the PNG under a NEW asset id. It also deleted the previous
// thumbnail's asset on the spot, outside any save. The file's manifest still
// names that asset until the next save, so a crash, a force quit, or simply
// quitting with Don't Save reopened the brush with its thumbnail gone: the
// #791 pattern, an asset the saved manifest needs removed by a write that
// commits on its own.
//
// The old thumbnail now stays until the save's GC drops it, inside the save's
// transaction (handle.save(writes)), so the file on disk always holds what
// its manifest names.

import React, { useCallback, useMemo, useRef } from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"

const emptyRegistry = new CommandRegistry<{}>()
const nativeReady = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas && !!magerie.blobstore

const BRUSH_ID = "brush-thumb-keeps-saved"
const OLD_THUMB = "thumbnail-saved-791.png"

/** An asset as the file on disk holds it now (an immutable read-only open:
 *  no lock, no journal), which is what a crash at this moment leaves. */
function fileHasAsset(path: string, id: string): boolean {
    const store = magerie.blobstore!.openReadOnly(path)
    if (!store) throw new Error(`cannot open ${path}`)
    try {
        return store.readAsset(id) !== null
    } finally {
        store.close()
    }
}

function Harness({ handle, graph, actions }: {
    handle: DocumentHandle
    graph: Graph
    actions: NodeGraphAction[]
}) {
    const graphRef = useRef(graph).current
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleAction = useCallback((a: NodeGraphAction) => { actions.push(a) }, [actions])
    return (
        <DocumentProvider handle={handle}>
            <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
                <KeybindingsProvider>
                    <View testID="harness-root" style={{ width: 900, height: 700 }}>
                        <View style={{ flex: 1 }}>
                            <NodeGraph initialGraph={graphRef} onAction={handleAction} actionLog={actionLog} />
                        </View>
                    </View>
                </KeybindingsProvider>
            </CommandProvider>
        </DocumentProvider>
    )
}

describeIf(nativeReady, "a brush's new preview thumbnail keeps the saved one until the save (#791)", () => {
    test("the file still holds the thumbnail its manifest names, and the next save drops it", () => {
        const path = `${magerie.fs!.tempDir}/brush-thumb-791-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`
        const node = createGraphNode({ type: "brush", id: BRUSH_ID, x: 120, y: 120 })
        // A saved brush: its preview stroke and the thumbnail captured from it.
        const points = Array.from({ length: 12 }, (_, i) => ({ x: 0.1 + i * 0.07, y: 0.5 + 0.2 * Math.sin(i / 2), pressure: 0.8 }))
        node.params = {
            ...node.params,
            previewStroke: { points, sizeRatio: 1, aspect: 1, opacity: 1, strokeId: "thumb-791" },
            previewThumbnail: `assets/${OLD_THUMB}`,
        }
        const graph: Graph = { nodes: [node], connections: [] }

        // The last save: the brush with its thumbnail.
        const created = createDocument(path, "Brush Thumb")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        try {
            const first = handle.save(() => {
                handle.writeAsset(OLD_THUMB, "thumbnail", new Uint8Array([1, 2, 3, 4]).buffer)
                handle.updateGraph(graphToDocumentGraph(graph))
            })
            expect(first.ok).toBe(true)
            expect({ savedHoldsThumb: fileHasAsset(path, OLD_THUMB) }).toEqual({ savedHoldsThumb: true })

            // Open the board: the brush mounts with its saved stroke.
            const actions: NodeGraphAction[] = []
            mountTestHarness(<Harness handle={handle} graph={graph} actions={actions} />)

            // The capture fires 600 ms in (the harness clock); advance past it.
            const thumbWrite = () => actions.find(a => a.type === "paramChange" && a.nodeId === BRUSH_ID && a.paramKey === "previewThumbnail")
            for (let i = 0; i < 120 && !thumbWrite(); i++) advanceFrames(1, 50)
            // Liveness: a new thumbnail was captured under a new id.
            const written = thumbWrite()
            expect({ thumbnailCaptured: written !== undefined }).toEqual({ thumbnailCaptured: true })
            if (!written || written.type !== "paramChange") throw new Error("no previewThumbnail paramChange for the brush")
            const newRef = String(written.value)
            expect({ newId: newRef !== `assets/${OLD_THUMB}` }).toEqual({ newId: true })
            const newId = newRef.slice("assets/".length)
            expect({ newThumbWritten: handle.hasAsset(newId) }).toEqual({ newThumbWritten: true })

            // The claim: the file's manifest still names the old thumbnail,
            // so the file must still hold it.
            expect({ fileStillHoldsSavedThumb: fileHasAsset(path, OLD_THUMB) }).toEqual({ fileStillHoldsSavedThumb: true })

            // The next save drops it with the manifest that stops naming it.
            const live = graphToDocumentGraph({
                nodes: [{ ...node, params: { ...node.params, previewThumbnail: newRef } }],
                connections: [],
            })
            const second = handle.save(() => {
                handle.updateGraph(live)
                handle.gcOrphanAssets()
            })
            expect(second.ok).toBe(true)
            expect(fileHasAsset(path, OLD_THUMB)).toBe(false)
            expect(fileHasAsset(path, newId)).toBe(true)
        } finally {
            handle.close()
            magerie.fs!.delete(path)
        }
    })
})
