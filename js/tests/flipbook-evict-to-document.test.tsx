// An evicted flipbook's frames go into the document (#844).
//
// A deleted flipbook pushed past the delete depth or byte budget leaves its
// frames as PNGs for its undo (#843 encodes them off the main thread). In
// memory they had no ceiling: each evicted 24-frame flipbook kept 28 MB at
// 2048 and 82 MB at 4096 until a document switch, long after its undo had
// left the history. With the App's eviction persister installed they are
// written into the document instead, as an evicted Image node's layers are
// (#804), and the save keeps them while the history holds the node.
//
// Drives the real board (usePipeline + useGraphActions + NodeGraph) on a real
// document with the persister installed and the App's Cmd+S: two flipbooks
// and enough Image nodes to fill the depth, each painted, deleted one by one
// (the older flipbook first, so the last delete evicts it), every delete
// undone, the older flipbook's frame compared with what it was.

import React, { useCallback, useEffect, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, skip, beforeEach, afterEach, wallSleep, missing, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { paintStrokeOnNode } from "./node-graph-utils"
import { NodeGraph, useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode, GraphCommandBridge } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState } from "../src/pipeline"
import { _setDeletedNodeUndoDepthForTests } from "../src/pipeline/testing"
import type { ExecutableNode } from "../src/pipeline/types"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { installEvictedPaintPersister, useDocumentSave } from "../src/app"
import { _flushEvictedPaintForTests } from "../src/app/testing"
import type { UseDocumentSaveResult } from "../src/app"
import type { ActionLog } from "../src/actions"
import { getNodeRegistry } from "../src/nodes"
import {
    getFlipbookSessions, getFlipbookFrame, getFlipbookEntry, releaseAllFlipbookSessions,
    frameBytesInMemory, peekPendingFlipbookFrameBytes, flipbookAssetId,
} from "../src/canvas"

const emptyRegistry = new CommandRegistry<Record<string, never>>()
let doc: DocumentHandle | null = null
let docPath = ""
const docRef = {
    get current(): DocumentHandle | null { return doc },
    set current(h: DocumentHandle | null) { doc = h },
}
const board: {
    undo: (() => boolean) | null
    bridge: GraphCommandBridge | null
    setTool: ((t: ToolMode) => void) | null
    save: UseDocumentSaveResult | null
    graph: (() => Graph) | null
    log: ActionLog | null
} = { undo: null, bridge: null, setTool: null, save: null, graph: null, log: null }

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
    // The App's handleActionApplied: the pipeline follows the board's graph.
    useEffect(() => {
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }, [graph, pipe])
    board.undo = undo
    board.log = actionLog
    board.setTool = setTool
    // The App's Cmd+S: its bake, and its asset GC with every keep it passes.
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
        documentNameRef: { current: "flipbook evict" },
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
                            initialViewport={{ x: 0, y: 0, scale: SCALE }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** The depth, lowered: paint-zombie-eviction passes the real one. */
const DEPTH = 3
/** One past it: the last delete evicts the first. */
const COUNT = DEPTH + 1
const OLD_FB = "fb-old"
const NEW_FB = "fb-new"
const id = (i: number) => i === 0 ? OLD_FB : i === COUNT - 1 ? NEW_FB : `img-e${i}`
const SCALE = 0.5

function grid(): Graph {
    const nodes = Array.from({ length: COUNT }, (_, i) =>
        createGraphNode({
            type: i === 0 || i === COUNT - 1 ? "flipbook" : "image",
            id: id(i), x: 20 + (i % 7) * 300, y: 20 + Math.floor(i / 7) * 420,
        }))
    return { nodes, connections: [], annotations: { strokes: [] } } as unknown as Graph
}

/** A node's active frame: its id, and its layer read back, with the digest
 *  (hashed natively) to compare by. */
interface Frame { frameId: string; digest: string; bytes: Uint8Array }

function activeFrame(nodeId: string): Frame {
    const frameId = getFlipbookSessions(nodeId)?.activeFrameId
    if (!frameId) return { frameId: "", digest: "none", bytes: new Uint8Array(0) }
    const entry = getFlipbookFrame(nodeId, frameId)
    const tex = entry?.session.layerTextureId(entry.layerId)
    const back = tex && magerie.gpu!.hasTexture(tex) ? magerie.gpu!.readbackTexture(tex) : null
    const digest = tex ? magerie._textureDigestForTests(tex)?.digest : undefined
    return back && digest ? { frameId, digest, bytes: back.data } : { frameId, digest: "none", bytes: new Uint8Array(0) }
}

/** Whether a stroke is on it: every seventh pixel, finer than the brush. */
function inked(bytes: Uint8Array): boolean {
    for (let k = 3; k < bytes.length; k += 28) if (bytes[k] !== 0) return true
    return false
}

/** "same", or how two readbacks differ: sizes, bytes off, the first. The
 *  digests decide; the bytes are walked only to say how they differ. */
function compareFrames(gotFrame: Frame, wantFrame: Frame): string {
    const got = gotFrame.bytes, want = wantFrame.bytes
    if (got.length !== want.length) return `differs: ${got.length} bytes, was ${want.length}`
    if (gotFrame.digest === wantFrame.digest) return "same"
    let off = 0
    let first = -1
    for (let k = 0; k < want.length; k++) {
        if (got[k] === want[k]) continue
        off++
        if (first < 0) first = k
    }
    if (off === 0) return "same"
    return `differs: ${off} of ${want.length} bytes, first at ${first}`
}

/** A fresh document with the persister installed, every node painted;
 *  returns the older flipbook's frame as it was, and the teardown. */
function paintedBoard(): { before: Frame; done: () => void } {
    const path = `${magerie.fs!.tempDir}/flipbook-evict-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`
    const created = createDocument(path, "flipbook evict")
    if (!created.ok) throw new Error(created.error.message)
    doc = created.value
    docPath = path
    const uninstall = installEvictedPaintPersister(() => doc)
    mountTestHarness(<GraphHarness initialGraph={grid()} />)
    flushAll(); advanceFrames(3)
    for (let i = 0; i < COUNT; i++) {
        paintStrokeOnNode(id(i), 40, 0, { steps: 6 })
        flushAll(); advanceFrames(2)
    }
    const before = activeFrame(OLD_FB)
    // Liveness: the stroke is on the older flipbook's frame.
    expect(before.frameId !== "").toBe(true)
    expect(inked(before.bytes)).toBe(true)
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

/** Delete every node, the older flipbook first; wait out its encode and
 *  run the persister's idle slices. */
async function deleteAllAndPersist(): Promise<void> {
    board.setTool!("select")
    flushAll()
    for (let i = 0; i < COUNT; i++) {
        const r = magerie.findElementByTestId(`node-${id(i)}`)!.getScreenRect()
        pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 6 }])
        pointerSequence([{ type: "up", x: r.x + 20, y: r.y + 6 }])
        board.bridge!.deleteSelected()
        flushAll()
    }
    // Liveness: the last delete evicted the older flipbook.
    expect(getFlipbookEntry(OLD_FB)?.state).toBe("evicting")
    for (let i = 0; i < 500 && getFlipbookEntry(OLD_FB)?.state === "evicting"; i++) await wallSleep(10)
    expect(getFlipbookEntry(OLD_FB)).toBe(undefined)
    _flushEvictedPaintForTests()
}

function undoAllAndCompare(before: Frame): void {
    for (let i = 0; i < COUNT; i++) {
        expect(board.undo!()).toBe(true)
        flushAll()
    }
    flushAll(); advanceFrames(3)
    const after = activeFrame(OLD_FB)
    expect(`frame ${after.frameId}`).toBe(`frame ${before.frameId}`)
    expect(compareFrames(after, before)).toBe("same")
}

/** What Cmd+S runs, quiet so a failure reads here. */
function cmdS(): void {
    const saved = board.save!.saveToPath(docPath, board.graph!(), { quiet: true })
    expect(saved.ok ? "saved" : `save failed: ${saved.error}`).toBe("saved")
    flushAll()
}

/** The asset in the file on disk, reopened. */
function savedHasAsset(assetId: string): boolean {
    const opened = openDocumentForEdit(docPath, getNodeRegistry())
    if (!opened.ok) throw new Error(opened.error.message)
    try {
        return opened.value.hasAsset(assetId)
    } finally {
        opened.value.close()
    }
}

describe("an evicted flipbook's frames go into the document (#844)", () => {
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        _setDeletedNodeUndoDepthForTests(DEPTH)
    })
    afterEach(() => _setDeletedNodeUndoDepthForTests(null))

    test("evicted frames leave memory for the document, and undo brings each back from it", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const { before, done } = paintedBoard()
        try {
            await deleteAllAndPersist()
            expect(doc!.hasAsset(flipbookAssetId(OLD_FB, before.frameId))).toBe(true)
            expect(frameBytesInMemory(OLD_FB, before.frameId)).toBe(undefined)
            undoAllAndCompare(before)
        } finally {
            done()
        }
    })

    test("a save between the eviction and the undo keeps the frames", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const { before, done } = paintedBoard()
        try {
            await deleteAllAndPersist()
            cmdS()
            cmdS()
            expect(savedHasAsset(flipbookAssetId(OLD_FB, before.frameId))).toBe(true)
            undoAllAndCompare(before)
        } finally {
            done()
        }
    })

    test("a document switch drops them; once no history holds the node the save drops the asset", async () => {
        if (!magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const { before, done } = paintedBoard()
        try {
            await deleteAllAndPersist()
            const asset = flipbookAssetId(OLD_FB, before.frameId)
            expect(peekPendingFlipbookFrameBytes(OLD_FB, before.frameId) !== undefined).toBe(true)
            // The switch's release: nothing is held for the old document.
            releaseAllFlipbookSessions()
            expect(peekPendingFlipbookFrameBytes(OLD_FB, before.frameId)).toBe(undefined)
            // The history still holds the node: the sweep keeps its frame.
            const retained = board.log!.getActions().flatMap(a => a.retainedGraphs ?? [])
            doc!.gcOrphanAssets({ retainedGraphs: retained })
            expect(doc!.hasAsset(asset)).toBe(true)
            // No history holds it any more: the frame goes with the sweep.
            doc!.gcOrphanAssets({ retainedGraphs: [] })
            expect(doc!.hasAsset(asset)).toBe(false)
        } finally {
            done()
        }
    })
})
