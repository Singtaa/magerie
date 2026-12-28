// A brush's preview thumbnail waits outside the document until the next save
// (#1081), like a render's, a drop's and a library clone's.
//
// BrushNode re-captures `previewThumbnail` 600 ms after its preview stroke
// changes, and once after it mounts with one, writing the PNG under a NEW
// asset id each time. It wrote into the open .mage at once, so a document
// nobody saved changed on disk and the file kept one stale thumbnail per
// capture until a save's GC. Staged, the file holds none of them before the
// save, and the save moves in only the one the graph names.

import React, { useCallback, useMemo, useRef } from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { DocumentProvider } from "../src/context"
import { createDocument, setAssetStagingDir } from "../src/document"
import type { DocumentHandle } from "../src/document"

const emptyRegistry = new CommandRegistry<{}>()
const nativeReady = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas && !!magerie.blobstore && !!magerie.fs

const BRUSH_ID = "brush-thumb-staging"

/** An asset as the file on disk holds it now (a read-only open of its own). */
function fileHasAsset(path: string, id: string): boolean {
    const store = magerie.blobstore!.openReadOnly(path)
    if (!store) throw new Error(`cannot open ${path}`)
    try {
        return store.hasAsset(id)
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

describeIf(nativeReady, "a brush's preview thumbnail waits outside the document until the next save (#1081)", () => {
    const dirs: string[] = []
    afterEach(() => {
        mountTestHarness(<View />)
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    test("the file holds no new thumbnail before the save, and only the latest after it", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-thumb-staging-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const staging = magerie.fs.join(dir, "session")
        magerie.fs.mkdir(staging, true)
        setAssetStagingDir(staging)
        const path = magerie.fs.join(dir, "brush.mage")

        // A saved brush with a recorded preview stroke.
        const node = createGraphNode({ type: "brush", id: BRUSH_ID, x: 120, y: 120 })
        const points = Array.from({ length: 12 }, (_, i) => ({ x: 0.1 + i * 0.07, y: 0.5 + 0.2 * Math.sin(i / 2), pressure: 0.8 }))
        node.params = { ...node.params, previewStroke: { points, sizeRatio: 1, aspect: 1, opacity: 1, strokeId: "thumb-1081" } }
        const graph: Graph = { nodes: [node], connections: [] }
        const created = createDocument(path, "Brush Thumb")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        try {
            expect(handle.save(() => handle.updateGraph(graphToDocumentGraph(graph))).ok).toBe(true)

            // Each open of the board captures once, 600 ms in, under a new id.
            const capture = (): string => {
                const actions: NodeGraphAction[] = []
                mountTestHarness(<Harness handle={handle} graph={graph} actions={actions} />)
                const thumbWrite = () => actions.find(a => a.type === "paramChange" && a.nodeId === BRUSH_ID && a.paramKey === "previewThumbnail")
                for (let i = 0; i < 120 && !thumbWrite(); i++) advanceFrames(1, 50)
                const written = thumbWrite()
                // Liveness: a thumbnail was captured.
                expect({ thumbnailCaptured: written !== undefined }).toEqual({ thumbnailCaptured: true })
                if (!written || written.type !== "paramChange") throw new Error("no previewThumbnail paramChange for the brush")
                mountTestHarness(<View />)
                return String(written.value).slice("assets/".length)
            }
            const first = capture()
            const latest = capture()
            expect({ twoCaptures: first !== latest }).toEqual({ twoCaptures: true })
            expect({ handleReadsLatest: handle.hasAsset(latest) }).toEqual({ handleReadsLatest: true })

            // The claim: nothing reached the file before a save.
            expect({ fileHoldsFirst: fileHasAsset(path, first), fileHoldsLatest: fileHasAsset(path, latest) })
                .toEqual({ fileHoldsFirst: false, fileHoldsLatest: false })

            // The save, with the graph naming the latest: only it moves in.
            const live = graphToDocumentGraph({
                nodes: [{ ...node, params: { ...node.params, previewThumbnail: `assets/${latest}` } }],
                connections: [],
            })
            expect(handle.save(() => handle.updateGraph(live)).ok).toBe(true)
            expect({ fileHoldsFirst: fileHasAsset(path, first), fileHoldsLatest: fileHasAsset(path, latest) })
                .toEqual({ fileHoldsFirst: false, fileHoldsLatest: true })
        } finally {
            handle.close()
        }
    })
})
