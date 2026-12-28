// The board below the titlebar: NodeGraph and the tool UI around it. App
// owns document, session and auth state and passes it down; nothing here
// reaches back into App.

import { MESH_LIGHTS, MESH_LIGHT_GROUP_LABEL, MESH_PIXELS_LABEL, MESH_SHADING_ROWS, meshViewLook, setMeshViewLook } from "../mesh"
import React, { useState, useCallback, useMemo, useRef, useEffect } from "react"
import { Text } from "../primitives"
import { useContextMenu } from "../components"
import { PaintToolbar, TitleBar, TITLEBAR_HEIGHT, TITLEBAR_PILLS_BOTTOM } from "../panels"
import { LassoToolbar, type LassoMode } from "../lasso"
import { resolveShapeTextureForNative, subscribeBrushTextureRecoveries } from "../canvas"
import type { DesignTool } from "../components"
import type { MenuItemOrSeparator } from "../components"
import type { PlaybackStore } from "../pipeline"
import { NodeGraph, useGraphActions, timeBoardCommit, setRecordedBrushPath, getThumbnailVersion, bumpImageHistoryEpoch, isInImagePortId, resolvePickerBrushThumbnail, forgetRemovedBrushNodes } from "../node-graph"
import type { ActionBarData, BrushSlotSnapshot } from "../action-bar"
import { hexToRgb } from "../utils"
import type { Graph, GraphNode, NodeGraphAction, GraphCommandBridge, ContextMenuItem, TextToolDefaults } from "../node-graph"
import type { ToolMode, ActiveTool, BoardView } from "../document"
import { isBrushToolMode } from "../document"
import type { BrushSettings } from "../brush"
import type { RecordPaintDoor } from "../record"
import { createPortal, flushSync } from "../reconciler"
import type { Element } from "../magerie"
import { PAINT_TOOLS, paintToolFor, PAINT_TOOL_BLEND, PAINT_TOOL_LAUNCH_PRESET, makeDefaultPaintToolSettings, resyncNodeBoundToolSettings, liftGlobalColor, pickColorWithEyedropper, parseEyedropperHex, type PaintTool } from "../paint-tool-contract"
import { useBrushPreferences, setInterimBrushSettings, clearInterimBrushSettings, nudgeBrushSize, useBrushSettingsSource } from "../brush"
import { useMalOptional } from "../mal"
import { getMalBrushPresets, dedupeMalAgainstGraph } from "../brush-library"
import { refToString, resolveAssetRefToPath, assetIdFromRef } from "../assets"
import type { AssetRef } from "../assets"
import { resolveLibraryRef, buildDocumentAssetRegistry, extractBlobToTemp } from "../library"
import { useBrushLibrary, presetToBrushSettings, brushNodeParamsToBrushSettings, brushNodeToPreset, brushNodesPresetKey, resolveSlotBrush, hydrateBrushNodeFromConnections } from "../brush-library"
import type { BrushPreset } from "../brush-library"
import type { BrushNodeParams } from "../document"
import type { VectorPathStyle } from "../graph-model"
import { getNodeRegistry, initializeLayers, setJavaScriptRuntimeErrorSink } from "../nodes"
import { useGenerationStatuses } from "./useGenerationStatuses"
import { effectiveDesignToolFor } from "./designTool"
import { shaderSourceMenuItems } from "./shaderSourceFile"
import { sheetFileMenuItems } from "./sheetFile"
import { useUndoRedoGraphReset } from "./useUndoRedoGraphReset"
import { useBoardGraphSwap } from "./useBoardGraphSwap"
import { useHistoryWalk } from "./useHistoryWalk"
import { useRemovedModels } from "./useRemovedModels"
import type { DocumentModels } from "./types"
import { usePaintRecall } from "./usePaintRecall"
import { useToolDefaultsUndo } from "./useToolDefaultsUndo"
import { useBrushShapeTextures } from "./useBrushShapeTextures"
import { useSettings, loadSettings, boardAids } from "../settings"
import { useDocumentOptional } from "../context"
import { appendedBy, type ActionLog } from "../actions"
import { ownUndo, ownRedo, ownCan, type OwnStepBoard, type OwnStepOutcome } from "../mcp"
/**
 * Playback-hot values (textures, driven params, time) flow through the
 * PlaybackStore with per-node subscriptions, so this component does NOT
 * re-render on playback ticks.
 */
export interface GraphContentAreaProps {
    /** Remounts the inner NodeGraph while the tool UI around it stays. */
    documentKey: number
    /** Bumped only when another document replaces this one, never by subgraph
     *  navigation. */
    documentSwitchKey: number
    graph: Graph
    playbackStore: PlaybackStore
    isPlaying: boolean
    showBrushPanel: boolean
    /** The 3D editor's Paint tool is on: the brush bar draws into this host,
     *  over the editor (MeshEditorProps.onBrushBarHost), whatever the board's
     *  tool. */
    brushBarHost?: Element | null
    activeTool: ActiveTool
    /** Guarded App-side: paint tools need a brush preset. */
    onActivateTool: (tool: ActiveTool) => void
    /** Hex; brush colour and pen/vector stroke. */
    currentColor: string
    onColorChange: (hex: string) => void
    penSize: number
    vectorStyle: VectorPathStyle
    /** Records a committed vector style as the next shape's default. */
    onVectorStyleChange: (style: VectorPathStyle) => void
    /** Each toolbar edit updates these. */
    textToolDefaults: TextToolDefaults
    onTextToolDefaultsChange: (patch: Partial<TextToolDefaults>) => void
    laserColor: string
    laserSize: number
    /** Hide UI (#848): the titlebar is down, so the board's top inset is 0. */
    uiHidden: boolean
    onToggleUIHidden: () => void
    selectedDesignTool: DesignTool
    onDesignToolChange: (tool: DesignTool) => void
    onAction: (action: NodeGraphAction) => void
    onActionApplied: (action: NodeGraphAction, newGraph: Graph) => void
    onGraphReset: (graph: Graph) => void
    graphUndoRef: React.MutableRefObject<(() => OwnStepOutcome | void) | null>
    graphRedoRef: React.MutableRefObject<(() => OwnStepOutcome | void) | null>
    /** Live undo/redo availability (MCP undo_redo). */
    graphUndoStateRef: React.MutableRefObject<(() => { canUndo: boolean; canRedo: boolean }) | null>
    /** The subgraph path's node ids, outermost first ([] = Main Board). The
     *  history records it on every step. */
    getHistoryLevel: () => readonly string[]
    /** Undo / redo go to a step's level first. */
    goToHistoryLevel: (level: readonly string[]) => boolean
    markGraphSavedRef: React.MutableRefObject<(() => void) | null>
    /** The save's asset GC keeps what this history can still restore. */
    historyLogRef: React.MutableRefObject<ActionLog | null>
    /** Lets the board free the model of a node nothing can bring back
     *  (useRemovedModels); absent, removed nodes keep theirs. */
    documentModels?: DocumentModels
    onUndoRedoDirtySync: (isDirty: boolean) => void
    dispatchGraphActionRef: React.MutableRefObject<((action: NodeGraphAction) => void) | null>
    onBridgeReady: (bridge: GraphCommandBridge | null) => void
    setNodeInstanceState: (nodeId: string, key: string, value: unknown) => void
    getNodeInstanceState: <T>(nodeId: string, key: string) => T | undefined
    /** Keeps isPlaying true; only the timer stops. */
    suspendTick: () => void
    resumeTick: () => void
    isPlayingRef: React.MutableRefObject<boolean>
    setToolModeRef: React.MutableRefObject<((mode: ToolMode) => void) | null>
    toolModeReadRef: React.MutableRefObject<ToolMode>
    toggleBrushPanelRef: React.MutableRefObject<(() => void) | null>
    brushSizeUpRef: React.MutableRefObject<(() => void) | null>
    brushSizeDownRef: React.MutableRefObject<(() => void) | null>
    eyedropperRef: React.MutableRefObject<(() => void) | null>
    /** Set here: a colour picked off a model in the 3D editor ("#rrggbb") becomes the brush colour. */
    pickedColorRef: React.MutableRefObject<((hex: string) => void) | null>
    /** NodeGraph sets it, the TitleBar swatch reads it. */
    colorDropApiRef: React.MutableRefObject<import("../node-graph").ColorDropApi | null>
    /** From an old document's workspace.brushSlots; a read-only seed. */
    initialBrushSlotIds?: (string | null)[]
    /** Set by the board: what paints (tool, colour, each tool's brush), for
     *  a take to keep and its replay to put back. */
    paintDoorRef?: React.MutableRefObject<RecordPaintDoor | null>
    /** usePipeline().nodeErrors: the board marks each failing node and what
     *  follows it (#881). */
    nodeErrors?: ReadonlyMap<string, string>
    onEnterSubgraph?: (nodeId: string) => void
    /** Opens a Mesh node in the 3D editor: a double-click on it, or Edit Mesh
     *  in its right-click menu. */
    onEditMesh?: (node: GraphNode) => void
    /** Export glb... in a Mesh node's right-click menu. */
    onExportMesh?: (nodeId: string) => void
    /** Opens a Scene node in the Scene editor: a double-click on it, or
     *  Open Scene in its right-click menu. */
    onEditScene?: (node: GraphNode) => void
    /** Opens an Effect node in the Effect editor: a double-click on it, or
     *  Open Effect in its right-click menu. */
    onEditEffect?: (node: GraphNode) => void
    /** From a subgraph exit; skips the auto-frame. */
    restoredViewport?: { x: number; y: number; scale: number }
    /** The Main Board opens on it instead of fitting. Passed only while the
     *  Main Board is shown. */
    openedView?: BoardView
    /** On crossing zero <-> non-zero presets, so the tools pill can disable
     *  the paint tools. */
    onBrushAvailabilityChange?: (hasAny: boolean) => void
    /** Modal state lives in App, above NodeGraph's transforms. */
    onRequestExport: (nodeId: string) => void
    onRequestCopyImage: (nodeId: string) => void
    /** Copy as OJPlay Code on the board's menus; null: the whole board. */
    onRequestCopyOJPlayCode?: (selection: readonly string[] | null) => void
    lassoTransformActive: boolean
    /** Re-click while active commits; a click while idle enters. */
    onLassoTransformToggle: () => void
    /** Esc: cancel, restoring the source pixels. */
    onLassoTransformCancel: () => void
    /** Enter: commit, baking the transform into the layer. */
    onLassoTransformCommit: () => void
    /** NodeGraph reads it when lassoTransformActive turns false, to cancel or
     *  commit. */
    getLassoTransformExitIntent: () => "cancel" | "commit"
    /** A pixel paste enters Transform mode (lasso active) so the pixels arrive
     *  floating. */
    onRequestFloatingPaste: () => void
    /** App gates the Transform button and Cmd+T on it. */
    onLassoSelectionExistsChange: (hasSelection: boolean) => void
    lassoSelectionExists: boolean
    /** Only NodeGraph's standalone fallback (tests, examples) fires it: in the
     *  app the Action Bar goes through onActionBarChange. */
    onWorkspaceDirty?: () => void
    /** Changes on document open and subgraph enter/exit only. */
    initialActionBar?: ActionBarData
    /** Root: the workspace. Subgraph: the sidecar, on exit. */
    onActionBarChange?: (bar: ActionBarData) => void
}

import type { NodeGraphProps } from "../node-graph"
interface NodeGraphWithContextMenuProps extends Omit<NodeGraphProps, "onOpenContextMenu"> {
    /** Omitted hides the Export Image item. */
    onRequestExport?: (nodeId: string) => void
    /** Omitted hides the Copy Image item. */
    onRequestCopyImage?: (nodeId: string) => void
    /** Omitted hides Copy as OJPlay Code. null: the whole board. */
    onRequestCopyOJPlayCode?: (selection: readonly string[] | null) => void
    /** Opens a Mesh node in the 3D editor: a double-click on it, or Edit
     *  Mesh in its menu. Omitted: neither. */
    onEditMesh?: (node: GraphNode) => void
    onExportMesh?: (nodeId: string) => void
    /** Opens a Scene node in the Scene editor: a double-click, or Open
     *  Scene in its menu. Omitted: neither. */
    onEditScene?: (node: GraphNode) => void
    /** Opens an Effect node in the Effect editor: a double-click, or Open
     *  Effect in its menu. Omitted: neither. */
    onEditEffect?: (node: GraphNode) => void
}

/** Adds the app's per-node items (Export Image, Copy Image, the Shader node's
 *  .sl items, Edit Mesh) to NodeGraph's menu, and a Mesh node's double-click.
 *  Exported for tests that pin the real menu. */
export const NodeGraphWithContextMenu = React.memo(function NodeGraphWithContextMenu({ onRequestExport, onRequestCopyImage, onRequestCopyOJPlayCode, onEditMesh, onExportMesh, onEditScene, onEditEffect, ...props }: NodeGraphWithContextMenuProps) {
    const { openContextMenu } = useContextMenu()
    const { settings, updateSettings } = useSettings()

    // Paste GLSL commits through the board's action stream, so it is one
    // undoable change. A board with no onAction gets no Paste GLSL.
    const onActionRef = useRef(props.onAction)
    onActionRef.current = props.onAction
    const canCommit = !!props.onAction
    const commitShaderCode = useCallback((nodeId: string, code: string) => {
        onActionRef.current?.({ type: "paramChange", nodeId, paramKey: "code", value: code, interim: false })
    }, [])

    const handleOpenContextMenu = useCallback((items: ContextMenuItem[], position: { x: number; y: number }) => {
        const menuItems: MenuItemOrSeparator[] = items.map(item => {
            if ("separator" in item) return { separator: true as const }
            if ("stepper" in item) return {
                stepper: true as const,
                id: item.id,
                label: item.label,
                value: item.value,
                min: item.min,
                max: item.max,
                step: item.step,
                onChange: item.onChange,
            }
            if ("submenu" in item) return {
                label: item.label,
                disabled: item.disabled,
                submenu: item.submenu.map(s => ({ label: s.label, checked: s.checked, onSelect: s.onSelect })),
            }
            return {
                label: item.label,
                onSelect: item.onSelect,
                disabled: item.disabled,
                shortcut: item.shortcut,
                icon: item.icon,
                checked: item.checked,
            }
        })
        openContextMenu(menuItems, position)
    }, [openContextMenu])

    const nodeConfig = useMemo(() => ({
        ...props.config,
        onNodeDoubleClick: (node: GraphNode) => {
            if ((node.type === "mesh" || node.type === "skeleton") && onEditMesh) {
                onEditMesh(node)
                return true
            }
            if (node.type === "scene" && onEditScene) {
                onEditScene(node)
                return true
            }
            if (node.type === "effect" && onEditEffect) {
                onEditEffect(node)
                return true
            }
            return props.config?.onNodeDoubleClick?.(node) ?? false
        },
        getNodeContextMenu: (node: GraphNode, selection: { nodeIds: Set<string>; connectionIds: Set<string> }) => {
            const extra: ContextMenuItem[] = []

            // The Export node has no outputs: its own button is the equivalent.
            if (onRequestExport) {
                const def = getNodeRegistry().get(node.type)
                const hasImageOutput = def?.ports.outputs.some(p => p.type === "image") ?? false
                if (hasImageOutput) {
                    const nodeId = node.id
                    extra.push({
                        id: "export-image",
                        label: "Export Image...",
                        onSelect: () => onRequestExport(nodeId),
                    })
                }
            }
            if (node.type === "mesh" && onEditMesh) {
                extra.push({ id: "edit-mesh", label: "Edit Mesh", onSelect: () => onEditMesh(node) })
            }
            if (node.type === "skeleton" && onEditMesh) {
                extra.push({ id: "edit-skeleton", label: "Edit Skeleton", onSelect: () => onEditMesh(node) })
            }
            if (node.type === "mesh" && onExportMesh) {
                const nodeId = node.id
                extra.push({ id: "export-glb", label: "Export glb...", onSelect: () => onExportMesh(nodeId) })
            }
            if (node.type === "mesh") {
                // The preview's look, shared with the 3D editor's View menu.
                const nodeId = node.id
                const look = meshViewLook(nodeId)
                for (const row of MESH_SHADING_ROWS.filter(r => !r.rigOnly)) {
                    extra.push({ id: `mesh-shading-${row.shading}`, label: row.label, checked: look.shading === row.shading, onSelect: () => setMeshViewLook(nodeId, { shading: row.shading }) })
                }
                extra.push({ id: "mesh-pixels", label: MESH_PIXELS_LABEL, checked: look.pixels, onSelect: () => setMeshViewLook(nodeId, { pixels: !look.pixels }) })
                extra.push({
                    id: "mesh-light", label: MESH_LIGHT_GROUP_LABEL,
                    submenu: MESH_LIGHTS.map(row => ({ id: `mesh-light-${row.id}`, label: row.label, checked: look.light === row.id, onSelect: () => setMeshViewLook(nodeId, { light: row.id }) })),
                })
            }
            if (node.type === "scene" && onEditScene) {
                extra.push({ id: "open-scene", label: "Open Scene", onSelect: () => onEditScene(node) })
            }
            if (node.type === "effect" && onEditEffect) {
                extra.push({ id: "open-effect", label: "Open Effect", onSelect: () => onEditEffect(node) })
            }
            extra.push(...shaderSourceMenuItems(node, canCommit ? commitShaderCode : undefined))
            extra.push(...sheetFileMenuItems(node))

            if (onRequestCopyOJPlayCode) {
                // The selection when the node is in it, else the node.
                const ids = selection.nodeIds.has(node.id) ? [...selection.nodeIds] : [node.id]
                extra.push({
                    id: "copy-ojplay-code",
                    label: "Copy as OJPlay Code",
                    onSelect: () => onRequestCopyOJPlayCode(ids),
                })
            }
            if (node.type === "image" && onRequestCopyImage) {
                const nodeId = node.id
                extra.push({
                    id: "copy-image",
                    label: "Copy Image",
                    onSelect: () => onRequestCopyImage(nodeId),
                })
            }
            if (node.type === "text") {
                extra.push({ separator: true })
                extra.push({
                    stepper: true,
                    id: "code-font-size",
                    label: "Font Size",
                    value: settings.codeFontSize,
                    min: 8,
                    max: 32,
                    step: 1,
                    onChange: (v: number) => updateSettings({ codeFontSize: v }),
                })
            }
            const configItems = props.config?.getNodeContextMenu?.(node, selection)
            return configItems ? [...extra, ...configItems] : extra.length > 0 ? extra : null
        },
        getBackgroundContextMenu: (worldPosition: { x: number; y: number }) => {
            const configItems = props.config?.getBackgroundContextMenu?.(worldPosition) ?? null
            if (!onRequestCopyOJPlayCode) return configItems
            const copy: ContextMenuItem[] = [
                { separator: true },
                { id: "copy-ojplay-code", label: "Copy as OJPlay Code", onSelect: () => onRequestCopyOJPlayCode(null) },
            ]
            return configItems ? [...configItems, ...copy] : copy
        },
    }), [props.config, settings.codeFontSize, updateSettings, onRequestExport, onRequestCopyImage, onRequestCopyOJPlayCode, onEditMesh, onExportMesh, onEditScene, onEditEffect, canCommit, commitShaderCode])

    const { rulersVisible, pixelGridVisible } = settings
    const aids = useMemo(() => boardAids({ rulersVisible, pixelGridVisible }), [rulersVisible, pixelGridVisible])
    return <NodeGraph {...props} config={nodeConfig} onOpenContextMenu={handleOpenContextMenu} codeFontSize={settings.codeFontSize} gridSnapEnabled={settings.gridSnapEnabled} boardAids={aids} animateTransitions={settings.animateTransitions ?? true} glideSeconds={settings.glideSeconds ?? 1} glideStyle={settings.glideStyle ?? "fly"} glideFit={settings.glideFit ?? "margin"} gridSize={settings.gridSize} gridMajorEvery={settings.gridMajorEvery} hideOtherNodesWhilePainting={settings.hideOtherNodesWhilePainting} brushShapeCursor={settings.brushShapeCursor !== false} strokeSettle />
})

/** In place, or drawn into `host` (the 3D editor's brush bar host). */
function inHost(host: Element | null | undefined, element: React.ReactElement): React.ReactNode {
    return host ? createPortal(element, host) : element
}

export const GraphContentArea = React.memo(function GraphContentArea({
    documentKey,
    documentSwitchKey,
    graph: initialGraph,
    playbackStore,
    isPlaying,
    showBrushPanel,
    brushBarHost,
    activeTool,
    onActivateTool,
    currentColor,
    onColorChange,
    penSize,
    vectorStyle,
    onVectorStyleChange,
    textToolDefaults,
    onTextToolDefaultsChange,
    laserColor,
    laserSize,
    uiHidden,
    onToggleUIHidden,
    selectedDesignTool,
    onDesignToolChange,
    onAction,
    onActionApplied,
    onGraphReset,
    graphUndoRef,
    graphRedoRef,
    graphUndoStateRef,
    getHistoryLevel,
    goToHistoryLevel,
    markGraphSavedRef,
    historyLogRef,
    documentModels,
    dispatchGraphActionRef,
    onUndoRedoDirtySync,
    onBridgeReady,
    setNodeInstanceState,
    getNodeInstanceState,
    suspendTick,
    resumeTick,
    isPlayingRef,
    setToolModeRef: setToolModeRefProp,
    toolModeReadRef: toolModeReadRefProp,
    toggleBrushPanelRef: toggleBrushPanelRefProp,
    brushSizeUpRef: brushSizeUpRefProp,
    brushSizeDownRef: brushSizeDownRefProp,
    eyedropperRef: eyedropperRefProp,
    pickedColorRef: pickedColorRefProp,
    colorDropApiRef: colorDropApiRefProp,
    initialBrushSlotIds,
    paintDoorRef: paintDoorRefProp,
    nodeErrors,
    onEnterSubgraph,
    onEditMesh,
    onExportMesh,
    onEditScene,
    onEditEffect,
    restoredViewport: restoredViewportProp,
    openedView,
    onBrushAvailabilityChange,
    onRequestExport,
    onRequestCopyImage,
    onRequestCopyOJPlayCode,
    lassoTransformActive,
    onLassoTransformToggle,
    onLassoTransformCancel,
    onLassoTransformCommit,
    getLassoTransformExitIntent,
    onRequestFloatingPaste,
    onLassoSelectionExistsChange,
    lassoSelectionExists,
    onWorkspaceDirty,
    initialActionBar,
    onActionBarChange,
}: GraphContentAreaProps) {
    // Derived, never stored: it cannot drift from the tool pill.
    const toolMode: ToolMode = isBrushToolMode(activeTool) ? activeTool : "select"
    const toolModeRef = useRef(toolMode)
    toolModeRef.current = toolMode
    const currentColorRef = useRef(currentColor)
    currentColorRef.current = currentColor

    // Mirrors the executor's runtime errors per JavaScript node into state, so
    // the CodeNode strip shows setup / onFrame / draw failures.
    const [jsRuntimeErrors, setJsRuntimeErrors] = useState<ReadonlyMap<string, string>>(() => new Map())
    useEffect(() => {
        setJavaScriptRuntimeErrorSink((nodeId, message) => {
            setJsRuntimeErrors(prev => {
                if ((prev.get(nodeId) ?? null) === message) return prev
                const next = new Map(prev)
                if (message === null) next.delete(nodeId)
                else next.set(nodeId, message)
                return next
            })
        })
        return () => setJavaScriptRuntimeErrorSink(null)
    }, [])

    const genStatuses = useGenerationStatuses()

    const [thumbnailVersion, setThumbnailVersion] = useState(0)
    // A shape or grain loaded after failing re-keys the live thumbnails (#901).
    useEffect(() => subscribeBrushTextureRecoveries(() => setThumbnailVersion(v => v + 1)), [])
    const prevToolModeRef = useRef(toolMode)
    useEffect(() => {
        const wasPaint = isBrushToolMode(prevToolModeRef.current)
        const isPaint = isBrushToolMode(toolMode)
        if (wasPaint && !isPaint) {
            setThumbnailVersion(v => v + 1)
        }
        prevToolModeRef.current = toolMode
    }, [toolMode])

    // While a paint tool is active the DesignToolbar shows no selection and the
    // design overlays are off.
    const effectiveDesignTool: DesignTool | null = effectiveDesignToolFor(toolMode, selectedDesignTool)

    // No preset ships: without a restored slot this starts empty and a later
    // effect promotes the first available preset.
    const initialPresetId = initialBrushSlotIds?.find((id): id is string => !!id) ?? ""
    const [lassoMode, setLassoMode] = useState<LassoMode>("freeform")
    const [toolSettings, setToolSettings] = useState<Record<PaintTool, BrushSettings>>(makeDefaultPaintToolSettings)
    const [toolPresetIds, setToolPresetIds] = useState<Record<PaintTool, string>>(() => ({
        brush: initialPresetId,
        eraser: initialPresetId,
        // Empty, so the promotion below seeds it with its own launch brush.
        smudge: "",
        clone: initialPresetId,
        heal: initialPresetId,
        spot: initialPresetId,
    }))
    // The only write path, so the per-tool blendMode is never skipped.
    const updateToolSettings = useCallback((tool: PaintTool, update: (prev: BrushSettings) => BrushSettings) => {
        setToolSettings(prev => ({ ...prev, [tool]: { ...update(prev[tool]), ...PAINT_TOOL_BLEND[tool] } }))
    }, [])

    const brushPreferences = useBrushPreferences()

    const handlePartialBrushSettingsChange = useCallback((partial: Partial<BrushSettings>) => {
        // A commit closes any interim slider gesture.
        clearInterimBrushSettings()
        const rest = liftGlobalColor(partial, onColorChange)
        if (rest) updateToolSettings(paintToolFor(toolModeRef.current), prev => ({ ...prev, ...rest }))
    }, [updateToolSettings, onColorChange])
    const handlePickColor = useCallback((color: { r: number; g: number; b: number }) => {
        handlePartialBrushSettingsChange({ color })
    }, [handlePartialBrushSettingsChange])

    // Slider moves go to the interim store only: React state re-rendered the
    // whole app tree per move.
    const handleBrushSettingsInterim = useCallback((partial: Partial<BrushSettings>) => {
        setInterimBrushSettings(partial)
    }, [])

    // Action Bar node-group recall switches to the Pointer tool for selection
    // clarity (#256).
    const handleActivatePointerTool = useCallback(() => {
        onActivateTool("pointer")
    }, [onActivateTool])

    const handleActivateLassoTool = useCallback(() => {
        onActivateTool("lasso")
    }, [onActivateTool])

    // Filled once brushLibrary exists, below.
    const brushLibraryPresetsRef = useRef<BrushPreset[]>([])

    // Null when the node is gone.
    const resolveNodeBrushSettings = useCallback((nodeId: string): BrushSettings | null => {
        const node = managedNodesRef.current.find(n => n.id === nodeId)
        if (!node) return null
        return hydrateBrushNodeFromConnections(
            nodeId,
            node.params as unknown as BrushNodeParams,
            managedConnectionsRef.current,
            from => playbackStoreRef.current?.getSnapshot().nodeOutputTextures.get(from),
        )
    }, [])

    // Each paint tool has its own preset slot and settings: picking while
    // erasing changes the eraser without leaving it.
    const handlePresetChange = useCallback((presetId: string, pickerSettings?: Partial<BrushSettings>, forTool?: ToolMode) => {
        const tool = paintToolFor(forTool ?? toolModeRef.current)
        const setTargetSettings = (update: (prev: BrushSettings) => BrushSettings) =>
            updateToolSettings(tool, update)

        setToolPresetIds(prev => ({ ...prev, [tool]: presetId }))

        if (presetId.startsWith("node:")) {
            const settings = resolveNodeBrushSettings(presetId.slice(5))
            if (!settings) return // node deleted
            setTargetSettings(prev => ({
                ...settings,
                size: prev.size,
                color: prev.color,
                opacity: prev.opacity,
            }))
            return
        }

        const libraryPreset = brushLibraryPresetsRef.current.find(p => p.id === presetId)
        if (libraryPreset) {
            setTargetSettings(prev => presetToBrushSettings(
                libraryPreset,
                prev.size,
                prev.color,
                prev.opacity,
            ))
            return
        }

        if (pickerSettings) {
            setTargetSettings(prev => ({
                ...prev,
                shapeTexturePath: undefined,
                shapeTextureId: undefined,
                rotationMode: undefined,
                rotation: undefined,
                ...pickerSettings,
                size: pickerSettings.size ?? prev.size,
                color: prev.color,
                opacity: pickerSettings.opacity ?? prev.opacity,
            }))
        }
    }, [updateToolSettings, resolveNodeBrushSettings])

    // What the brush engine and the sliders see. blendMode picks the stamp path
    // (erase = destination-out, smudge = in-place sample-and-blend); colour
    // comes from the global, over the per-tool slot.
    const effectiveBrushSettings = useMemo<BrushSettings>(() => {
        const tool = paintToolFor(toolMode)
        return { ...toolSettings[tool], color: hexToRgb(currentColor), ...PAINT_TOOL_BLEND[tool] }
    }, [toolMode, toolSettings, currentColor])
    // The board gets them as a source, not a prop (#912): a [ / ] press is a
    // settings change per key repeat, and a new object each time re-rendered
    // the whole board (~28 ms a press). The ring subscribes; painting reads
    // them when a stroke starts. The toolbar shows them, so it keeps the prop.
    const brushSettingsSource = useBrushSettingsSource(effectiveBrushSettings)

    const effectiveActivePresetId = toolPresetIds[paintToolFor(toolMode)]

    // Kept for keybinding init: commands call setActiveTool directly, so the
    // setter is a no-op.
    const showBrushPanelRef = useRef(showBrushPanel)
    showBrushPanelRef.current = showBrushPanel
    toolModeReadRefProp.current = toolMode
    setToolModeRefProp.current = () => {}
    // A second B toggles the Brushes picker; inert while the toolbar isn't
    // mounted.
    const brushPickerToggleRef = useRef<(() => void) | null>(null)
    toggleBrushPanelRefProp.current = () => { brushPickerToggleRef.current?.() }

    const toolSettingsRef = useRef(toolSettings)
    toolSettingsRef.current = toolSettings
    const toolPresetIdsRef = useRef(toolPresetIds)
    toolPresetIdsRef.current = toolPresetIds
    // Record Mode's door to what paints: the take keeps it at Record, its
    // replay puts it back at every play from 0 (record/RecordPaintDoor).
    const paintInputsRef = useRef({ activeTool, currentColor, onActivateTool, onColorChange })
    paintInputsRef.current = { activeTool, currentColor, onActivateTool, onColorChange }
    const [paintDoor] = useState((): RecordPaintDoor => ({
        get: () => ({
            tool: paintInputsRef.current.activeTool,
            color: paintInputsRef.current.currentColor,
            tools: Object.fromEntries(PAINT_TOOLS.map((t) => [t, { presetId: toolPresetIdsRef.current[t], settings: { ...toolSettingsRef.current[t] } as Record<string, unknown> }])),
        }),
        set: (state) => flushSync(() => {
            const named = PAINT_TOOLS.filter((t) => state.tools[t])
            clearInterimBrushSettings()
            if (named.length > 0) {
                setToolPresetIds((prev) => {
                    const next = { ...prev }
                    for (const t of named) next[t] = state.tools[t].presetId
                    return next
                })
                setToolSettings((prev) => {
                    const next = { ...prev }
                    for (const t of named) next[t] = { ...(state.tools[t].settings as unknown as BrushSettings), ...PAINT_TOOL_BLEND[t] }
                    return next
                })
            }
            paintInputsRef.current.onColorChange(state.color)
            paintInputsRef.current.onActivateTool(state.tool as ActiveTool)
        }),
    }))
    if (paintDoorRefProp) paintDoorRefProp.current = paintDoor
    useEffect(() => () => {
        if (paintDoorRefProp?.current === paintDoor) paintDoorRefProp.current = null
    }, [paintDoorRefProp, paintDoor])
    const brushPreferencesRef = useRef(brushPreferences)
    brushPreferencesRef.current = brushPreferences
    // A brush-slot snapshot's texture ref as a loadable path: `assets/<id>` from
    // this document's BlobStore (the document registry's temp dir and naming),
    // `mal:<id>` from MAL.
    const docContext = useDocumentOptional()
    const docHandleRef = useRef(docContext?.handle ?? null)
    docHandleRef.current = docContext?.handle ?? null
    const snapshotBlobPathsRef = useRef(new Map<string, string>())
    const snapshotTexturePath = useCallback((ref: string): string | null => {
        const assetId = assetIdFromRef(ref)
        if (assetId) {
            const handle = docHandleRef.current
            if (!handle) return null
            return extractBlobToTemp(assetId, {
                handle,
                cache: snapshotBlobPathsRef.current,
                subdir: "magerie-doc",
                fileNameStrategy: id => id,
            })
        }
        return resolveAssetRefToPath(ref, {
            extractMalBlob: id => resolveLibraryRef({ kind: "mal", id })?.extractBlobToTemp(id) ?? null,
        })
    }, [])

    // Recalls a mal / userLib brush by assetRef, as handlePresetChange's node:
    // arm does (size, colour, opacity kept). Embedded refs never get here:
    // NodeGraph recalls them as node:<id> for live shape and grain. A User
    // Library slot's own snapshot wins, so it recalls the same on any machine.
    const applyBrushAsset = useCallback((assetRef: AssetRef, snapshot?: BrushSlotSnapshot, forTool?: ToolMode): boolean => {
        const brush = resolveSlotBrush(assetRef, snapshot, snapshotTexturePath)
        if (!brush) return false
        const { shapePath, grainPath } = brush
        const settings = brushNodeParamsToBrushSettings(brush.params)
        // The shape travels as a PATH, resolved through the shared cache at
        // stroke time, so no recall leaks a texture. Grain lives on the brush's
        // in-grain connection, not its params: without this it paints
        // grainless.
        if (shapePath) settings.shapeTexturePath = shapePath
        if (grainPath) settings.grainTexturePath = grainPath

        const tool = paintToolFor(forTool ?? toolModeRef.current)
        setToolPresetIds(prev => ({ ...prev, [tool]: refToString(assetRef) }))
        updateToolSettings(tool, prev => ({ ...settings, size: prev.size, color: prev.color, opacity: prev.opacity }))
        return true
    }, [updateToolSettings, snapshotTexturePath])

    // Action Bar recall (#256): color, brush and Omni Library brush slots load
    // into the active paint tool, and the highlight rings its brush.
    const paintRecall = usePaintRecall({
        toolMode,
        onActivateTool,
        activePresetId: effectiveActivePresetId,
        getColor: () => hexToRgb(currentColorRef.current),
        applyColor: color => handlePartialBrushSettingsChange({ color }),
        applyPreset: (presetId, tool) => handlePresetChange(presetId, undefined, tool),
        applyBrushAsset,
    })

    // The step rule (nextBrushSize) is shared with the demo recorder, so a clip
    // grows the brush as the app does. A press at the limit tells the size
    // slider rather than doing nothing.
    const nudgeSize = (dir: 1 | -1) => {
        const tool = paintToolFor(toolModeRef.current)
        // A bracket press ends any slider gesture, as a commit does.
        clearInterimBrushSettings()
        nudgeBrushSize(dir, toolSettingsRef.current[tool].size,
            step => updateToolSettings(tool, prev => ({ ...prev, size: step(prev.size) })))
    }
    brushSizeUpRefProp.current = () => nudgeSize(1)
    brushSizeDownRefProp.current = () => nudgeSize(-1)
    // Through the partial-settings sink: effectiveBrushSettings reads `color`
    // from the global, so a per-tool write would be lost.
    eyedropperRefProp.current = () => pickColorWithEyedropper(handlePartialBrushSettingsChange)
    pickedColorRefProp.current = (hex: string) => {
        const color = parseEyedropperHex(hex)
        if (color) handlePartialBrushSettingsChange({ color })
    }

    // Image-node wire lifecycle. Connecting `in-image` resets the layers to one
    // blank layer: upstream owns the canvas. Disconnecting resets them again, and
    // the new layer bootstraps from `snapshotTextureId`, freezing the last
    // upstream frame. Both resets bump the layer id, which keeps the native
    // canvas session in lockstep.
    const postApply = useCallback((action: NodeGraphAction, graph: Graph, priorGraph: Graph): Graph => {
        const replaceImageLayers = (graphIn: Graph, nodeId: string): Graph => {
            const node = graphIn.nodes.find(n => n.id === nodeId)
            if (!node || node.type !== "image") return graphIn
            // A locked image ignores its wire, so a reset would silently destroy
            // the painting.
            if ((node.params as { locked?: boolean })?.locked) return graphIn
            const { layers, activeLayerId } = initializeLayers()
            return {
                ...graphIn,
                nodes: graphIn.nodes.map(n =>
                    n.id === nodeId
                        ? { ...n, params: { ...n.params, layers, activeLayerId } }
                        : n
                ),
            }
        }
        if (action.type === "addConnection" || action.type === "replaceConnection" || action.type === "addNodeWithConnection") {
            const conn = action.connection
            if (isInImagePortId(conn.toPortId)) {
                graph = replaceImageLayers(graph, conn.toNodeId)
            }
        }
        // A removed brush takes its preview stroke and thumbnails along.
        forgetRemovedBrushNodes(action, priorGraph)
        if (action.type === "removeConnections") {
            const removedIds = new Set(action.connectionIds)
            const orphanedImageIds = new Set<string>()
            for (const c of priorGraph.connections) {
                if (!removedIds.has(c.id)) continue
                if (!isInImagePortId(c.toPortId)) continue
                orphanedImageIds.add(c.toNodeId)
            }
            for (const imgId of orphanedImageIds) {
                const stillWired = graph.connections.some(c =>
                    c.toNodeId === imgId && isInImagePortId(c.toPortId),
                )
                if (!stillWired) {
                    graph = replaceImageLayers(graph, imgId)
                    // A fresh history epoch: the scrubber reads a new timeline
                    // while pre-bake strokes stay undoable in the old one.
                    graph = bumpImageHistoryEpoch(graph, imgId)
                }
            }
        }

        // Clears filter refs on image layers so the "f" badge goes with the
        // deleted filter subgraph.
        if (action.type === "removeNodes") {
            const deletedIds = new Set(action.nodeIds)
            let modified = false
            const cleanedNodes = graph.nodes.map(n => {
                if (n.type !== "image") return n
                const layers = (n.params as Record<string, unknown>)?.layers as
                    Array<{ id: string; filterNodeId?: string }> | undefined
                if (!layers?.some(l => l.filterNodeId && deletedIds.has(l.filterNodeId))) return n
                modified = true
                return {
                    ...n,
                    params: {
                        ...n.params,
                        layers: layers.map(l =>
                            l.filterNodeId && deletedIds.has(l.filterNodeId)
                                ? { ...l, filterNodeId: undefined }
                                : l
                        ),
                    },
                }
            })
            if (modified) {
                graph = { ...graph, nodes: cleanedNodes }
            }
        }

        return graph
    }, [])

    const {
        graph: managedGraph,
        handleAction: historyHandleAction,
        undo,
        redo,
        getGraph: getManagedGraph,
        markSaved,
        setGraph,
        clearHistory,
        actionLog,
    } = useGraphActions(initialGraph, {
        onActionApplied,
        postApply,
        maxHistorySize: loadSettings().undoHistoryDepth ?? 100,
        getLevel: getHistoryLevel,
    })

    // The history follows a parent-graph swap (app/useBoardGraphSwap.ts).
    const graphForChild = useBoardGraphSwap({ documentKey, documentSwitchKey, incomingGraph: initialGraph, managedGraph, setGraph, clearHistory })
    useRemovedModels(actionLog, documentModels)

    const brushLibrary = useBrushLibrary({
        initialPresets: [],
        selectedPresetId: null,
    })

    // The picker shows only exported brushes, the Omni Library's source: a brush
    // is private until its Export toggle is on, and one inside a subgraph only
    // when re-exported through the chain. Null handle: getAllBrushes is
    // structural.
    const brushSourceNodes = useMemo(() => {
        return buildDocumentAssetRegistry(managedGraph, null).getAllBrushes()
    }, [managedGraph])

    // Ignores node moves but not renames: the preset name is node.label.
    const brushNodeKey = useMemo(() => brushNodesPresetKey(brushSourceNodes), [brushSourceNodes])
    const graphBrushPresets = useMemo(() => {
        return brushSourceNodes.map(n => brushNodeToPreset(n.id, n.params as unknown as BrushNodeParams, n.label))
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [brushNodeKey])

    // Brushes in un-entered subgraphs never mount a BrushNode, so their stroke
    // would never reach getBrushThumbnail() without this. One more render only
    // when a recorded path changed the thumbnails since this one (a BrushNode's
    // mount, such a brush): a pad stroke records its path before the commit
    // that shows it (#922).
    const renderedThumbnailsRef = useRef(0)
    renderedThumbnailsRef.current = getThumbnailVersion()
    useEffect(() => {
        for (const n of brushSourceNodes) {
            const stroke = (n.params as BrushNodeParams | undefined)?.previewStroke
            if (stroke && stroke.points && stroke.points.length >= 2) {
                setRecordedBrushPath(
                    n.id,
                    stroke.points,
                    stroke.aspect,
                    stroke.sizeRatio,
                    stroke.opacity ?? 1,
                    stroke.strokeId,
                )
            }
        }
        if (getThumbnailVersion() !== renderedThumbnailsRef.current) setThumbnailVersion(v => v + 1)
    // documentKey too: a document switch forgets every recorded stroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [brushSourceNodes, documentKey])

    // MAL brushes, deduped against the graph's. User Library brushes are
    // browse-and-drag through the Omni Library, deliberately not here.
    const mal = useMalOptional()
    const malBrushPresets = useMemo(() => {
        if (!mal.registry) return []
        const graphIds = new Set(brushSourceNodes.map(n => n.id))
        return dedupeMalAgainstGraph(getMalBrushPresets(mal.registry), graphIds)
    }, [mal.registry, brushSourceNodes])

    // The document's own brushes first: the picker groups by first appearance.
    const allBrushPresets = useMemo(() => {
        return [
            ...graphBrushPresets,
            ...brushLibrary.state.presets,
            ...malBrushPresets,
        ]
    }, [brushLibrary.state.presets, malBrushPresets, graphBrushPresets])
    // The brush an empty tool slot starts on: a library one before the
    // document's, so a document that exports brushes still opens on Pencil.
    const launchBrushPreset = brushLibrary.state.presets[0] ?? malBrushPresets[0] ?? graphBrushPresets[0]

    // An empty picker beside unexported brush nodes means they're unpublished:
    // the hint points at the Export toggle.
    const hasUnexportedBrush = useMemo(
        () => managedGraph.nodes.some(n => n.type === "brush" && !n.exported),
        [managedGraph],
    )

    const onBrushAvailabilityChangeRef = useRef(onBrushAvailabilityChange)
    onBrushAvailabilityChangeRef.current = onBrushAvailabilityChange
    useEffect(() => {
        onBrushAvailabilityChangeRef.current?.(allBrushPresets.length > 0)
    }, [allBrushPresets.length])

    // Promotes the launch brush into every empty tool slot, settings included,
    // so painting right after launch uses a real brush, not the toolbar
    // defaults; a tool with its own launch brush (PAINT_TOOL_LAUNCH_PRESET)
    // gets that one when the library has it. blendMode stays the tool's.
    useEffect(() => {
        const first = launchBrushPreset
        if (!first) return
        for (const tool of PAINT_TOOLS) {
            if (toolPresetIdsRef.current[tool]) continue
            const own = PAINT_TOOL_LAUNCH_PRESET[tool]
            const pick = (own && allBrushPresets.find(p => p.id === own)) || first
            setToolPresetIds(prev => ({ ...prev, [tool]: pick.id }))
            updateToolSettings(tool, prev =>
                presetToBrushSettings(pick, prev.size, prev.color, prev.opacity))
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [allBrushPresets])

    // A pick snapshots params, so in-place Brush-node edits need this.
    useEffect(() => {
        setToolSettings(prev =>
            resyncNodeBoundToolSettings(prev, toolPresetIdsRef.current, resolveNodeBrushSettings))
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [brushNodeKey])

    // Shape textures resolve only for nodes the pipeline has executed, so a brush
    // inside an un-entered subgraph has none until that subgraph runs.
    const brushNodeShapeTextures = useBrushShapeTextures(playbackStore, managedGraph.nodes, managedGraph.connections)

    // Memoized: an inline literal broke React.memo(NodeGraph).
    const subgraphDoubleClickConfig = useMemo(() => onEnterSubgraph ? {
        onNodeDoubleClick: (node: GraphNode) => {
            if (node.type !== "subgraph") return false
            onEnterSubgraph(node.instanceOf ?? node.id)
            return true
        },
    } : undefined, [onEnterSubgraph])

    brushLibraryPresetsRef.current = allBrushPresets

    // Stable (reads refs), so the memoized NodeGraph never re-renders as
    // brushNodeShapeTextures rebuilds per tick. Chips re-resolve when
    // thumbnailVersion bumps, like the active-brush thumbnail.
    const brushNodeShapeTexturesRef = useRef(brushNodeShapeTextures)
    brushNodeShapeTexturesRef.current = brushNodeShapeTextures
    const resolveBrushThumbnail = useCallback((presetId: string, assetRef?: AssetRef, snapshot?: BrushSlotSnapshot): string | undefined => {
        if (!magerie.gpu) return undefined
        // An Omni Library brush fills a slot by assetRef. Every branch goes
        // through resolvePickerBrushThumbnail so the chip matches the picker.
        if (!presetId && assetRef) {
            if (assetRef.kind === "embedded") {
                presetId = `node:${assetRef.id}`
            } else if (assetRef.kind === "mal" && brushLibraryPresetsRef.current.some(p => p.id === `mal:${assetRef.id}`)) {
                presetId = `mal:${assetRef.id}` // the picker's own mal: preset — shares its baked path + cache
            } else {
                // A User Library slot draws its own copy, as recall paints it.
                const brush = resolveSlotBrush(assetRef, snapshot, snapshotTexturePath)
                if (!brush || !(assetRef.kind === "mal" || assetRef.kind === "userLib")) return undefined
                const { shapePath, grainPath } = brush
                const preset = brushNodeToPreset(assetRef.id, brush.params, brush.label)
                // Grain lives on the in-grain connection, which params-only
                // brushNodeToPreset can't see.
                if (grainPath) {
                    preset.definition = { ...preset.definition, grainAssetPath: grainPath }
                }
                // The shared path-keyed cache, so the texture is reused.
                const shapeTex = resolveShapeTextureForNative(shapePath ?? undefined)
                return resolvePickerBrushThumbnail(preset, shapeTex) ?? undefined
            }
        }
        if (!presetId) return undefined
        const preset = brushLibraryPresetsRef.current.find(p => p.id === presetId)
        if (!preset) return undefined
        return resolvePickerBrushThumbnail(preset, brushNodeShapeTexturesRef.current.get(presetId)) ?? undefined
    }, [snapshotTexturePath])

    const localBridgeRef = useRef<GraphCommandBridge | null>(null)
    const handleLocalBridgeReady = useCallback((bridge: GraphCommandBridge | null) => {
        localBridgeRef.current = bridge
        onBridgeReady(bridge)
    }, [onBridgeReady])

    const { runUndoRedo } = useUndoRedoGraphReset({
        getGraph: getManagedGraph,
        isAtSavePoint: () => actionLog.isAtSavePoint(),
        onGraphReset,
        onDirtySync: onUndoRedoDirtySync,
        log: actionLog,
    })

    const onActionRef = useRef(onAction)
    onActionRef.current = onAction
    const undoRef = useRef(undo)
    undoRef.current = undo
    const redoRef = useRef(redo)
    redoRef.current = redo
    // The walk goes to each step's level first.
    const { walk } = useHistoryWalk({
        log: actionLog, getLevel: getHistoryLevel, goToLevel: goToHistoryLevel, runUndoRedo,
        undo: () => undoRef.current(), redo: () => redoRef.current(),
    })

    markGraphSavedRef.current = markSaved
    historyLogRef.current = actionLog

    // Cmd+Z walks the unified ActionLog in time order, whatever the scope,
    // taking back only the steps of whoever presses it once an agent works on
    // the board (mcp ownSteps). It is swallowed mid-stroke, so it can't pull
    // an entry from under the live composite.
    const ownBoard: OwnStepBoard = {
        log: actionLog, walk, getGraph: getManagedGraph, getLevel: getHistoryLevel, goToLevel: goToHistoryLevel,
        commitGraph: (graph, label) => { dispatchGraphActionRef.current?.({ type: "setGraph", graph, label }) },
        refresh: () => runUndoRedo(() => true),
    }
    graphUndoRef.current = () => {
        if (localBridgeRef.current?.isStroking?.() === true) return
        // A settling stroke commits first, or its held action would append
        // after this undo and eat it.
        localBridgeRef.current?.finishPendingSettle?.()
        // Under the scrub-confirm dialog the undo takes the held stroke back:
        // it never reached history.
        if (localBridgeRef.current?.cancelHeldStroke?.() === true) return
        return ownUndo(ownBoard)
    }
    graphRedoRef.current = () => {
        if (localBridgeRef.current?.isStroking?.() === true) return
        localBridgeRef.current?.finishPendingSettle?.()
        // Redo means the branch the held stroke would truncate: drop it first.
        localBridgeRef.current?.cancelHeldStroke?.()
        return ownRedo(ownBoard)
    }
    graphUndoStateRef.current = () => {
        const own = ownCan(actionLog)
        if (own) return own
        const s = actionLog.getState()
        return { canUndo: s.canUndo, canRedo: s.canRedo }
    }

    useEffect(() => {
        return () => {
            graphUndoRef.current = null
            graphRedoRef.current = null
            graphUndoStateRef.current = null
            markGraphSavedRef.current = null
            historyLogRef.current = null
            dispatchGraphActionRef.current = null
        }
    }, [graphUndoRef, graphRedoRef, graphUndoStateRef, markGraphSavedRef, historyLogRef, dispatchGraphActionRef])

    const managedNodesRef = useRef(managedGraph.nodes)
    managedNodesRef.current = managedGraph.nodes
    const managedConnectionsRef = useRef(managedGraph.connections)
    managedConnectionsRef.current = managedGraph.connections
    const playbackStoreRef = useRef(playbackStore)
    playbackStoreRef.current = playbackStore

    const toolDefaults = useToolDefaultsUndo(actionLog, vectorStyle, onVectorStyleChange, textToolDefaults, onTextToolDefaultsChange)
    const handleNodeGraphAction = useCallback((action: NodeGraphAction) => {
        const apply = () => {
            const entry = appendedBy(actionLog, () => historyHandleAction(action))
            onActionRef.current(action)  // Pipeline param sync + toggle commands
            // A committed style edit becomes the next shape's default (drag
            // previews never emit an action).
            if (action.type === "setVectorPathStyle") toolDefaults.writeVectorStyle(() => action.style, entry)
            if (action.type === "setVectorPathStyles") toolDefaults.writeVectorStyle(cur => ({ ...cur, ...action.patch }), entry)
        }
        // A committed edit's cost, under the spike logs (#960, boardTiming).
        if ("interim" in action && action.interim) apply()
        else timeBoardCommit(action.type, apply)
    }, [historyHandleAction, actionLog, toolDefaults])

    dispatchGraphActionRef.current = handleNodeGraphAction

    const dispatchRef = useRef(handleNodeGraphAction)
    dispatchRef.current = handleNodeGraphAction

    const handlePaintStroke = useCallback((nodeId: string, paintVersion: number, brushPreviewStroke?: { points: Array<{ x: number; y: number; pressure: number }>; sizeRatio: number; aspect: number; opacity: number; strokeId?: string }) => {
        const node = managedNodesRef.current.find(n => n.id === nodeId)
        const isBrush = node?.type === "brush"
        // Nothing consumes a brush node's paintVersion (no outputs): its
        // previewStroke change drives the preview and thumbnail.
        if (!isBrush) {
            onActionRef.current({
                type: "paramChange",
                nodeId,
                paramKey: "paintVersion",
                value: paintVersion,
                interim: false,
            })
            for (const n of managedNodesRef.current) {
                if (n.instanceOf === nodeId) {
                    onActionRef.current({
                        type: "paramChange",
                        nodeId: n.id,
                        paramKey: "paintVersion",
                        value: paintVersion,
                        interim: false,
                    })
                }
            }
        }
        if (isBrush) {
            setThumbnailVersion(v => v + 1)
            if (brushPreviewStroke) {
                // A content write without an undo step (a preview stroke is
                // scratch); `dirties` keeps the save point honest.
                dispatchRef.current({
                    type: "paramChange", nodeId, paramKey: "previewStroke",
                    value: brushPreviewStroke, interim: false, transient: true, dirties: true,
                })
            }
        }
    }, [])

    // stateKey allows per-layer storage ("paintCanvasTextureId:<layerId>").
    // Instances follow the painted node.
    const handleRegisterPaintCanvas = useCallback((nodeId: string, textureId: string, stateKey?: string) => {
        const key = stateKey ?? "paintCanvasTextureId"
        setNodeInstanceState(nodeId, key, textureId)
        for (const n of managedNodesRef.current) {
            if (n.instanceOf === nodeId) {
                setNodeInstanceState(n.id, key, textureId)
            }
        }
    }, [setNodeInstanceState])

    const handleClearPaintCanvas = useCallback((nodeId: string, stateKey?: string) => {
        const key = stateKey ?? "paintCanvasTextureId"
        setNodeInstanceState(nodeId, key, undefined)
        for (const n of managedNodesRef.current) {
            if (n.instanceOf === nodeId) {
                setNodeInstanceState(n.id, key, undefined)
            }
        }
    }, [setNodeInstanceState])

    return (
        <>
            <NodeGraphWithContextMenu
                key={documentKey}
                initialGraph={graphForChild}
                graphFromActions
                onAction={handleNodeGraphAction}
                playbackStore={playbackStore}
                onBridgeReady={handleLocalBridgeReady}
                codeRuntimeErrors={jsRuntimeErrors}
                nodeErrors={nodeErrors}
                generationStatuses={genStatuses}
                onRequestExport={onRequestExport}
                onRequestCopyImage={onRequestCopyImage}
                onRequestCopyOJPlayCode={onRequestCopyOJPlayCode}
                onEditMesh={onEditMesh}
                onExportMesh={onExportMesh}
                onEditScene={onEditScene}
                onEditEffect={onEditEffect}
                toolMode={toolMode}
                activeDesignTool={effectiveDesignTool}
                penColor={currentColor}
                penSize={penSize}
                vectorStyle={vectorStyle}
                textToolDefaults={textToolDefaults}
                onTextToolDefaultsChange={toolDefaults.writeTextDefaults}
                laserColor={laserColor}
                laserSize={laserSize}
                chromeHidden={uiHidden}
                onToggleChromeHidden={onToggleUIHidden}
                lassoMode={lassoMode}
                lassoTransformActive={lassoTransformActive}
                onLassoTransformCancel={onLassoTransformCancel}
                onLassoTransformCommit={onLassoTransformCommit}
                getLassoTransformExitIntent={getLassoTransformExitIntent}
                onRequestFloatingPaste={onRequestFloatingPaste}
                onLassoSelectionExistsChange={onLassoSelectionExistsChange}
                brushSettingsSource={brushSettingsSource}
                onPaintStroke={handlePaintStroke}
                onRegisterPaintCanvas={handleRegisterPaintCanvas}
                onClearPaintCanvas={handleClearPaintCanvas}
                getNodeInstanceState={getNodeInstanceState}
                setNodeInstanceState={setNodeInstanceState}
                documentKey={documentKey}
                isPlaying={isPlaying}
                suspendTick={suspendTick}
                resumeTick={resumeTick}
                isPlayingRef={isPlayingRef}
                autoFrameKey={restoredViewportProp ? undefined : 0}
                initialViewport={restoredViewportProp}
                initialView={restoredViewportProp ? undefined : openedView}
                topInset={uiHidden ? 0 : TITLEBAR_HEIGHT}
                chromeBottom={uiHidden ? 0 : TITLEBAR_PILLS_BOTTOM}
                actionLog={actionLog}
                config={subgraphDoubleClickConfig}
                onWorkspaceDirty={onWorkspaceDirty}
                initialActionBar={initialActionBar}
                onActionBarChange={onActionBarChange}
                onRecallColor={paintRecall.onRecallColor}
                onPickColor={handlePickColor}
                onRecallBrush={paintRecall.onRecallBrush}
                onRecallBrushAsset={paintRecall.onRecallBrushAsset}
                toolSlots={paintRecall.toolSlots}
                resolveBrushThumbnail={resolveBrushThumbnail}
                brushThumbnailVersion={thumbnailVersion}
                activeBrushPresetId={paintRecall.activeBrushPresetId}
                onActivatePointerTool={handleActivatePointerTool}
                onActivateLassoTool={handleActivateLassoTool}
                colorDropApiRef={colorDropApiRefProp}
            />
            {/* The 3D editor's bar is the editor's own: Hide UI hides the board's. */}
            {((showBrushPanel && !uiHidden) || brushBarHost) && inHost(brushBarHost,
                <PaintToolbar
                    // The 3D editor paints with the brush, not the board's
                    // other tools.
                    toolMode={showBrushPanel ? toolMode : "brush"}
                    brushSettings={effectiveBrushSettings}
                    activePresetId={effectiveActivePresetId}
                    brushPresets={allBrushPresets}
                    hasUnexportedBrush={hasUnexportedBrush}
                    brushNodeShapeTextures={brushNodeShapeTextures}
                    thumbnailVersion={thumbnailVersion}
                    onSettingsChange={handlePartialBrushSettingsChange}
                    onSettingsInterim={handleBrushSettingsInterim}
                    onPresetChange={handlePresetChange}
                    pickerToggleRef={brushPickerToggleRef}
                />,
            )}
            {selectedDesignTool === "lasso" && !uiHidden && (
                <LassoToolbar
                    mode={lassoMode}
                    onModeChange={setLassoMode}
                    transformActive={lassoTransformActive}
                    selectionExists={lassoSelectionExists}
                    onTransformToggle={onLassoTransformToggle}
                />
            )}
        </>
    )
})
