// Timelapse persistence at the UI-harness level (field report repro).
//
// Drives the REAL flow end to end: paint through the NodeGraph harness
// (session created via usePainting's ensureNativeSession), save with the
// exact useDocumentSave order (updateGraph -> bakeTimelapseRecordings ->
// gcOrphanAssets -> save), then a disk reopen via openDocumentForEdit +
// the applyOpenedDocument restore order (park bytes BEFORE the remount),
// and finally a repaint that resumes the loaded log.
//
// Two facts pinned here that the unit-level timelapse-recording tests
// can't see:
//  1. The full round trip works when the user paints after reopen (the
//     parked bytes load into the lazily-created session and the log
//     RESUMES appending).
//  2. Until that first post-reopen stroke, NO paint session exists;
//     sessions stay lazy BY DESIGN. Consumers reach the recording via
//     getPendingTimelapse instead (the field-report fix: useTimelapseBake
//     replays parked bytes through a throwaway host, getTimelapseInfo
//     reports the parked size). Pinned: parked bytes stay reachable AND
//     non-consumed while no session exists.
//
// Gotcha (cost a false positive during the investigation): a repainted
// stroke that is byte-identical to the log's LAST event (same bbox, same
// pixels) is dropped by AppendEncoded's duplicate-still dedup. The
// post-reopen stroke below paints at a different spot for that reason.

import React, { useCallback, useMemo, useRef, useState } from "react"
import {
    skip,
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    flushAll,
    click,
    advanceFrames,
    missing,
    pointerSequence,
} from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode, graphToDocumentGraph, useGraphActions } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { paintStrokeOnNode } from "./node-graph-utils"
import { createDocument, openDocumentForEdit, openRecoveredArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { bakeTimelapseRecordings, restoreTimelapseRecordings, useDocumentSave } from "../src/app"
import { timelapseResumesLanded } from "./test-helpers"
import type { UseDocumentSaveResult } from "../src/app"
import { getPaintSession, hasPendingTimelapse, getPendingTimelapse, clearPendingTimelapses } from "../src/canvas"

const emptyRegistry = new CommandRegistry<{}>()
const instanceState = new Map<string, unknown>()
/** Subgraph navigation's remount: a documentKey bump, same document. */
let remountBoard: () => void = () => {}

function Harness({
    initialGraph, toolModeRef, actionLog, actionsRef,
}: {
    initialGraph: Graph
    toolModeRef: { current: ToolMode }
    actionLog: ActionLog
    actionsRef: { current: NodeGraphAction[] }
}) {
    const [tool, setTool] = useState<ToolMode>("select")
    const [boardKey, setBoardKey] = useState(0)
    remountBoard = () => setBoardKey(k => k + 1)
    toolModeRef.current = tool
    const handleAction = useCallback((a: NodeGraphAction) => { actionsRef.current.push(a) }, [actionsRef])
    const getNodeInstanceState = useCallback(<T,>(nodeId: string, key: string): T | undefined => {
        return instanceState.get(`${nodeId}:${key}`) as T | undefined
    }, [])
    const setNodeInstanceState = useCallback((nodeId: string, key: string, value: unknown) => {
        if (value === undefined) instanceState.delete(`${nodeId}:${key}`)
        else instanceState.set(`${nodeId}:${key}`, value)
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                key={boardKey}
                                initialGraph={initialGraph}
                                actionLog={actionLog}
                                toolMode={tool}
                                onAction={handleAction}
                                getNodeInstanceState={getNodeInstanceState}
                                setNodeInstanceState={setNodeInstanceState}
                            />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function seedBootstrap(nodeId: string, layerId: string): void {
    if (!magerie.gpu?.createBlankTexture) return
    const tex = magerie.gpu.createBlankTexture(1024, 1024, 1, 1, 1, 1)
    if (tex) instanceState.set(`${nodeId}:paintCanvasTextureId:${layerId}`, tex)
}

function makeImageNodeGraph(): Graph {
    const node = createGraphNode({
        type: "image",
        id: "img1",
        x: 300, y: 200,
        params: {
            layers: [{
                id: "L1", name: "Layer 1",
                visible: true, opacity: 1, blendMode: "normal" as const,
                locked: false, alphaLock: false, clippingMask: false,
            }],
            activeLayerId: "L1",
        } as any,
    })
    return { nodes: [node], connections: [] }
}

function selectImageNode() {
    const nodeEl = magerie.findElementByTestId("node-img1")
    if (!nodeEl) throw new Error("node-img1 not found")
    const rect = nodeEl.getScreenRect()
    pointerSequence([{ type: "down", x: rect.x + 20, y: rect.y + 20 }])
    pointerSequence([{ type: "up", x: rect.x + 20, y: rect.y + 20 }])
}

describe("timelapse save -> reopen (field repro)", () => {
    let actionsRef: { current: NodeGraphAction[] }
    let toolModeRef: { current: ToolMode }
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        instanceState.clear()
        clearPendingTimelapses()
        seedBootstrap("img1", "L1")
        actionsRef = { current: [] }
        toolModeRef = { current: "select" as ToolMode }
        actionLog = new ActionLog()
    })

    const mountFresh = () => {
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
    }

    const paintOnce = (deltaY = 0) => {
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, deltaY, { steps: 5 })
        advanceFrames(3)
    }

    test("recording survives save -> close -> disk reopen -> repaint", async () => {
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))

        mountFresh()
        paintOnce()

        const session = getPaintSession("img1")
        expect(session).toBeDefined()
        const framesBefore = session!.timelapseFrameCount()
        expect(framesBefore).toBeGreaterThanOrEqual(2)

        // Save: exact useDocumentSave order
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-reopen-test")
        magerie.fs.mkdir(dir, true)
        const docPath = magerie.fs.join(dir, `repro-${Date.now()}.mage`)
        const created = createDocument(docPath, "tl-repro")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value
        // Same shape the harness painted on (node id img1).
        const liveGraph = makeImageNodeGraph()
        handle.updateGraph(graphToDocumentGraph(liveGraph))
        bakeTimelapseRecordings(liveGraph, handle)
        handle.gcOrphanAssets()
        const saved = handle.save()
        expect(saved.ok).toBe(true)
        expect(handle.readAsset("timelapse-img1")).not.toBe(null)
        handle.close()

        // Reopen from disk: applyOpenedDocument order
        const reopened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const tlAssets = reopened.value.document.assets.filter(a => a.type === "timelapse")
        expect(tlAssets.length).toBe(1)
        restoreTimelapseRecordings(reopened.value.document, reopened.value)
        expect(hasPendingTimelapse("img1")).toBe(true)

        // Remount (bumpDocumentKey equivalent) + repaint
        instanceState.clear()
        seedBootstrap("img1", "L1")
        mountFresh()
        // Session is lazy: not created until the user paints again. The
        // recording must stay REACHABLE anyway — read-only consumers
        // (useTimelapseBake's fallback, getTimelapseInfo's size label)
        // resolve it via getPendingTimelapse without consuming it.
        expect(getPaintSession("img1")).toBeUndefined()
        expect(hasPendingTimelapse("img1")).toBe(true)
        const parked = getPendingTimelapse("img1")
        expect(parked).toBeDefined()
        expect(parked!.byteLength).toBeGreaterThan(0)
        expect(hasPendingTimelapse("img1")).toBe(true)   // non-consuming read

        // Field-reported UI: with no stroke this run the undo history is
        // 0/0, but the Timelapse chip must be ENABLED (the parked
        // recording is bakeable) — clicking it spawns the wired
        // videoTimelapse node instead of sitting greyed out.
        selectImageNode()
        click("node-timelapse-badge-img1")
        flushAll()
        advanceFrames(2)
        click("history-make-timelapse")
        flushAll()
        const spawns = actionsRef.current.filter(a =>
            a.type === "addNodeWithConnection"
            && (a as { node?: { type?: string } }).node?.type === "videoTimelapse")
        expect(spawns.length).toBe(1)
        // Close the popover before painting (badge toggles it).
        click("node-timelapse-badge-img1")
        flushAll()
        // Paint at a DIFFERENT spot: a byte-identical repeat of the last
        // recorded stroke dedups away by design (AppendEncoded).
        paintOnce(40)
        const session2 = getPaintSession("img1")
        expect(session2).toBeDefined()
        // The stroke did not wait on the recording: it
        // lands behind it, off the main thread.
        expect(await timelapseResumesLanded(["img1"])).toBe(true)
        // The loaded log RESUMED: old frames plus the new stroke, and the
        // parked bytes were consumed by the load.
        expect(session2!.timelapseFrameCount()).toBeGreaterThan(framesBefore)
        expect(hasPendingTimelapse("img1")).toBe(false)

        reopened.value.close()
    })
})

// An opened recording nobody painted this run (#766, found by
// golden-path --crash): the node has no paint session, so its recording is
// only PARKED. The bake used to skip such a node ("not painted this run:
// keep the saved log"), which holds only while the document written is the
// one the recording came from. An autosave archive is a fresh document every
// time, so a crash then a Restore lost the recording.
describe("timelapse: a recording not painted this run reaches every document written", () => {
    let actionsRef: { current: NodeGraphAction[] }
    let toolModeRef: { current: ToolMode }
    let actionLog: ActionLog
    let dir = ""

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        instanceState.clear()
        clearPendingTimelapses()
        seedBootstrap("img1", "L1")
        actionsRef = { current: [] }
        toolModeRef = { current: "select" as ToolMode }
        actionLog = new ActionLog()
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-tl-parked-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(dir, true)
    })

    const mount = () => {
        mountTestHarness(<Harness initialGraph={makeImageNodeGraph()} toolModeRef={toolModeRef} actionLog={actionLog} actionsRef={actionsRef} />)
        advanceFrames(3)
    }

    /** Paint, save (useDocumentSave order), reopen from disk and park the
     *  recording (applyOpenedDocument order), remount: no session. Returns
     *  the reopened handle and the recording's saved bytes. */
    function openedUnpainted(): { handle: DocumentHandle; recording: Uint8Array } {
        mount()
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)
        expect(getPaintSession("img1")!.timelapseFrameCount()).toBeGreaterThanOrEqual(2)
        const path = magerie.fs.join(dir, "painted.mage")
        const created = createDocument(path, "painted")
        if (!created.ok) throw new Error(created.error.message)
        created.value.updateGraph(graphToDocumentGraph(makeImageNodeGraph()))
        bakeTimelapseRecordings(makeImageNodeGraph(), created.value)
        created.value.gcOrphanAssets()
        expect(created.value.save().ok).toBe(true)
        const recording = new Uint8Array(created.value.readAsset("timelapse-img1")!)
        created.value.close()

        const reopened = openDocumentForEdit(path, getNodeRegistry())
        if (!reopened.ok) throw new Error(reopened.error.message)
        restoreTimelapseRecordings(reopened.value.document, reopened.value)
        instanceState.clear()
        seedBootstrap("img1", "L1")
        mount()
        // The case under test: parked, and no session this run.
        expect(getPaintSession("img1")).toBeUndefined()
        expect(hasPendingTimelapse("img1")).toBe(true)
        return { handle: reopened.value, recording }
    }

    const savedRecording = (path: string, id = "timelapse-img1"): Uint8Array | null => {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        const bytes = opened.value.readAsset(id)
        opened.value.close()
        return bytes ? new Uint8Array(bytes) : null
    }
    const same = (a: Uint8Array | null, b: Uint8Array): boolean =>
        !!a && a.length === b.length && a.every((v, i) => v === b[i])

    test("Save As to a new file keeps it", () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const { handle, recording } = openedUnpainted()
        const api: { current: UseDocumentSaveResult | null } = { current: null }
        function SaveHarness() {
            const docHandleRef = useRef<DocumentHandle | null>(handle)
            api.current = useDocumentSave({
                graphRef: useRef<Graph>(makeImageNodeGraph()),
                reconstructRootGraph: () => makeImageNodeGraph(),
                subgraphPathRef: useRef<unknown[]>([]),
                docHandleRef,
                setDocHandle: (h) => { docHandleRef.current = h },
                documentNameRef: useRef("parked"),
                filePathRef: useRef<string | null>(handle.filePath),
                setFilePath: () => {},
                setIsDirty: () => {},
                addRecentDocument: () => {},
                markGraphSavedRef: useRef<(() => void) | null>(null),
                getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [],
                setNodeInstanceState: () => {},
            })
            return null
        }
        mountTestHarness(<SaveHarness />)
        flushAll()
        expect(getPaintSession("img1")).toBeUndefined()   // still unpainted
        const to = magerie.fs.join(dir, "save-as.mage")
        expect(api.current!.saveToPath(to, makeImageNodeGraph(), { quiet: true })).toEqual({ ok: true })
        expect(same(savedRecording(to), recording)).toBe(true)
        magerie.fs.deleteRecursive(dir)
    })

    test("a crash then a Restore keeps it (the autosave archive carries it)", () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const { handle, recording } = openedUnpainted()
        // The autosave bake (index.tsx bakeBackupArchive): a FRESH document.
        const archivePath = magerie.fs.join(dir, "doc-backup.mage")
        const archive = createDocument(archivePath, "parked")
        if (!archive.ok) throw new Error(archive.error.message)
        archive.value.updateGraph(graphToDocumentGraph(makeImageNodeGraph()))
        bakeTimelapseRecordings(makeImageNodeGraph(), archive.value)
        expect(archive.value.save().ok).toBe(true)
        archive.value.close()
        handle.close()

        // The crash: the next launch Restores from that archive (the
        // handleCrashRecover order: open the copy, then park).
        clearPendingTimelapses()
        const recovered = openRecoveredArchive(archivePath, getNodeRegistry(), dir)
        if (!recovered.ok) throw new Error(recovered.error.message)
        restoreTimelapseRecordings(recovered.value.handle.document, recovered.value.handle)
        const parked = getPendingTimelapse("img1")
        expect(same(parked ? new Uint8Array(parked) : null, recording)).toBe(true)
        recovered.value.handle.close()
        magerie.fs.deleteRecursive(dir)
    })
})

describe("timelapse: a document switch parks nothing from the old board (#766 P2-6)", () => {
    let actionsRef: { current: NodeGraphAction[] }
    let toolModeRef: { current: ToolMode }
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        instanceState.clear()
        clearPendingTimelapses()
        seedBootstrap("img1", "L1")
        actionsRef = { current: [] }
        toolModeRef = { current: "select" as ToolMode }
        actionLog = new ActionLog()
    })

    const mount = () => {
        mountTestHarness(<Harness initialGraph={makeImageNodeGraph()} toolModeRef={toolModeRef} actionLog={actionLog} actionsRef={actionsRef} />)
        advanceFrames(3)
    }

    function paintImg1(): void {
        mount()
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)
        expect(getPaintSession("img1")!.timelapseFrameCount()).toBeGreaterThanOrEqual(2)
    }

    const remount = () => { remountBoard(); flushAll(); advanceFrames(3) }

    test("a remount within the document hands the session over: nothing parked, the same session records on", () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        paintImg1()
        const session = getPaintSession("img1")!
        remount()   // the same document: subgraph navigation's remount
        expect(hasPendingTimelapse("img1")).toBe(false)
        expect(getPaintSession("img1") === session).toBe(true)
    })

    test("the next paint after a remount carries on the same log (no hand-off round trip)", () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        magerie.canvas.setTimelapseSegmentBytes(4096)
        try {
            paintImg1()
            const session = getPaintSession("img1")!
            const frames = session.timelapseFrameCount()
            remount()   // the same document: subgraph navigation's remount
            selectImageNode()
            click("set-tool-brush")
            flushAll()
            paintStrokeOnNode("img1", -40, 30, { steps: 5 })
            advanceFrames(3)
            expect(getPaintSession("img1") === session).toBe(true)
            expect(session.timelapseFrameCount()).toBeGreaterThan(frames)
            expect(hasPendingTimelapse("img1")).toBe(false)
        } finally {
            magerie.canvas.setTimelapseSegmentBytes(null)
        }
    })

    test("opening another document whose img1 has no recording: nothing parked, nothing held", () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        paintImg1()
        // applyOpenedDocument's order: the restore (here, a document with
        // an Image node img1 and no recording) runs BEFORE the remount, so
        // the old board unmounts after it.
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-tl-switch-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, "other.mage"), "other")
        if (!created.ok) throw new Error(created.error.message)
        created.value.updateGraph(graphToDocumentGraph(makeImageNodeGraph()))
        expect(created.value.save().ok).toBe(true)
        restoreTimelapseRecordings(created.value.document, created.value)
        instanceState.clear()
        seedBootstrap("img1", "L1")
        mount()
        expect(hasPendingTimelapse("img1")).toBe(false)
        created.value.close()
        magerie.fs.deleteRecursive(dir)
    })
})

// The app's graph wiring for delete and undo: useGraphActions owns the graph
// and its undo log, and an undo hands NodeGraph the restored graph (the
// shared Harness above has a fixed graph, so a deleted node never returns).
const board: { graph: Graph | null; undo: (() => boolean) | null; log: ActionLog | null; bridge: GraphCommandBridge | null; setTool: ((t: ToolMode) => void) | null } =
    { graph: null, undo: null, log: null, bridge: null, setTool: null }

function GraphHarness({ initialGraph }: { initialGraph: Graph }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const { graph, handleAction, undo, actionLog } = useGraphActions(useMemo(() => initialGraph, [initialGraph]))
    board.graph = graph
    board.undo = undo
    board.log = actionLog
    board.setTool = setTool
    const getNodeInstanceState = useCallback(<T,>(nodeId: string, key: string): T | undefined => {
        return instanceState.get(`${nodeId}:${key}`) as T | undefined
    }, [])
    const setNodeInstanceState = useCallback((nodeId: string, key: string, value: unknown) => {
        if (value === undefined) instanceState.delete(`${nodeId}:${key}`)
        else instanceState.set(`${nodeId}:${key}`, value)
    }, [])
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
                            getNodeInstanceState={getNodeInstanceState}
                            setNodeInstanceState={setNodeInstanceState}
                            onBridgeReady={(b) => { board.bridge = b }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("timelapse: delete the node, save, undo the delete: the recording survives (#766 P2-8)", () => {
    let dir = ""

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        instanceState.clear()
        clearPendingTimelapses()
        seedBootstrap("img1", "L1")
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-tl-delundo-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(dir, true)
    })

    const mount = () => {
        mountTestHarness(<GraphHarness initialGraph={makeImageNodeGraph()} />)
        advanceFrames(3)
    }

    /** useDocumentSave's order, with the board's graph as it is now. */
    function save(handle: DocumentHandle): void {
        const graph = board.graph!
        handle.updateGraph(graphToDocumentGraph(graph))
        bakeTimelapseRecordings(graph, handle)
        // What the App passes: the graphs the undo history can restore.
        handle.gcOrphanAssets({ retainedGraphs: board.log!.getActions().flatMap(a => a.retainedGraphs ?? []) })
        expect(handle.save().ok).toBe(true)
    }

    const holds = (handle: DocumentHandle): boolean => handle.document.assets.some(a => a.id === "timelapse-img1")

    function setTool(tool: ToolMode): void {
        board.setTool!(tool)
        flushAll()
    }

    /** Delete img1 through the board, save (the sweep), undo the delete. */
    function deleteSaveUndo(handle: DocumentHandle): void {
        setTool("select")
        selectImageNode()
        board.bridge!.deleteSelected()
        flushAll()
        expect(magerie.findElementByTestId("node-img1") == null).toBe(true)
        expect(board.graph!.nodes.length).toBe(0)
        save(handle)
        // The save in between ran its sweep with the node gone (liveness:
        // the graph it saved has no node), and kept the recording.
        expect(handle.document.graph.nodes.length).toBe(0)
        expect(holds(handle)).toBe(true)
        expect(board.undo!()).toBe(true)
        flushAll()
        advanceFrames(3)
        expect(board.graph!.nodes.length).toBe(1)
        expect(magerie.findElementByTestId("node-img1") != null).toBe(true)
    }

    function paintImg1(): void {
        selectImageNode()
        setTool("brush")
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)
        expect(getPaintSession("img1")!.timelapseFrameCount()).toBeGreaterThanOrEqual(2)
    }

    function frameCountOnDisk(path: string): number {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        const bytes = opened.value.readAsset("timelapse-img1")
        opened.value.close()
        if (!bytes) return 0
        return magerie.canvas!.peekTimelapseBytes(bytes)?.frames ?? 0
    }

    test("painted this run", () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mount()
        paintImg1()
        const frames = getPaintSession("img1")!.timelapseFrameCount()
        const path = magerie.fs.join(dir, "painted.mage")
        const created = createDocument(path, "painted")
        if (!created.ok) throw new Error(created.error.message)
        save(created.value)
        expect(holds(created.value)).toBe(true)

        deleteSaveUndo(created.value)
        save(created.value)
        created.value.close()
        expect(frameCountOnDisk(path)).toBe(frames)
        magerie.fs.deleteRecursive(dir)
    })

    test("reopened, not painted yet", () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mount()
        paintImg1()
        const frames = getPaintSession("img1")!.timelapseFrameCount()
        const path = magerie.fs.join(dir, "parked.mage")
        const created = createDocument(path, "parked")
        if (!created.ok) throw new Error(created.error.message)
        save(created.value)
        created.value.close()

        const reopened = openDocumentForEdit(path, getNodeRegistry())
        if (!reopened.ok) throw new Error(reopened.error.message)
        restoreTimelapseRecordings(reopened.value.document, reopened.value)
        instanceState.clear()
        seedBootstrap("img1", "L1")
        mount()
        expect(getPaintSession("img1")).toBeUndefined()
        expect(hasPendingTimelapse("img1")).toBe(true)

        deleteSaveUndo(reopened.value)
        save(reopened.value)
        reopened.value.close()
        expect(frameCountOnDisk(path)).toBe(frames)
        magerie.fs.deleteRecursive(dir)
    })
})
