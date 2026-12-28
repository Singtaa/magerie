// What an agent's tools reach on the App's board (MCPAppRefs), read through
// `o()` at each call: the MCP server's context and an extension run's
// (app/ExtensionsBridge.tsx) are both built from it, so a key press reaches
// the same board an agent does, with the Agent Server off too.

import type { MCPAppRefs } from "../mcp"
import { createMCPPipelineRefs, ownPeek } from "../mcp"
import { armJavaScriptNodesForPlay } from "../nodes"
import { meshStep } from "../node-graph"
import { commitSheetChange } from "../spreadsheet"
import { sceneOpsWithResults } from "../scene-editor"
import type { AppBoardRefs } from "./types"
import { embedFileToHandle } from "./embedFileToHandle"
import { embedFileAsync } from "../document"

// The board fills the window behind this chrome. Read the actual boxes so
// hiding the UI and switching tools affect placement.
const placementChrome = [
    "titlebar",
    "paint-toolbar", "lasso-toolbar", "shape-toolbar", "pen-laser-toolbar",
    "vector-style-toolbar", "text-format-toolbar", "action-bar",
]

function boardPlacementView(refs: AppBoardRefs): ReturnType<NonNullable<MCPAppRefs["getNodePlacementView"]>> {
    if (refs.editorOpen || magerie.window?.isHeadless?.()) return null
    const viewport = refs.graphBridgeRef.current?.getViewport()
    const board = magerie.findElementByTestId("node-graph")?.getScreenRect()
    if (!viewport || viewport.scale <= 0 || !board || board.width <= 0 || board.height <= 0) return null
    const { x, y, scale } = viewport
    const inWorld = (r: typeof board) => ({
        x: (r.x - board.x - x) / scale,
        y: (r.y - board.y - y) / scale,
        width: r.width / scale,
        height: r.height / scale,
    })
    const obstacles = placementChrome.flatMap(id => {
        const rect = magerie.findElementByTestId(id)?.getScreenRect()
        return rect && rect.width > 0 && rect.height > 0 ? [inWorld(rect)] : []
    })
    return { view: inWorld(board), obstacles }
}

/** Next display frame, with a timer as a floor: a paced paint must keep
 *  moving when frames stop (a hidden window). `cb` runs once. */
function schedulePaintFrame(cb: () => void): void {
    let ran = false
    const run = () => { if (!ran) { ran = true; cb() } }
    requestAnimationFrame(run)
    setTimeout(run, 100)
}

export function mcpAppRefs(o: () => AppBoardRefs): MCPAppRefs {
    return {
        getGraph: () => o().graphRef.current,
        getUserGraphPath: () => o().subgraphPathRef.current.map(f => f.nodeId),
        getRootGraph: () => o().subgraphPathRef.current.length > 0 ? o().reconstructRootGraph() : o().graphRef.current,
        getDocumentName: () => o().documentNameRef.current,
        getFilePath: () => o().filePathRef.current,
        getIsDirty: () => o().isDirtyRef.current,
        dispatchAction: (action) => { o().dispatchGraphActionRef.current?.(action) },
        getBridge: () => o().graphBridgeRef.current,
        getNodePlacementView: () => boardPlacementView(o()),
        embedFile: (path) => embedFileToHandle(o().docHandleRef?.current ?? null, path),
        embedFileAsync: (path) => embedFileAsync(o().docHandleRef?.current ?? null, path),
        readAsset: (ref) => o().docHandleRef?.current?.readAsset(ref) ?? null,
        saveDocument: (path) => o().saveDocumentRef?.current?.(path) ?? { ok: false, error: "Saving is unavailable here." },
        newDocument: () => { o().newDocumentRef?.current?.() },
        renameBoard: o().renameBoardRef ? (name) => { o().renameBoardRef?.current?.(name) } : undefined,
        workingSize: o().workingSizeRef ? {
            get: () => o().workingSizeRef?.current?.get() ?? 1,
            set: (scale) => { o().workingSizeRef?.current?.set(scale) },
        } : undefined,
        openDocument: (path) => o().openDocumentRef?.current?.(path) ?? Promise.resolve({ ok: false, error: "Opening a document is unavailable here." }),
        isHeadless: () => magerie.window?.isHeadless?.() === true,
        isAgentWindow: () => magerie.window?.isAgentWindow?.() === true,
        history: () => o().historyLogRef?.current ?? null,
        quitApp: () => magerie.window?.quitApp?.() === true,
        longJobs: () => magerie.power?.longJobs() ?? [],
        getBlockingPrompt: () => o().blockingPromptRef?.current?.title ?? null,
        answerBlockingPrompt: (choice) => o().blockingPromptRef?.current?.answer(choice) ?? Promise.resolve(),
        meshOps: (nodeId, ops) => {
            const log = o().historyLogRef?.current
            return log ? meshStep(log, nodeId, ops) : { applied: [], error: "No document is open." }
        },
        sceneOps: (nodeId, ops) => {
            const log = o().historyLogRef?.current
            // null: an agent's ops are never the person's Action Bar command.
            return log ? sceneOpsWithResults(log, nodeId, ops, null) : { error: "No document is open." }
        },
        sheetStep: (nodeId, label, change) => {
            commitSheetChange(o().historyLogRef?.current ?? undefined, nodeId, label, change)
        },
        extensions: () => o().extensionsRef?.current ?? null,
        feedback: () => o().feedbackRef?.current ?? null,
        setBoardChromeHidden: (hidden) => {
            const { uiHidden, setUIHidden } = o()
            if (!setUIHidden) return hidden
            setUIHidden(hidden)
            return uiHidden === true
        },
        pipeline: createMCPPipelineRefs(
            o().pipelineEngine,
            (nodeId, portId) => o().getNodeOutput(nodeId, portId),
            () => o().execute(),
            (ref) => o().docHandleRef?.current?.readAsset(ref) ?? null,
        ),
        transport: {
            isPlaying: () => o().isPlayingRef.current,
            getTime: () => o().playbackStore.getSnapshot().currentTime,
            // As togglePlayback: without the arming, onFrame scripts stay
            // frozen during an MCP-initiated play.
            play: () => {
                armJavaScriptNodesForPlay(
                    o().graphRef.current.nodes.filter(n => n.type === "javascript").map(n => n.id),
                    o().pipelineEngine,
                )
                o().playRef.current()
            },
            pause: () => { o().pauseRef.current() },
            seek: (t) => o().seekTime(t),
            monitors: () => {
                const store = o().playbackStore
                return store.getVideoTransportIds().flatMap(nodeId => {
                    const handle = store.getVideoTransport(nodeId)
                    return handle ? [{ nodeId, handle }] : []
                })
            },
        },
        undo: () => o().graphUndoRef.current?.(),
        redo: () => o().graphRedoRef.current?.(),
        peekHistory: () => {
            const log = o().historyLogRef?.current
            // The caller's own next steps once an agent works on the board.
            const own = log ? ownPeek(log) : null
            if (own) return own
            const step = (a: { scope: string; label: string } | null | undefined) => a ? { scope: a.scope, label: a.label } : null
            return { undo: step(log?.peekUndo()), redo: step(log?.peekRedo()) }
        },
        getCanUndo: () => o().graphUndoStateRef.current?.().canUndo ?? false,
        getCanRedo: () => o().graphUndoStateRef.current?.().canRedo ?? false,
        getUndoCounts: () => {
            // Steps, as undo_redo takes them: a run's many actions are one.
            const s = o().historyLogRef?.current?.getStepCounts()
            return s ? { undoCount: s.undoSteps, redoCount: s.redoSteps } : null
        },
        ...(o().pacePaint && magerie.getenv?.("MAGERIE_HEADLESS") !== "1"
            ? { schedulePaintFrame, isUserPointerActive: () => magerie.window?.isPointerCaptured?.() ?? false }
            : {}),
    }
}
