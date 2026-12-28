// Opening a document shows the file's pixels, not the ones in memory (#755, #753).
//
// #755: reopening a document in the same session kept each Image layer's live
// paint texture (node ids match, so its per-node state survived the open), so
// the executor never decoded the file: strokes the user discarded with "Don't
// Save" came back, and the next save wrote them.
//
// #753: with that fixed, the reopen decodes the saved canvas under its asset
// name, `assets/canvas-<node>-<layer>.png`, which a re-save does not change,
// and the async decode cache served the image decoded at the previous open.
//
// #752: a save after an open re-encoded every layer, painted or not. The
// executor stamped a decoded layer clean with its bare texture id and the bake
// compares content keys (`<id>@static` / `<id>@<rev>`, #493), so the two never
// matched.
//
// Production shape: a real usePipeline + NodeGraph (its paint session
// registers `paintCanvasTextureId` as index.tsx does), the useDocumentSave
// order, and every open through applyOpenedDocument with the NodeGraph
// remount (the documentKey bump).

import React, { useCallback, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, wallSleep } from "./framework"
import { View } from "magerie-react"
import { paintStrokeOnNode } from "./node-graph-utils"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, ToolMode } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { bakePaintedTextures, applyOpenedDocument, restoreCanvasData } from "../src/app"
import type { ApplyOpenedDocumentActions } from "../src/app"
import { getNodeRegistry, initializeLayers } from "../src/nodes"
import type { Graph, GraphNode } from "../src/graph-model"
import type { ExecutableNode } from "../src/pipeline/types"

const emptyRegistry = new CommandRegistry<Record<string, never>>()
const NODE_ID = "img-reopen"

interface Api {
    pipe: UsePipelineResult
    getGraph: () => Graph
    openGraph: (g: Graph) => void
}
let api: Api | null = null
// The open document's handle, read by the pipeline as index.tsx's
// docHandleRef is.
let docHandle: DocumentHandle | null = null

function Harness({ initialGraph }: { initialGraph: Graph }) {
    // readAsset exactly as index.tsx wires it.
    const readAsset = useCallback((ref: string) => {
        if (!ref.startsWith("assets/")) return null
        return docHandle?.readAsset(ref) ?? null
    }, [])
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0, readAsset })
    const [doc, setDoc] = useState<{ key: number; graph: Graph }>({ key: 1, graph: initialGraph })
    const tool: ToolMode = "brush"
    const onActionApplied = useCallback((action: NodeGraphAction) => {
        if (action.type === "paramChange") {
            pipe.updateNodeParams(action.nodeId, { [action.paramKey]: action.value } as Record<string, unknown>)
        }
    }, [pipe])
    const { graph, handleAction } = useGraphActions(doc.graph, { onActionApplied })
    const graphRef = useRef(graph)
    graphRef.current = graph
    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        const nodes = initialGraph.nodes as unknown as ExecutableNode[]
        pipe.setGraph(nodes, initialGraph.connections)
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }
    api = { pipe, getGraph: () => graphRef.current, openGraph: (g) => setDoc(d => ({ key: d.key + 1, graph: g })) }
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            key={doc.key}
                            initialGraph={doc.graph}
                            toolMode={tool}
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            onRegisterPaintCanvas={(nodeId: string, textureId: string, stateKey?: string) => {
                                // Mirrors index.tsx handleRegisterPaintCanvas.
                                pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
                            }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function makeGraph(): Graph {
    const { layers, activeLayerId } = initializeLayers()
    return {
        nodes: [{
            id: NODE_ID, type: "image", x: 100, y: 100, width: 320, height: 320,
            label: "Reopen", params: { layers, activeLayerId }, inputs: [], outputs: [],
        } as unknown as GraphNode],
        connections: [],
        annotations: [],
    } as unknown as Graph
}

function layerKeys(): string[] {
    return api!.pipe.getNodeInstanceStateKeys(NODE_ID).filter(k => k.startsWith("paintCanvasTextureId:"))
}

/** The node's layer pixels as the board holds them now. */
function liveLayerPixels(): Uint8Array {
    const keys = layerKeys()
    expect(keys.length).toBe(1)
    const tex = api!.pipe.getNodeInstanceState<string>(NODE_ID, keys[0])!
    expect(magerie.gpu!.hasTexture(tex)).toBe(true)
    return magerie.gpu!.readbackTexture(tex)!.data
}

/** The layer pixels the file holds, decoded fresh (no cache). */
function filePixels(path: string): Uint8Array {
    const opened = openDocumentForEdit(path, getNodeRegistry())
    if (!opened.ok) throw new Error(`cannot open ${path}`)
    try {
        const asset = opened.value.document.assets.find(a => a.id.startsWith(`canvas-${NODE_ID}-`))
        expect(asset).not.toBe(undefined)
        const loaded = magerie.gpu!.loadImageFromBytes(opened.value.readAsset(asset!.id)!)!
        const data = magerie.gpu!.readbackTexture(loaded.textureId)!.data
        magerie.gpu!.releaseTexture(loaded.textureId)
        return data
    } finally {
        opened.value.close()
    }
}

function strokePixels(px: Uint8Array): number {
    let n = 0
    for (let i = 0; i < px.length; i += 4) if (px[i] < 128 && px[i + 3] > 8) n++
    return n
}

/** The useDocumentSave body over the live pipeline state. Returns the
 *  canvas assets the bake wrote (re-encoded). */
function save(handle: DocumentHandle): string[] {
    const written: string[] = []
    const watched = Object.create(handle) as DocumentHandle
    watched.writeAsset = (id, type, data, externalPath) => {
        if (type === "canvasData") written.push(id)
        return handle.writeAsset(id, type, data, externalPath)
    }
    const g = api!.getGraph()
    handle.updateGraph({ nodes: g.nodes as never, connections: [], annotations: [] } as never)
    bakePaintedTextures(g, watched, api!.pipe.getNodeInstanceState, api!.pipe.getNodeInstanceStateKeys,
                        undefined, api!.pipe.setNodeInstanceState)
    expect(handle.save().ok).toBe(true)
    return written
}

/** File > Open of `path`: applyOpenedDocument with the App's pipeline
 *  actions, the NodeGraph remount, then the first execute (which runs the
 *  Image executor's decode pre-pass). Returns the open handle. */
async function open(path: string): Promise<DocumentHandle> {
    const opened = openDocumentForEdit(path, getNodeRegistry())
    if (!opened.ok) throw new Error(`cannot open ${path}`)
    const handle = opened.value
    docHandle = handle
    const pipe = api!.pipe
    let remountGraph: Graph | null = null
    const actions: ApplyOpenedDocumentActions = {
        updateGraphRef: (g) => { remountGraph = g },
        setDocumentName: () => {}, setFilePath: () => {}, setIsDirty: () => {},
        setInitialView: () => {}, openSubgraphPath: () => {},
        bumpDocumentKey: () => {},
        purgeRemovedInstanceStates: () => pipe.purgeRemovedInstanceStates(),
        setPipelineGraph: (nodes, conns) => pipe.setGraph(nodes, conns),
        // As index.tsx wires it.
        restoreCanvasData: (md) => restoreCanvasData(md, pipe.setNodeInstanceState, (id) => pipe.engine.invalidateNodeOutput(id)),
        addRecentDocument: () => {}, setInitialBrushSlotIds: () => {}, seedActionBar: () => {},
        get documentHandle() { return handle },
    }
    applyOpenedDocument(handle.document, path, actions)
    api!.openGraph(remountGraph!)

    flushAll(); advanceFrames(3)
    // The decode pre-pass parks the node on an async decode (worker decode,
    // main-thread upload on a later real frame); wait until every staged
    // canvas asset has been consumed.
    const staged = () => api!.pipe.getNodeInstanceStateKeys(NODE_ID)
        .some(k => k.startsWith("canvasDataAssetId") && !!api!.pipe.getNodeInstanceState(NODE_ID, k))
    void pipe.execute(true)
    const start = Date.now()
    while (staged() && Date.now() - start < 4000) await wallSleep(3)
    expect(staged()).toBe(false)
    flushAll(); advanceFrames(3)
    return handle
}

describe("opening a document shows the file's pixels (#755, #753)", () => {
    test("save, reopen, paint and save, paint without saving, reopen: the board matches the file", async () => {
        mountTestHarness(<Harness initialGraph={makeGraph()} />)
        flushAll(); advanceFrames(2)

        const path = `${magerie.fs!.tempDir}/reopen-file-pixels-${Date.now()}.mage`
        const created = createDocument(path, "Reopen")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        try {
            // Stroke A, saved.
            paintStrokeOnNode(NODE_ID, 80, 0, { steps: 6 })
            flushAll(); advanceFrames(2)
            save(created.value)
            created.value.close()

            // Open it: the saved canvas is decoded (and enters the decode cache).
            let handle = await open(path)
            const afterA = strokePixels(liveLayerPixels())
            expect(afterA).toBeGreaterThan(0)

            // Stroke B, saved: the asset keeps its name, its bytes change.
            paintStrokeOnNode(NODE_ID, 0, 80, { steps: 6 })
            flushAll(); advanceFrames(2)
            save(handle)
            handle.close()
            const saved = filePixels(path)
            expect(strokePixels(saved)).toBeGreaterThan(afterA)

            // Stroke C, NOT saved: "Don't Save", then open the file again.
            paintStrokeOnNode(NODE_ID, 60, 60, { steps: 6 })
            flushAll(); advanceFrames(2)
            expect(strokePixels(liveLayerPixels())).toBeGreaterThan(strokePixels(saved))
            handle = await open(path)
            handle.close()

            // The board holds exactly what the file holds: not stroke C
            // (#755), and not the image decoded at the previous open (#753).
            const board = liveLayerPixels()
            expect(strokePixels(board)).toBe(strokePixels(saved))
            expect(board).toEqual(saved)
        } finally {
            magerie.fs!.delete(path)
        }
    })
})

describe("a save after opening re-encodes only the layers painted since (#752)", () => {
    test("open, save: nothing re-encoded; stroke, save: that layer only; save again: nothing", async () => {
        mountTestHarness(<Harness initialGraph={makeGraph()} />)
        flushAll(); advanceFrames(2)

        const path = `${magerie.fs!.tempDir}/reopen-no-reencode-${Date.now()}.mage`
        const created = createDocument(path, "Reopen")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        try {
            paintStrokeOnNode(NODE_ID, 80, 0, { steps: 6 })
            flushAll(); advanceFrames(2)
            expect(save(created.value).length).toBe(1)
            created.value.close()

            const handle = await open(path)
            try {
                // Nothing painted since the open: the file already holds it.
                expect(save(handle)).toEqual([])
                // Liveness: a stroke makes that layer dirty again...
                paintStrokeOnNode(NODE_ID, 0, 80, { steps: 6 })
                flushAll(); advanceFrames(2)
                expect(save(handle).length).toBe(1)
                // ...and the write stamps it clean.
                expect(save(handle)).toEqual([])
            } finally {
                handle.close()
            }
        } finally {
            magerie.fs!.delete(path)
        }
    })
})
