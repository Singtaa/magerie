// Undo past the board's delete caps (#zombie-cap, see the issue).
//
// A deleted Image node keeps what undoing the delete needs in three places,
// each capped at 20 deleted nodes: its paint session (the board's zombie
// pool), the pipeline's retain on its layer textures (the tombstone LRU) and
// its native instance state (removed-instance-state LRU). The 21st delete
// drops the oldest from all three, and undoing that delete gives the node
// back without its paint.
//
// The undo has to restore what the delete removed: every layer, byte for
// byte, and the recording. The App's eviction persister (app/evictedPaint)
// writes an evicted node into the document before releasing its session.
// These drive the real pipeline (its retain shim and tombstones) with the
// persister installed on a real document: 21 painted nodes, one with two
// layers, deleted one by one and every delete undone, each layer's texture
// compared with what it was before. The save case runs the App's Cmd+S
// (useDocumentSave: its bake and its asset GC, #78's undo keep included)
// and reads the file back.
//
// The first case passes the real depth. The rest lower it to four, so five
// nodes pass it: what they check is the step past the cap, not how deep it is.

import React, { useCallback, useEffect, useMemo, useRef } from "react"
import { describe, test, expect, afterEach, expectElement, mountTestHarness, advanceFrames, flushAll, skip, click, getText, wallSleep, missing, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { paintStroke } from "./node-graph-utils"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { Graph, GraphNode, ToolMode, GraphCommandBridge } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState, DELETED_NODE_UNDO_DEPTH } from "../src/pipeline"
import { _setDeletedNodeUndoDepthForTests } from "../src/pipeline/testing"
import type { UsePipelineResult } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { createDefaultLayer } from "../src/nodes"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { installEvictedPaintPersister, evictedPaintNodeIds, useDocumentSave } from "../src/app"
import { _flushEvictedPaintForTests } from "../src/app/testing"
import type { UseDocumentSaveResult } from "../src/app"
import type { ActionLog } from "../src/actions"
import { getNodeRegistry } from "../src/nodes"
import { getPaintSession, hasPendingTimelapse, clearPendingTimelapses } from "../src/canvas"
import { timelapseResumesLanded } from "./test-helpers"

const emptyRegistry = new CommandRegistry<Record<string, never>>()
let doc: DocumentHandle | null = null
let docPath = ""
const docRef = {
    get current(): DocumentHandle | null { return doc },
    set current(h: DocumentHandle | null) { doc = h },
}
const board: {
    pipe: UsePipelineResult | null
    undo: (() => boolean) | null
    bridge: GraphCommandBridge | null
    setTool: ((t: ToolMode) => void) | null
    save: UseDocumentSaveResult | null
    graph: (() => Graph) | null
    log: ActionLog | null
} = { pipe: null, undo: null, bridge: null, setTool: null, save: null, graph: null, log: null }

function GraphHarness({ initialGraph }: { initialGraph: Graph }) {
    const [tool, setTool] = React.useState<ToolMode>("brush")
    const readAsset = useCallback((ref: string) => ref.startsWith("assets/") ? doc?.readAsset(ref) ?? null : null, [])
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0, readAsset })
    const { graph, handleAction, undo, actionLog } = useGraphActions(useMemo(() => initialGraph, [initialGraph]))
    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        const nodes = initialGraph.nodes as unknown as ExecutableNode[]
        pipe.setGraph(nodes, initialGraph.connections)
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }
    // The App's handleActionApplied: the pipeline follows the board's graph,
    // so a delete tombstones the node there and its undo restores it.
    useEffect(() => {
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }, [graph, pipe])
    board.pipe = pipe
    board.undo = undo
    board.log = actionLog
    board.setTool = setTool
    // The App's Cmd+S (#78's pin drives it the same way): its bake, and its
    // asset GC with every keep the App passes.
    const graphRef = useRef(graph)
    graphRef.current = graph
    const logRef = useRef<ActionLog | null>(actionLog)
    logRef.current = actionLog
    board.save = useDocumentSave({
        graphRef,
        reconstructRootGraph: () => graphRef.current,
        subgraphPathRef: { current: [] },
        docHandleRef: docRef,
        setDocHandle: (h) => { doc = h },
        documentNameRef: { current: "zombie cap" },
        filePathRef: { current: docPath },
        setFilePath: () => {},
        setIsDirty: () => {},
        addRecentDocument: () => {},
        markGraphSavedRef: { current: null },
        historyLogRef: logRef,
        getNodeInstanceState: pipe.getNodeInstanceState,
        getNodeInstanceStateKeys: pipe.getNodeInstanceStateKeys,
        setNodeInstanceState: pipe.setNodeInstanceState,
    })
    board.graph = () => graphRef.current
    const onRegisterPaintCanvas = useCallback((nodeId: string, textureId: string, stateKey?: string) => {
        pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
    }, [pipe])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            initialGraph={graph}
                            actionLog={actionLog}
                            toolMode={tool}
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            onRegisterPaintCanvas={onRegisterPaintCanvas}
                            onBridgeReady={(b) => { board.bridge = b }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** One past the depth: the last delete evicts the first node. */
let count = DELETED_NODE_UNDO_DEPTH + 1
const id = (i: number) => `img-z${i}`
/** The oldest node's layer ids, bottom first (grid() makes them). */
let z0LayerIds: string[] = []
/** The lowered depth. */
const FEW = 4

/** Each node's canvas side. The delete depth is what is under test, not the
 *  size: at 256 px the 22 layers' readbacks, encodes and saves cost a
 *  sixteenth of the 1024 px default. */
const CANVAS = 256

/** `count` Image nodes in a grid; the oldest to be deleted (z0) has two layers,
 *  the top one active, so its bottom layer is a separate native layer too. */
function grid(): Graph {
    const nodes = []
    for (let i = 0; i < count; i++) {
        const layers = i === 0
            ? [createDefaultLayer("Layer 1"), createDefaultLayer("Layer 2")]
            : [createDefaultLayer("Layer 1")]
        if (i === 0) z0LayerIds = layers.map(l => l.id)
        nodes.push({
            id: id(i), type: "image", x: 40 + (i % 7) * 150, y: 60 + Math.floor(i / 7) * 180,
            width: 120, height: 120, label: `Z${i}`,
            params: { layers, activeLayerId: layers[layers.length - 1].id, canvasWidth: CANVAS, canvasHeight: CANVAS }, inputs: [], outputs: [],
        } as unknown as GraphNode)
    }
    return { nodes, connections: [], annotations: { strokes: [] } } as unknown as Graph
}

function rectOf(nodeId: string) {
    const el = magerie.findElementByTestId(`node-${nodeId}`)
    if (!el) throw new Error(`node-${nodeId} not found`)
    return el.getScreenRect()
}

function setTool(tool: ToolMode): void {
    board.setTool!(tool)
    flushAll()
}

function paintMiddle(nodeId: string): void {
    const r = rectOf(nodeId)
    const cy = r.y + r.height / 2
    paintStroke(r.x + r.width * 0.3, cy, r.x + r.width * 0.7, cy, { steps: 6 })
    flushAll(); advanceFrames(2)
}

/** Undoing the deletes left them all redoable, so the board holds the next
 *  stroke and asks before discarding them (#767): keep it, as a person does. */
function keepHeldStroke(): void {
    expectElement("confirm-dialog-confirm").toBeVisible()
    expect(getText("confirm-dialog-message")).toContain(`${count} redo steps`)
    click("confirm-dialog-confirm")
    flushAll(); advanceFrames(2)
}

/** A texture read back: its digest (hashed natively) to compare by, and
 *  its bytes for the message when two differ. Comparing 21 nodes'
 *  layers byte by byte in JS was most of this file's 35 s. */
interface Layer { digest: string; bytes: Uint8Array }

const NO_LAYER: Layer = { digest: "none", bytes: new Uint8Array(0) }

function readLayer(tex: string): Layer {
    const back = magerie.gpu!.readbackTexture(tex)
    const d = magerie._textureDigestForTests(tex)
    return back && d ? { digest: d.digest, bytes: back.data } : NO_LAYER
}

/** Every layer texture the pipeline holds for the node, read back. */
function layerBytes(nodeId: string): Map<string, Layer> {
    const pipe = board.pipe!
    const out = new Map<string, Layer>()
    for (const key of pipe.getNodeInstanceStateKeys(nodeId)) {
        if (!key.startsWith("paintCanvasTextureId:")) continue
        const tex = pipe.getNodeInstanceState<string>(nodeId, key)
        out.set(key, tex && magerie.gpu!.hasTexture(tex) ? readLayer(tex) : NO_LAYER)
    }
    return out
}

/** The node's live paint session's layers, bottom first, read back. */
function sessionLayerBytes(nodeId: string): Layer[] {
    const handle = magerie.canvas!.get(getPaintSession(nodeId)!.canvasId)!
    return handle.listLayers().map(n => readLayer(handle.layerTextureId(n)))
}

/** Execute, and wait out the decodes of any staged layer. */
async function settle(): Promise<void> {
    flushAll(); advanceFrames(3)
    const pipe = board.pipe!
    void pipe.execute(true)
    const staged = () => Array.from({ length: count }, (_, i) => id(i)).some(n =>
        pipe.getNodeInstanceStateKeys(n).some(k => k.startsWith("canvasDataAssetId") && !!pipe.getNodeInstanceState(n, k)))
    const start = Date.now()
    while (staged() && Date.now() - start < 4000) await wallSleep(3)
    flushAll(); advanceFrames(3)
}

/** Mount one painted node more than `depth` on a fresh document with the
 *  persister installed; returns every node's layers as they were, and the
 *  teardown. */
async function paintedBoard(depth: number): Promise<{ before: Map<string, Map<string, Layer>>; done: () => void }> {
    _setDeletedNodeUndoDepthForTests(depth)
    count = depth + 1
    const path = `${magerie.fs!.tempDir}/zombie-cap-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`
    const created = createDocument(path, "zombie cap")
    if (!created.ok) throw new Error(created.error.message)
    doc = created.value
    docPath = path
    const uninstall = installEvictedPaintPersister(() => doc)
    mountTestHarness(<GraphHarness initialGraph={grid()} />)
    // The board runs before anyone paints, as an opened board does: the
    // bottom layer's white bootstrap is in place for the session to seed.
    await settle()
    for (let i = 0; i < count; i++) paintMiddle(id(i))
    await settle()
    const before = new Map<string, Map<string, Layer>>()
    for (let i = 0; i < count; i++) before.set(id(i), layerBytes(id(i)))
    // Liveness: z0 holds both layers, and every node's paint is there.
    expect(before.get(id(0))!.size).toBe(2)
    for (const layers of before.values()) {
        expect(layers.size).toBeGreaterThan(0)
        for (const layer of layers.values()) expect(layer.bytes.length).toBeGreaterThan(0)
    }
    return {
        before,
        done: () => {
            uninstall()
            doc!.close()
            doc = null
            magerie.fs!.delete(path)
        },
    }
}

function deleteAll(): void {
    setTool("select")
    for (let i = 0; i < count; i++) {
        const r = rectOf(id(i))
        pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 20 }])
        pointerSequence([{ type: "up", x: r.x + 20, y: r.y + 20 }])
        board.bridge!.deleteSelected()
        flushAll()
        expect(magerie.findElementByTestId(`node-${id(i)}`) == null).toBe(true)
    }
}

async function undoAll(): Promise<void> {
    for (let i = 0; i < count; i++) {
        expect(board.undo!()).toBe(true)
        flushAll()
    }
    await settle()
    for (let i = 0; i < count; i++) expect(magerie.findElementByTestId(`node-${id(i)}`) != null).toBe(true)
}

/** "same", or how two readbacks differ: sizes, bytes off, the first. The
 *  digests decide; the bytes are walked only to say how they differ. */
function compareBytes(gotLayer: Layer, wantLayer: Layer): string {
    const got = gotLayer.bytes, want = wantLayer.bytes
    if (got.length !== want.length) return `differs: ${got.length} bytes, was ${want.length}`
    if (gotLayer.digest === wantLayer.digest) return "same"
    let off = 0
    let first = -1
    let worst = 0
    for (let k = 0; k < want.length; k++) {
        if (got[k] === want[k]) continue
        off++
        if (first < 0) first = k
        worst = Math.max(worst, Math.abs(got[k] - want[k]))
    }
    if (off === 0) return "same"
    const px = first - (first % 4)
    return `differs: ${off} of ${want.length} bytes, max ${worst}, first at ${first}: ` +
        `${[...got.subarray(px, px + 4)].join(",")} was ${[...want.subarray(px, px + 4)].join(",")}`
}

/** Within the caps first (the second oldest, the newest), then the oldest:
 *  the one every cap dropped. */
function expectLayersBack(before: Map<string, Map<string, Layer>>): void {
    for (const i of [1, count - 1, 0]) {
        const want = before.get(id(i))!
        const got = layerBytes(id(i))
        expect([...got.keys()].sort()).toEqual([...want.keys()].sort())
        for (const [key, layer] of want) {
            expect(`${id(i)} ${key} ${compareBytes(got.get(key)!, layer)}`).toBe(`${id(i)} ${key} same`)
        }
    }
}

/** What Cmd+S runs once the layer files have landed (there are none to
 *  wait for: the harness keeps no bake cache), quiet so a failure reads
 *  here instead of in an alert. */
function cmdS(): void {
    let saved: ReturnType<UseDocumentSaveResult["saveToPath"]>
    try {
        saved = board.save!.saveToPath(docPath, board.graph!(), { quiet: true })
    } catch (e) {
        throw new Error(`the save threw: ${String(e)}\n${(e as Error)?.stack ?? ""}`)
    }
    expect(saved.ok ? "saved" : `save failed: ${saved.error}`).toBe("saved")
    flushAll()
}

/** Assets of the file on disk, reopened once; null for one the file lacks. */
function savedAssets(assetIds: string[]): (ArrayBuffer | null)[] {
    const opened = openDocumentForEdit(docPath, getNodeRegistry())
    if (!opened.ok) throw new Error(opened.error.message)
    try {
        return assetIds.map(a => opened.value.hasAsset(a) ? opened.value.readAsset(a) : null)
    } finally {
        opened.value.close()
    }
}

/** A saved PNG decoded and read back. */
function decodedBytes(png: ArrayBuffer): Layer {
    const tex = magerie.gpu!.loadImageFromBytes(png)?.textureId
    if (!tex) return NO_LAYER
    try {
        return readLayer(tex)
    } finally {
        magerie.gpu!.releaseTexture(tex)
    }
}

describe("undo past the board's delete caps (#804)", () => {
    afterEach(() => _setDeletedNodeUndoDepthForTests(null))

    test("delete 21 painted Image nodes, persist, undo all 21: every layer of every node comes back", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const { before, done } = await paintedBoard(DELETED_NODE_UNDO_DEPTH)
        try {
            const frames = getPaintSession(id(0))!.timelapseFrameCount()
            expect(frames).toBeGreaterThan(0)
            deleteAll()
            _flushEvictedPaintForTests()
            // The oldest went to the document: its session is gone, its
            // layers and recording are held there.
            expect(evictedPaintNodeIds().has(id(0))).toBe(true)
            expect(getPaintSession(id(0))).toBeUndefined()
            expect(hasPendingTimelapse(id(0))).toBe(true)
            await undoAll()
            expectLayersBack(before)
            // Its recording carries on from where it was.
            setTool("brush")
            paintMiddle(id(0))
            keepHeldStroke()
            // The stroke did not wait on the recording; it lands behind it.
            expect(await timelapseResumesLanded([id(0)])).toBe(true)
            expect(getPaintSession(id(0))!.timelapseFrameCount()).toBeGreaterThan(frames)
        } finally {
            done()
        }
    })

    test("history on its way off the GPU when the persister releases the oldest: every layer comes back (#920)", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        // Every stroke's entry leaves the GPU at its push and its encode is
        // held, so the sessions the persister releases still have history
        // in flight (copies landed, encodes waiting on the lane).
        magerie.canvas.setHistoryBudgets({ gpu: 0, memory: 2 ** 40, disk: 2 ** 40 })
        magerie.canvas.setHistoryEncodeDelayForTests(30000)
        try {
            const { before, done } = await paintedBoard(FEW)
            try {
                const t = magerie.canvas.historyTiers()!
                expect(t.pendingEncodeBytes).toBeGreaterThan(0)
                deleteAll()
                _flushEvictedPaintForTests()
                expect(evictedPaintNodeIds().has(id(0))).toBe(true)
                expect(getPaintSession(id(0))).toBeUndefined()
                await undoAll()
                expectLayersBack(before)
            } finally {
                done()
            }
        } finally {
            magerie.canvas.setHistoryEncodeDelayForTests(0)
            magerie.canvas.setHistoryBudgets(null)
        }
    })

    test("an undo before the persist takes the live session back", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const { before, done } = await paintedBoard(FEW)
        try {
            const session = getPaintSession(id(0))
            deleteAll()
            // No idle slice yet: the oldest is handed over, not written.
            expect(evictedPaintNodeIds().has(id(0))).toBe(false)
            await undoAll()
            expectLayersBack(before)
            setTool("brush")
            paintMiddle(id(0))
            keepHeldStroke()
            expect(getPaintSession(id(0)) === session).toBe(true)
        } finally {
            done()
        }
    })

    test("undone, its slice runs, then painted: the board keeps the newer stroke", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const { before, done } = await paintedBoard(FEW)
        try {
            deleteAll()
            // Undone at once: the oldest is back in the graph before its
            // idle slice has run...
            for (let i = 0; i < count; i++) {
                expect(board.undo!()).toBe(true)
                flushAll()
            }
            expect(magerie.findElementByTestId(`node-${id(0)}`) != null).toBe(true)
            // ...then the slice's time passes, before anything else reaches
            // the graph. A node back in the graph must not be written and
            // released: its saved pixels would come back over what is
            // painted next.
            _flushEvictedPaintForTests()
            setTool("brush")
            // Across the first stroke, so it lands on pixels that one left.
            const r0 = rectOf(id(0))
            const cx = r0.x + r0.width / 2
            const cy = r0.y + r0.height / 2
            paintStroke(cx, cy - r0.height * 0.12, cx, cy + r0.height * 0.12, { steps: 6 })
            flushAll(); advanceFrames(2)
            keepHeldStroke()
            const live = sessionLayerBytes(id(0))
            expect(live.length).toBe(2)
            // Liveness: the new stroke is in the top layer.
            const top = `paintCanvasTextureId:${z0LayerIds[1]}`
            expect(compareBytes(live[1], before.get(id(0))!.get(top)!)).not.toBe("same")
            // Another graph change hands the pipeline its nodes again.
            setTool("select")
            const r = rectOf(id(3))
            pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 20 }])
            pointerSequence([{ type: "up", x: r.x + 20, y: r.y + 20 }])
            board.bridge!.deleteSelected()
            flushAll()
            expect(board.undo!()).toBe(true)
            await settle()
            // The board shows what the session holds, the newer stroke too.
            const shown = layerBytes(id(0))
            for (let i = 0; i < 2; i++) {
                const key = `paintCanvasTextureId:${z0LayerIds[i]}`
                expect(`${key} ${compareBytes(shown.get(key) ?? NO_LAYER, live[i])}`).toBe(`${key} same`)
            }
        } finally {
            done()
        }
    })

    test("a save while the node is deleted keeps its layers; once no history holds the node they go", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const { done } = await paintedBoard(FEW)
        try {
            deleteAll()
            _flushEvictedPaintForTests()
            const z0Assets = () => doc!.document.assets.filter(a => a.id.startsWith(`canvas-${id(0)}-`)).length
            expect(z0Assets()).toBe(2)
            // The sweep a save runs, with what the App passes it: the graphs
            // the undo history can restore, which hold the deleted node.
            const retained = board.log!.getActions().flatMap(a => a.retainedGraphs ?? [])
            expect(retained.length).toBeGreaterThan(0)
            doc!.gcOrphanAssets({ retainedGraphs: retained })
            expect(z0Assets()).toBe(2)
            // Another document replaces this one: nothing is held for it.
            clearPendingTimelapses()
            expect(evictedPaintNodeIds().size).toBe(0)
            // And no history holds the node any more (a document switch or a
            // subgraph's entry clears it): no action brings it back, so its
            // layers go (#821).
            doc!.gcOrphanAssets({ retainedGraphs: [] })
            expect(z0Assets()).toBe(0)
        } finally {
            done()
        }
    })

    test("delete past the cap, Cmd+S twice, undo all: every node is back with its paint, and so is the file", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const { before, done } = await paintedBoard(FEW)
        try {
            deleteAll()
            _flushEvictedPaintForTests()   // the idle slices, before the save
            // Two saves, two GC passes (#78's undo keep, #804's evicted
            // keep), with every node deleted.
            cmdS()
            cmdS()
            const z0Assets = z0LayerIds.map(l => `canvas-${id(0)}-${l}.png`)
            expect(savedAssets(z0Assets).map(a => a !== null)).toEqual([true, true])
            await undoAll()
            expectLayersBack(before)
            cmdS()
            // Reopened, the file holds every node's layers as they were.
            const layers = [...Array(count).keys()].flatMap(i => [...before.get(id(i))!].map(([key, layer]) =>
                ({ i, layerId: key.slice("paintCanvasTextureId:".length), layer })))
            const pngs = savedAssets(layers.map(l => `canvas-${id(l.i)}-${l.layerId}.png`))
            layers.forEach(({ i, layerId, layer }, k) => {
                const png = pngs[k]
                const got = png ? decodedBytes(png) : NO_LAYER
                expect(`${id(i)} ${layerId} ${compareBytes(got, layer)}`).toBe(`${id(i)} ${layerId} same`)
            })
        } finally {
            done()
        }
    })
})
