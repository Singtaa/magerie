// Shared test providers for NodeGraph keyboard shortcut tests
//
// Provides CommandProvider + KeybindingsProvider with real app commands registered,
// and wires the GraphCommandBridge from NodeGraph into the AppCommandContext.
//
// Usage:
//   import { NodeGraphTestWrapper } from "./node-graph-test-providers"
//
//   mountTestHarness(
//       <NodeGraphTestWrapper initialGraph={graph} onAction={onAction} />
//   )

import React, { useCallback, useMemo, useRef } from "react"

let sNextMountDocumentKey = 1000001
import { View } from "magerie-react"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext, CommandRegistration } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { TooltipProvider } from "../src/tooltip"
import type { UserKeybinding } from "../src/keybindings"
import { NodeGraph, registerNodeKeys } from "../src/node-graph"
import type { GraphCommandBridge, Graph, NodeGraphAction, NodeGraphConfig, ToolMode } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"
import { NodeGraphWithContextMenu, viewBarCommandContext } from "../src/app/testing"
import type { ColorDropApi } from "../src/node-graph"
import type { DesignTool } from "../src/components"
import { ActionLog, runAsOneStep } from "../src/actions"
import type { ActionBarData, ToolSlotHost, ViewBarKeys } from "../src/action-bar"
import type { GlideStyle, GlideFit } from "../src/settings"
import type { BrushSettings } from "../src/brush"

/**
 * Props for NodeGraphTestWrapper.
 */
export interface NodeGraphTestWrapperProps {
    initialGraph: Graph
    /** More of App's command context (openSettings, showAbout ...), laid
     *  over the wrapper's own, read on each command. */
    extraContext?: Partial<AppCommandContext>
    /** Commands registered beside the app's, as a feature registers its own
     *  (a stand-in for one not on this branch). */
    extraCommands?: CommandRegistration<AppCommandContext>[]
    /** Explicit view-state scope; default = a fresh key per MOUNT so tests
     *  cannot bleed timeline zoom into each other's fixtures (#455). */
    viewStateScope?: number
    onAction?: (action: NodeGraphAction) => void
    config?: NodeGraphConfig
    /** Optional callbacks for undo/redo that are wired into the command context */
    graphUndo?: () => void
    graphRedo?: () => void
    /** Optional [ / ] brush-size commands (the app's nudgeSize), wired into
     *  the command context so a test can see the bracket keys reach them. */
    brushSizeUp?: () => void
    brushSizeDown?: () => void
    /** Optional wrapper around NodeGraph to inject extra children (e.g., debug text) */
    renderAround?: (nodeGraph: React.ReactNode) => React.ReactNode
    /** An open 3D editor's bar keys, as App holds them (useAppMeshEditor's
     *  barKeysRef): they take the bar commands over the board's. */
    barKeysRef?: { current: ViewBarKeys | null }
    /** Mount a TooltipProvider inside the keybindings, where the app has it,
     *  so a tooltip's key chip resolves. */
    withTooltips?: boolean
    /** Optional initial tool mode — useful for tests that need brush/eraser/smudge mode */
    toolMode?: ToolMode
    /** Optional active design tool (pen / laser-pointer / lasso / pointer).
     *  Stroke selection is only interactive when this is "pointer". */
    activeDesignTool?: DesignTool | null
    /** Pin the viewport (e.g. identity) so getScreenRect-based clicks in
     *  overlay tests map world coords to screen 1:1. */
    initialViewport?: { x: number; y: number; scale: number }
    /** Set it as the app does on a document open: the board frames every
     *  node on its first layout. */
    autoFrameKey?: number
    /** The saved view a document open restores (with autoFrameKey set). */
    initialView?: import("../src/document").BoardView
    /** Millisecond clock the Frame States play preview measures elapsed time
     *  with (#670). Supply one and a test can assert an exact pose at an exact
     *  time instead of sleeping on the wall clock. */
    previewClock?: () => number
    /** Optional shared ActionLog. Tests that drive graph state through
     *  `useGraphActions` should pass that hook's `actionLog` so paint/V-drag
     *  actions appended by NodeGraph interleave with the test's graph
     *  snapshots. When omitted, the wrapper creates its own log. */
    actionLog?: ActionLog
    /** Seed the Action Bar (e.g. a color slot to recall — color slots can't be
     *  assigned via keyboard, so tests inject them here). */
    initialActionBar?: ActionBarData
    /** Spy for color-slot recall (#256 Phase 2B). */
    onRecallColor?: (color: { r: number; g: number; b: number }) => void
    /** Spy for brush-slot recall (#256 Phase 4). */
    onRecallBrush?: (presetId: string) => void
    /** Spy for assetRef-backed brush-slot recall (#259 Part B). */
    onRecallBrushAsset?: (assetRef: import("../src/assets").AssetRef, snapshot?: import("../src/action-bar").BrushSlotSnapshot) => void
    /** Resolve a brush preset id to a thumbnail texture id for the brush chip
     *  (#256 Phase 4c). Tests inject a fake resolver since `magerie.gpu`
     *  is mocked. */
    resolveBrushThumbnail?: (presetId: string) => string | undefined
    /** Active brush tool's current preset id, rings the matching brush slot. */
    activeBrushPresetId?: string
    /** The App's paint tools for tool slots (usePaintRecall's toolSlots). */
    toolSlots?: ToolSlotHost
    /** Spy for the node-group-recall Pointer-tool switch. */
    onActivatePointerTool?: () => void
    /** Spy for the lasso-recall Lasso-tool switch. */
    onActivateLassoTool?: () => void
    /** Inject a PlaybackStore so tests can drive playback-hot state (e.g. video
     *  transport registry for the timeline<->monitor sync tests). */
    playbackStore?: import("../src/pipeline").PlaybackStore
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    /** The Snap to Grid setting (default off, as in NodeGraph). */
    gridSnapEnabled?: boolean
    /** The Show Rulers setting, and Shift+R's toggle of it (as App wires them). */
    rulersVisible?: boolean
    onToggleRulers?: () => void
    /** The Show Pixel Grid setting (off here; the app's default is on), and
     *  Cmd+''s toggle of it. */
    pixelGridVisible?: boolean
    onTogglePixelGrid?: () => void
    /** The Animate Transitions setting (default off, as in NodeGraph). */
    animateTransitions?: boolean
    /** Also handed the bridge (the wrapper keeps its own copy). */
    onBridgeReady?: (bridge: GraphCommandBridge | null) => void
    /** The user's keybinding overrides, as Settings > Keyboard stores them. */
    userKeybindings?: UserKeybinding[]
    /** #848: the glide length setting, and the app's Hide UI. */
    glideSeconds?: number
    glideStyle?: GlideStyle
    glideFit?: GlideFit
    chromeHidden?: boolean
    onToggleChromeHidden?: () => void
    /** The app's title bar band (GraphContentArea passes TITLEBAR_HEIGHT
     *  while the UI shows). */
    topInset?: number
    /** Where the title bar's pills end (TITLEBAR_PILLS_BOTTOM in the app). */
    chromeBottom?: number
    /** The board's right-click menus, as the app receives them. */
    onOpenContextMenu?: (items: import("../src/node-graph/types").ContextMenuItem[], position: { x: number; y: number }) => void
    /** usePipeline().nodeErrors, as GraphContentArea passes it (#881). */
    nodeErrors?: ReadonlyMap<string, string>
    /** The board's Color Drop api, as the PaintToolbar swatch drives it. */
    colorDropApiRef?: React.MutableRefObject<ColorDropApi | null>
    /** The tool commands' setters, as App passes them: each reports the
     *  tool it would pick (App's ActiveTool names). */
    onSetTool?: (tool: string) => void
    /** Mounts the app's NodeGraphWithContextMenu (its node menu items and a
     *  Mesh node's double-click) with this as its onEditMesh. It needs a
     *  SettingsProvider and a ContextMenuProvider around the wrapper. */
    onEditMesh?: (node: GraphNode) => void
    /** With onEditMesh: Export glb... in a Mesh node's menu. */
    onExportMesh?: (nodeId: string) => void
    /** With onEditMesh: a Scene node's double-click and Open Scene. */
    onEditScene?: (node: GraphNode) => void
    /** With onEditMesh: an Effect node's double-click and Open Effect. */
    onEditEffect?: (node: GraphNode) => void
    /** The brush a stroke paints with (NodeGraph's brushSettings). */
    brushSettings?: BrushSettings
}

/**
 * Test wrapper that provides:
 * 1. A CommandRegistry with all app commands registered
 * 2. CommandProvider with getContext() that returns an AppCommandContext
 *    wired to the NodeGraph's bridge (for graph operations) and optional undo/redo callbacks
 * 3. KeybindingsProvider for keyboard context dispatch
 *
 * This replaces the pattern of creating an empty CommandRegistry in test files,
 * which meant keyboard shortcuts like Tab, Delete, Escape never dispatched to commands.
 */
/** App's tool setters (App.tsx), each reporting the ActiveTool it sets. */
function toolSetters(set: (tool: string) => void): Partial<AppCommandContext> {
    return {
        setToolSelect: () => set("pointer"), setToolBrush: () => set("brush"), setToolErase: () => set("erase"),
        setToolSmudge: () => set("smudge"), setToolClone: () => set("clone"), setToolHeal: () => set("heal"),
        setToolSpot: () => set("spot"), setToolPen: () => set("pen"), setToolLaser: () => set("laser"),
        setToolLasso: () => set("lasso"), setToolPath: () => set("path"), setToolRect: () => set("rect"),
        setToolEllipse: () => set("ellipse"), setToolPolygon: () => set("polygon"), setToolStar: () => set("star"),
        setToolPenPath: () => set("pen-path"), setToolLine: () => set("line"), setToolArrow: () => set("arrow"),
        setToolText: () => set("text"),
    }
}

export function NodeGraphTestWrapper({
    initialGraph,
    extraContext,
    extraCommands,
    viewStateScope,
    onAction,
    config,
    graphUndo,
    graphRedo,
    brushSizeUp,
    brushSizeDown,
    renderAround,
    barKeysRef,
    withTooltips,
    toolMode,
    activeDesignTool,
    initialViewport,
    autoFrameKey,
    initialView,
    previewClock,
    actionLog,
    initialActionBar,
    onRecallColor,
    onRecallBrush,
    onRecallBrushAsset,
    resolveBrushThumbnail,
    activeBrushPresetId,
    toolSlots,
    onActivatePointerTool,
    onActivateLassoTool,
    playbackStore,
    getNodeInstanceState,
    gridSnapEnabled,
    rulersVisible,
    onToggleRulers,
    pixelGridVisible,
    onTogglePixelGrid,
    animateTransitions,
    onBridgeReady,
    userKeybindings,
    glideSeconds,
    glideStyle,
    glideFit,
    chromeHidden,
    onToggleChromeHidden,
    topInset,
    chromeBottom,
    onOpenContextMenu,
    nodeErrors,
    colorDropApiRef,
    onSetTool,
    onEditMesh,
    onExportMesh,
    onEditScene,
    onEditEffect,
    brushSettings,
}: NodeGraphTestWrapperProps) {
    // Create registry with app commands registered
    const registry = useMemo(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        registerNodeKeys(r)
        for (const cmd of extraCommands ?? []) r.register(cmd)
        return r
    }, [])

    // Local ActionLog when the caller didn't supply one. Most undo-flow
    // tests do supply one via `useGraphActions(...).actionLog` so the
    // wrapper's NodeGraph and the test's graph share a single timeline.
    const localActionLog = useMemo(() => actionLog ?? new ActionLog(), [actionLog])

    // Ref to hold the bridge once NodeGraph mounts
    const bridgeRef = useRef<GraphCommandBridge | null>(null)

    // Refs for undo/redo so getContext always reads the latest callbacks
    const undoRef = useRef(graphUndo)
    undoRef.current = graphUndo
    const redoRef = useRef(graphRedo)
    redoRef.current = graphRedo
    const sizeUpRef = useRef(brushSizeUp)
    sizeUpRef.current = brushSizeUp
    const sizeDownRef = useRef(brushSizeDown)
    sizeDownRef.current = brushSizeDown
    const setToolRef = useRef(onSetTool)
    setToolRef.current = onSetTool
    const toggleChromeRef = useRef(onToggleChromeHidden)
    toggleChromeRef.current = onToggleChromeHidden
    const toggleRulersRef = useRef(onToggleRulers)
    toggleRulersRef.current = onToggleRulers
    const togglePixelGridRef = useRef(onTogglePixelGrid)
    togglePixelGridRef.current = onTogglePixelGrid
    const boardAids = useMemo(() => ({ rulers: !!rulersVisible, pixelGrid: !!pixelGridVisible }), [rulersVisible, pixelGridVisible])
    // App keeps this from the same NodeGraph callback (useLassoTransformMode).
    const lassoSelectionExistsRef = useRef(false)
    const handleLassoSelectionExistsChange = useCallback((exists: boolean) => { lassoSelectionExistsRef.current = exists }, [])

    const onBridgeReadyRef = useRef(onBridgeReady)
    onBridgeReadyRef.current = onBridgeReady
    const handleBridgeReady = useCallback((bridge: GraphCommandBridge | null) => {
        bridgeRef.current = bridge
        onBridgeReadyRef.current?.(bridge)
    }, [])

    const barKeysRefRef = useRef(barKeysRef)
    barKeysRefRef.current = barKeysRef
    const extraContextRef = useRef(extraContext)
    extraContextRef.current = extraContext
    // getContext wires bridge methods + undo/redo into AppCommandContext
    const getContext = useCallback((): AppCommandContext => {
        const bridge = bridgeRef.current
        return {
            timestamp: Date.now(),
            graphDelete: bridge ? () => bridge.deleteSelected() : undefined,
            graphSelectAll: bridge ? () => bridge.selectAll() : undefined,
            graphCopy: bridge ? () => bridge.copy() : undefined,
            graphCut: bridge ? () => bridge.cut() : undefined,
            graphPaste: bridge ? () => bridge.paste() : undefined,
            graphPasteAsText: bridge ? () => bridge.pasteAsText() : undefined,
            graphZoomToFit: bridge ? () => bridge.zoomToFit() : undefined,
            graphCancel: bridge ? () => bridge.cancel() : undefined,
            graphToggleMinimal: bridge ? () => bridge.toggleMinimalSelected() : undefined,
            graphRenameSelected: bridge ? () => bridge.renameSelected() : undefined,
            graphOpenOmniNodes: bridge ? () => bridge.openOmniNodes() : undefined,
            graphOpenLibrary: bridge ? () => bridge.openLibrary() : undefined,
            imageFitRatio: bridge ? () => bridge.imageFitRatio() : undefined,
            imageRealSize: bridge ? () => bridge.imageRealSize() : undefined,
            hasNodeSelection: bridge ? bridge.hasSelection() : false,
            hasMemberSelection: bridge ? bridge.hasMemberSelection() : false,
            hasDeletableSelection: bridge ? bridge.hasDeletableSelection() : false,
            // As App passes them (#1020): a lasso over an unselected node
            // enables Copy / Cut, and the paint tool keys need a preset (the
            // app ships its brushes).
            hasLassoSelection: lassoSelectionExistsRef.current,
            hasAnyBrushPreset: true,
            // Action Bar digit recall/assign route through the bridge, mirroring
            // the real App so the digit-press tests exercise the command path.
            recallActionBarSlot: bridge ? (i: number) => bridge.recallActionBarSlot(i) : undefined,
            assignActionBarSlot: bridge ? (i: number) => bridge.assignActionBarSlot(i) : undefined,
            addToActionBarSlot: bridge ? (i: number) => bridge.addToActionBarSlot(i) : undefined,
            bindCommandSlot: bridge ? (i: number) => bridge.bindCommandSlot(i) : undefined,
            invertLassoSelection: bridge ? () => bridge.invertLassoSelection() : undefined,
            toggleNodeHistory: bridge ? () => bridge.toggleNodeHistory() : undefined,
            // The app's Hide UI is the same toggle the board's menu flips.
            toggleHideUI: toggleChromeRef.current,
            graphToggleRulers: toggleRulersRef.current,
            graphTogglePixelGrid: togglePixelGridRef.current,
            graphUndo: undoRef.current,
            graphRedo: redoRef.current,
            brushSizeUp: sizeUpRef.current,
            brushSizeDown: sizeDownRef.current,
            // Only for a test that passes onSetTool: without setters a tool
            // command fails and its key passes on, which other tests rely on.
            ...(setToolRef.current ? toolSetters((t) => setToolRef.current?.(t)) : {}),
            // As App's getContext: the open editor's bar over the board's.
            ...viewBarCommandContext(barKeysRefRef.current?.current ?? null),
            ...extraContextRef.current,
        }
    }, [])

    const mountKeyRef = useRef<number>(0)
    if (mountKeyRef.current === 0) mountKeyRef.current = sNextMountDocumentKey++
    const Board = onEditMesh ? NodeGraphWithContextMenu : NodeGraph
    const nodeGraph = (
        <Board
            {...(onEditMesh ? { onEditMesh, onExportMesh, onEditScene, onEditEffect } : {})}
            {...(brushSettings ? { brushSettings } : {})}
            viewStateScope={viewStateScope ?? mountKeyRef.current}
            initialGraph={initialGraph}
            onAction={onAction}
            config={config}
            onBridgeReady={handleBridgeReady}
            playbackStore={playbackStore}
            getNodeInstanceState={getNodeInstanceState}
            toolMode={toolMode}
            activeDesignTool={activeDesignTool}
            initialViewport={initialViewport}
            autoFrameKey={autoFrameKey}
            initialView={initialView}
            previewClock={previewClock}
            actionLog={localActionLog}
            initialActionBar={initialActionBar}
            onRecallColor={onRecallColor}
            onRecallBrush={onRecallBrush}
            onRecallBrushAsset={onRecallBrushAsset}
            resolveBrushThumbnail={resolveBrushThumbnail}
            activeBrushPresetId={activeBrushPresetId}
            toolSlots={toolSlots}
            onActivatePointerTool={onActivatePointerTool}
            onActivateLassoTool={onActivateLassoTool}
            gridSnapEnabled={gridSnapEnabled}
            boardAids={boardAids}
            animateTransitions={animateTransitions}
            glideSeconds={glideSeconds}
            glideStyle={glideStyle}
            glideFit={glideFit}
            chromeHidden={chromeHidden}
            onToggleChromeHidden={onToggleChromeHidden}
            topInset={topInset}
            chromeBottom={chromeBottom}
            {...(onEditMesh ? {} : { onOpenContextMenu })}
            nodeErrors={nodeErrors}
            colorDropApiRef={colorDropApiRef}
            onLassoSelectionExistsChange={handleLassoSelectionExistsChange}
        />
    )

    return (
        <CommandProvider getContext={getContext} registry={registry}>
            <KeybindingsProvider oneStep={runAsOneStep} userOverrides={userKeybindings}>
                {withTooltips
                    ? <TooltipProvider>{renderAround ? renderAround(nodeGraph) : nodeGraph}</TooltipProvider>
                    : renderAround ? renderAround(nodeGraph) : nodeGraph}
            </KeybindingsProvider>
        </CommandProvider>
    )
}
