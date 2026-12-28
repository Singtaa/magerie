// The app: the board, its document lifecycle, panels and overlays. index.tsx
// boots it with createApp(<AppRoot />); tests mount the same root
// (js/tests/test-helpers mountProductionApp, #922 H9).

import React, { useState, useCallback, useMemo, useRef, useEffect, useReducer } from "react"
import { Text } from "../primitives"
import { AppLayer, ConfirmDialog, ErrorBoundary, ContextMenuProvider, AppOverlayProvider } from "../components"
import { AboutDialog } from "./AboutDialog"
import { DocumentTrustDialog } from "./DocumentTrustDialog"
import { boardPathTitleBar, workingSizeStatus } from "./boardPathTitleBar"
import { PaintToolbar, PenLaserToolbar, ShapeToolbar } from "../panels"
import { defaultVectorStyle, DEFAULT_SHAPE_OPTIONS, type ShapeOptions } from "../vector"
import { TooltipProvider, useTooltipController } from "../tooltip"
import { ProgressToasts, runWithProgress } from "../progress"
import { ExportModal } from "./ExportModal"
import type { ExportFormat } from "./ExportModal"
import type { DesignTool } from "../components"
import type { TitleBarAction } from "../panels"
import { usePipeline, toExecutableNodes } from "../pipeline"
import { NodeGraph, ShapeOptionsContext, registerNodeKeys, isUndoableAction, wrapDocumentAsSubgraph, graphToDocumentGraph, DEFAULT_TEXT_TOOL_DEFAULTS, activePaintingNodeIds, planDocumentParamEdits, refreshAllWebpages } from "../node-graph"
import { createEmptyActionBar, normalizeActionBar, InternalDragGhost } from "../action-bar"
import type { ActionBarData } from "../action-bar"
import { hexToRgb } from "../utils"
import type { Graph, GraphNode, NodeGraphAction, GraphCommandBridge, TextToolDefaults } from "../node-graph"
import { boardCommandContext, viewBarCommandContext } from "./boardCommandContext"
import type { ToolMode, ActiveTool } from "../document"
import { paintToolFor, PAINT_TOOL_BLEND, makeDefaultPaintToolSettings, type PaintTool } from "../paint-tool-contract"
import { setInterimBrushSettings, clearInterimBrushSettings } from "../brush"
import { MalProvider } from "../mal"
import { UserLibraryProvider, userLibraryOpenOptions, isUserLibraryPath, setUserLibrarySkipPath, resetUserLibrarySingletons } from "../user-library"
import { resolveAssetRefToPath, parseRef } from "../assets"
import { resolveInstanceSource, resolveLibraryRef } from "../library"
import { BRUSH_TOOL_MODES, isBrushToolMode, parseBoardView, parseSubgraphPath, openDocument, hasArchive, useSession, CURRENT_SCHEMA_VERSION, deleteDraftIfDraftPath, isDraftPath, purgeStaleDrafts, useDocumentLifecycle, closeDocumentHandle, uploadStatusWords, nextBoardName } from "../document"
import type { MagerieDocument, BakeBackupOptions, BoardView, RecoveredArchive } from "../document"
import type { VectorPathStyle } from "../graph-model"
import { MeshEditor, registerMeshEditorKeys } from "../mesh-editor"
import { useAppMeshEditor } from "./useAppMeshEditor"
import { SceneEditor, registerSceneEditorKeys } from "../scene-editor"
import { useAppSceneEditor } from "./useAppSceneEditor"
import { EffectEditor, registerEffectEditorKeys } from "../effect-editor"
import { useAppEffectEditor } from "./useAppEffectEditor"
import { useAppViewBars } from "./useAppViewBars"
import { useWorkingSize } from "./useWorkingSize"
import { useAuth } from "../auth"
import { SignInNudge, accountHasPurpose } from "../license"
import { getNodeRegistry, getActiveOnFrameNodeIds, armJavaScriptNodesForPlay, resetJavaScriptArmingForStop } from "../nodes"
import { useImageExport } from "./useImageExport"
import { useVideoExport } from "./useVideoExport"
import { useNodeBakeHandlers } from "./useNodeBakeHandlers"
import { useLiveFrameService } from "./useLiveFrameService"
import { useTimelineSignalGraphs } from "./useTimelineSignalGraphs"
import { useTimelineStills } from "./useTimelineStills"
import { useProxyCache } from "./useProxyCache"
import { useNodeContentOutputs } from "./nodeContentOutputs"
import { readPipelineAsset } from "./pipelineAssetReader"
import { useSubgraphNavigation } from "./useSubgraphNavigation"
import { useSessionTracking } from "./useSessionTracking"
import { seedEnteredInputs, enteredBoard } from "./seedEnteredInputs"
import { MCPServerBridge } from "./useMCPServer"
import { ExtensionsBridge } from "./ExtensionsBridge"
import { FeedbackBridge, personDraft } from "./FeedbackBridge"
import { registerFeedbackCommand } from "../feedback"
import { RecordSessionBridge } from "./RecordSessionBridge"
import { VoiceNotesPanel } from "../voice"
import { VoiceNotesBridge } from "./VoiceNotesBridge"
import { isTakePath, replayAvailable, replayTakePath, replayLetsEdit, recentListed, exportJob, runExportJob } from "../record"
import type { RecordPaintDoor } from "../record"
import { openTakeReplay } from "./openTakeReplay"
import type { OpenTakeReplayDeps } from "./openTakeReplay"
import { useGraphPipelineSync } from "./useGraphPipelineSync"
import { applyOpenedDocument, adoptBakedBoard } from "./applyOpenedDocument"
import { copyParkedTimelapseSegments, writeLayerFiles, layerFilesInFlight, sweepLayerFiles, sealTimelapsesForBackup, timelapseSegmentWritesInFlight, LAYER_FILE_POLL_MS, restoreCanvasData, createBakeLayerCache } from "./paintPersistence"
import { useDocumentOpen, openForEdit, showOpenFailed } from "./useDocumentOpen"
import { useDocumentSave } from "./useDocumentSave"
import { useDocumentNew } from "./useDocumentNew"
import { useDocumentTrust } from "./useDocumentTrust"
import { useDocumentOwner } from "./useDocumentOwner"
import { useLassoTransformMode } from "./useLassoTransformMode"
import { usePenEraserEnd } from "./penEraserEnd"
import { selectedDesignToolFor } from "./designTool"
import { SettingsOverlay } from "./SettingsOverlay"
import { AgentLineTip } from "./AgentLineTip"
import { ThemeResolver, ThemedRoot, SignInNudgeBridge, SettingsKeybindingsProvider, RecentsTitleBar, RecentDocumentsMenuSync, MenuShortcutsSync } from "./AppBridges"
import { BoardNotifiers } from "./BoardNotifiers"
import { showBoardInFolder } from "./boardFile"
import { DraftFailureNotifier, openDraft } from "./DraftFailureNotifier"
import { AgentConnectNotifier, requestAgentConnect, requestCommandLineRemove } from "./AgentConnect"
import { usePublishNode } from "./usePublishNode"
import { useMissingMediaPrompt } from "./useMissingMediaPrompt"
import { rootBoardView, savedSubgraphPath } from "./boardPosition"
import { writeRecoveryArchive, beginStandaloneArchive } from "./recoveryArchive"
import { installEvictedPaintPersister } from "./evictedPaint"
import { boardKeysReducer, INITIAL_BOARD_KEYS } from "./boardKeys"
import { useMenuCommandBridge } from "./menuCommands"
import { encodeReloadHandoff, takeReloadHandoff } from "./reloadHandoff"
import type { AdoptBakedBoardActions } from "./applyOpenedDocument"
import type { SubgraphFrame, BoardKeysAction, ApplyOpenedDocumentActions, SaveOutcome, PaintBakeInputs, RecoveryArchiveInputs, BlockingPrompt, AppBoardRefs, GraphStepWalk } from "./types"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../commands"
import type { AppCommandContext } from "../commands"
import { Inspector } from "../devtools"
import { InternalDragProvider, DocumentProvider } from "../context"
import { UpdateReadyNotifier } from "../updater"
import { updatesItself } from "../distribution"
import { NotificationArea, NotificationProvider } from "../notifications"
import { SettingsProvider, useSettings, loadSettings, boardAids, resolveAutoSaveIntervalMs, CACHE_PRESETS } from "../settings"
import type { AppSettings, BoardAids } from "../settings"
import { GraphContentArea } from "./GraphContentArea"
import type { ActionLog } from "../actions"

/** Captures updateSettings into a ref App owns, so App-level code (auth,
 *  recents, keybindings) writes settings through the provider. */
function SettingsBridge({ updateRef, aidsRef, onCacheCapacityChange, onGridSettingsChange }: {
    updateRef: React.MutableRefObject<((partial: Partial<AppSettings>, options?: { immediate?: boolean }) => void) | null>
    /** The live rulers and pixel grid settings, for their toggles. */
    aidsRef?: React.MutableRefObject<BoardAids>
    onCacheCapacityChange?: React.MutableRefObject<((config: { maxSize: number; maxEntries: number }) => void) | null>
    onGridSettingsChange?: (snap: boolean, size: number, majorEvery: number) => void
}) {
    const { settings, updateSettings } = useSettings()
    updateRef.current = updateSettings
    if (aidsRef) aidsRef.current = boardAids(settings)

    const prevCapacity = useRef(settings.cacheCapacity)
    if (settings.cacheCapacity !== prevCapacity.current) {
        prevCapacity.current = settings.cacheCapacity
        const preset = CACHE_PRESETS[settings.cacheCapacity ?? "medium"]
        onCacheCapacityChange?.current?.(preset)
    }

    // Mirror grid settings into App state: the TitleBar popover's sliders would
    // otherwise show stale values and overwrite the user's edit.
    const snap = settings.gridSnapEnabled ?? false
    const size = settings.gridSize ?? 20
    const majorEvery = settings.gridMajorEvery ?? 5
    const prevGrid = useRef({ snap, size, majorEvery })
    if (prevGrid.current.snap !== snap || prevGrid.current.size !== size || prevGrid.current.majorEvery !== majorEvery) {
        prevGrid.current = { snap, size, majorEvery }
        onGridSettingsChange?.(snap, size, majorEvery)
    }

    return null
}

const appRegistry = new CommandRegistry<AppCommandContext>()
registerAppCommands(appRegistry)
registerFeedbackCommand(appRegistry)
registerNodeKeys(appRegistry)
registerMeshEditorKeys(appRegistry)
registerSceneEditorKeys(appRegistry)
registerEffectEditorKeys(appRegistry)

// Resolves "mal:<id>" instanceOf refs, keeping the pipeline module free of
// the MAL/UserLibrary registries.
const INSTANCE_SYNC_OPTIONS = { resolveCrossDocSource: resolveInstanceSource } as const

// The crash-recovery dialog, by the title an agent is told it waits on (#710).
const RECOVER_DOCUMENT_TITLE = "Recover Document?"

// Brush presets come only from MAL and the document's brush nodes: with
// neither, the picker is empty and the paint tools are disabled.

// Stable Sets so useMemo deps don't churn.
const EMPTY_DISABLED_TOOLS: ReadonlySet<ActiveTool> = new Set()
const NO_BRUSHES_DISABLED_TOOLS: ReadonlySet<ActiveTool> = BRUSH_TOOL_MODES

// Empty: users almost always delete a seeded Image node first.
function createInitialGraph(): Graph {
    return { nodes: [], connections: [] }
}

function buildMagerieDocument(graph: Graph, name: string): MagerieDocument {
    return {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        meta: {
            name,
            author: null,
            createdAt: new Date().toISOString(),
            modifiedAt: new Date().toISOString(),
        },
        graph: graphToDocumentGraph(graph),
        assets: [],
    }
}

// The tooltip layer with the user's Tooltip Delay. Its own component, so a
// settings change re-renders this, not App.
function SettingsTooltipProvider({ children }: { children: React.ReactNode }) {
    const { settings } = useSettings()
    return <TooltipProvider dwellMs={settings.tooltipDwellMs}>{children}</TooltipProvider>
}

// Flashes the active tool's tooltip in the HUD on every tool change. Inside
// TooltipProvider to reach the controller; renders nothing.
function ToolActivationTooltip({ activeTool }: { activeTool: ActiveTool }) {
    const controller = useTooltipController()
    const mountedRef = useRef(false)
    useEffect(() => {
        // Not on initial load.
        if (!mountedRef.current) {
            mountedRef.current = true
            return
        }
        controller?.trigger({ id: `titlebar.tool.${activeTool}` })
    }, [activeTool, controller])
    return null
}

function App() {
    const updateSettingsRef = useRef<((partial: Partial<AppSettings>, options?: { immediate?: boolean }) => void) | null>(null)
    const boardAidsRef = useRef<BoardAids>(boardAids({}))

    const initialFilePath = useMemo(() => magerie.document?.getInitialFilePath() ?? null, [])
    // The app with no window (docs/design/headless.md): it adds no recents.
    const headlessApp = useMemo(() => magerie.window?.isHeadless?.() === true, [])
    // The board the script before a dev reload handed over (#1028), once.
    const reloadHandoff = useMemo(() => takeReloadHandoff(), [])
    // No start screen: the app lands in a draft (or the OS-passed file); crash
    // recovery is a modal over the editor.

    // The handle is shared through DocumentProvider so drops and embeds write to a
    // live blobstore instead of reopening SQLite per operation.
    const {
        documentName, setDocumentName, documentNameRef,
        filePath, setFilePath, filePathRef,
        isDirty, setIsDirty, isDirtyRef,
        upload, setUpload,
        docHandle, setDocHandle, docHandleRef,
        closeDocHandle,
        addRecentDocument, removeRecentDocument, clearRecentDocuments,
    } = useDocumentLifecycle({
        initialName: "Main Board",
        readStoredRecents: () => loadSettings().recentDocuments ?? [],
        updateSettingsRef,
        replayOf: replayTakePath,
        listsRecent: path => !headlessApp && recentListed(path),
    })
    // The owner file beside the document: an open of a file another machine
    // has open asks first.
    const documentOwner = useDocumentOwner(filePath)
    // One state so no render sees one key without the other (app/boardKeys.ts):
    // documentKey moves on every swap, documentSwitchKey only when another
    // document replaces this one.
    const [{ documentKey, documentSwitchKey }, dispatchBoardKeys] = useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
    // Set by GraphContentArea (onBridgeReady).
    const graphBridgeRef = useRef<GraphCommandBridge | null>(null)
    // A bump remounts the board, and until the new one registers, the old
    // one's view is not this document's: a restore's backup read it (#1029).
    const bumpBoardKeys = useCallback((action: BoardKeysAction) => {
        graphBridgeRef.current = null
        dispatchBoardKeys(action)
    }, [])
    const navigateBoard = useCallback(() => bumpBoardKeys({ type: "navigate" }), [bumpBoardKeys])
    const graphRef = useRef<Graph>(createInitialGraph())
    // Undo past the zombie cap keeps every layer.
    useEffect(() => installEvictedPaintPersister(() => docHandleRef.current), [docHandleRef])

    // Pointer is idle; the paint panel shows while a paint tool is active.
    const [activeTool, setActiveTool] = useState<ActiveTool>("pointer")
    const activeToolRef = useRef(activeTool)
    activeToolRef.current = activeTool
    const {
        lassoTransformActive,
        lassoSelectionExists,
        setLassoSelectionExists,
        lassoSelectionExistsRef,
        getLassoTransformExitIntent,
        handleLassoTransformToggle,
        handleLassoTransformCancel,
        handleLassoTransformCommit,
        handleRequestFloatingPaste,
    } = useLassoTransformMode({ activeTool, activeToolRef, setActiveTool })
    // Shared by brush, pen and vector draw (laser keeps its own). A mid violet
    // reads on black and white boards.
    const [currentColor, setCurrentColor] = useState<string>("#7c3aed")
    // HSV-wheel drag: the interim colour rides the brush interim store; App state
    // commits once per gesture.
    const handleColorInterim = useCallback((hex: string) => {
        setInterimBrushSettings({ color: hexToRgb(hex) })
    }, [])
    const handleColorCommit = useCallback((hex: string) => {
        clearInterimBrushSettings()
        setCurrentColor(hex)
    }, [])
    const [penSize, setPenSize] = useState<number>(4)
    // What the last Restore could not bring back (BoardNotifiers).
    const [recoveryGaps, setRecoveryGaps] = useState<RecoveredArchive["missing"] | null>(null)
    // The next vector path's style. State, not derived: every committed style-bar
    // edit writes here so the next shape inherits it (a new path isn't selected,
    // so otherwise every shape is restyled by hand). Swatch and style bar both
    // write the stroke, last write wins: the effect fires only on a swatch change.
    const [vectorStyle, setVectorStyle] = useState<VectorPathStyle>(
        () => ({ ...defaultVectorStyle(), stroke: currentColor }),
    )
    useEffect(() => {
        setVectorStyle(prev => (prev.stroke === currentColor ? prev : { ...prev, stroke: currentColor }))
    }, [currentColor])
    // Polygon sides, star points and star depth: the left rail sets them while
    // either tool is active, and the next shape uses them.
    const [shapeOptions, setShapeOptions] = useState<Required<ShapeOptions>>(() => ({ ...DEFAULT_SHAPE_OPTIONS }))
    const handleShapeOptionsPatch = useCallback((patch: Partial<ShapeOptions>) => {
        setShapeOptions(prev => ({ ...prev, ...patch }))
    }, [])
    const [laserColor, setLaserColor] = useState<string>("#ef4444")
    const [laserSize, setLaserSize] = useState<number>(5)

    // Text tool placement defaults. Its colour is its own, not the global paint
    // colour, so recolouring text never touches the brush. Toolbar edits update
    // the object and these, so the next placement inherits them.
    const [currentTextFont, setCurrentTextFont] = useState<string>(DEFAULT_TEXT_TOOL_DEFAULTS.fontFamily)
    const [textSize, setTextSize] = useState<number>(DEFAULT_TEXT_TOOL_DEFAULTS.fontSize)
    const [textColor, setTextColor] = useState<string>(DEFAULT_TEXT_TOOL_DEFAULTS.color)
    const [textWeight, setTextWeight] = useState<number>(DEFAULT_TEXT_TOOL_DEFAULTS.fontWeight)
    const [textItalic, setTextItalic] = useState<boolean>(DEFAULT_TEXT_TOOL_DEFAULTS.italic)
    const textToolDefaults = useMemo<TextToolDefaults>(() => ({
        fontFamily: currentTextFont,
        fontSize: textSize,
        color: textColor,
        fontWeight: textWeight,
        italic: textItalic,
    }), [currentTextFont, textSize, textColor, textWeight, textItalic])
    const handleTextToolDefaultsChange = useCallback((patch: Partial<TextToolDefaults>) => {
        if (patch.fontFamily !== undefined) setCurrentTextFont(patch.fontFamily)
        if (patch.fontSize !== undefined) setTextSize(patch.fontSize)
        if (patch.color !== undefined) setTextColor(patch.color)
        if (patch.fontWeight !== undefined) setTextWeight(patch.fontWeight)
        if (patch.italic !== undefined) setTextItalic(patch.italic)
    }, [])

    // Any brush across MAL, user library and document brush nodes, lifted from
    // GraphContentArea so the tools pill and the command predicates agree.
    const [hasAnyBrushPreset, setHasAnyBrushPreset] = useState(false)
    const hasAnyBrushPresetRef = useRef(hasAnyBrushPreset)
    hasAnyBrushPresetRef.current = hasAnyBrushPreset
    const handleBrushAvailabilityChange = useCallback((hasAny: boolean) => {
        setHasAnyBrushPreset(hasAny)
    }, [])
    // The pen's eraser end picks the Eraser; the tip brings the tool back (#899).
    usePenEraserEnd({ activeToolRef, setActiveTool, canEraseRef: hasAnyBrushPresetRef })

    // Workspace state NodeGraph mutated in place (selection groups): only the
    // dirty flag is left to set.
    const handleWorkspaceDirty = useCallback(() => {
        setIsDirty(true)
    }, [])

    const disabledTools = useMemo<ReadonlySet<ActiveTool>>(() => {
        return hasAnyBrushPreset
            ? EMPTY_DISABLED_TOOLS
            : NO_BRUSHES_DISABLED_TOOLS
    }, [hasAnyBrushPreset])

    // Old state names, derived from activeTool for consumers not yet migrated.
    const isPaintTool = isBrushToolMode(activeTool)
    const showBrushPanel = isPaintTool
    const selectedDesignTool: DesignTool = selectedDesignToolFor(activeTool)
    const setSelectedDesignTool = useCallback((t: DesignTool) => {
        if (t === "pointer") setActiveTool("pointer")
        else if (t === "pen") setActiveTool("pen")
        else if (t === "laser-pointer") setActiveTool("laser")
        else if (t === "lasso") setActiveTool("lasso")
        else if (t === "path" || t === "rect" || t === "ellipse" || t === "polygon" || t === "star" || t === "line" || t === "arrow" || t === "pen-path" || t === "text") setActiveTool(t)
    }, [])
    const [gridSnapEnabled, setGridSnapEnabled] = useState(() => loadSettings().gridSnapEnabled ?? false)
    const gridSnapEnabledRef = useRef(gridSnapEnabled)
    gridSnapEnabledRef.current = gridSnapEnabled
    const [gridSize, setGridSize] = useState(() => loadSettings().gridSize ?? 20)
    const [gridMajorEvery, setGridMajorEvery] = useState(() => loadSettings().gridMajorEvery ?? 5)
    const [isFullScreen, setIsFullScreen] = useState(false)
    // Hide UI (#848): the chrome is off and editing carries on. Not kept
    // across launches, so nobody opens the app to a bare board.
    const [uiHidden, setUIHidden] = useState(false)
    const toggleUIHidden = useCallback(() => setUIHidden(h => !h), [])
    // "settings-account": Settings at the Account section.
    const [overlay, setOverlay] = useState<"settings" | "settings-account" | "about" | null>(null)

    // App-owned, not in useSubgraphNavigation: closures defined before that hook
    // read it. The hook syncs it every render.
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const getHistoryLevel = useCallback(() => subgraphPathRef.current.map(f => f.nodeId), [])

    // The active Action Bar is the deepest level's (workspace.actionBar for the
    // Main Board, the subgraph sidecar otherwise). `actionBarSeed` changes ONLY
    // on document open and subgraph enter/exit, so a slot edit never re-seeds.
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    const [actionBarSeed, setActionBarSeed] = useState<ActionBarData | undefined>(undefined)
    const seedRootActionBar = useCallback((data: ActionBarData | undefined) => {
        const bar = normalizeActionBar(data)
        currentActionBarRef.current = bar
        setActionBarSeed(bar)
    }, [])
    // Root: persist to the workspace. Subgraph: keep in the ref until exit or
    // save commits it to the sidecar.
    const handleActionBarChange = useCallback((next: ActionBarData) => {
        currentActionBarRef.current = next
        if (subgraphPathRef.current.length === 0) {
            const handle = docHandleRef.current
            if (handle && !handle.readOnly) {
                const ws = handle.document.workspace ?? {}
                handle.updateWorkspace({ ...ws, actionBar: next })
            }
        }
        setIsDirty(true)
    }, [])
    // Paint tools need a brush preset, as in getContext.
    const handleActivateToolForRecall = useCallback((tool: ActiveTool) => {
        if (isBrushToolMode(tool) && !hasAnyBrushPresetRef.current) return
        setActiveTool(tool)
    }, [])

    // Reads updateSettingsRef through `.current`, so the bridge needn't be ready
    // yet.
    const {
        authState,
        authStateRef,
        handleSignedIn,
        handleSignOut,
    } = useAuth({ updateSettingsRef, validateStoredToken: accountHasPurpose() })

    const [pendingAction, setPendingAction] = useState<(() => void) | null>(null)

    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)

    // Where the user is, for save and the crash backup (app/boardPosition.ts).
    const getRootBoardView = useCallback(
        () => rootBoardView(subgraphPathRef.current, graphBridgeRef.current), [])
    const getSavedSubgraphPath = useCallback(
        () => savedSubgraphPath(subgraphPathRef.current, graphBridgeRef.current), [])

    // Forward refs: the menu bridge registers once but must reach the latest
    // handler.
    const handleNewDocumentRef = useRef<() => void>(() => {})
    const handleOpenDocumentRef = useRef<() => void>(() => {})
    const handleOpenRecentRef = useRef<(path: string) => void>(() => {})
    const clearRecentDocumentsRef = useRef<() => void>(() => {})
    const handleSaveDocumentRef = useRef<() => void>(() => {})
    const handleSaveDocumentAsRef = useRef<() => void>(() => {})
    /** An agent's save (MCP save_document): saveToPath, quiet. */
    const saveDocumentRef = useRef<((path: string) => SaveOutcome) | null>(null)
    const newDocumentRef = useRef<(() => void) | null>(null)
    const renameBoardRef = useRef<((name: string) => void) | null>(null)
    const workingSizeRef: NonNullable<AppBoardRefs["workingSizeRef"]> = useRef(null)
    const openDocumentRef = useRef<((path: string) => Promise<{ ok: true } | { ok: false; error: string }>) | null>(null)
    /** The dialog an agent's board edits wait on (MCP getBlockingPrompt, #710). */
    const blockingPromptRef = useRef<BlockingPrompt | null>(null)

    // Opening a User Library .mage as a document: the library singleton skips
    // that file and resets, so a read-only handle never shares the SQLite file
    // with the editing one (`?immutable=1` under a writer is undefined). Switching
    // away clears the skip, so the edited file reloads without a restart.
    const userLibSkipPathRef = useRef<string | null>(
        docHandleRef.current?.documentPath && isUserLibraryPath(docHandleRef.current.documentPath)
            ? docHandleRef.current.documentPath
            : null,
    )
    useEffect(() => {
        const path = docHandle?.documentPath ?? null
        const desired = path && isUserLibraryPath(path) ? path : null
        if (desired === userLibSkipPathRef.current) return
        userLibSkipPathRef.current = desired
        setUserLibrarySkipPath(desired)
        resetUserLibrarySingletons()
    }, [docHandle])

    // Closes the blobstore and deletes a draft on unmount (the test harness), NOT
    // on quit: native shutdown never unmounts. A quit's draft goes with its
    // session dir.
    useEffect(() => {
        return () => {
            const handle = docHandleRef.current
            if (!handle) return
            // The document's path: a working copy's store is elsewhere. A
            // draft is deleted, so its working copy (if any) goes unsynced.
            const path = handle.documentPath
            void closeDocumentHandle(handle, isDraftPath(path))
            deleteDraftIfDraftPath(path)
        }
    }, [])

    // Read-only: an old .mage's workspace.brushSlots seeds the initial preset;
    // nothing writes it any more.
    const [initialBrushSlotIds, setInitialBrushSlotIds] = useState<(string | null)[] | undefined>(undefined)

    // undefined fits the board.
    const [openedView, setOpenedView] = useState<BoardView | undefined>(undefined)

    // Filled in once usePipeline is up; the wrapper stays stable so useSession's
    // effect doesn't re-fire.
    const bakeBackupArchiveRef = useRef<((docId: string, archivePath: string, opts?: BakeBackupOptions) => boolean | "deferred") | null>(null)
    const beginTakeBoardRef = useRef<((archivePath: string) => ReturnType<typeof beginStandaloneArchive> | null) | null>(null)
    const paintDoorRef = useRef<RecordPaintDoor | null>(null)
    // Reuses a layer's PNG while its textureId is unchanged (every stroke commit
    // makes a new one), so a tick reads back only the changed layers.
    const bakeCacheRef = useRef(createBakeLayerCache())
    // Autosave archives name their layers' files in this folder instead of
    // carrying the bytes.
    const layerFilesReadyRef = useRef(false)
    // At most one poll for layer file writes at a time.
    const layerFileRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    // Every NodeGraph action stamps this; autosave defers inside the quiet window
    // after it (the bake stalls 1-2 s in heavy docs).
    const lastGraphInteractionAtRef = useRef(0)
    // Read once: the native session fixes its timer at create, so a change applies
    // next launch. Stable, too, so the session effect never re-runs (that would
    // drop the tracked document). Autosave off = 0.
    const autoSaveIntervalMs = useMemo(() => resolveAutoSaveIntervalMs(loadSettings()), [])
    const session = useSession({
        autoSaveInterval: autoSaveIntervalMs,
        bakeBackupArchive: (docId, archivePath, opts) =>
            bakeBackupArchiveRef.current?.(docId, archivePath, opts) ?? false,
        // Actions fire only at stroke commit, so an in-flight stroke reports "now".
        getLastInteractionAt: () =>
            activePaintingNodeIds.size > 0 ? Date.now() : lastGraphInteractionAtRef.current,
        // An in-flight stroke always defers the bake; the defer cap overrides only
        // the quiet window.
        isStrokeInFlight: () => activePaintingNodeIds.size > 0,
        getBoardPosition: () => JSON.stringify([getRootBoardView(), getSavedSubgraphPath()]),
    })
    const retryAutoSaveRef = useRef(session.retryAutoSave)
    retryAutoSaveRef.current = session.retryAutoSave

    // Inside a subgraph graphRef holds the inner graph: back up the whole
    // document.
    const buildSessionDocument = useCallback((): MagerieDocument => {
        const rootGraph = subgraphPathRef.current.length > 0 ? reconstructRootGraph() : graphRef.current
        return buildMagerieDocument(rootGraph, documentNameRef.current)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // Segments and layer files live in the session dir, as long as the backups
    // that name them.
    useEffect(() => {
        if (!session.isReady) return
        const timelapseDir = session.getTimelapseDir()
        if (timelapseDir) magerie.canvas?.setTimelapseSegmentFolder(timelapseDir)
        const layersDir = session.getLayersDir()
        if (layersDir && magerie.canvas?.setLayerFileFolder) {
            magerie.canvas.setLayerFileFolder(layersDir)
            layerFilesReadyRef.current = true
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session.isReady])

    const { sessionId } = useSessionTracking({ session, buildDocument: buildSessionDocument, documentName, filePath, isDirty })

    // The traffic lights disappear in fullscreen.
    useEffect(() => {
        magerie.onFullScreenChange?.((fs: boolean) => setIsFullScreen(fs))
        return () => { magerie.onFullScreenChange?.(null) }
    }, [])

    // Embedded `assets/<id>` refs never get here (the Image executor reads them
    // via readAsset): this covers `mal:<id>`, `userLib:<libId>|<id>` and raw
    // external paths from old .mage files.
    const pipelineAssetPathResolver = useCallback((ref: string): string | null => {
        return resolveAssetRefToPath(ref, {
            extractMalBlob: (id) => resolveLibraryRef({ kind: "mal", id })?.extractBlobToTemp(id) ?? null,
            extractUserLibBlob: (libId, id) =>
                resolveLibraryRef({ kind: "userLib", libId, id })?.extractBlobToTemp(id) ?? null,
        })
    }, [])

    // An embedded asset as the open document lists it, for a worker to read
    // (ExecutionContext.locateAsset): no I/O here.
    const locateAsset = useCallback((ref: string) => docHandleRef.current?.locateAsset(ref) ?? null, [])

    const {
        setGraph: rawSetPipelineGraph,
        updateNodeParams,
        addNode: pipelineAddNode,
        removeNode: pipelineRemoveNode,
        addConnection: pipelineAddConnection,
        removeConnection: pipelineRemoveConnection,
        replaceConnection: pipelineReplaceConnection,
        execute,
        isPlaying,
        play,
        pause,
        resetTime,
        setManualTime,
        seekTime,
        playbackStore,
        setNodeInstanceState,
        getNodeInstanceState,
        getNodeInstanceStateKeys,
        purgeRemovedInstanceStates,
        getNodeOutput,
        nodeErrors,
        updateCacheConfig,
        engine: pipelineEngine,
        suspendTick,
        resumeTick,
    } = usePipeline({
        autoExecute: true,
        debounceMs: 50,
        // JavaScript nodes armed with onFrame are time-dependent while armed.
        getScriptTimeDependentNodes: () => getActiveOnFrameNodeIds(),
        resolveAssetPath: pipelineAssetPathResolver,
        // Null only without a DocumentProvider (tests): untitled docs run on a draft
        // .mage.
        readAsset: (ref: string) => readPipelineAsset(docHandleRef.current, ref),
        // The same assets, read on a worker.
        locateAsset,
    })

    // An addon enabled or disabled at runtime swaps its node definition
    // (placeholder <-> real); re-execute so existing instances follow without a
    // nudge. Debounced over a burst of re-registers.
    useEffect(() => {
        const reg = getNodeRegistry()
        let timer: ReturnType<typeof setTimeout> | null = null
        const unsub = reg.subscribe(() => {
            if (timer) clearTimeout(timer)
            timer = setTimeout(() => { void execute(true) }, 60)
        })
        return () => { if (timer) clearTimeout(timer); unsub() }
    }, [execute])

    const pauseRef = useRef(pause); pauseRef.current = pause
    const playRef = useRef(play); playRef.current = play
    const isPlayingRef = useRef(isPlaying); isPlayingRef.current = isPlaying

    // Best-effort: on failure the manifest-only JSON backup still recovers, just
    // without pixels.
    useEffect(() => {
        // The board as it is now, an archive's inputs: a crash backup's, a take's.
        const readSource = (ref: string) => docHandleRef.current?.readAsset(ref) ?? null
        const archiveInputs = (graph: Graph, paint: Omit<PaintBakeInputs, "getInstanceState" | "getInstanceStateKeys">): RecoveryArchiveInputs => ({
            name: documentNameRef.current, graph, staged: docHandleRef.current,
            position: { open: docHandleRef.current?.document.workspace, view: getRootBoardView(), subgraphPath: getSavedSubgraphPath() },
            paint: { getInstanceState: getNodeInstanceState, getInstanceStateKeys: getNodeInstanceStateKeys, ...paint },
        })
        bakeBackupArchiveRef.current = (docId: string, archivePath: string, opts?: BakeBackupOptions): boolean | "deferred" => {
            if (!hasArchive()) return false
            // Phases, logged past ~10 ms, pair with native's `[BACKUP] cb=` line:
            // textures = GPU readback + PNG encode, save = the archive write. Both are
            // main-thread.
            const t0 = Date.now()
            const rootGraph = subgraphPathRef.current.length > 0 ? reconstructRootGraph() : graphRef.current
            // The archive names this session's segment folder, so parked recordings must
            // be copied there first (off the main thread). Past the cap the bake copies
            // the rest inline.
            if (!copyParkedTimelapseSegments() && !opts?.mustComplete) {
                console.log("[BAKE] deferred: parked recordings still copying")
                return "deferred"
            }
            // The archive names each layer's and frame's PNG in the layer folder, and each
            // recording's segments rather than its tail's bytes (#922 lane8f: the
            // inline tail was 19 ms of the archive write). Defer until every write
            // has landed so it names only files that exist, and retry as soon as they
            // have. Past the cap the bake writes the bytes of any missing file.
            const sealing = sealTimelapsesForBackup(rootGraph)
            const layerRefs: string[] | undefined = layerFilesReadyRef.current ? [] : undefined
            const writing = layerRefs
                ? writeLayerFiles(rootGraph, getNodeInstanceState, getNodeInstanceStateKeys, bakeCacheRef.current)
                : 0
            if ((writing > 0 || sealing > 0) && !opts?.mustComplete) {
                console.log(`[BAKE] deferred: ${writing} layer file(s), ${sealing} timelapse segment(s) still writing`)
                if (!layerFileRetryRef.current) {
                    const poll = () => {
                        if (layerFilesInFlight(bakeCacheRef.current) + timelapseSegmentWritesInFlight(rootGraph) > 0) {
                            layerFileRetryRef.current = setTimeout(poll, LAYER_FILE_POLL_MS)
                            return
                        }
                        layerFileRetryRef.current = null
                        retryAutoSaveRef.current(docId)
                    }
                    layerFileRetryRef.current = setTimeout(poll, LAYER_FILE_POLL_MS)
                }
                return "deferred"
            }
            // Drop files nothing names before this archive names its own.
            if (layerRefs && writing === 0) sweepLayerFiles(bakeCacheRef.current)
            const built = writeRecoveryArchive(archivePath, archiveInputs(rootGraph, {
                cache: bakeCacheRef.current,
                // A layer whose saved pixels never loaded is copied from the open document.
                options: { freshDocument: true, layerRefs, readSource },
            }))
            if (!built.ok) throw new Error(`archive write failed: ${built.error.message}`)
            if (layerRefs) magerie.canvas?.noteArchiveLayerFiles(archivePath, layerRefs)
            const total = Date.now() - t0
            if (total >= 10) {
                const { bakeMs, saveMs } = built.value
                console.log(`[BAKE] total=${total}ms graph=${total - bakeMs - saveMs}ms textures=${bakeMs}ms save=${saveMs}ms`)
            }
            return true
        }
        // A take's board (record/): standalone, its layers read back off the main thread.
        beginTakeBoardRef.current = (archivePath: string) => {
            if (!hasArchive()) return null
            const inputs = archiveInputs(subgraphPathRef.current.length > 0 ? reconstructRootGraph() : graphRef.current, { options: { readSource } })
            return beginStandaloneArchive(archivePath, inputs, layerFilesReadyRef.current)
        }
        return () => {
            if (layerFileRetryRef.current) clearTimeout(layerFileRetryRef.current)
            layerFileRetryRef.current = null
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [getNodeInstanceState, getNodeInstanceStateKeys])

    // A dev reload hands the board to the next script (#1028): a dirty board
    // baked whole, as a backup is (unbudgeted: the reload waits for it), a
    // clean one by its file alone.
    useEffect(() => {
        magerie.document?.onBeforeReload?.(() => {
            const docId = sessionId
            // The bake throws its reason; backupForReload warns with it (#948).
            const archivePath = isDirtyRef.current
                ? session.backupForReload(docId, (path) => bakeBackupArchiveRef.current?.(docId, path, { mustComplete: true }) === true)
                : null
            return encodeReloadHandoff({ archivePath, isDirty: archivePath !== null, filePath: filePathRef.current, sessionId: session.getSessionId() })
        })
        return () => { magerie.document?.onBeforeReload?.(null) }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const {
        performTextureExport,
        handleExportFromNode,
        handleRequestExport,
        handleRequestCopyImage,
        handleRequestCopyOJPlayCode,
        exportModalNodeId,
        closeExportModal,
        confirmExportModal,
    } = useImageExport({ documentName, graphRef, dispatchGraphActionRef, getNodeOutput, documentPathRef: filePathRef, pipeline: pipelineEngine })

    const { handleVideoExportFromNode } = useVideoExport({ getNodeOutput, pipeline: pipelineEngine, documentName, graphRef, dispatchGraphActionRef, documentPathRef: filePathRef })

    const { handlePublishFromNode, handlePublishParamChange, handlePublishSignIn, handlePublishManage } = usePublishNode({ graphRef, dispatchGraphActionRef, getNodeOutput, authState, onRequestSignIn: () => setOverlay("settings-account") })
    const nodeBakeHandlers = useNodeBakeHandlers({ pipelineEngine, playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, isPlayingRef, pauseRef, playRef, subgraphPathRef })
    // Without it the compositor's live requests time out and filtered clips
    // silently play unfiltered.
    useLiveFrameService({ pipelineEngine })
    // graphRef is not reactive: the subscription reads the nodes through this
    // instead of re-registering per commit.
    const signalNodesRef = useRef<ReadonlyArray<{ id: string; type: string }>>([])
    signalNodesRef.current = graphRef.current.nodes
    // Re-dirties timelines when an audio envelope lands: Audio Level never
    // awaits, so its first pass reads "not yet".
    useTimelineSignalGraphs({ pipelineEngine, nodesRef: signalNodesRef })
    // The navigation hook below rebuilds the root; a ref, so a Timeline on
    // a parent level keeps its still while you are inside (#894).
    const documentGraphRef = useRef<() => Graph>(() => graphRef.current)
    const getDocumentGraph = useCallback(() => documentGraphRef.current(), [])
    useTimelineStills({ pipelineEngine, playbackStore, graphRef, getDocumentGraph })
    useNodeContentOutputs({ pipelineEngine, graphRef })
    useProxyCache({
        pipelineEngine, graphRef, getDocumentGraph, documentKey,
        readAsset: (ref) => docHandleRef.current?.readAsset(ref) ?? null,
        locateAsset: (ref) => docHandleRef.current?.locateAsset(ref) ?? null,
        writeQuiet: (nodeId, entries) => {
            for (const e of entries) {
                dispatchGraphActionRef.current?.({ type: "paramChange", nodeId, paramKey: e.paramKey, value: e.value, interim: false, transient: true })
            }
        },
    })
    const { setPipelineGraph, handleAction } = useGraphPipelineSync({
        graphRef,
        getDocumentGraph,
        documentKey,
        rawSetPipelineGraph,
        updateNodeParams,
        pipelineAddNode,
        pipelineRemoveNode,
        pipelineAddConnection,
        pipelineRemoveConnection,
        pipelineReplaceConnection,
        execute,
        getNodeInstanceState,
        setNodeInstanceState,
        pipelineEngine,
        setIsDirty,
        handleExportFromNode,
        handlePublishFromNode, handlePublishParamChange, handlePublishSignIn, handlePublishManage,
        handleVideoExportFromNode,
        ...nodeBakeHandlers,
        dispatchGraphActionRef,
        instanceSyncOptions: INSTANCE_SYNC_OPTIONS,
        docHandleRef,
    })

    // Stamps the autosave quiet window on every user gesture.
    const handleGraphActionStamped = useCallback((action: NodeGraphAction) => {
        // A paused replay only looks: selecting is not an edit.
        if (!replayLetsEdit() && action.type !== "selectNodes" && action.type !== "selectConnections" && action.type !== "clearSelection") return
        lastGraphInteractionAtRef.current = Date.now()
        handleAction(action)
    }, [handleAction])

    const updateCacheConfigRef = useRef(updateCacheConfig)
    updateCacheConfigRef.current = updateCacheConfig

    // Recovery's Dismiss re-runs it: the initial open waits while a recovery
    // decision is pending.
    const runInitialOpenRef = useRef<() => void>(() => {})
    runInitialOpenRef.current = () => {
        // A replay's Continue from here: the board it baked, untitled and unsaved.
        const adopt = magerie.window?.takePendingAdopt?.()
        if (adopt && adoptBakedBoard({ archivePath: adopt, filePath: null, isDirty: true }, bakedBoardActions)) {
            session.updateDocument(sessionId, { isDirty: true, filePath: null })
            return
        }
        // A take opens as a replay (record/replay.ts).
        if (isTakePath(initialFilePath) && replayAvailable()) {
            // A background export's child exports it and quits (record/exportJob.ts).
            const job = exportJob()
            void openTakeReplay(initialFilePath!, takeReplayDepsRef.current!)
                .then(ok => {
                    if (job) void runExportJob(job, ok)
                    else if (!ok) startUntitledRef.current()
                })
            return
        }
        if (initialFilePath) {
            // The owner file first: Cancel (another machine has it open) starts
            // an untitled board instead.
            const path = initialFilePath
            void documentOwner.claimDocument(path, "open").then(async go => {
                if (go) {
                    const result = await openForEdit(path, setUpload)
                    if (result.ok) {
                        const newHandle = result.value
                        setDocHandle(newHandle)
                        docHandleRef.current = newHandle
                        // Every open-like entry point MUST go through applyOpenedDocument: a
                        // hand-rolled copy here once skipped restoreFlipbookFrames and the next save
                        // baked blank frames over the real ones.
                        applyOpenedDocument(newHandle.document, path, documentApplyActions)
                        return
                    }
                    documentOwner.abandonClaim(path)
                    showOpenFailed(`${result.error.message} This is a new board.`)
                }
                startUntitledRef.current()
            })
            return
        }
        startUntitledRef.current()
    }
    const startUntitledRef = useRef<() => void>(() => {})
    startUntitledRef.current = () => {
        // A new, empty window: a name no open window has. Headless keeps the default.
        if (!headlessApp) setDocumentName(documentNameRef.current = nextBoardName())
        const draft = openDraft(documentNameRef.current, session.getDraftsDir())
        if (draft) {
            setDocHandle(draft)
            docHandleRef.current = draft
        }
        const graph = graphRef.current
        setPipelineGraph(toExecutableNodes(graph.nodes), graph.connections)
    }

    // The initial open waits for the session's crash check.
    useEffect(() => {
        purgeStaleDrafts()
    }, [])

    // A recoverable crash holds the open: Restore adopts the archive, Dismiss
    // falls through to it.
    const initialOpenAttemptedRef = useRef(false)
    useEffect(() => {
        if (!session.isReady) return
        if (initialOpenAttemptedRef.current) return
        if (session.crashInfo?.crashed && session.crashInfo.recoverableDocuments.length > 0) {
            return  // wait for user's Restore/Dismiss
        }
        initialOpenAttemptedRef.current = true
        if (!adoptReloadHandoffRef.current()) runInitialOpenRef.current()
    }, [session.isReady, session.crashInfo])

    const subgraphNav = useSubgraphNavigation({
        graphRef,
        subgraphPathRef,
        graphBridgeRef,
        currentActionBarRef,
        setActionBarSeed,
        isPlayingRef,
        pauseRef,
        navigateBoard,
        setPipelineGraph,
        setIsDirty,
        seedEnteredInside: (id, inside, entry) => seedEnteredInputs(pipelineEngine, id, inside,
            enteredBoard(graphRef.current, playbackStore, id), entry),
    })
    const { subgraphPath, restoredViewport, restoredView, enterSubgraph, exitSubgraph, goToLevel, openSubgraphPath, reconstructRootGraph, toggleSubgraphExport, updateFrameGraphs } = subgraphNav
    documentGraphRef.current = () => subgraphPathRef.current.length > 0 ? reconstructRootGraph() : graphRef.current

    const handleRenameMainBoard = useCallback((newName: string) => {
        setDocumentName(newName)
        setIsDirty(true)
    }, [])

    // Set by GraphContentArea, as are the refs below. The 3D editor's planes follow the graph.
    const graphUndoRef = useRef<GraphStepWalk | null>(null)
    const graphRedoRef = useRef<GraphStepWalk | null>(null)
    const graphUndoStateRef = useRef<(() => { canUndo: boolean; canRedo: boolean }) | null>(null)
    const markGraphSavedRef = useRef<(() => void) | null>(null)
    const historyLogRef = useRef<ActionLog | null>(null), extensionsRef: NonNullable<AppBoardRefs["extensionsRef"]> = useRef(null), feedbackRef: NonNullable<AppBoardRefs["feedbackRef"]> = useRef(null)
    const { boardChanged: meshBoardChanged, ...mesh } = useAppMeshEditor({ dispatchGraphActionRef, graphUndoRef, graphRedoRef, historyLogRef, graphRef, graphBridgeRef, getNodeOutput, docHandleRef, markDirty: () => setIsDirty(true) }, documentName, playbackStore)
    const scene = useAppSceneEditor({ dispatchGraphActionRef, graphUndoRef, graphRedoRef, historyLogRef }, documentName)
    const effect = useAppEffectEditor({ graphUndoRef, graphRedoRef, historyLogRef }, documentName)
    const openModelNodesRef = useRef<ReadonlyArray<string | undefined>>([])
    openModelNodesRef.current = [mesh.editor.session?.nodeId, mesh.editor.closing?.nodeId, scene.editor.session?.nodeId, effect.editor.session?.nodeId]
    const [documentModels] = useState(() => ({ getDocumentGraph, getOpenNodes: () => openModelNodesRef.current, dropNodeOutputs: (id: string) => pipelineEngine.dropNodeOutputs(id) }))
    const viewBars = useAppViewBars(docHandleRef, historyLogRef, () => setIsDirty(true))
    const workingSize = useWorkingSize(pipelineEngine, docHandleRef, documentKey, () => setIsDirty(true))
    // Any undoable action dirties the doc.
    const handleActionApplied = useCallback((action: NodeGraphAction, newGraph: Graph) => {
        // The old NodeGraph can fire a trailing action (pointer-up) after a
        // documentKey remount: drop actions stamped with another key.
        const stamp = (action as { _documentKey?: number })._documentKey
        if (stamp !== undefined && stamp !== documentKey) return
        graphRef.current = newGraph
        meshBoardChanged()
        if (isUndoableAction(action)) {
            setIsDirty(true)
        }
    }, [documentKey, meshBoardChanged])

    // Undo/redo resets fully: the incremental diff misses param changes.
    const handleGraphReset = useCallback((newGraph: Graph) => {
        graphRef.current = newGraph
        meshBoardChanged()
        setPipelineGraph(toExecutableNodes(newGraph.nodes), newGraph.connections)
    }, [setPipelineGraph, meshBoardChanged])

    const handleBridgeReady = useCallback((bridge: GraphCommandBridge | null) => {
        graphBridgeRef.current = bridge
    }, [])

    const setToolModeRef = useRef<((mode: ToolMode) => void) | null>(null)
    const toolModeReadRef = useRef<ToolMode>("select")
    const toggleBrushPanelRef = useRef<(() => void) | null>(null)

    const brushSizeUpRef = useRef<(() => void) | null>(null)
    const brushSizeDownRef = useRef<(() => void) | null>(null)
    const eyedropperRef = useRef<(() => void) | null>(null)
    const toggleColorPickerRef = useRef<(() => void) | null>(null)
    // Lifted so NodeGraph (writes) and PaintToolbar's swatch (reads) share one
    // instance across remounts.
    const colorDropApiRef = useRef<import("../node-graph").ColorDropApi | null>(null)

    // The title bar menu's actions, for the commands that are its items. Set below.
    const handleMenuActionRef = useRef<((action: TitleBarAction) => void) | null>(null)

    const getContext = useCallback((): AppCommandContext => ({
        timestamp: Date.now(),
        ...boardCommandContext(graphBridgeRef.current),
        ...viewBarCommandContext(viewBars.barKeysRef.current),
        newDocument: () => handleNewDocumentRef.current(),
        openDocument: () => handleOpenDocumentRef.current(),
        saveDocument: () => handleSaveDocumentRef.current(),
        saveDocumentAs: () => handleSaveDocumentAsRef.current(),
        showDocumentInFolder: filePathRef.current ? () => { showBoardInFolder(filePathRef.current) } : undefined,
        openSettings: () => setOverlay("settings"),
        showAbout: () => setOverlay("about"),
        openUserLibrary: () => handleMenuActionRef.current?.({ type: "openUserLib" }),
        importAsSubgraph: () => handleMenuActionRef.current?.({ type: "importAsSubgraph" }),
        connectAgent: requestAgentConnect,
        removeCommandLine: requestCommandLineRemove,
        sendFeedback: () => { void feedbackRef.current?.ask(personDraft()) },
        graphUndo: graphUndoRef.current ?? undefined,
        graphRedo: graphRedoRef.current ?? undefined,
        graphUndoState: graphUndoStateRef.current ?? undefined,
        graphToggleRulers: () => updateSettingsRef.current?.({ rulersVisible: !boardAidsRef.current.rulers }),
        graphTogglePixelGrid: () => updateSettingsRef.current?.({ pixelGridVisible: !boardAidsRef.current.pixelGrid }),
        graphRefreshWebpages: () => { refreshAllWebpages() },
        toggleHideUI: toggleUIHidden,
        setToolSelect: () => setActiveTool("pointer"),
        // Paint tools no-op without a brush (the tools pill disables them too). A
        // second B toggles the Brushes picker.
        setToolBrush: () => {
            if (!hasAnyBrushPresetRef.current) return
            if (activeToolRef.current === "brush") {
                toggleBrushPanelRef.current?.()
                return
            }
            setActiveTool("brush")
        },
        setToolErase: () => { if (hasAnyBrushPresetRef.current) setActiveTool("eraser") },
        setToolSmudge: () => { if (hasAnyBrushPresetRef.current) setActiveTool("smudge") },
        setToolClone: () => { if (hasAnyBrushPresetRef.current) setActiveTool("clone") },
        setToolHeal: () => { if (hasAnyBrushPresetRef.current) setActiveTool("heal") },
        setToolSpot: () => { if (hasAnyBrushPresetRef.current) setActiveTool("spot") },
        setToolPen: () => setActiveTool("pen"),
        setToolLaser: () => setActiveTool("laser"),
        setToolLasso: () => setActiveTool("lasso"),
        setToolPath: () => setActiveTool("path"),
        setToolRect: () => setActiveTool("rect"),
        setToolEllipse: () => setActiveTool("ellipse"),
        setToolPolygon: () => setActiveTool("polygon"),
        setToolStar: () => setActiveTool("star"),
        setToolPenPath: () => setActiveTool("pen-path"),
        setToolLine: () => setActiveTool("line"),
        setToolArrow: () => setActiveTool("arrow"),
        setToolText: () => setActiveTool("text"),
        toggleLassoTransform: handleLassoTransformToggle,
        hasLassoSelection: lassoSelectionExistsRef.current,
        hasAnyBrushPreset: hasAnyBrushPresetRef.current,
        // In the 3D editor with the Weights tool up, the weight brush's size.
        brushSizeUp: () => { if (!mesh.editor.nudgeWeightBrush(true)) brushSizeUpRef.current?.() },
        brushSizeDown: () => { if (!mesh.editor.nudgeWeightBrush(false)) brushSizeDownRef.current?.() },
        eyedropper: eyedropperRef.current ?? undefined,
        toggleColorPicker: toggleColorPickerRef.current ?? undefined,
    }), [])

    useMenuCommandBridge({
        openRecent: path => handleOpenRecentRef.current(path),
        clearRecent: () => clearRecentDocumentsRef.current(),
        showAbout: () => setOverlay("about"),
    }, appRegistry, getContext)

    // Relinking clears the proxy too: a folder match is by name, so a
    // same-named different file would keep playing the old file's proxy. A
    // proxy is relinked wherever it sits (#894), by its path: the level on
    // screen and below as one undo step, a level above or aside in its frame.
    const reportMissingMedia = useMissingMediaPrompt({
        relinkNodes: (relinks) => {
            const plan = planDocumentParamEdits(graphRef.current, subgraphPathRef.current, relinks.map(r => ({
                path: r.path, nodeId: r.nodeId, params: { sourcePath: r.sourcePath, proxyKey: "", proxyRef: "" },
            })))
            if (plan.level) dispatchGraphActionRef.current?.({ type: "setGraph", graph: plan.level, label: "Relink Media" })
            updateFrameGraphs(plan.frames)
            return plan.applied
        },
    })

    const documentApplyActions: ApplyOpenedDocumentActions = useMemo(() => ({
        updateGraphRef: (g) => { graphRef.current = g },
        setDocumentName, setFilePath, setIsDirty,
        setInitialView: setOpenedView,
        openSubgraphPath,
        bumpDocumentKey: () => bumpBoardKeys({ type: "open" }),
        purgeRemovedInstanceStates,
        setPipelineGraph,
        restoreCanvasData: (md) => restoreCanvasData(md, setNodeInstanceState, (id) => pipelineEngine.invalidateNodeOutput(id)),
        addRecentDocument,
        setInitialBrushSlotIds,
        seedActionBar: seedRootActionBar,
        reportMissingMedia,
        // A getter, so the memoized bag reads the latest handle without a dep.
        get documentHandle() { return docHandleRef.current ?? undefined },
    }), [setDocumentName, setFilePath, setIsDirty, purgeRemovedInstanceStates, setPipelineGraph, setNodeInstanceState, pipelineEngine, addRecentDocument, seedRootActionBar, reportMissingMedia, openSubgraphPath])
    // A replay window's board doors: its first open and a scrub back's restart.
    const takeReplayDepsRef = useRef<OpenTakeReplayDeps | null>(null)
    takeReplayDepsRef.current = { draftsDir: session.getDraftsDir(), setUpload, setDocHandle, closeDocHandle, docHandleRef, applyActions: documentApplyActions }

    const { handleOpenDocument, handleOpenRecent, openDocumentNow } = useDocumentOpen({
        applyActions: documentApplyActions,
        setDocHandle,
        docHandleRef,
        closeDocHandle,
        isDirtyRef,
        setPendingAction,
        removeRecentDocument,
        claimDocument: documentOwner.claimDocument,
        abandonClaim: documentOwner.abandonClaim,
        setUpload,
    })

    // A baked board's adoption (crash recovery, a dev reload's hand-off).
    const bakedBoardActions: AdoptBakedBoardActions = useMemo(() => ({
        draftsDir: () => session.getDraftsDir(),
        setDocumentHandle: (handle) => { setDocHandle(handle); docHandleRef.current = handle },
        updateGraphRef: (g) => { graphRef.current = g },
        setDocumentName: (name) => { setDocumentName(name); documentNameRef.current = name },
        setFilePath, setIsDirty,
        setInitialView: setOpenedView,
        openSubgraphPath,
        bumpDocumentKey: () => bumpBoardKeys({ type: "recovery" }),
        purgeRemovedInstanceStates,
        setPipelineGraph,
        restoreCanvasData: (md) => restoreCanvasData(md, setNodeInstanceState),
        setInitialBrushSlotIds,
        seedActionBar: seedRootActionBar,
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [session, setPipelineGraph, setNodeInstanceState, purgeRemovedInstanceStates, openSubgraphPath])

    const handleCrashRecover = useCallback(async () => {
        if (!session.crashInfo || session.crashInfo.recoverableDocuments.length === 0) return

        const sessionDoc = session.crashInfo.recoverableDocuments[0]
        const backupData = await session.recoverDocument(sessionDoc)

        if (!backupData) {
            await session.dismissRecovery()
            initialOpenAttemptedRef.current = true
            runInitialOpenRef.current()
            return
        }

        // The sidecar archive carries the pixels; the JSON backup is manifest-only.
        const adopted = adoptBakedBoard({ backup: { docId: sessionDoc.id, data: backupData }, filePath: sessionDoc.filePath, isDirty: true }, bakedBoardActions)
        const segmentsLeft = adopted?.segmentsLeft ?? 0
        setRecoveryGaps(adopted?.missing ?? null)

        // A recording that did not copy whole still reads from the crashed
        // folder: keep it (#953).
        if (segmentsLeft > 0) console.warn(`[crash-recover] ${segmentsLeft} timelapse segments not copied; the crashed session stays`)
        // finishRestore backs the board up before the next render: native's
        // dirty flag and path must be current now (#954).
        session.updateDocument(sessionId, { isDirty: true, filePath: sessionDoc.filePath })
        await session.finishRestore({ keepCrashed: segmentsLeft > 0 })
        initialOpenAttemptedRef.current = true  // suppress the deferred open
    }, [session, sessionId, bakedBoardActions])

    // After a dev reload (#1028): the board the old script baked, as it was;
    // the old session goes once this one has backed it up (#1035). False
    // with no archive to adopt: the boot opens as at a launch, and
    // getInitialFilePath names the document open as the reload began.
    const adoptReloadHandoffRef = useRef<() => boolean>(() => false)
    adoptReloadHandoffRef.current = () => {
        const handoff = reloadHandoff
        if (!handoff) return false
        const adopted = handoff.archivePath
            ? adoptBakedBoard({ archivePath: handoff.archivePath, filePath: handoff.filePath, isDirty: handoff.isDirty }, bakedBoardActions)
            : null
        if (adopted) session.updateDocument(sessionId, { isDirty: handoff.isDirty, filePath: handoff.filePath })
        // A recording that did not copy whole still reads from the old folder.
        if (adopted && adopted.segmentsLeft > 0) console.warn(`[reload] ${adopted.segmentsLeft} timelapse segments not copied; the old session stays`)
        else if (handoff.sessionId) session.takeOverSession(handoff.sessionId)
        return adopted !== null
    }

    const handleCrashDismiss = useCallback(async () => {
        await session.dismissRecovery()
        if (!initialOpenAttemptedRef.current) {
            initialOpenAttemptedRef.current = true
            runInitialOpenRef.current()
        }
    }, [session])

    const recoveryDocCount = session.crashInfo?.recoverableDocuments.length ?? 0
    const showCrashRecovery = !!session.crashInfo?.crashed && recoveryDocCount > 0
    // Restore replaces the board: an agent edit made behind the dialog would
    // be lost or mixed into the recovered one, so the agent server holds
    // board edits until it is answered (#710); on a headless board, by its agent (#1254).
    const answerRecovery: BlockingPrompt["answer"] = choice => choice === "restore" ? handleCrashRecover() : handleCrashDismiss()
    blockingPromptRef.current = showCrashRecovery ? { title: RECOVER_DOCUMENT_TITLE, answer: answerRecovery } : null
    const recoveryDocLabel = useMemo(() => {
        if (!showCrashRecovery) return ""
        const docs = session.crashInfo!.recoverableDocuments
        return docs.length === 1 ? docs[0].name : `${docs.length} documents`
    }, [showCrashRecovery, session.crashInfo])

    const { showTrustPrompt, trustDocument, declineTrust } = useDocumentTrust({
        documentSwitchKey, filePathRef,
        getRootGraph: () => subgraphPathRef.current.length > 0 ? reconstructRootGraph() : graphRef.current,
    })

    // saveToPath must stay fully synchronous: the Save-As asset migration
    // snapshots the old handle, closes it, opens the new one and replays without
    // yielding, which is what keeps an embedBuffer write from interleaving. Async
    // work belongs in a step that completes before it.
    const [saveProgress, setSaveProgress] = useState<number | null>(null)
    const { saveToPath, handleSaveDocumentAs, handleSaveDocument, handleNativeSaveRequest } = useDocumentSave({
        graphRef,
        reconstructRootGraph,
        subgraphPathRef,
        docHandleRef,
        setDocHandle,
        documentNameRef,
        filePathRef,
        setFilePath,
        setIsDirty,
        setUpload,
        addRecentDocument,
        markGraphSavedRef,
        historyLogRef,
        getNodeInstanceState,
        getNodeInstanceStateKeys,
        setNodeInstanceState,
        getBoardView: getRootBoardView,
        getSubgraphPath: getSavedSubgraphPath,
        // Saves reuse the autosave's layer files, encoding nothing.
        bakeCache: bakeCacheRef.current,
        layerFilesReady: () => layerFilesReadyRef.current,
        claimDocument: documentOwner.claimDocument,
        abandonClaim: documentOwner.abandonClaim,
        setSaveProgress,
    })
    handleSaveDocumentAsRef.current = handleSaveDocumentAs
    handleSaveDocumentRef.current = handleSaveDocument
    saveDocumentRef.current = (path: string) => saveToPath(path, graphRef.current, { quiet: true })
    handleOpenDocumentRef.current = handleOpenDocument
    handleOpenRecentRef.current = handleOpenRecent
    openDocumentRef.current = openDocumentNow
    clearRecentDocumentsRef.current = clearRecentDocuments

    // Native (NSDocument; the WM_CLOSE prompt on Windows) asks for a save here.
    // Registered once through a ref: re-registering mid-save was a use-after-free.
    const handleNativeSaveRequestRef = useRef(handleNativeSaveRequest)
    handleNativeSaveRequestRef.current = handleNativeSaveRequest
    useEffect(() => {
        magerie.document?.onSaveRequested((p?: string) => handleNativeSaveRequestRef.current(p))
    }, [])

    const { handleNewDocument, newDocumentNow } = useDocumentNew({
        nextName: nextBoardName,
        getDraftsDir: session.getDraftsDir,
        createInitialGraph,
        setDocHandle,
        docHandleRef,
        closeDocHandle,
        documentNameRef,
        setDocumentName,
        setFilePath,
        setIsDirty,
        bumpDocumentKey: () => {
            setOpenedView(undefined)   // a new board opens fitted
            openSubgraphPath([], undefined)   // on its Main Board, whatever path was open
            bumpBoardKeys({ type: "new" })
        },
        purgeRemovedInstanceStates,
        setPipelineGraph,
        setInitialBrushSlotIds,
        seedActionBar: seedRootActionBar,
        graphRef,
        isDirtyRef,
        setPendingAction,
    })
    handleNewDocumentRef.current = handleNewDocument
    newDocumentRef.current = newDocumentNow
    renameBoardRef.current = handleRenameMainBoard
    workingSizeRef.current = { get: workingSize.getWorkingScale, set: workingSize.setWorkingScale }

    const handleImportAsSubgraph = useCallback(() => {
        const dialogApi = magerie?.dialog
        if (!dialogApi?.showOpenDialog) return
        if (!hasArchive()) {
            console.error("Cannot import .mage files: archive API not available")
            return
        }

        dialogApi.showOpenDialog({
            title: "Import .mage as Subgraph",
            filters: [{ name: "Magerie Document", extensions: ["mage"] }],
        }, (paths: string[]) => {
            if (paths.length === 0) return
            const path = paths[0]

            const result = wrapDocumentAsSubgraph(path, docHandleRef.current, {
                x: 0,
                y: 0,
                registry: getNodeRegistry(),
            })
            if (!result.ok) {
                magerie.dialog.showAlert({
                    title: "Import Failed",
                    message: result.error.message,
                    buttons: ["OK"],
                }, () => {})
                return
            }

            for (const w of result.value.warnings) {
                console.warn(`[ImportAsSubgraph] ${w}`)
            }

            // Before addNode, so the wrapped subgraph's first execute sees the refs.
            for (const r of result.value.canvasStateRestores) {
                setNodeInstanceState(r.nodeId, r.key, r.value)
            }

            dispatchGraphActionRef.current?.({
                type: "addNode",
                node: result.value.node,
            })
            setIsDirty(true)
        })
    }, [])

    const handleDiscardAndProceed = useCallback(() => {
        const action = pendingAction
        setPendingAction(null)
        if (action) action()
    }, [pendingAction])

    const handleCancelPending = useCallback(() => {
        setPendingAction(null)
    }, [])

    // About's button. On Windows, the title bar menu leads to About, the only
    // manual check there; on the Mac, the app menu's item does the same.
    // The acknowledgement's waits end with the App, so none outlives it (#897).
    const updateAckEnds = useRef(new Set<() => void>())
    useEffect(() => () => {
        for (const end of [...updateAckEnds.current]) end()
    }, [])
    const handleCheckForUpdates = useCallback(() => {
        // Signed out the feed is a 403: send the click to sign-in.
        if (!authStateRef.current.isAuthenticated) return setOverlay("settings-account")
        // Velopack checks silently, so a short toast acknowledges the click; Sparkle
        // adds its own dialogs.
        magerie.updater?.checkForUpdates()
        void runWithProgress({ label: "Checking for updates" }, async () => {
            await new Promise<void>((resolve) => {
                const end = () => {
                    clearTimeout(timer)
                    updateAckEnds.current.delete(end)
                    resolve()
                }
                const timer = setTimeout(function endUpdateCheckAck() { end() }, 2500)
                updateAckEnds.current.add(end)
            })
        })
    }, [authStateRef, setOverlay])

    const handleMenuAction = useCallback((action: TitleBarAction) => {
        switch (action.type) {
            case "new":
                handleNewDocument()
                break
            case "open":
                handleOpenDocument()
                break
            case "openUserLib":
                handleOpenDocument(userLibraryOpenOptions())
                break
            case "openRecent":
                handleOpenRecent(action.path)
                break
            case "clearRecent":
                clearRecentDocuments()
                break
            case "save":
                handleSaveDocument()
                break
            case "saveAs":
                handleSaveDocumentAs()
                break
            case "importAsSubgraph":
                handleImportAsSubgraph()
                break
            case "feedback":
                void feedbackRef.current?.ask(personDraft())
                break
            case "settings":
            case "about":
                setOverlay(action.type)
                break
            case "setActiveTool":
                setActiveTool(action.tool)
                break
            case "togglePlayback":
                if (isPlayingRef.current) {
                    pause()
                } else {
                    // Arms every JS node (the tick narrows to onFrame ones) without bumping the
                    // epoch, so a resume continues each node's onFrame state (javascript/playback.ts).
                    armJavaScriptNodesForPlay(
                        graphRef.current.nodes.filter(n => n.type === "javascript").map(n => n.id),
                        pipelineEngine,
                    )
                    play()
                }
                break
            case "stopPlayback":
                pause()
                resetTime()
                // The next play re-arms every JS node from time 0.
                resetJavaScriptArmingForStop()
                break
            case "scrubTime":
                // Re-executes so time-driven nodes resample live.
                setManualTime(action.time)
                break
            case "setSnapToGrid": {
                setGridSnapEnabled(action.enabled)
                updateSettingsRef.current?.({ gridSnapEnabled: action.enabled })
                break
            }
            case "setGridSize": {
                setGridSize(action.size)
                updateSettingsRef.current?.({ gridSize: action.size })
                break
            }
            case "setGridMajorEvery": {
                setGridMajorEvery(action.count)
                updateSettingsRef.current?.({ gridMajorEvery: action.count })
                break
            }
        }
    }, [handleNewDocument, handleOpenDocument, handleOpenRecent, handleSaveDocument, handleSaveDocumentAs, handleImportAsSubgraph, clearRecentDocuments, setOverlay, play, pause, resetTime])
    handleMenuActionRef.current = handleMenuAction

    const handleGridSettingsChange = useCallback((snap: boolean, size: number, majorEvery: number) => {
        setGridSnapEnabled(snap)
        setGridSize(size)
        setGridMajorEvery(majorEvery)
    }, [])

    const editorTitleBar = mesh.titleBar ?? scene.titleBar ?? effect.titleBar
    const boardRefs: AppBoardRefs = { graphRef, subgraphPathRef, reconstructRootGraph, documentNameRef, filePathRef, isDirtyRef, dispatchGraphActionRef, graphBridgeRef, docHandleRef, saveDocumentRef, newDocumentRef, renameBoardRef, workingSizeRef, openDocumentRef, blockingPromptRef, historyLogRef, extensionsRef, feedbackRef, uiHidden, setUIHidden,
        editorOpen: editorTitleBar != null, pipelineEngine, getNodeOutput, execute, graphUndoRef, graphRedoRef, graphUndoStateRef, playbackStore, isPlayingRef, playRef, pauseRef, seekTime, pacePaint: true }
    return (
        <>
            <SettingsBridge updateRef={updateSettingsRef} aidsRef={boardAidsRef} onCacheCapacityChange={updateCacheConfigRef} onGridSettingsChange={handleGridSettingsChange} />
            <RecentDocumentsMenuSync />
            <RecordSessionBridge takeReplayDepsRef={takeReplayDepsRef} filePathRef={filePathRef} documentNameRef={documentNameRef} isDirtyRef={isDirtyRef} graphBridgeRef={graphBridgeRef} graphRef={graphRef} dispatchGraphActionRef={dispatchGraphActionRef} subgraphPathRef={subgraphPathRef} beginTakeBoardRef={beginTakeBoardRef} paintDoorRef={paintDoorRef} activeTool={activeTool} documentSwitchKey={documentSwitchKey} addRecentDocument={addRecentDocument} removeRecentDocument={removeRecentDocument} />
            <VoiceNotesBridge boardRefs={boardRefs} activeTool={activeTool} pickTool={setActiveTool} documentSwitchKey={documentSwitchKey} />
            <MCPServerBridge {...boardRefs} />
            <ThemeResolver>
            <CommandProvider getContext={getContext} registry={appRegistry}>
                <SettingsKeybindingsProvider>
                <MenuShortcutsSync />
                <InternalDragProvider>
                <DocumentProvider handle={docHandle}>
                    <MalProvider>
                    <UserLibraryProvider>
                    <Inspector>
                    <ThemedRoot>
                    <NotificationProvider>
                    <SettingsTooltipProvider>
                    <ContextMenuProvider>
                    <AppOverlayProvider>
                    <ShapeOptionsContext.Provider value={shapeOptions}><ExtensionsBridge board={boardRefs}>
                        <GraphContentArea
                            documentKey={documentKey}
                            documentSwitchKey={documentSwitchKey}
                            graph={graphRef.current}
                            playbackStore={playbackStore}
                            isPlaying={isPlaying}
                            showBrushPanel={showBrushPanel} brushBarHost={mesh.brushBarHost}
                            activeTool={activeTool}
                            onActivateTool={handleActivateToolForRecall}
                            currentColor={currentColor}
                            onColorChange={setCurrentColor}
                            penSize={penSize}
                            vectorStyle={vectorStyle}
                            onVectorStyleChange={setVectorStyle}
                            textToolDefaults={textToolDefaults}
                            onTextToolDefaultsChange={handleTextToolDefaultsChange}
                            laserColor={laserColor}
                            laserSize={laserSize}
                            uiHidden={uiHidden}
                            onToggleUIHidden={toggleUIHidden}
                            onRequestExport={handleRequestExport}
                            onRequestCopyImage={handleRequestCopyImage}
                            onRequestCopyOJPlayCode={handleRequestCopyOJPlayCode}
                            selectedDesignTool={selectedDesignTool}
                            onDesignToolChange={setSelectedDesignTool}
                            onAction={handleGraphActionStamped}
                            onActionApplied={handleActionApplied}
                            onGraphReset={handleGraphReset}
                            graphUndoRef={graphUndoRef}
                            graphRedoRef={graphRedoRef}
                            graphUndoStateRef={graphUndoStateRef}
                            getHistoryLevel={getHistoryLevel}
                            goToHistoryLevel={goToLevel}
                            markGraphSavedRef={markGraphSavedRef}
                            historyLogRef={historyLogRef}
                            documentModels={documentModels}
                            dispatchGraphActionRef={dispatchGraphActionRef}
                            onUndoRedoDirtySync={setIsDirty}
                            onBridgeReady={handleBridgeReady}
                            setNodeInstanceState={setNodeInstanceState}
                            getNodeInstanceState={getNodeInstanceState}
                            suspendTick={suspendTick}
                            resumeTick={resumeTick}
                            isPlayingRef={isPlayingRef}
                            onBrushAvailabilityChange={handleBrushAvailabilityChange}
                            setToolModeRef={setToolModeRef}
                            toolModeReadRef={toolModeReadRef}
                            toggleBrushPanelRef={toggleBrushPanelRef}
                            brushSizeUpRef={brushSizeUpRef}
                            brushSizeDownRef={brushSizeDownRef}
                            eyedropperRef={eyedropperRef}
                            colorDropApiRef={colorDropApiRef}
                            initialBrushSlotIds={initialBrushSlotIds}
                            paintDoorRef={paintDoorRef}
                            nodeErrors={nodeErrors}
                            onEnterSubgraph={enterSubgraph}
                            onEditMesh={mesh.editor.editNode} onExportMesh={mesh.exportGlb} pickedColorRef={mesh.pickedColorRef} onEditScene={scene.editor.editNode} onEditEffect={effect.editor.editNode}
                            restoredViewport={restoredViewport}
                            openedView={restoredView ?? (subgraphPath.length === 0 ? openedView : undefined)}
                            lassoTransformActive={lassoTransformActive}
                            onLassoTransformToggle={handleLassoTransformToggle}
                            onLassoTransformCancel={handleLassoTransformCancel}
                            onLassoTransformCommit={handleLassoTransformCommit}
                            getLassoTransformExitIntent={getLassoTransformExitIntent}
                            onRequestFloatingPaste={handleRequestFloatingPaste}
                            onLassoSelectionExistsChange={setLassoSelectionExists}
                            lassoSelectionExists={lassoSelectionExists}
                            onWorkspaceDirty={handleWorkspaceDirty}
                            initialActionBar={actionBarSeed}
                            onActionBarChange={handleActionBarChange}
                        />
                    </ExtensionsBridge></ShapeOptionsContext.Provider>

                        {/* Pen/Laser color + size — left rail while either is active. */}
                        {!uiHidden && (activeTool === "pen" || activeTool === "laser") && (
                            <PenLaserToolbar
                                variant={activeTool === "pen" ? "pen" : "laser"}
                                color={activeTool === "pen" ? currentColor : laserColor}
                                size={penSize}
                                onColorChange={activeTool === "pen" ? setCurrentColor : setLaserColor}
                                onSizeChange={setPenSize}
                            />
                        )}
                        {/* Polygon sides, star points and depth — left rail while either is active. */}
                        {!uiHidden && (activeTool === "polygon" || activeTool === "star") && (
                            <ShapeToolbar
                                variant={activeTool}
                                options={shapeOptions}
                                onChange={handleShapeOptionsPatch}
                            />
                        )}
                        {/* Flash the tool's tooltip in the HUD on every tool
                            switch (keyboard cycle, click, flyout). Inside the
                            provider so it can reach the tooltip controller. */}
                        {!uiHidden && <ToolActivationTooltip activeTool={activeTool} />}

                        <MeshEditor editor={mesh.editor} laserColor={laserColor} board={mesh.board} onBrushBarHost={mesh.setBrushBarHost} bars={viewBars.bars} onBarKeys={viewBars.onBarKeys} />
                        <SceneEditor editor={scene.editor} laserColor={laserColor} bar={viewBars.bars.scene} onBarKeys={viewBars.onBarKeys} />
                        <EffectEditor editor={effect.editor} />{(mesh.editor.session || scene.editor.session || effect.editor.session) && <VoiceNotesPanel overEditor chromeHidden={uiHidden} />}

                        {/* Floating titlebar — always visible for window dragging + menu */}
                        {!uiHidden && <RecentsTitleBar
                            documentName={documentName}
                            filePath={filePath}
                            isDirty={isDirty}
                            documentStatus={upload ? uploadStatusWords(upload) : saveProgress !== null ? `Saving ${Math.round(saveProgress * 100)}%` : workingSizeStatus(workingSize.workingScale)}
                            onAction={handleMenuAction}
                            activeTool={activeTool}
                            disabledTools={disabledTools}
                            currentColor={currentColor}
                            onColorChange={handleColorInterim}
                            onColorChangeEnd={handleColorCommit}
                            colorDropApiRef={colorDropApiRef}
                            toggleColorPickerRef={toggleColorPickerRef}
                            isPlaying={isPlaying}
                            playbackStore={playbackStore}
                            gridSnapEnabled={gridSnapEnabled}
                            gridSize={gridSize}
                            gridMajorEvery={gridMajorEvery}
                            showLeftButtons={true}
                            isFullScreen={isFullScreen}
                            editorContent={editorTitleBar}
                            {...boardPathTitleBar(subgraphNav, documentName, handleRenameMainBoard, workingSize)}
                        />}

                        {/* The layers above the board and its chrome, in the
                            app's stacking order (APP_LAYERS, #1044). Inside a
                            layer, JSX order decides. */}
                        <AppLayer name="dialog">
                            {/* Unsaved changes dialog */}
                            {pendingAction && (
                                <ConfirmDialog
                                    title="Unsaved Changes"
                                    message={`"${documentName}" has unsaved changes. Discard and continue?`}
                                    confirmLabel="Discard"
                                    cancelLabel="Cancel"
                                    destructive
                                    onConfirm={handleDiscardAndProceed}
                                    onCancel={handleCancelPending}
                                />
                            )}

                            {/* Another machine has the document open (useDocumentOwner). */}
                            {documentOwner.prompt && (
                                <ConfirmDialog
                                    title={documentOwner.prompt.title}
                                    message={documentOwner.prompt.message}
                                    confirmLabel={documentOwner.prompt.confirmLabel}
                                    cancelLabel={documentOwner.prompt.cancelLabel}
                                    destructive={documentOwner.prompt.destructive}
                                    enterConfirms={!documentOwner.prompt.destructive}
                                    onConfirm={documentOwner.prompt.onConfirm}
                                    onCancel={documentOwner.prompt.onCancel}
                                />
                            )}

                            {/* Right-click "Export Image..." modal */}
                            {exportModalNodeId && (() => {
                                const node = graphRef.current.nodes.find(n => n.id === exportModalNodeId)
                                const def = node ? getNodeRegistry().get(node.type) : undefined
                                const sourceLabel = def?.displayName ? `From: ${def.displayName}` : undefined
                                return (
                                    <ExportModal
                                        sourceLabel={sourceLabel}
                                        onCancel={closeExportModal}
                                        onExport={(format: ExportFormat, quality: number) => {
                                            confirmExportModal(format, quality)
                                        }}
                                    />
                                )
                            })()}

                            {/* Settings overlay */}
                            {(overlay === "settings" || overlay === "settings-account") && (
                                <SettingsOverlay
                                    onClose={() => setOverlay(null)}
                                    auth={{ authState, onSignedIn: handleSignedIn, onSignOut: handleSignOut }}
                                    initialSection={overlay === "settings-account" ? "account" : undefined}
                                />
                            )}

                            {/* About dialog */}
                            {overlay === "about" && (
                                <AboutDialog
                                    onClose={() => setOverlay(null)}
                                    onCheckForUpdates={updatesItself() ? handleCheckForUpdates : undefined}
                                />
                            )}

                            {/* #281 document-trust prompt (opened code-bearing doc, untrusted). */}
                            <DocumentTrustDialog show={showTrustPrompt} onTrust={trustDocument} onDecline={declineTrust} />
                        </AppLayer>

                        {/* Passive notices: the notification stack under the
                            top-right tool pill, the progress toasts at the bottom
                            right. Above the dialogs, below what the person opened. */}
                        <FeedbackBridge deskRef={feedbackRef} />
                        <AppLayer name="notice">
                            {!uiHidden && <NotificationArea />}
                            {!uiHidden && <ProgressToasts />}
                        </AppLayer>

                        {/* Crash recovery, above the notices on purpose: the first
                            question at launch, and no toast may cover it. */}
                        <AppLayer name="recovery">
                            {showCrashRecovery && (
                                <ConfirmDialog
                                    title={RECOVER_DOCUMENT_TITLE}
                                    message={`Magerie didn’t shut down cleanly. You can restore ${recoveryDocLabel}.`}
                                    confirmLabel="Restore"
                                    cancelLabel="Dismiss"
                                    onConfirm={handleCrashRecover}
                                    onCancel={handleCrashDismiss}
                                />
                            )}
                        </AppLayer>

                        {/* The Action Bar drag ghost: follows an internal brush drag, on top. */}
                        <AppLayer name="drag">
                            <InternalDragGhost />
                        </AppLayer>

                        <UpdateReadyNotifier />
                        <BoardNotifiers recoveryGaps={recoveryGaps} filePath={filePath} onSaveAs={handleSaveDocumentAs} />
                        <DraftFailureNotifier hasDocument={docHandle !== null} onSave={handleSaveDocument} />
                        <AgentConnectNotifier />

                        {/* A3 bridge nudge: signed-out installs lose auto-updates
                            at the A4 flip. Renders null when signed in. */}
                        <SignInNudgeBridge
                            authState={authState}
                            onOpenSettings={() => setOverlay("settings-account")}
                        />
                        <AgentLineTip />
                    </AppOverlayProvider>
                    </ContextMenuProvider>
                    </SettingsTooltipProvider>
                    </NotificationProvider>
                    </ThemedRoot>
                    </Inspector>
                    </UserLibraryProvider>
                    </MalProvider>
                </DocumentProvider>
                </InternalDragProvider>
                </SettingsKeybindingsProvider>
            </CommandProvider>
            </ThemeResolver>
        </>
    )
}

/** What the binary boots. SettingsProvider wraps App rather than rendering
 *  inside it, so SettingsBridge fills the ref before App's callbacks write
 *  settings. */
export function AppRoot() {
    return <ErrorBoundary><SettingsProvider><App /></SettingsProvider></ErrorBoundary>
}
