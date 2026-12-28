// Opening another document releases the replaced document's paint canvases.
//
// An Image node's paint session is a native canvas (CanvasRegistry), which a
// React unmount does not reclaim. usePainting's unmount cleanup keeps its
// sessions on purpose: a subgraph remount of the SAME document reattaches
// them through instance state. A document open remounts NodeGraph too (the
// documentKey bump), and nothing ever asks for the old document's sessions
// again, so each painted Image node's layers (64 MB and up at 4096^2) stayed
// alive for the rest of the process.
//
// A remount of the same document (subgraph enter/exit) leaked too, one
// canvas per round trip per painted node: the second describe below.
//
// The suite could not see either: mountTestHarness releases every live canvas
// before each test (#412). These tests count `magerie.canvas.list()` across
// a real open (applyOpenedDocument + the NodeGraph remount, as index.tsx
// wires it) or a key remount, with no harness release between.

import React, { useCallback, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, wallSleep } from "./framework"
import { View } from "magerie-react"
import { paintStrokeOnNode } from "./node-graph-utils"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { ToolMode } from "../src/node-graph"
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
import { getPaintSession } from "../src/canvas"
import type { Graph, GraphNode } from "../src/graph-model"
import type { ExecutableNode } from "../src/pipeline/types"

const emptyRegistry = new CommandRegistry<Record<string, never>>()

interface Api {
    pipe: UsePipelineResult
    getGraph: () => Graph
    openGraph: (g: Graph) => void
}
let api: Api | null = null
let docHandle: DocumentHandle | null = null

function Harness({ initialGraph }: { initialGraph: Graph }) {
    const readAsset = useCallback((ref: string) => {
        if (!ref.startsWith("assets/")) return null
        return docHandle?.readAsset(ref) ?? null
    }, [])
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0, readAsset })
    const [doc, setDoc] = useState<{ key: number; graph: Graph }>({ key: 1, graph: initialGraph })
    const tool: ToolMode = "brush"
    const { graph, handleAction } = useGraphActions(doc.graph, {})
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
                                pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
                            }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function imageGraph(nodeId: string): Graph {
    const { layers, activeLayerId } = initializeLayers()
    return {
        nodes: [{
            id: nodeId, type: "image", x: 100, y: 100, width: 320, height: 320,
            label: "Paint", params: { layers, activeLayerId }, inputs: [], outputs: [],
        } as unknown as GraphNode],
        connections: [],
        annotations: [],
    } as unknown as Graph
}

const liveCanvases = () => magerie.canvas!.list().length

/** useDocumentSave's body over the live pipeline state. */
function save(handle: DocumentHandle): void {
    const g = api!.getGraph()
    handle.updateGraph({ nodes: g.nodes as never, connections: [], annotations: [] } as never)
    bakePaintedTextures(g, handle, api!.pipe.getNodeInstanceState, api!.pipe.getNodeInstanceStateKeys,
                        undefined, api!.pipe.setNodeInstanceState)
    expect(handle.save().ok).toBe(true)
}

/** A document on disk holding `graph`, closed. */
function writeDocument(path: string, graph: Graph): void {
    const created = createDocument(path, "Switch")
    if (!created.ok) throw new Error(`cannot create ${path}`)
    created.value.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
    expect(created.value.save().ok).toBe(true)
    created.value.close()
}

/** File > Open of `path` as the App does it: applyOpenedDocument, the
 *  NodeGraph remount, the first execute and its decodes. */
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
        restoreCanvasData: (md) => restoreCanvasData(md, pipe.setNodeInstanceState, (id) => pipe.engine.invalidateNodeOutput(id)),
        addRecentDocument: () => {}, setInitialBrushSlotIds: () => {}, seedActionBar: () => {},
        get documentHandle() { return handle },
    }
    applyOpenedDocument(handle.document, path, actions)
    api!.openGraph(remountGraph!)
    flushAll(); advanceFrames(3)
    void pipe.execute(true)
    const start = Date.now()
    const staged = () => api!.getGraph().nodes.some(n => api!.pipe.getNodeInstanceStateKeys(n.id)
        .some(k => k.startsWith("canvasDataAssetId") && !!api!.pipe.getNodeInstanceState(n.id, k)))
    while (staged() && Date.now() - start < 4000) await wallSleep(3)
    flushAll(); advanceFrames(3)
    return handle
}

describe("opening a document releases the replaced document's paint canvases", () => {
    test("paint an Image node, open another document: its canvases go", async () => {
        mountTestHarness(<Harness initialGraph={imageGraph("img-switch-a")} />)
        flushAll(); advanceFrames(2)
        const idle = liveCanvases()

        const other = `${magerie.fs!.tempDir}/switch-other-${Date.now()}.mage`
        writeDocument(other, imageGraph("img-switch-b"))
        try {
            paintStrokeOnNode("img-switch-a", 80, 0, { steps: 6 })
            flushAll(); advanceFrames(2)
            // Liveness: the stroke made the node's native canvas.
            const painted = liveCanvases()
            expect(painted).toBeGreaterThan(idle)

            const handle = await open(other)
            handle.close()
            // The other document has an Image node too, but it was never
            // painted, so it has no canvas: everything A held is gone.
            expect(liveCanvases()).toBe(idle)
        } finally {
            magerie.fs!.delete(other)
        }
    })

    test("save, then reopen the same document three times: the count does not grow", async () => {
        mountTestHarness(<Harness initialGraph={imageGraph("img-switch-r")} />)
        flushAll(); advanceFrames(2)
        const idle = liveCanvases()

        const path = `${magerie.fs!.tempDir}/switch-reopen-${Date.now()}.mage`
        const created = createDocument(path, "Reopen")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        try {
            paintStrokeOnNode("img-switch-r", 80, 0, { steps: 6 })
            flushAll(); advanceFrames(2)
            expect(liveCanvases()).toBeGreaterThan(idle)
            save(created.value)
            created.value.close()

            const counts: number[] = []
            for (let i = 0; i < 3; i++) {
                const handle = await open(path)
                // Paint after each open: the reopened node makes its canvas.
                paintStrokeOnNode("img-switch-r", 0, 40 + i * 20, { steps: 4 })
                flushAll(); advanceFrames(2)
                counts.push(liveCanvases())
                handle.close()
            }
            // One painted Image node is live after each open, so the count
            // is the same every time, not one more per open.
            expect(counts).toEqual([counts[0], counts[0], counts[0]])
        } finally {
            magerie.fs!.delete(path)
        }
    })
})

// A remount of the SAME document (subgraph enter/exit bumps documentKey, not
// the epoch) used to give each painted node a fresh session, seeded by a blit
// from the old one's texture, and orphan the old one: one canvas more per
// round trip per painted node. The board now hands its sessions to the
// document's store at unmount, and the next mount adopts them.
describe("a remount of the same document hands its paint sessions over", () => {
    const remount = (g: Graph) => { api!.openGraph(g); flushAll(); advanceFrames(3) }
    const paintTextures = (nodeId: string) => api!.pipe.getNodeInstanceStateKeys(nodeId)
        .filter(k => k.startsWith("paintCanvasTextureId"))
        .map(k => api!.pipe.getNodeInstanceState<string>(nodeId, k))
        .filter((t): t is string => !!t)

    test("paint, remount three times painting after each: the count does not grow", () => {
        mountTestHarness(<Harness initialGraph={imageGraph("img-handover-a")} />)
        flushAll(); advanceFrames(2)
        const idle = liveCanvases()
        paintStrokeOnNode("img-handover-a", 80, 0, { steps: 6 })
        flushAll(); advanceFrames(2)
        const counts: number[] = [liveCanvases()]
        expect(counts[0]).toBeGreaterThan(idle)
        for (let i = 0; i < 3; i++) {
            remount(api!.getGraph())
            paintStrokeOnNode("img-handover-a", 0, 40 + i * 20, { steps: 4 })
            flushAll(); advanceFrames(2)
            counts.push(liveCanvases())
        }
        expect(counts).toEqual([counts[0], counts[0], counts[0], counts[0]])
    })

    test("the next mount adopts the session: same object, its timelapse log carries on", () => {
        mountTestHarness(<Harness initialGraph={imageGraph("img-handover-t")} />)
        flushAll(); advanceFrames(2)
        paintStrokeOnNode("img-handover-t", 80, 0, { steps: 6 })
        flushAll(); advanceFrames(2)
        const before = getPaintSession("img-handover-t")
        expect(before).toBeDefined()
        const frames = before!.timelapseFrameCount()
        expect(frames).toBeGreaterThan(0)

        remount(api!.getGraph())
        paintStrokeOnNode("img-handover-t", 0, 60, { steps: 4 })
        flushAll(); advanceFrames(2)
        const after = getPaintSession("img-handover-t")
        expect(after === before).toBe(true)
        expect(after!.timelapseFrameCount()).toBeGreaterThan(frames)
    })

    test("away to a board without the node and back (a subgraph): pixels intact, no new canvas", () => {
        const root = imageGraph("img-handover-r")
        mountTestHarness(<Harness initialGraph={root} />)
        flushAll(); advanceFrames(2)
        paintStrokeOnNode("img-handover-r", 80, 0, { steps: 6 })
        flushAll(); advanceFrames(2)
        const painted = liveCanvases()
        const textures = paintTextures("img-handover-r")
        // Liveness: the stroke registered the node's paint texture.
        expect(textures.length).toBeGreaterThan(0)
        const pixels = textures.map(t => Array.from(magerie.gpu!.readbackTexture(t)!.data))

        const rootGraph = api!.getGraph()
        remount(imageGraph("img-handover-interior"))
        remount(rootGraph)
        // The pixels the pipeline shows for the root node outlived the trip.
        for (let i = 0; i < textures.length; i++) {
            expect(magerie.gpu!.hasTexture(textures[i])).toBe(true)
            expect(Array.from(magerie.gpu!.readbackTexture(textures[i])!.data)).toEqual(pixels[i])
        }
        paintStrokeOnNode("img-handover-r", 0, 60, { steps: 4 })
        flushAll(); advanceFrames(2)
        expect(liveCanvases()).toBe(painted)
    })

    test("a document switch releases the sessions the store holds", async () => {
        mountTestHarness(<Harness initialGraph={imageGraph("img-handover-d")} />)
        flushAll(); advanceFrames(2)
        const idle = liveCanvases()
        const other = `${magerie.fs!.tempDir}/handover-other-${Date.now()}.mage`
        writeDocument(other, imageGraph("img-handover-o"))
        try {
            paintStrokeOnNode("img-handover-d", 80, 0, { steps: 6 })
            flushAll(); advanceFrames(2)
            expect(liveCanvases()).toBeGreaterThan(idle)
            // Into a "subgraph": the painted session now sits in the store.
            remount(imageGraph("img-handover-interior"))
            const handle = await open(other)
            handle.close()
            expect(liveCanvases()).toBe(idle)
        } finally {
            magerie.fs!.delete(other)
        }
    })
})

