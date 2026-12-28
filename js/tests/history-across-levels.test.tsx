// Undo history across subgraph levels (#823).
//
// Going into a subgraph, out of one, or along the breadcrumb emptied the
// whole undo history: delete a node, step into a subgraph and back out, and
// Cmd+Z did nothing. So history survives navigation, and undoing a step made
// at another level goes to that level first, then takes it back. Redo goes
// the same way.
//
// The save's asset GC keeps a deleted node's assets while a history graph
// holds the node (#821), so it follows the history: a root delete saved from
// inside a subgraph must keep the node's paint in the file, because an undo
// can still bring it back.
//
// The harness mounts what the App mounts for this: the board on the history
// (useGraphActions + NodeGraph keyed on documentKey, the swap
// useBoardGraphSwap), useSubgraphNavigation over the App's graphRef, and
// useDocumentSave's Cmd+S with the history's log, on a real document.

import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, skip, wallSleep, missing, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { paintStroke } from "./node-graph-utils"
import { NodeGraph, useGraphActions, createGraphNode, runtimeGraphToSubgraph, subgraphToRuntimeGraph } from "../src/node-graph"
import type { Graph, GraphNode, ToolMode, GraphCommandBridge, SubgraphInternalGraph } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState, DELETED_NODE_UNDO_DEPTH } from "../src/pipeline"
import type { UsePipelineResult, SetGraphOptions } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { createDefaultLayer, getNodeRegistry } from "../src/nodes"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { useDocumentSave, useSubgraphNavigation, useBoardGraphSwap, useUndoRedoGraphReset, useHistoryWalk, boardKeysReducer, INITIAL_BOARD_KEYS } from "../src/app"
import type { UseDocumentSaveResult, SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import type { ActionLog } from "../src/actions"
import { clearPendingTimelapses } from "../src/canvas"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { MCPAppRefs, JSONRPCRequest, JSONRPCResponse } from "../src/mcp"

const emptyRegistry = new CommandRegistry<Record<string, never>>()
let doc: DocumentHandle | null = null
let docPath = ""
const docRef = {
    get current(): DocumentHandle | null { return doc },
    set current(h: DocumentHandle | null) { doc = h },
}

const IMG = "img-root"
const SUB = "sg-root"
const INNER = "inner-noise"
const INNER_IMG = "inner-img"
let layerId = ""

const board: {
    pipe: UsePipelineResult | null
    undo: (() => void) | null
    redo: (() => void) | null
    bridge: GraphCommandBridge | null
    setTool: ((t: ToolMode) => void) | null
    save: UseDocumentSaveResult | null
    graph: (() => Graph) | null
    nav: UseSubgraphNavigationResult | null
    openDocument: ((graph: Graph) => void) | null
    canUndo: (() => boolean) | null
    atSavePoint: (() => boolean) | null
    log: ActionLog | null
} = { pipe: null, undo: null, redo: null, bridge: null, setTool: null, save: null, graph: null, nav: null, openDocument: null, canUndo: null, atSavePoint: null, log: null }

/** The root: a painted Image node beside a subgraph holding a noise node and
 *  an Image node. */
function rootGraph(): Graph {
    const layer = createDefaultLayer("Layer 1")
    layerId = layer.id
    const img = {
        id: IMG, type: "image", x: 60, y: 80, width: 160, height: 160, label: "Img",
        params: { layers: [layer], activeLayerId: layer.id }, inputs: [], outputs: [],
    } as unknown as GraphNode
    const innerLayer = createDefaultLayer("Layer 1")
    const innerImg = {
        id: INNER_IMG, type: "image", x: 320, y: 0, width: 160, height: 160, label: "Inner",
        params: { layers: [innerLayer], activeLayerId: innerLayer.id }, inputs: [], outputs: [],
    } as unknown as GraphNode
    const interior: Graph = { nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: INNER }), innerImg], connections: [] }
    const sub = createGraphNode({ type: "subgraph", x: 500, y: 80, id: SUB })
    sub.subgraph = runtimeGraphToSubgraph(interior, createEmptyActionBar())
    return { nodes: [img, sub], connections: [], annotations: { strokes: [] } } as unknown as Graph
}

function Harness({ root }: { root: Graph }) {
    const [tool, setTool] = useState<ToolMode>("brush")
    // The App's board keys: one state, so a switch moves both in one render.
    const [{ documentKey, documentSwitchKey }, dispatchBoardKeys] = useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
    const navigateBoard = useCallback(() => dispatchBoardKeys({ type: "navigate" }), [])
    const graphRef = useRef<Graph>(root)
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    const [, setActionBarSeed] = useState<ActionBarData | undefined>(undefined)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const readAsset = useCallback((ref: string) => ref.startsWith("assets/") ? doc?.readAsset(ref) ?? null : null, [])
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0, readAsset })
    const setPipelineGraph = useCallback((nodes: ExecutableNode[], connections: Graph["connections"], opts?: SetGraphOptions) => {
        pipe.setGraph(nodes, connections, opts)
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }, [pipe])
    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        setPipelineGraph(root.nodes as unknown as ExecutableNode[], root.connections)
    }
    // The App's onActionApplied: its graphRef follows every board edit.
    const onActionApplied = useCallback((_: unknown, next: Graph) => { graphRef.current = next }, [])
    // The App's getHistoryLevel.
    const getLevel = useCallback(() => subgraphPathRef.current.map(f => f.nodeId), [])
    const { graph, handleAction, undo, redo, getGraph, setGraph, clearHistory, markSaved, actionLog } =
        useGraphActions(useMemo(() => root, [root]), { onActionApplied, getLevel })
    const graphForChild = useBoardGraphSwap({ documentKey, documentSwitchKey, incomingGraph: graphRef.current, managedGraph: graph, setGraph, clearHistory })
    // The App's document open, as far as the board sees it: a new root graph
    // and an "open" on the board keys.
    board.openDocument = (next: Graph) => {
        graphRef.current = next
        dispatchBoardKeys({ type: "open" })
    }
    board.canUndo = () => actionLog.getState().canUndo
    board.atSavePoint = () => actionLog.isAtSavePoint()
    board.log = actionLog
    // The pipeline follows the level on screen, as the App's does.
    useEffect(() => {
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }, [graph, pipe])
    // The App's undo / redo (GraphContentArea): to the step's level, the
    // walk, then the restored graph's reset.
    const { runUndoRedo } = useUndoRedoGraphReset({
        getGraph, isAtSavePoint: () => actionLog.isAtSavePoint(),
        onGraphReset: (g) => { graphRef.current = g; setPipelineGraph(g.nodes as unknown as ExecutableNode[], g.connections) },
        onDirtySync: () => {},
    })
    const { walk } = useHistoryWalk({
        log: actionLog, getLevel, goToLevel: (l) => board.nav!.goToLevel(l), runUndoRedo, undo, redo,
    })
    board.undo = () => walk("undo")
    board.redo = () => walk("redo")
    board.nav = useSubgraphNavigation({
        graphRef, subgraphPathRef, graphBridgeRef: bridgeRef, currentActionBarRef, setActionBarSeed,
        isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard,
        setPipelineGraph, setIsDirty: () => {},
    })
    const logRef = useRef<ActionLog | null>(actionLog)
    logRef.current = actionLog
    const markSavedRef = useRef<(() => void) | null>(markSaved)
    markSavedRef.current = markSaved
    board.save = useDocumentSave({
        graphRef,
        reconstructRootGraph: board.nav.reconstructRootGraph,
        subgraphPathRef,
        docHandleRef: docRef,
        setDocHandle: (h) => { doc = h },
        documentNameRef: { current: "history levels" },
        filePathRef: { current: docPath },
        setFilePath: () => {},
        setIsDirty: () => {},
        addRecentDocument: () => {},
        markGraphSavedRef: markSavedRef,
        historyLogRef: logRef,
        getNodeInstanceState: pipe.getNodeInstanceState,
        getNodeInstanceStateKeys: pipe.getNodeInstanceStateKeys,
        setNodeInstanceState: pipe.setNodeInstanceState,
    })
    board.pipe = pipe
    board.setTool = setTool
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
                            key={documentKey}
                            initialGraph={graphForChild}
                            actionLog={actionLog}
                            toolMode={tool}
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            onRegisterPaintCanvas={onRegisterPaintCanvas}
                            onBridgeReady={(b) => { board.bridge = b; bridgeRef.current = b }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** A named check: a failure says which one. */
function holds(label: string, ok: boolean): void {
    expect(`${label}: ${ok}`).toBe(`${label}: true`)
}

function onScreen(nodeId: string): boolean {
    return magerie.findElementByTestId(`node-${nodeId}`) != null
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

function level(): string[] {
    return board.nav!.subgraphPath.map(f => f.nodeId)
}

/** Execute, and wait out the decodes of any staged layer. */
async function settle(): Promise<void> {
    flushAll(); advanceFrames(3)
    const pipe = board.pipe!
    void pipe.execute(true)
    const staged = () => pipe.getNodeInstanceStateKeys(IMG).some(k => k.startsWith("canvasDataAssetId") && !!pipe.getNodeInstanceState(IMG, k))
    const start = Date.now()
    while (staged() && Date.now() - start < 4000) await wallSleep(3)
    flushAll(); advanceFrames(3)
}

function paintMiddle(): void {
    setTool("brush")
    const r = rectOf(IMG)
    const cy = r.y + r.height / 2
    paintStroke(r.x + r.width * 0.3, cy, r.x + r.width * 0.7, cy, { steps: 6 })
    flushAll(); advanceFrames(2)
}

/** An Image node's layer, as the pipeline holds it: its readback's digest
 *  (hashed natively; copying and comparing 22 layers of 1024 px in JS was
 *  most of this file's 16 s), "" for none. */
function layerBytes(nodeId: string = IMG): string {
    const pipe = board.pipe!
    for (const key of pipe.getNodeInstanceStateKeys(nodeId)) {
        if (!key.startsWith("paintCanvasTextureId")) continue
        const tex = pipe.getNodeInstanceState<string>(nodeId, key)
        const d = tex && magerie.gpu!.hasTexture(tex) ? magerie._textureDigestForTests(tex) : undefined
        if (d) return `${d.width}x${d.height}:${d.digest}`
    }
    return ""
}

function sameBytes(a: string, b: string): boolean {
    return a !== "" && a === b
}

/** Select a node by clicking it, then delete the selection. */
function deleteNode(nodeId: string, what: string): void {
    setTool("select")
    const r = rectOf(nodeId)
    pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 20 }])
    pointerSequence([{ type: "up", x: r.x + 20, y: r.y + 20 }])
    board.bridge!.deleteSelected()
    flushAll()
    // Liveness: the delete happened.
    holds(`liveness: the delete removed ${what}`, !onScreen(nodeId))
}

function deleteImage(): void {
    deleteNode(IMG, "the node")
}

function enter(): void {
    board.nav!.enterSubgraph(SUB)
    flushAll(); advanceFrames(2)
    // Liveness: inside, on the interior.
    expect(level()).toEqual([SUB])
    holds("liveness: inside, the interior shows", onScreen(INNER))
}

function exitToRoot(): void {
    board.nav!.exitSubgraph(0)
    flushAll(); advanceFrames(2)
    expect(level()).toEqual([])
    holds("liveness: back out, the subgraph node shows", onScreen(SUB))
}

function undo(): void {
    board.undo!()
    flushAll(); advanceFrames(2)
}

function redo(): void {
    board.redo!()
    flushAll(); advanceFrames(2)
}

/** What Cmd+S runs, quiet so a failure reads here. */
function cmdS(): void {
    const saved = board.save!.saveToPath(docPath, board.graph!(), { quiet: true })
    expect(saved.ok ? "saved" : `save failed: ${saved.error}`).toBe("saved")
    flushAll()
}

/** An asset of the file on disk, reopened; null when the file lacks it. */
function savedAsset(assetId: string): ArrayBuffer | null {
    const opened = openDocumentForEdit(docPath, getNodeRegistry())
    if (!opened.ok) throw new Error(opened.error.message)
    try {
        return opened.value.hasAsset(assetId) ? opened.value.readAsset(assetId) : null
    } finally {
        opened.value.close()
    }
}

/** A fresh document with the board mounted on it, the Image node painted. */
async function paintedBoard(): Promise<{ painted: string; done: () => void }> {
    const path = `${magerie.fs!.tempDir}/history-levels-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`
    const created = createDocument(path, "history levels")
    if (!created.ok) throw new Error(created.error.message)
    doc = created.value
    docPath = path
    clearPendingTimelapses()
    mountTestHarness(<Harness root={rootGraph()} />)
    await settle()
    const blank = layerBytes()
    paintMiddle()
    await settle()
    const painted = layerBytes()
    // Liveness: the stroke landed.
    holds("liveness: the stroke landed", painted !== "" && !sameBytes(painted, blank))
    return {
        painted,
        done: () => {
            mountTestHarness(null)
            doc?.close()
            doc = null
            if (magerie.fs!.exists(path)) magerie.fs!.delete(path)
        },
    }
}

function ready(): boolean {
    return !!(magerie.gpu && magerie.canvas && magerie.fs)
}

describe("undo history across subgraph levels (#823)", () => {
    test("a root delete, into a subgraph and out: Cmd+Z brings the node back with its paint", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { painted, done } = await paintedBoard()
        try {
            deleteImage()
            enter()
            exitToRoot()
            undo()
            await settle()
            holds("undo brought the node back", onScreen(IMG))
            holds("its paint came back", sameBytes(layerBytes(), painted))
        } finally {
            done()
        }
    })

    test("Cmd+Z inside a subgraph of a root step goes to the root, then takes it back", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { done } = await paintedBoard()
        try {
            deleteImage()
            enter()
            undo()
            expect(level()).toEqual([])
            holds("undo brought the node back", onScreen(IMG))
        } finally {
            done()
        }
    })

    test("redo of a root step from inside a subgraph goes to the root the same way", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { done } = await paintedBoard()
        try {
            deleteImage()
            undo()
            // Liveness: undone at the root.
            holds("liveness: undone at the root", onScreen(IMG))
            enter()
            redo()
            expect(level()).toEqual([])
            holds("redo deleted the node again", !onScreen(IMG))
        } finally {
            done()
        }
    })

    test("a root stroke, into a subgraph and out: Cmd+Z takes the stroke back", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { painted, done } = await paintedBoard()
        try {
            const r = rectOf(IMG)
            paintStroke(r.x + r.width * 0.5, r.y + r.height * 0.2, r.x + r.width * 0.5, r.y + r.height * 0.8, { steps: 6 })
            flushAll(); advanceFrames(2)
            await settle()
            // Liveness: the second stroke changed the layer.
            holds("liveness: the second stroke changed the layer", !sameBytes(layerBytes(), painted))
            enter()
            exitToRoot()
            undo()
            await settle()
            holds("undo took the stroke back", sameBytes(layerBytes(), painted))
        } finally {
            done()
        }
    })

    test("a root delete saved from inside a subgraph keeps the node's paint in the file; out and Cmd+Z brings it back", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { painted, done } = await paintedBoard()
        try {
            const asset = `canvas-${IMG}-${layerId}.png`
            cmdS()
            // Liveness: the paint is in the file.
            holds("liveness: the paint is in the file", savedAsset(asset) !== null)
            deleteImage()
            enter()
            cmdS()
            holds("GC: the save from inside kept the deleted node's paint", savedAsset(asset) !== null)
            exitToRoot()
            undo()
            await settle()
            holds("undo brought the node back", onScreen(IMG))
            holds("its paint came back", sameBytes(layerBytes(), painted))
        } finally {
            done()
        }
    })
})

function deleteInner(): void {
    deleteNode(INNER, "the interior node")
}

describe("the save point is a history position (#823 S4)", () => {
    test("in and out of a subgraph stays clean", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { done } = await paintedBoard()
        try {
            cmdS()
            holds("liveness: saved, the board is at its save point", board.atSavePoint!())
            enter()
            holds("inside, still at the save point", board.atSavePoint!())
            exitToRoot()
            holds("back out, still at the save point", board.atSavePoint!())
        } finally {
            done()
        }
    })

    test("an unsaved edit stays unsaved in and out of a subgraph", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { done } = await paintedBoard()
        try {
            cmdS()
            deleteImage()
            holds("liveness: the delete left the save point", !board.atSavePoint!())
            enter()
            holds("inside, still unsaved", !board.atSavePoint!())
            exitToRoot()
            holds("back out, still unsaved", !board.atSavePoint!())
        } finally {
            done()
        }
    })

    test("undo back to the save point is clean across levels", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { done } = await paintedBoard()
        try {
            cmdS()
            enter()
            deleteInner()
            holds("liveness: the delete left the save point", !board.atSavePoint!())
            exitToRoot()
            undo()
            holds("undo brought the interior node back", level().length === 1 && onScreen(INNER))
            holds("undo back to the save point reads clean", board.atSavePoint!())
        } finally {
            done()
        }
    })
})

function deleteSub(): void {
    deleteNode(SUB, "the subgraph")
}

function warningsDuring(fn: () => void): string[] {
    const seen: string[] = []
    const warn = console.warn
    console.warn = (...args: unknown[]) => { seen.push(args.map(String).join(" ")) }
    try {
        fn()
    } finally {
        console.warn = warn
    }
    return seen
}

/** The App's MCP server over this board, wired as useMCPServer wires it:
 *  undo_redo reaches the same walk Cmd+Z does, gated on the board's live
 *  canUndo. */
function mcpServer(): ReturnType<typeof createMCPServer> {
    const refs: MCPAppRefs = {
        getGraph: () => board.graph!(),
        getDocumentName: () => "history levels",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => board.bridge,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => board.undo!(),
        redo: () => board.redo!(),
        getCanUndo: () => board.canUndo!(),
        getCanRedo: () => board.log!.getState().canRedo,
    }
    const server = createMCPServer(createMCPContext(refs))
    rpc(server, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } })
    return server
}

function rpc(server: ReturnType<typeof createMCPServer>, method: string, params?: Record<string, unknown>): JSONRPCResponse {
    const msg: JSONRPCRequest = { jsonrpc: "2.0", id: Math.random(), method, params }
    return server.handleMessage(msg) as JSONRPCResponse
}

// Two undos, the first made inside the subgraph, the second on the root: the
// first goes in and restores the inner node, the second goes out and must
// carry that restore into the root. The hop in leaves the swap's graph
// effect pending; the walk's reset must not lose its arm to it.
describe("two undos across levels keep each level's restore (#823 S5)", () => {
    async function twoUndos(undoTwice: () => void): Promise<void> {
        const { done } = await paintedBoard()
        try {
            deleteImage()
            enter()
            deleteInner()
            exitToRoot()
            undoTwice()
            flushAll(); advanceFrames(2)
            expect(level()).toEqual([])
            holds("the root delete was undone", onScreen(IMG))
            // The interior as the root holds it: what entering will show.
            const sub = board.graph!().nodes.find(n => n.id === SUB)
            const interior = sub?.subgraph ? subgraphToRuntimeGraph(sub.subgraph as SubgraphInternalGraph) : null
            holds("the root's subgraph holds the inner node again", !!interior?.nodes.some(n => n.id === INNER))
            enter()
            holds("the interior delete stayed undone", onScreen(INNER))
        } finally {
            done()
        }
    }

    test("Cmd+Z, Cmd+Z: one walk per key press, a render between", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        await twoUndos(() => {
            board.undo!()
            flushAll(); advanceFrames(2)
            // Liveness: the first went in and restored the inner node.
            expect(level()).toEqual([SUB])
            holds("the first undo restored the inner node", onScreen(INNER))
            board.undo!()
        })
    })

    test("MCP undo_redo steps=2: back to back, no render between", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        await twoUndos(() => {
            const res = rpc(mcpServer(), "tools/call", { name: "undo_redo", arguments: { direction: "undo", steps: 2 } })
            const out = (res.result as { structuredContent: { stepsApplied: number } }).structuredContent
            // Liveness: both steps went through the tool.
            expect(out.stepsApplied).toBe(2)
        })
    })
})

describe("a step whose level is gone (#823 S5)", () => {
    // How it can happen: LIFO keeps a level's steps above the step that
    // deletes the level, so the delete is undone first. But a scope cap
    // drops a scope's oldest steps, and the graph scope is capped while a
    // node's paint scope is not. A stroke inside a subgraph can outlive the
    // subgraph's delete that way: the delete can no longer be undone, so
    // the subgraph never comes back.
    test("is dropped with a warning naming it, and the walk goes on to the next step", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { done } = await paintedBoard()
        try {
            enter()
            setTool("brush")
            const r = rectOf(INNER_IMG)
            const cy = r.y + r.height / 2
            paintStroke(r.x + r.width * 0.3, cy, r.x + r.width * 0.7, cy, { steps: 6 })
            flushAll(); advanceFrames(2)
            const log = board.log!
            // Liveness: the stroke is a step at the subgraph's level.
            expect(log.levelOf(log.peekUndo()!)).toEqual([SUB])
            exitToRoot()
            log.setScopeCap("graph", 1)
            deleteSub()
            deleteImage()
            // Liveness: the cap pushed the subgraph's delete out.
            expect(log.getActionsByScope("graph").length).toBe(1)
            const warnings = warningsDuring(() => { undo(); undo() })
            holds("the image delete was undone", onScreen(IMG))
            holds("the inner stroke is out of the log", !log.getActions().some(a => log.levelOf(a)[0] === SUB))
            holds(`a warning names its level (${warnings.join(" | ")})`, warnings.some(w => w.includes(SUB)))
            expect(level()).toEqual([])
            holds("the walk went on: the root stroke was undone too", !log.getState().canUndo)
        } finally {
            done()
        }
    })
})

// Subgraph navigation swaps the pipeline's graph, so every root node is
// tombstoned on the way in and restored on the way out, through the same
// LRU that holds deleted nodes (#820 P4). A root with more nodes holding
// state than that depth must still come back whole, and so must a node
// deleted before the trip.
const CROWD = Array.from({ length: DELETED_NODE_UNDO_DEPTH + 1 }, (_, i) => `crowd-${i}`)

function crowdedRoot(): Graph {
    const base = rootGraph()
    const img = base.nodes.find(n => n.id === IMG)!
    img.x = 20; img.y = 20; img.width = 100; img.height = 100
    const sub = base.nodes.find(n => n.id === SUB)!
    sub.x = 20; sub.y = 700
    const crowd = CROWD.map((id, i) => {
        const layer = createDefaultLayer("Layer 1")
        const col = (i + 1) % 8, row = Math.floor((i + 1) / 8)
        return {
            id, type: "image", x: 20 + col * 130, y: 20 + row * 130, width: 100, height: 100, label: id,
            params: { layers: [layer], activeLayerId: layer.id }, inputs: [], outputs: [],
        } as unknown as GraphNode
    })
    return { ...base, nodes: [img, ...crowd, sub] }
}

describe("subgraph navigation keeps a crowded root's state (#820 P4)", () => {
    test("more painted root nodes than the delete depth, into a subgraph and out: all keep their paint, and a delete before still undoes", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const path = `${magerie.fs!.tempDir}/history-crowd-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`
        const created = createDocument(path, "history crowd")
        if (!created.ok) throw new Error(created.error.message)
        doc = created.value
        docPath = path
        clearPendingTimelapses()
        mountTestHarness(<Harness root={crowdedRoot()} />)
        try {
            await settle()
            setTool("brush")
            const painted = new Map<string, string>()
            for (const id of [IMG, ...CROWD]) {
                const r = rectOf(id)
                const cy = r.y + r.height / 2
                paintStroke(r.x + r.width * 0.3, cy, r.x + r.width * 0.7, cy, { steps: 4 })
                flushAll(); advanceFrames(2)
            }
            await settle()
            for (const id of [IMG, ...CROWD]) painted.set(id, layerBytes(id))
            // Liveness: every stroke landed and the pipeline holds each layer.
            holds("liveness: every root Image holds its paint", [...painted.values()].every(b => b !== ""))
            deleteImage()
            enter()
            exitToRoot()
            await settle()
            const lost = CROWD.filter(id => !sameBytes(layerBytes(id), painted.get(id)!))
            holds(`every root Image kept its paint (lost: ${lost.join(", ")})`, lost.length === 0)
            undo()
            await settle()
            holds("undo brought the deleted node back", onScreen(IMG))
            holds("with its paint", sameBytes(layerBytes(IMG), painted.get(IMG)!))
        } finally {
            mountTestHarness(null)
            doc?.close()
            doc = null
            if (magerie.fs!.exists(path)) magerie.fs!.delete(path)
        }
    })
})

describe("a document switch still empties the history (#823)", () => {
    test("open another document: nothing of the last one can be undone", async () => {
        if (!ready()) return skip(missing("gpu", "canvas", "fs"))
        const { done } = await paintedBoard()
        try {
            deleteImage()
            // Liveness: the delete is undoable before the switch.
            holds("liveness: the delete is undoable before the switch", board.canUndo!())
            board.openDocument!({ nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "other-doc" })], connections: [] })
            flushAll(); advanceFrames(2)
            holds("liveness: the other document shows", onScreen("other-doc"))
            holds("nothing to undo after the switch", !board.canUndo!())
            undo()
            holds("undo left the other document", onScreen("other-doc"))
            holds("undo brought nothing of the last document back", !onScreen(IMG))
        } finally {
            done()
        }
    })
})
