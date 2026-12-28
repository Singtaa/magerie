import React, { useState, useCallback, useRef, useMemo, useEffect, useLayoutEffect, useReducer } from "react"
import { useBrushPreviewMenu } from "./brush"

import { View, TextInput, HSVColorPicker, Image } from "../components"
import { Text } from "../components"
import { useScope, useShortcut } from "../keybindings"
import type { BrushSettings, BrushSettingsSource, CurvePoint } from "../brush"
import { useBrushSettingsSource } from "../brush"
import { resolveBakeTargetNode } from "./stampPathStroke"
import { buildDocumentAssetRegistry } from "../library"
import { setPublishSourceProvider, kindFromAssetType } from "../share"
import type { LibraryRegistry } from "../library"
import type { AssetRef } from "../assets"
import { isWindowsPlatform, useCursorClaim } from "../utils"
import type { ChangePhase, PressTime } from "../utils"
import { pressTime, isDoublePress } from "../utils"
import { NodeGraphDialogs } from "./NodeGraphDialogs"
import { NodeGraphDebugState, countNodeGraphCall } from "./NodeGraphDebugState"
import { logBoardMounted } from "./boardTiming"
import { Connection } from "./Connection"
import { OmniMenu } from "./OmniMenu"
import type { OmniMode } from "./OmniMenu"
import { DropdownOverlay } from "./DropdownOverlay"
import type { DropdownState } from "./DropdownOverlay"
import { HistoryPopover } from "./HistoryPopover"
import { ActionLog, runAsOneStep, type Action, type Scope } from "../actions"
import { findPlaybackImage } from "./hooks/paintCompositing"
import { canvasPixelAt as canvasPixelAtPoint } from "./hooks/dabRouting"
import { quickCanvasSize } from "./hooks/imageCanvasDims"
import type { LayerAction, Layer } from "../nodes"
import { useConnectionDrag, useNodeSelection, useClipboard, useBoxSelect, usePainting, useViewport, useNodeGraphContextMenu, useFloatingPixelDrag, useLassoTransform, useLassoSelectionOps, useNodeMoveHandler, useLayerContentDrag, useNodeGraphPointerHandlers, useNodeGraphOmniMenu, useVDragUndo, useColorDropDrag, useImageLayerSession, useLayerFilterSync, useGraphFileDrop, useInstanceLifecycle, useGraphFraming, useOmniInstantiate, useDefaultNodeSpawn, defaultSpawnForDrag, useParamCurveSugar, useMakeTimelapse, usePackageImport, usePasteNodes, useCopyVideoIntoBoard, useActionBarSession, useGraphCommandBridge, useNodeArrange, useGraphDeletion, usePortPositions, useNodeResizeRotate, useLassoPixelClipboard, useLassoTransformLifecycle, useNodeFitTransition, getClipboardPackage, probeImageDimensions, useNodeGraphKeyHandlers, createStrokeActiveChannel, usePropMirror, useFrameGlide, useLogBound, MIN_SCALE, MAX_SCALE, DEFAULT_BRUSH_SETTINGS } from "./hooks"
import {
    createFrameMemberStore, BoardVectorContent, FrameChromeLayer,
    displayAnchorsForPath,
    FrameBoardProvider, createFrameBoardPort,
} from "./frame"
import type { BoardAids } from "./frame"
import { useFlipbookFrames } from "./flipbook"
import type { ThumbnailDragState, LayerContentDrag, UseImageLayerSessionOptions, UseConnectionDragOptions } from "./hooks"
import { wiresDropUnplugs, disconnectedNotice } from "./editRules"
import { ColorDropPreview, ColorDropChrome } from "./ColorDropOverlay"
import { BoardGrid } from "./BoardGrid"
import { BoardChromeHiddenContext } from "./BoardChromeContext"
import type { GlideBounds } from "./boardGlide"
import { BrushCursor } from "./BrushCursor"
import { DesignToolOverlays } from "./DesignToolOverlays"
import {
    applySelection,
    translateSelection,
    resolveSelectionPolylines,
    rasterizeSelectionMask,
    isInsideSelectionMask,
    releaseCommitChanges,
    applyTransformation,
    isLassoPixelNodeType,
    type Selection,
    type SelectionOp,
    type SelectionMask,
    type GetNodeCanvasDims,
    type PixelClipboardEntry,
} from "../lasso"
import { createGraphNode, committedNodeHeight } from "./nodeFactory"
import { commitParamsChange } from "./paramsCommit"
import { useNodeMenuHandlers } from "./hooks/useNodeMenuHandlers"
import { useHoistedNodeLookups } from "./hooks/useHoistedNodeLookups"
import { useSlotFacts, EMPTY_SLOT_FACTS, type SlotFactsRefresh } from "./hooks/useSlotFacts"
import { useSkeletonMount } from "./hooks/useSkeletonMount"
import { createGraphChannel, type GraphChannel } from "./graphChannel"
import { downstreamOf } from "./paramCommit"
import { batchedUpdates } from "../reconciler"
import { isImageUpstreamDriven, imagePaintScope } from "./imageNodeMode"
import { getFlipbookSessions } from "../canvas"
import { DragConnectionsLayer, StaticConnectionsLayer } from "./DragConnectionsLayer"
import { BoxSelectMarqueeLayer, ConnectionDragPreviewLayer, DropRefusalNotice, TimelineDropPreviewLayer } from "./GestureOverlayLayers"
import { GraphNodeSlot, type GraphNodeSlotCtx, type SlotFacts } from "./GraphNodeSlot"
import type { BoardConfirmRequest } from "./graphNodeSlotCtx"
import { applyRasterScale } from "./rasterScale"
import { NodeInteractionStore } from "./interactionStore"
import type { DesignTool, SelectOption } from "../components"
import type { Annotations, PenStroke, VectorPath, VectorAnchor, VectorGroup, FrameImageElement, TextObject } from "../graph-model"
import type { GlideStyle, GlideFit } from "../settings"
import { bakeMapping, pathToFillOps, parseFill, vectorPathBounds, translateAnchors } from "../vector"
import { strokeOverlapsRect } from "./penStrokeGeometry"
import { createRingPointerStore } from "./ringPointer"
import { bezierIntersectsRect } from "./bezierGeometry"
import { type NodeType, type NodePackage, type BoardView, generateConnectionId, isBrushToolMode, picksColorOnAlt } from "../document"
import type { ActionBarData, BrushSlotSnapshot, NodeGroupSlotView, ToolSlotHost } from "../action-bar"
import { ActionBar, nodeGroupView, createActionBarPointerFeed } from "../action-bar"
import { RecorderPanel } from "../record"
import { VoiceNotesPanel, voicePointerMove } from "../voice"
import { useSharedValue } from "../animation"
import type { PlaybackStore } from "../pipeline"
import {
    type Graph,
    type GraphNode,
    type Connection as ConnectionData,
    type ConnectionDragState,
    type SelectModifiers,
    type NodeChromeHandlers,
    type NodeDragStart,
    type NodeGraphConfig,
    type GraphCommandBridge,
    type NodeGraphAction,
    type PortType,
    type PortSide,
    type PortIdentifier,
    type ToolMode,
    type ImageAction,
    type TextToolDefaults,
    DEFAULT_TEXT_TOOL_DEFAULTS,
    NODE_WIDTH,
    NODE_HEIGHT,
    PORT_SIZE,
    HEADER_HEIGHT,
    PORT_ROW_HEIGHT,
    PORT_SECTION_PADDING,
    PILL_LINK_ICON_SIZE,
    BRUSH_PREVIEW_HEIGHT,
    crossDocLibraryKind,
    isCrossDocRef,
} from "./types"
import { PARAM_CONTAINER_PADDING, snapToGrid, GRID_SIZE, addFilterUsageCounts, paintToSolid } from "../graph-model"
import { nodeRegistry, followsInput, wireRules } from "../nodes"
import { nodeHasPreview, getNodePreviewLayout, NODE_PREVIEW_PADDING_TOP, BRUSH_PREVIEW_PADDING_BOTTOM } from "./nodePreviewLayout"
import { classifyExportedPrimitive, type ExportClassification } from "../board"
import type { PointerEvent, ScrollEvent, MagnifyEvent, LayoutEvent } from "../styles"
import { useDocumentOptional } from "../context"
import { useColors, useNodeGraph, useOverlay, useTypography, LIBRARY_LINK_COLORS } from "../theme"
import { GridSnapProvider } from "./GridSnapContext"
import { NodePanelHost, NodePanelHostProvider, NodePanelBoardProvider } from "./NodePanelLayer"
import type { Element } from "../magerie"
import { useTooltipController } from "../tooltip"
import type { OmniMenuAction } from "./types"
import type { PasteIntentKind } from "../paste"
import { boardNow } from "../determinism"

/** zIndex for world-container chrome that must stay above every node slot
 *  (slots carry the store's monotonically growing zOrder as native zIndex,
 *  so document order after the slots is no longer enough). */
const ABOVE_NODES_Z = 1_000_000_000


/** Clear a Set-valued state slot, keeping the previous reference when it is
 *  already empty so React bails out instead of re-rendering all of NodeGraph.
 *  These clears sit on gesture hot paths (pointer-down select, click-end,
 *  board-click clear) where the set is almost always already empty — an
 *  unconditional `new Set()` cost ~30ms per gesture edge (#314). */
function clearEmptyAware(setter: React.Dispatch<React.SetStateAction<Set<string>>>): void {
    setter(prev => prev.size === 0 ? prev : new Set())
}

/**
 * Params that belong to the WRAPPER, not to the shared thing it wraps, and so
 * must never echo to `instanceOf` siblings. Both are a Subgraph wrapper's own
 * presentation of one shared interior: `portSlots` carries its display ORDER
 * and re-export flags, `assetSlots` the same for asset rows. Port LABELS are
 * NOT wrapper-local - they follow the inner node - but they also
 * never travel through a param write, so exempting the arrays here is still
 * exactly right.
 * See `board/reconcile.ts` and `nodes/graph/subgraph/README.md`.
 */
const WRAPPER_LOCAL_PARAM_KEYS = new Set(["portSlots", "assetSlots"])

export interface NodeGraphProps {
    initialGraph: Graph
    /**
     * Action callback - the primary way to handle all graph events.
     * Emits typed actions for all operations (node move, resize, param change, etc.)
     *
     * Actions with `interim: true` are live updates during gestures.
     * Actions with `interim: false` mark gesture completion (for undo recording).
     *
     * @example
     * onAction={(action) => {
     *     switch (action.type) {
     *         case "paramChange":
     *             updateParam(action.nodeId, action.paramKey, action.value)
     *             if (!action.interim) recordToHistory()
     *             break
     *     }
     * }}
     */
    onAction?: (action: NodeGraphAction) => void
    /** Configuration for customizing behavior (extension points) */
    config?: NodeGraphConfig
    /**
     * External store for playback-hot values (textures, driven params, time).
     * Components subscribe per-node to avoid cascading re-renders.
     */
    playbackStore?: PlaybackStore
    /** Called with a bridge object on mount (and null on unmount) so the command system can invoke graph operations */
    onBridgeReady?: (bridge: GraphCommandBridge | null) => void
    /** Current tool mode (select or brush). Default: "select" */
    toolMode?: ToolMode
    /** Brush settings for painting. If not provided, uses a basic procedural default. */
    brushSettings?: BrushSettings
    /** The same as a live source, which wins over `brushSettings` (#912).
     *  The board reads it when a stroke starts and only the ring subscribes,
     *  so a change (a [ / ] press) does not re-render the board, as a new
     *  `brushSettings` object does. */
    brushSettingsSource?: BrushSettingsSource
    /** Called when a paint stroke completes on an Image node */
    onPaintStroke?: (nodeId: string, paintVersion: number, brushPreviewStroke?: { points: Array<{ x: number; y: number; pressure: number }>; sizeRatio: number; aspect: number; opacity: number; strokeId?: string }) => void
    /** Register a painted canvas texture in pipeline instance state */
    onRegisterPaintCanvas?: (nodeId: string, textureId: string, stateKey?: string) => void
    /** Clear a painted canvas from pipeline instance state */
    onClearPaintCanvas?: (nodeId: string, stateKey?: string) => void
    /** Read a value from pipeline instance state */
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    /**
     * Write a value to pipeline instance state. Currently used by the .mage
     * drag-drop path to seed `canvasDataAssetId` on inner Image nodes after
     * `wrapDocumentAsSubgraph` transplants their canvas blobs — without this,
     * painted canvases inside an imported subgraph stay blank until the
     * parent doc is saved+reloaded (which triggers `restoreCanvasData`).
     */
    setNodeInstanceState?: (nodeId: string, key: string, value: unknown) => void
    /** App's documentKey, stamped onto every emitted action so stale
     *  actions from an OLD NodeGraph instance (after a documentKey
     *  bump + remount) can be detected + rejected by the App. (#154) */
    documentKey?: number
    /** Per-node view-state scope for TESTS (timeline zoom survival). Leave
     *  undefined in production: documentKey bumps on subgraph nav. */
    viewStateScope?: number
    /** When this key changes, auto-frame all nodes (zoom to fit with padding). Used on document open/new. */
    autoFrameKey?: number
    /** The view the document was saved with (workspace.view, parsed): the
     *  auto-frame restores it instead of fitting. Only for the board a
     *  document opens on, never a subgraph interior. */
    initialView?: BoardView
    /** Top inset (e.g. titlebar height) to offset centering/fitting calculations */
    topInset?: number
    /** Where the top bar's drawn pills end, from the board's top: a panel
     *  kept inside the board stays a margin below it. topInset when unset. */
    chromeBottom?: number
    /** Called when a right-click context menu should be shown. The parent adapts items to the ContextMenu component. */
    onOpenContextMenu?: (items: import("./types").ContextMenuItem[], position: { x: number; y: number }) => void
    /** Code editor font size (from settings). Passed to Shader, Text, Markdown nodes. */
    codeFontSize?: number
    /** Runtime script errors per node id (JavaScript node execute-time
     *  failures - see #313). Shown on the CodeNode strip when no compile
     *  error is present. */
    codeRuntimeErrors?: ReadonlyMap<string, string>
    /** The pipeline's message per node whose last run failed
     *  (usePipeline().nodeErrors, #881). The node shows the error chip and
     *  everything after it the stale dot. */
    nodeErrors?: ReadonlyMap<string, string>
    /** Per-node generation status ("generating" | "error") for a node's Generate
     *  button. Render-time only; never persisted to node params / .mage. */
    generationStatuses?: ReadonlyMap<string, string>
    /** Whether grid snap is enabled by default (Shift toggles it off). Default: false */
    gridSnapEnabled?: boolean
    /** Rulers (Shift+R; a Frame's guides draw and snap only with them) and the pixel grid (Cmd+'). */ boardAids?: BoardAids
    /** Animate view jumps (F, Action Bar recalls, Reset Zoom) and node fits
     *  (Alt+F, Alt+Shift+F): the "Animate Transitions" setting. Default: false */
    animateTransitions?: boolean
    /** Seconds per Next / Previous Frame glide (#848). Default: 1 */
    glideSeconds?: number
    /** How a glide moves (#848, Settings > Node Graph > Glide). Default: "fly" */
    glideStyle?: GlideStyle
    /** How a glide frames its Frame (#848, Glide Fit). Default: "margin" */
    glideFit?: GlideFit
    /** Hide UI (#848): the grid, Frame outlines (but a selected one's), title
     *  pills, the Action Bar and the empty-board hint are off. Editing works. */
    chromeHidden?: boolean
    /** The board menu's Hide UI / Show UI. */
    onToggleChromeHidden?: () => void
    /** Grid size in world units. Default: GRID_SIZE (20) */
    gridSize?: number
    /** How many base grid lines per major (thicker) line. Default: 5 */
    gridMajorEvery?: number
    /** Initial viewport state (for restoring position after subgraph navigation) */
    initialViewport?: { x: number; y: number; scale: number }
    /** Whether to hide non-painting nodes while in brush mode. Default: false */
    hideOtherNodesWhilePainting?: boolean
    /** Brush cursor shows the shape texture's silhouette (settings
     *  `brushShapeCursor`, default true). False = plain circle ring. */
    brushShapeCursor?: boolean
    /** Draw the brush ring into the FRAMEBUFFER rather than handing it to the
     *  OS cursor, and keep it up during a stroke. Only a host that CAPTURES
     *  its frames wants this: an OS cursor is composited after read-back, so
     *  a screenshot of the app in brush mode otherwise contains no brush
     *  indicator at all. Set by the demo-video recorder. Default false. */
    softwareBrushCursor?: boolean
    /** Millisecond clock for the time-based parts of painting. Defaults to
     *  `Date.now`, which is right for a live app because a live app's stroke
     *  IS happening in real time.
     *
     *  A host that drives its own clock has to supply it, or the two disagree
     *  and the painting engine reads the difference as the user's hand (#667).
     *  Today that is QuickShape's DWELL: hold still for ~750ms and it replaces
     *  the freehand stroke with a recognized shape. The demo recorder advances
     *  a VIRTUAL clock and sleeps 8ms a frame, so any real-time hitch during a
     *  take - a shader compile on the first run after a build - reads as a
     *  hand holding still, and the stroke that gets recorded is a snapped
     *  polyline. Measured with the stall injector: 39% of the ink gone and a
     *  five-lobe squiggle recorded as two straight segments, with every other
     *  check in the take still green. */
    paintClock?: () => number
    /** Millisecond clock for the Frame States play preview (#670).
     *
     *  Same seam as `paintClock` above and for the same reason. The preview
     *  ticker measured elapsed time with `Date.now()`, so a host driving its
     *  own clock saw the animation run at the ratio between the two. Measured
     *  in the demo recorder, which advances 16.7ms of virtual clock per frame
     *  while spending roughly 100ms of wall on each: the glide ran about seven
     *  times fast, by a margin that depends on how fast the machine rendered,
     *  so two takes of one shot did not match. Everything downstream is
     *  already a pure function of t (pipeline-core/frameStateSchedule), so
     *  this is the only real-time read in the path.
     *
     *  When supplied, the same clock drives the other two node-local
     *  players, the Image node history popover's Play and the Flipbook
     *  preview (#686). They count timer fires otherwise, which a recorded
     *  take pumps at a machine-dependent rate: the history replay ran about
     *  three times fast in a take. */
    previewClock?: () => number
    /** Millisecond clock the code editor's commit debounce is measured on.
     *
     *  Same seam as `previewClock`, for the third real-time read a host can
     *  see. A code node commits its source 500ms after the last
     *  keystroke, on a `setTimeout` - and in the demo recorder the JS timer
     *  queue advances on the virtual clock AND on the wall, so the render
     *  updated two or three frames earlier or later depending on how fast the
     *  take rendered. With a clock the debounce is "500ms of THIS clock since
     *  the last keystroke". Omitted = the timer, which is what the app uses. */
    codeEditClock?: () => number
    /** Post-lift taper settle (#552): flick tapers converge over frames after
     *  pen-up instead of snapping in one, with the stroke commit deferred to
     *  settle end. Default OFF (tests/replay stay instant); the app opts in. */
    strokeSettle?: boolean
    /** Whether playback is currently active */
    isPlaying?: boolean
    /** Soft-pause playback tick (keeps isPlaying true, stops the timer) */
    suspendTick?: () => void
    /** Resume playback tick from current time position */
    resumeTick?: () => void
    /** Ref tracking isPlaying state (for synchronous reads in callbacks) */
    isPlayingRef?: React.MutableRefObject<boolean>
    /**
     * Active design tool (pen/laser-pointer/lasso), or null when the design
     * toolbar is hidden. When non-null, NodeGraph intercepts pointer events
     * for the corresponding tool (e.g. pen drawing).
     */
    activeDesignTool?: DesignTool | null
    /** Pen stroke color (from the TitleBar inline picker). */
    penColor?: string
    /** Pen stroke width in pixels. */
    penSize?: number
    /** Draw-time style for newly drawn vector paths/shapes (App default; #351). */
    vectorStyle?: VectorPath["style"]
    /** Text tool (#408) placement defaults; a fresh TextObject inherits these,
     *  and floating-toolbar edits push updates back through onTextToolDefaultsChange. */
    textToolDefaults?: TextToolDefaults
    /** `entry`: the undo entry the edit appended, null for none. */
    onTextToolDefaultsChange?: (patch: Partial<TextToolDefaults>, entry: Action | null) => void
    /** Laser glow color (from the TitleBar inline picker). */
    laserColor?: string
    /** Laser stroke width in pixels. */
    laserSize?: number
    /** Lasso sub-mode (Freeform / Rect). LassoOverlay branches its pointer
     *  logic on this. Default: "freeform". */
    lassoMode?: "freeform" | "rect"
    /** Fired when the lasso selection state crosses null ↔ non-null. The App
     *  uses this to gate the LassoToolbar's Transform button and the Cmd+T
     *  shortcut on whether a selection exists. */
    onLassoSelectionExistsChange?: (hasSelection: boolean) => void
    /** Whether the Lasso tool's Transform sub-mode is currently active.
     *  When true, NodeGraph lifts the selection's pixels (cut from source
     *  layers, rendered as floating overlays) and disables V-drag entry.
     *  Toggling false restores source layers and either commits or cancels
     *  the user transformation, depending on getLassoTransformExitIntent. */
    lassoTransformActive?: boolean
    /** Esc dismiss = cancel (restore source pixels). */
    onLassoTransformCancel?: () => void
    /** Enter dismiss = commit (bake user transformation into layer). */
    onLassoTransformCommit?: () => void
    /** Read by the lassoTransformActive useEffect when the flag flips
     *  false — chooses between cancel() and commit() on the hook. */
    getLassoTransformExitIntent?: () => "cancel" | "commit"
    /** A pixel paste (Cmd+V with the pixel clipboard loaded) has installed
     *  its floating pieces and needs the App to enter the Transform
     *  sub-mode so the pasted pixels get handles, Enter commits and Esc
     *  cancels. The App must also switch to the lasso tool: its auto-exit
     *  effect cancels transform whenever the active tool isn't lasso.
     *  Both state updates have to land in the SAME batch as the flag or
     *  that effect cancels the paste on the very next commit. */
    onRequestFloatingPaste?: () => void
    /** Fired when the Action Bar's standalone fallback writes workspace state
     *  directly (tests / examples with no App-level router). When
     *  `onActionBarChange` is provided, the App owns persistence + dirty
     *  marking and this is not called. */
    onWorkspaceDirty?: () => void
    /** Initial Action Bar for this graph level. When omitted, NodeGraph falls
     *  back to the document workspace bar (standalone / test use). The App
     *  passes the active level's seed so the bar is per-graph. See #256. */
    initialActionBar?: ActionBarData
    /** Routes a slot mutation up to the App, which decides persistence (root →
     *  workspace, subgraph → sidecar-on-exit). When omitted, NodeGraph writes
     *  the document workspace itself (the standalone fallback). */
    onActionBarChange?: (bar: ActionBarData) => void
    /** Recall a color slot: the App sets the active paint tool's color and
     *  activates Brush if no paint tool is active (#256). */
    onRecallColor?: (color: { r: number; g: number; b: number }) => void
    /** Alt-to-pick: Alt-click with Brush, Eraser or Smudge picked this colour
     *  off an Image node; the App makes it the brush colour. */
    onPickColor?: (color: { r: number; g: number; b: number }) => void
    /** Recall a brush slot: the App picks the preset for the active brush tool
     *  (activating Brush if no paint tool is active). See #256. */
    onRecallBrush?: (presetId: string) => void
    /** Recall a brush slot by its mal / userLib assetRef: the App applies the
     *  brush (#259); a User Library slot's `snapshot` wins (#273). */
    onRecallBrushAsset?: (assetRef: AssetRef, snapshot?: BrushSlotSnapshot) => void
    /** Resolve a stored brush preset id to a GPU thumbnail texture id, for the
     *  Action Bar's brush chips. App-owned (it holds the preset list + GPU);
     *  omitted in tests/examples, where the chip shows a fallback icon. */
    resolveBrushThumbnail?: (presetId: string, assetRef?: AssetRef, snapshot?: BrushSlotSnapshot) => string | undefined
    /** Bumps when brush thumbnails regenerate, so brush chips re-resolve (#256). */
    brushThumbnailVersion?: number
    /** The paint tool's current preset id, undefined off the paint tools; the
     *  Action Bar rings the brush slot that matches it (#256). */
    activeBrushPresetId?: string
    /** The App's paint tools: what Cmd+Alt+digit binds after a stroke, and a
     *  tool slot's recall (Action Bar 2). */
    toolSlots?: ToolSlotHost
    /** Recalling a node-group slot switches to the Pointer tool (#256). */
    onActivatePointerTool?: () => void
    /** Recall a lasso slot switches the App to the Lasso tool (#256). */
    onActivateLassoTool?: () => void
    /** Unified action log. Paint and V-drag actions are appended here
     *  with `scope: "node:<id>"`; graph snapshots come in via
     *  `useGraphHistory` (also wired to this same log). Optional — when
     *  omitted, NodeGraph creates a local log so the paint/V-drag
     *  pipelines still function. Real apps should share the log returned
     *  by `useGraphActions(...).actionLog` so Cmd+Z walks one
     *  chronological timeline across graph + canvas edits. */
    actionLog?: import("../actions").ActionLog
    /** Ref into which NodeGraph writes the Color Drop drag API. The
     *  PaintToolbar swatch reads this to drive the gesture from outside
     *  NodeGraph (the swatch holds the pointer capture, but the
     *  hit-test + fill logic lives here). Accepts window-relative
     *  coordinates from the swatch and converts internally. Cleared on
     *  unmount. */
    colorDropApiRef?: React.MutableRefObject<import("./hooks/types").ColorDropApi | null>
    /**
     * The parent applies every committed action and hands the result back as
     * `initialGraph` in the same React batch (GraphContentArea's history). A
     * committed param change then writes no local copy first: the graph it
     * hands back is the one truth, and a change only its node shows renders
     * that node alone (#960, #950). Leave it off for a parent whose graph
     * does not follow the actions.
     */
    graphFromActions?: boolean
    /** A board of 50+ nodes mounts as placeholders and hydrates a batch per
     *  frame (#917, hooks/useSkeletonMount). Default true. */
    skeletonMount?: boolean
}

/** The board's own props: the shell's, its graph after the channel, and
 *  the channel itself. */
interface NodeGraphBoardProps extends NodeGraphProps {
    graphChannel: GraphChannel
}

/** Monotonic counter for lasso-change Action ids (#151 follow-up:
 *  Cmd+D + lasso create/invert/add/subtract are undoable graph-scope
 *  actions in the unified ActionLog). */
let nextLassoActionId = 1

// One empty array per annotation kind for a document without it, so a sync
// that restores "none" again hands the same array back instead of a fresh `[]`
// (a fresh one re-renders everything keyed on it, #793). Frozen: state arrays
// are only ever replaced, never mutated.
const NO_STROKES = Object.freeze([]) as unknown as PenStroke[]
const NO_PATHS = Object.freeze([]) as unknown as VectorPath[]
const NO_GROUPS = Object.freeze([]) as unknown as VectorGroup[]
const NO_IMAGES = Object.freeze([]) as unknown as FrameImageElement[]
const NO_TEXTS = Object.freeze([]) as unknown as TextObject[]

const NodeGraphBoard = React.memo(function NodeGraphBoard({ initialGraph, graphChannel, graphFromActions = false, skeletonMount = true, onAction, config, playbackStore, onBridgeReady, toolMode = "select", brushSettings: brushSettingsProp, brushSettingsSource, onPaintStroke, onRegisterPaintCanvas, onClearPaintCanvas, getNodeInstanceState, setNodeInstanceState, documentKey, viewStateScope, autoFrameKey, initialView, topInset = 0, chromeBottom, onOpenContextMenu, codeFontSize = 14, codeRuntimeErrors, nodeErrors, generationStatuses, gridSnapEnabled = false, boardAids, animateTransitions = false, gridSize, gridMajorEvery, initialViewport, hideOtherNodesWhilePainting = false, brushShapeCursor = true, softwareBrushCursor = false, paintClock = boardNow, previewClock, codeEditClock, strokeSettle = false, isPlaying = false, suspendTick, resumeTick, isPlayingRef, activeDesignTool = null, penColor = "#f5f5f5", penSize = 4, vectorStyle = { fill: "none", stroke: "#f5f5f5", strokeWidth: 2 }, textToolDefaults, onTextToolDefaultsChange, laserColor = "#ef4444", laserSize = 5, lassoMode = "freeform", onLassoSelectionExistsChange, lassoTransformActive = false, onLassoTransformCancel, onLassoTransformCommit, getLassoTransformExitIntent, onRequestFloatingPaste, onWorkspaceDirty, initialActionBar: initialActionBarProp, onActionBarChange: onActionBarChangeProp, onRecallColor, onPickColor, onRecallBrush, onRecallBrushAsset, resolveBrushThumbnail, brushThumbnailVersion, activeBrushPresetId, toolSlots, onActivatePointerTool, onActivateLassoTool, actionLog: actionLogProp, colorDropApiRef, glideSeconds = 1, glideStyle = "fly", glideFit = "margin", chromeHidden = false, onToggleChromeHidden }: NodeGraphBoardProps) { // eslint-disable-line magerie/no-raw-hex-colors -- vectorStyle default carries near-white draw ink (#f5f5f5), a drawing default not theme chrome
    // Local fallback ActionLog so tests/examples that don't go through
    // useGraphActions still have a working paint pipeline. Real apps
    // pass `actionLogProp` from `useGraphActions(...).actionLog` so the
    // graph and canvas timelines share one Cmd+Z stack.
    //
    // #143 A5: backed by the native ledger via `ActionLog`. The
    // fallback `new ActionLog()` allocates a native handle; we
    // release it on unmount in the cleanup effect declared after usePainting.
    const actionLog = React.useMemo(() => actionLogProp ?? new ActionLog(), [actionLogProp])
    const ownedActionLog = !actionLogProp
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    // Track whether an interim gesture (drag/resize/rotate/slider) is in progress.
    // During gestures, NodeGraph owns the state — skip external sync to avoid
    // useGraphActions pushing back arrays with different references.
    const interimGestureActiveRef = useRef(false)
    const graphHeld = useCallback(() => interimGestureActiveRef.current, [])
    // Local copies of the graph: a write wins until the App hands down a new
    // graph, which replaces every one without a second render (#922, #950).
    const graphAnn = initialGraph.annotations
    const [nodes, setNodes, nodesMirror] = usePropMirror<GraphNode[]>(initialGraph, initialGraph.nodes, graphHeld)
    const [connections, setConnections, connectionsMirror] = usePropMirror<ConnectionData[]>(initialGraph, initialGraph.connections, graphHeld)
    const [penStrokes, setPenStrokes, penStrokesMirror] = usePropMirror<PenStroke[]>(initialGraph, graphAnn?.strokes ?? NO_STROKES, graphHeld)
    // The Frame's member state lives in the frame domain's store, one per
    // NodeGraph (#926 A10, docs/frame-member-store-design.md). Its member lists
    // keep the same contract as the mirrors above: vector paths (#350), Frame
    // raster members (#541), groups (nesting containers) and texts. The Frame
    // host syncs and subscribes to them (frame/useFrameMembers, step 7 B), so a
    // member edit renders it and not NodeGraph, and writes these refs for the
    // stable handlers.
    const memberStore = useMemo(createFrameMemberStore, [])
    // What core asks of the Frame domain (#926 A10 step 7,
    // docs/frame-domain-seams-design.md), the store behind it.
    const framePort = useMemo(() => createFrameBoardPort(memberStore), [memberStore])
    // Feeds the Action Bar's show-on-approach. Capture phase: no child's
    // stopPropagation hides a move from it.
    const actionBarPointer = useMemo(createActionBarPointerFeed, [])
    const handleRootPointerMoveCapture = useCallback((e: PointerEvent) => {
        actionBarPointer.emit({ x: e.x, y: e.y, pressed: e.buttons !== 0 })
        framePort.view.onPointerMoveCapture(e)
        voicePointerMove(e)
    }, [actionBarPointer, framePort])
    const handleRootPointerLeave = useCallback(() => actionBarPointer.emit(null), [actionBarPointer])
    // The images this graph hands down, for the Frame slot stamp's upstream
    // hash (a sync, no subscription; the host repeats it with the same arrival).
    const frameImages = memberStore.lists.images.sync(initialGraph, graphAnn?.images ?? NO_IMAGES, graphHeld)
    // A gesture's hold lets go. The App hands down the gesture's final graph
    // when the final write changes it; when the final write repeats the last
    // interim one (a Levels handle let go where it last moved) it hands down
    // none, and the board showed the value from before the gesture until
    // something else rendered it (a pointer move; a replay's take has none).
    // A frame on, what was handed down last shows: by then a final graph has
    // rendered (the check is a no-op), and with none the last one handed down
    // is the App's. Not at once: what arrived mid-gesture may be from its
    // start, and it would show for a frame before the final graph.
    const releaseFrameRef = useRef<number | null>(null)
    const releaseGraphHold = useCallback(() => {
        if (!interimGestureActiveRef.current) return
        interimGestureActiveRef.current = false
        if (releaseFrameRef.current !== null) cancelAnimationFrame(releaseFrameRef.current)
        releaseFrameRef.current = requestAnimationFrame(() => {
            releaseFrameRef.current = null
            nodesMirror.released()
            connectionsMirror.released()
            penStrokesMirror.released()
            for (const list of Object.values(memberStore.lists)) list.released()
        })
    }, [nodesMirror, connectionsMirror, penStrokesMirror, memberStore])
    useEffect(() => () => {
        if (releaseFrameRef.current !== null) cancelAnimationFrame(releaseFrameRef.current)
    }, [])
    const frameImagesRef = useRef<FrameImageElement[]>(NO_IMAGES)
    // A paced agent paint call's way to stop (mcp/paint.ts): the bridge
    // parks it here; a user pointer-down on the board, or a press on a node
    // (handleNodeDragStart), fires it first.
    const agentPaintInterruptRef = useRef<(() => void) | null>(null)
    // Cmd/Ctrl + drag on an image node moves a layer's content (bound after
    // usePainting, which owns the layers; the drag handlers come first).
    const layerContentDragRef = useRef<LayerContentDrag | null>(null)
    const vectorPathsRef = useRef<VectorPath[]>(NO_PATHS)
    // Resolved per-frame state data (the store's; written by useFrameBoard
    // below), read by callbacks declared earlier in this component.
    const frameStateDataRef = memberStore.stateData
    const vectorGroupsRef = useRef<VectorGroup[]>(NO_GROUPS)
    // The member selection, in the same store: vector paths (#350 Phase 2: one
    // shows anchor editing and the style bar, several a dashed highlight only),
    // image members (#541, exclusive with paths) and Frame groups (#993,
    // exclusive with the members). Independent of node and stroke selection;
    // cleared on tool change away from Pointer, on Escape and by clearSelection
    // (empty click). NodeGraph does not subscribe: its readers run below it
    // (frame/FrameBoardProvider), and the refs are the store's, so a handler
    // reads the selection as it is now.
    const { paths: selectedVectorPathIdsRef, images: selectedFrameImageIdsRef, groups: selectedFrameGroupIdsRef } = memberStore.selectionRefs

    // Stamp Stroke pressure envelope. Session-global (one curve for all stamps),
    // a tool-level preference not path data. Persisting it into settings across
    // launches is a follow-up; session state is enough for v1.

    // Vector Frame membership version, in the member store. Bumps ONLY when
    // frame membership changes (capture / release / member delete), never on
    // anchor or style edits: the host publishes the Frame bodies' member
    // stamps on it, so anchor-drag previews (a new path list per move) render
    // no body (the #267 per-move contract).
    const bumpVectorFrameMembership = memberStore.bumpMembership

    // Ref mirror so the pen commit callback can stay referentially stable while
    // still reading the current list when building the next state.
    const penStrokesRef = useRef(penStrokes)
    penStrokesRef.current = penStrokes
    // Lasso selection — session-only (not persisted to .mage). null means no
    // active selection. Phase 2 only applies "replace" ops, so the ops list
    // always has at most one entry.
    const [lassoSelection, setLassoSelection] = useState<Selection | null>(null)
    // A selection step restores on the board mounted when it is applied,
    // not on this one (#823 S3).
    const boundSetLassoSelection = useLogBound(actionLog, "lassoSelection", setLassoSelection)
    const setLiveLassoSelection = useCallback(
        (next: React.SetStateAction<Selection | null>) => boundSetLassoSelection()(next),
        [boundSetLassoSelection],
    )
    // Ref mirror so the stable Cmd+D handler can read the current value
    // without taking it as a dep.
    const lassoSelectionRef = useRef(lassoSelection)
    lassoSelectionRef.current = lassoSelection

    // Lasso state changes (Cmd+D, lasso-create, invert, add/subtract)
    // are recorded as `graph`-scope undoable actions in the unified
    // ActionLog. This gives Photoshop-style "Cmd+Z restores the
    // selection I just cleared" UX without polluting the per-Image-
    // node history scrubber — the scrubber filters by `node:<id>`
    // scope, so graph-scope lasso changes don't increment its
    // counter and don't show up in its replay (any selection state
    // that does briefly restore as a side effect of walking past
    // these entries gets cleared by handleHistoryScrub's final
    // setLassoSelection(null)).
    //
    // V-drag commits do NOT use this helper — their existing single
    // pixel+selection action keeps Cmd+Z restoring both with one
    // keystroke. This helper is for *pure* selection mutations.
    const recordLassoChange = useCallback((
        before: Selection | null,
        after: Selection | null,
        label: string,
    ) => {
        if (before === after) return  // no-op
        actionLog.append({
            id: `lasso-${Date.now()}-${nextLassoActionId++}`,
            scope: "graph",
            kind: "lasso-change",
            label,
            timestamp: Date.now(),
            apply()  { setLiveLassoSelection(after) },
            revert() { setLiveLassoSelection(before) },
        })
    }, [actionLog, setLiveLassoSelection])
    // Stable ref so the [] -dep handleKeyDown (Cmd+D handler) can
    // reach the latest recordLassoChange without churning.
    const recordLassoChangeRef = useRef(recordLassoChange)
    recordLassoChangeRef.current = recordLassoChange

    // Mirror JS Selection → native LassoState. Every selection change
    // rebuilds the native state: clear, replay ops, restore inverted.
    // Brute-force (O(ops)) per change; ops lists are tiny so cost is
    // negligible. Native state's monotonic version bumps drive the
    // per-canvas mask cache in `magerie.lasso.state.maskForCanvas` so
    // gesture-rate dabs don't re-rasterize when nothing changed.
    useEffect(() => {
        if (typeof magerie === "undefined" || !magerie.lasso?.state) return
        const state = magerie.lasso.state
        state.clear()
        if (lassoSelection === null) return
        for (const op of lassoSelection.ops) {
            state.applyOp(op.type, op.polygon.map(p => ({ x: p.x, y: p.y })))
        }
    }, [lassoSelection])
    // Fire onLassoSelectionExistsChange when the boolean (selection-exists) flips.
    // Re-firing on every Selection mutation would be noisy; the App only
    // cares about presence/absence to gate the Transform button.
    const onLassoSelectionExistsChangeRef = useRef(onLassoSelectionExistsChange)
    onLassoSelectionExistsChangeRef.current = onLassoSelectionExistsChange
    const hasLassoSelection = lassoSelection !== null
    useEffect(() => {
        onLassoSelectionExistsChangeRef.current?.(hasLassoSelection)
    }, [hasLassoSelection])
    const handleLassoCommit = useCallback((op: SelectionOp) => {
        // Read the previous state from the ref so we can also record
        // an undoable graph-scope action (#151 follow-up). The state
        // mutation itself is unchanged.
        const prev = lassoSelectionRef.current
        // Store the selection exactly as drawn — no clipping to Image-node
        // bounds, so the marching ants are the literal shape the user lassoed
        // (may sit over empty board). A shift-add/subtract appends to the
        // existing concrete ops; a replace discards them.
        const next = applySelection(prev, op)
        setLassoSelection(next)
        const label = (
            op.type === "replace"  ? (prev ? "Replace selection" : "Select")
          : op.type === "union"    ? "Add to selection"
          : op.type === "subtract" ? "Subtract from selection"
          : /* intersect */          "Intersect selection"
        )
        recordLassoChange(prev, next, label)
    }, [recordLassoChange])
    // The selection mask ref is forward-declared here (initially null)
    // because usePainting consumes it BUT the mask itself depends on
    // `nativeSessionsRef` (for canvas-dim lookups), which usePainting
    // provides. The mask is populated below the usePainting call. Reads
    // happen via .current at dab time, long after the render completes.
    const lassoSelectionMaskRef = useRef<SelectionMask | null>(null)
    // Ref mirror for selected stroke ids — declared here so stroke-drag callbacks
    // above the selection-state block can read the fresh set without taking a dep
    // on it (state is defined later, ref is assigned inline where it's declared).
    const selectedStrokeIdsRef = useRef<Set<string>>(new Set())
    // Ref mirror for activeDesignTool — read inside stable pointer handlers to
    // avoid rebuilding them every render just to pick up a tool switch.
    const activeDesignToolRef = useRef(activeDesignTool)
    activeDesignToolRef.current = activeDesignTool

    // Grid snap refs — read in perf-sensitive callbacks (handleNodeMove) to avoid
    // stale closures without adding deps that would break memoisation.
    const gridSnapEnabledRef = useRef(gridSnapEnabled)
    gridSnapEnabledRef.current = gridSnapEnabled
    const gridSizeRef = useRef(gridSize)
    gridSizeRef.current = gridSize

    // Hidden node visibility toggle
    const [showHiddenNodes, setShowHiddenNodes] = useState(false)
    const showHiddenNodesRef = useRef(false)
    showHiddenNodesRef.current = showHiddenNodes

    // Refs to track the LATEST nodes/connections values for use in callbacks
    // This is needed because React batches state updates, so the closure values
    // in event handlers may be stale. We update these refs inside setNodes/setConnections.
    const latestNodesRef = useRef(nodes)
    const latestConnectionsRef = useRef(connections)

    // Actual rendered heights from onLayout (for accurate box selection)
    const measuredNodeHeights = useRef(new Map<string, number>())
    const handleNodeMeasuredHeight = useCallback((nodeId: string, height: number) => {
        measuredNodeHeights.current.set(nodeId, height)
    }, [])

    // O(1) node lookup by ID
    const nodeMap = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes])
    // Ref mirror of nodeMap — allows getPortWorldPosition to read current data
    // without depending on nodeMap (keeps callback stable across renders).
    // Also updated directly during resize/rotate gestures (before React state commits).
    const nodeMapRef = useRef(nodeMap)
    nodeMapRef.current = nodeMap

    // Forward ref for `recompositeNode` (defined later via `usePainting`),
    // used by the initialGraph sync effect to recomposite Image-node layers
    // changed by undo/redo.
    const recompositeNodeRef = useRef<((nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => void) | null>(null)
    // Forward ref for `getFilteredTexture` so the scrub composite can
    // honor each layer's cached filter output (defined later via
    // `usePainting`). Without this, scrubbing back on a filter-heavy
    // image would read raw layer textures and look unfiltered.
    const getFilteredTextureRef = useRef<((nodeId: string, layerId: string) => string | undefined) | null>(null)

    // A new graph from the App (an edit, undo/redo): its native side. The
    // mirrors above follow the prop in the same render, so this runs in the
    // same commit: input between commit and a passive effect would read the
    // previous latestNodesRef under the new board.
    useLayoutEffect(() => {
        // During interim gestures, NodeGraph owns the state — skip sync
        if (interimGestureActiveRef.current) return

        // Detect Image-node `layers` arrays that changed identity (undo/redo
        // of opacity/blendMode/visibility/etc.) and recomposite. The
        // explicit `recompositeNode` call only happens inside
        // `handleLayerAction`; undo bypasses that path because it just
        // reverts the stored graph snapshot. Without this, slider/UI
        // reflects the reverted opacity but the displayed composite still
        // shows the post-edit pixels.
        //
        // CRITICAL: `recompositeNode` -> `syncNativeLayersForNode` reads
        // from `latestNodesRef.current` to derive the layer props it
        // pushes to the native session. We MUST update the ref before
        // the recomposite calls so the sync uses the post-undo layer
        // state, not the pre-undo one. (Regression: scrubbing back
        // across an opacity change applied the OLD opacity to native
        // because the ref hadn't been updated yet.)
        const prevNodes = latestNodesRef.current
        latestNodesRef.current = initialGraph.nodes
        latestConnectionsRef.current = initialGraph.connections

        for (const next of initialGraph.nodes) {
            if (next.type !== "image") continue
            const prev = prevNodes.find(n => n.id === next.id)
            if (!prev) continue
            const prevLayers = (prev.params as Record<string, unknown> | undefined)?.layers as Layer[] | undefined
            const nextLayers = (next.params as Record<string, unknown> | undefined)?.layers as Layer[] | undefined
            if (prevLayers !== nextLayers && nextLayers) {
                const nextActiveId = (next.params as Record<string, unknown> | undefined)?.activeLayerId as string | undefined
                recompositeNodeRef.current?.(next.id, nextLayers, nextActiveId)
            }
        }

        // Drop the RAISED values only when this sync is a pure reorder - the
        // same ids in a different order, which is Bring to Front / Send to
        // Back or an undo of one. Stacking then falls back to the restored
        // array order, which is the point of those commands.
        //
        // Not on EVERY external sync: a plain node move is one (the app
        // applies the move action and hands back a new graph), and a reset
        // there dropped the node you had just dragged behind a Frame's art
        // the instant you released the mouse.
        const prevIds = prevNodes.map(n => n.id)
        const nextIds = initialGraph.nodes.map(n => n.id)
        const sameSet = prevIds.length === nextIds.length && prevIds.every(id => nextIds.includes(id))
        if (sameSet && prevIds.some((id, i) => id !== nextIds[i])) interactionStore.resetZOrder()
    }, [initialGraph])

    // Use refs to avoid re-running effects when callbacks change
    const onActionRef = useRef(onAction)
    onActionRef.current = onAction

    // documentKey stamping (#154): every emitted action carries the
    // documentKey this NodeGraph instance was mounted under. The App
    // checks this in handleAction / handleActionApplied and rejects
    // stale actions (e.g., trailing pointer-ups from an OLD NodeGraph
    // instance after a documentKey bump + remount). Replaces the
    // older `subgraphTransitioningRef` guard.
    const documentKeyRef = useRef(documentKey)
    documentKeyRef.current = documentKey

    // Helper to emit actions (calls onAction if provided)
    const emitAction = useCallback((action: NodeGraphAction) => {
        // Track interim gesture state for sync effect suppression
        if ("interim" in action) {
            if ((action as { interim?: boolean }).interim) interimGestureActiveRef.current = true
            else releaseGraphHold()
        }
        // A Frame's params mid-gesture go to the member store (the port).
        framePort.paramWritten(action, latestNodesRef.current)
        // Stamp the documentKey so App can reject stale actions.
        const stamped = documentKeyRef.current !== undefined
            ? { ...action, _documentKey: documentKeyRef.current }
            : action
        onActionRef.current?.(stamped)
    }, [framePort, releaseGraphHold])

    // The texts the board shows (the store's mirror, which the Frame host's
    // text tool syncs), read at event time.
    const textsRef = useMemo(() => ({ get current() { return memberStore.lists.texts.shown() ?? NO_TEXTS } }), [memberStore])
    const { texts: selectedTextObjectIdsRef, editingText: editingTextIdRef } = memberStore.selectionRefs


    // Pen tool: commit a completed stroke to local state and fire an action so
    // it flows into useGraphActions → useGraphHistory (undo/redo) and eventually
    // to save on disk. Stable so PenOverlay doesn't re-run its memo on every frame.
    const handlePenStrokeCommit = useCallback((stroke: PenStroke) => {
        setPenStrokes(prev => [...prev, stroke])
        emitAction({ type: "addStroke", stroke })
    }, [emitAction])

    // Joint drag state shared between node-initiated and stroke-initiated drags.
    // A drag gesture may move any mix of nodes and strokes; these refs capture
    // the pre-drag snapshot so translations re-derive each frame from the
    // originals (no drift) and commit atomically on release under one undo entry.
    // - jointDragStrokesRef: original stroke data, populated by either entry
    //   point when strokes are in the selection at drag-start.
    // - jointDragNodesRef: node ids to translate, populated by the STROKE entry
    //   when nodes are also selected. Node-initiated drags use the existing
    //   draggingNodeIdsRef / movedIds machinery instead.
    // We never emit interim actions (the reducer applies every action to
    // latestGraphRef, so per-frame interims would drift and the final would
    // stack on the drift); local previews drive the gesture, one final action
    // at drag-end is all history records.
    const jointDragStrokesRef = useRef<Map<string, PenStroke> | null>(null)
    const jointDragNodesRef = useRef<string[] | null>(null)

    // Emit one action covering whatever mix of nodes and strokes moved.
    // Picks the narrowest action type (moveNodes / moveStrokes / moveSelection)
    // so single-type gestures preserve their existing semantics.
    const emitFinalMove = useCallback((nodeIds: string[], strokeIds: string[], pathIds: string[], dx: number, dy: number, imageIds: string[] = [], textIds: string[] = [], groupIds: string[] = []) => {
        if (dx === 0 && dy === 0) return
        const hasNodes = nodeIds.length > 0
        const hasStrokes = strokeIds.length > 0
        const hasPaths = pathIds.length > 0
        const hasImages = imageIds.length > 0
        const hasTexts = textIds.length > 0
        const hasGroups = groupIds.length > 0
        if (!hasNodes && !hasStrokes && !hasPaths && !hasImages && !hasTexts && !hasGroups) return
        // moveSelection is the only action that carries vector paths / image /
        // text members, so any gesture with frame members - or a mixed
        // node+stroke gesture - coalesces into one moveSelection => one undo.
        if (hasPaths || hasImages || hasTexts || hasGroups || (hasNodes && hasStrokes)) {
            emitAction({ type: "moveSelection", nodeIds, strokeIds, pathIds, imageIds, textIds, groupIds, dx, dy, interim: false })
        } else if (hasNodes) {
            emitAction({ type: "moveNodes", nodeIds, dx, dy, interim: false })
        } else {
            emitAction({ type: "moveStrokes", strokeIds, dx, dy, interim: false })
        }
    }, [emitAction])

    // handleStrokeDragMove / handleStrokeDragEnd are defined LATER in the file
    // (after the node-drag refs they depend on — SharedValues, draggingNodeIds
    // setter, etc). They still use the refs declared above (jointDragStrokesRef,
    // jointDragNodesRef, emitFinalMove) — grouped here so the joint-drag data
    // model stays in one place.

    // Interaction store (#314): selection / dragging / z-order live
    // OUTSIDE React state so gesture edges never re-render NodeGraph's body.
    // Per-node GraphNodeSlots, the connection layers, and the debug probe
    // subscribe to their own slices; gesture logic reads/writes imperatively.
    const interactionStore = useMemo(() => new NodeInteractionStore(), [])

    // Base stacking: a node that has never been raised paints in document
    // order. Pushed into the store, so slots / Frame art / Frame chrome all
    // read one answer (interactionStore's stacking section).
    useEffect(() => {
        interactionStore.setDocumentOrder(nodes.map(n => n.id))
    }, [nodes, interactionStore])

    // Facade with MutableRefObject shape so the dozens of existing
    // `selectedNodeIdsRef.current` readers (and the occasional writer) keep
    // working — reads see the store's live set, writes route to setSelection.
    const selectedNodeIdsRef = useMemo(() => ({
        get current(): Set<string> {
            return interactionStore.getSelection() as Set<string>
        },
        set current(ids: Set<string>) {
            interactionStore.setSelection(ids)
        },
    }), [interactionStore]) as React.MutableRefObject<Set<string>>

    // Node selection (without command integration for now). Don't pull
    // `selectedNodeIds` out here: in store mode it's a render-time snapshot
    // (the store replaces its set per change), so callbacks capturing it go
    // stale — read `selectedNodeIdsRef.current` at event time instead.
    const {
        handleNodeSelect: rawHandleNodeSelect,
        handleNodeClickEnd,
        clearSelection: clearNodeSelection,
        selectNodes,
        isSelected,
    } = useNodeSelection({ store: interactionStore })

    // Node double-click detection for subgraph entry
    const nodeClickTimeRef = useRef<PressTime | null>(null)
    const nodeClickIdRef = useRef("")
    const wrappedHandleNodeClickEnd = useCallback((nodeId: string, at?: PressTime) => {
        const now = at ?? pressTime()
        if (nodeId === nodeClickIdRef.current && isDoublePress(nodeClickTimeRef.current, now, 400)) {
            // Double-click detected
            nodeClickTimeRef.current = null
            nodeClickIdRef.current = ""
            const node = latestNodesRef.current.find(n => n.id === nodeId)
            if (node && config?.onNodeDoubleClick?.(node)) return
        }
        nodeClickTimeRef.current = now
        nodeClickIdRef.current = nodeId
        // Click-without-drag on a selected node in a MIXED selection (strokes,
        // connections, or extra nodes): reduce the selection to just this
        // node so the next gesture acts on a single target. Matches Excalidraw
        // semantics — clicking an item already in the group picks just it out.
        const nodeIds = selectedNodeIdsRef.current
        const hasCrossType = selectedStrokeIdsRef.current.size > 0
            || selectedConnectionIdsRef.current.size > 0
        if (nodeIds.has(nodeId) && (nodeIds.size > 1 || hasCrossType)) {
            selectNodes([nodeId])
            clearEmptyAware(setSelectedConnectionIds)
            clearEmptyAware(setSelectedStrokeIds)
            return
        }
        handleNodeClickEnd(nodeId)
    }, [handleNodeClickEnd, config, selectNodes])

    // Connection selection state
    const [selectedConnectionIds, setSelectedConnectionIds] = useState<Set<string>>(new Set())

    // Pen-stroke selection state (annotations layer — selectable alongside nodes
    // and connections via the Pointer/V tool).
    const [selectedStrokeIds, setSelectedStrokeIds] = useState<Set<string>>(new Set())
    selectedStrokeIdsRef.current = selectedStrokeIds

    // Clear all selection (nodes + connections + strokes + vector path edit)
    const clearSelection = useCallback(() => {
        clearNodeSelection()
        clearEmptyAware(setSelectedConnectionIds)
        clearEmptyAware(setSelectedStrokeIds)
        interactionStore.notifySelectionCleared()   // the Frame members and a Timeline's clip too (#749)
    }, [clearNodeSelection, interactionStore])
    // The member store clears on the board's deselect-all, as a Timeline does.
    useEffect(() => interactionStore.subscribeSelectionCleared(memberStore.clear), [interactionStore, memberStore])

    // Handle node select — clears connection + stroke selection ONLY when the
    // click would replace the node selection. Plain click on an already-
    // selected node, Ctrl/Cmd clicks, and drag-start addOnly preserve cross-
    // type selection so a mixed box-select (nodes + strokes) can still be
    // dragged as a group after the pointer-down on any member.
    const handleNodeSelect = useCallback((nodeId: string, modifiers: SelectModifiers) => {
        altKeyOnSelectRef.current = modifiers.altKey
        const isMulti = modifiers.metaKey || modifiers.ctrlKey || modifiers.shiftKey
        const isAddOnly = !!modifiers.addOnly
        const wouldReplace = !isMulti && !isAddOnly && !selectedNodeIdsRef.current.has(nodeId)
        if (wouldReplace) {
            // Empty-aware clear: an unconditional `new Set()` here re-rendered
            // ALL of NodeGraph synchronously inside the pointer-down handler
            // (~30ms on QuickJS/Windows, #314).
            clearEmptyAware(setSelectedConnectionIds)
            clearEmptyAware(setSelectedStrokeIds)
        }
        // Selecting brings a node to the front, not just dragging it.
        // Store-only, so it notifies that one slot - the slot
        // applies it as a native zIndex, and the Frame chrome + member groups
        // read the same value.
        interactionStore.bumpZ([nodeId])
        rawHandleNodeSelect(nodeId, modifiers)
    }, [rawHandleNodeSelect, interactionStore])

    // Handle connection select
    const handleConnectionSelect = useCallback((connId: string, modifiers: SelectModifiers) => {
        const { metaKey, ctrlKey, shiftKey } = modifiers
        const isMultiSelectKey = metaKey || ctrlKey || shiftKey

        // Clear node + stroke selection when selecting connections
        clearNodeSelection()
        clearEmptyAware(setSelectedStrokeIds)

        if (isMultiSelectKey) {
            // Toggle selection
            setSelectedConnectionIds(prev => {
                const next = new Set(prev)
                if (next.has(connId)) {
                    next.delete(connId)
                } else {
                    next.add(connId)
                }
                return next
            })
        } else {
            // Replace selection
            setSelectedConnectionIds(new Set([connId]))
        }
    }, [clearNodeSelection])

    // Handle stroke select — mirrors connection select. Shift/Cmd/Ctrl toggles
    // within the stroke set. Plain click on an already-selected stroke
    // preserves the full selection (including nodes + connections) so the
    // subsequent drag acts on the whole group. Plain click on an unselected
    // stroke replaces the selection with just that stroke.
    const handleStrokeSelect = useCallback((strokeId: string, modifiers: SelectModifiers) => {
        const { metaKey, ctrlKey, shiftKey } = modifiers
        const isMultiSelectKey = metaKey || ctrlKey || shiftKey

        if (isMultiSelectKey) {
            setSelectedStrokeIds(prev => {
                const next = new Set(prev)
                if (next.has(strokeId)) next.delete(strokeId)
                else next.add(strokeId)
                return next
            })
            return
        }

        if (selectedStrokeIdsRef.current.has(strokeId)) {
            // Already part of current selection — preserve the whole group
            // (nodes + connections + strokes) for joint drag.
            return
        }

        // Plain click on an unselected stroke: replace the selection entirely.
        // Sync the ref synchronously alongside the queued state update — the
        // first pointermove of a single click-and-drag gesture fires before
        // React commits the state, and `handleStrokeDragMove` reads this ref
        // to snapshot drag originals. Without the synchronous write the
        // first-frame snapshot is empty and the stroke fails to track the
        // cursor until the user releases and re-grabs.
        const next = new Set([strokeId])
        selectedStrokeIdsRef.current = next
        setSelectedStrokeIds(next)
        clearNodeSelection()
        clearEmptyAware(setSelectedConnectionIds)
    }, [clearNodeSelection])

    // What a moving view needs each frame besides the native transform:
    // shared by pinch zoom and the view transitions (set below, where the
    // selection refs live).
    const viewTickRef = useRef<(() => void) | null>(null)
    // The Frame glide (#848): the hook sits below the bridge and the menu.
    const frameGlideRef = useRef({ next: () => {}, previous: () => {}, boardBounds: (): GlideBounds | null => null })
    // Viewport state and coordinate transforms (from shared hook)
    const {
        viewportX, viewportY, viewportScale,
        getViewport, worldToScreen, screenToWorld,
        handleLayout, triggerRender, subscribeScale, notifyScale, containerSize,
        setView, isViewTransitioning,
    } = useViewport({
        ...(initialViewport ? {
            initialX: initialViewport.x,
            initialY: initialViewport.y,
            initialScale: initialViewport.scale,
        } : {}),
        animateTransitions,
        viewTickRef,
    })
    // A pan moves the view without a render or a scale tick; a panel kept
    // inside the board (NodePanelLayer's SidePanel) hears pans here and the
    // rest through subscribeScale.
    const panListenersRef = useRef(new Set<() => void>())
    const notifyPan = useCallback(() => { for (const l of panListenersRef.current) l() }, [])
    const subscribeView = useCallback((listener: () => void) => {
        panListenersRef.current.add(listener)
        const off = subscribeScale(listener)
        return () => { panListenersRef.current.delete(listener); off() }
    }, [subscribeScale])

    // The world container's binding, shared with the node panel layer, which
    // sits above the tool overlays (NodePanelLayer.tsx).
    const worldTransform = useMemo(() => ({
        translateX: viewportX.id, translateY: viewportY.id, scale: viewportScale.id,
    }), [viewportX, viewportY, viewportScale])

    // Stable getter for current scale (reference-stable, always returns current value)
    // Used by ImageNode's useResize to avoid stale scale during resize
    const getScale = useCallback(() => viewportScale.value as number, [viewportScale])

    // Measured parameter port positions (world-space Y per param key per node)
    // Updated by onLayout callbacks from NodeParameters → Node → here. A ref,
    // read through getPortWorldPosition: a change re-renders only the node's
    // slot (nudgeNode), never this body. Every animatable param has an aligned
    // row, so a board-wide render per report cost up to ~6 ms a row: twice per
    // node added from the menu, ~1.9 s while an agent added 160 nodes (#793).
    const paramPortWorldYRef = useRef(new Map<string, Map<string, number>>())
    const paramWireLayoutBumpRef = useRef<((nodeId: string) => void) | null>(null)

    const handleParamPositions = useCallback((nodeId: string, positions: Map<string, number>) => {
        const existing = paramPortWorldYRef.current.get(nodeId)
        let changed = !existing || existing.size !== positions.size
        if (!changed && existing) {
            for (const [key, value] of positions) {
                if (Math.abs((existing.get(key) ?? -9999) - value) > 0.5) {
                    changed = true
                    break
                }
            }
        }
        if (changed) {
            paramPortWorldYRef.current.set(nodeId, new Map(positions))
            // The slots are memoized and this changes no slot prop, so the
            // node's own port circles would keep the pre-measurement estimate
            // (a pixel off on every freshly opened board) until something else
            // re-rendered the slot. Nudge just this node's slot.
            interactionStore.nudgeNode(nodeId)
            paramWireLayoutBumpRef.current?.(nodeId)
        }
    }, [interactionStore])

    // The board scope: its commands and its own keys live there.
    useScope("board")

    // Container coords of the last pointer move over the board; NaN until
    // the first one, so an early Tab spawns at the view centre (F7).
    const mousePos = useRef({ x: NaN, y: NaN })
    // Track keyboard modifiers for click handlers
    const modifiers = useRef<SelectModifiers>({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })

    // Space+drag and middle-mouse-button pan state. isPanning lives here
    // (not inside useNodeGraphPointerHandlers) because the Space-release
    // keyboard handler also clears it. The pre-track refs (panStartScreen,
    // panStartViewport, didPan, lastClick*) moved into the pointer-handlers
    // hook in audit 10 wave B #5b — they had no out-of-hook readers.
    const spaceHeld = useRef(false)
    const spacePannedRef = useRef(false)
    const isPanning = useRef(false)
    // Trigger re-render after pan so debug-viewport text updates with SharedValue state
    const [, setPanVersion] = useState(0)
    // The board's claims on the cursor (docs/cursor-states.md): a pan's
    // grabbing, a held Space's grab, a two-finger scroll's grabbing. Each is
    // released by what ends it, and all of them on unmount.
    const panCursor = useCursorClaim("gesture")
    const spaceCursor = useCursorClaim("gesture")
    const scrollCursor = useCursorClaim("gesture")
    // Debounce timer for scroll-pan cursor (two-finger trackpad)
    const scrollCursorTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    // Debounce timer for zoom-quality re-rasterization (500ms after zoom stops)
    const zoomQualityTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    // Both die with the board (#897): left running, the zoom one set the
    // global text raster scale from a dead board's viewport, under whatever
    // board came next.
    useEffect(() => () => {
        if (scrollCursorTimer.current) clearTimeout(scrollCursorTimer.current)
        if (zoomQualityTimer.current) clearTimeout(zoomQualityTimer.current)
    }, [])

    // Box selection (extracted hook)
    const {
        boxSelect,
        boxSelectRectRef,
        boxSelectStartPos,
        updateBoxSelect,
        tryStartBoxSelect,
        endBoxSelect: endBoxSelectGesture,
        clearBoxSelect,
    } = useBoxSelect()

    // Clipboard for copy/paste (extracted hook). The open document rides
    // along so a paste into another document brings the copied nodes' blobs
    // (#707); a ref, read at copy / paste time.
    const clipboardDocument = useDocumentOptional()?.handle ?? null
    const clipboardDocumentRef = useRef(clipboardDocument)
    clipboardDocumentRef.current = clipboardDocument
    const onClipboardCopied = useCallback((pkg: NodePackage) => emitAction({ type: "clipboardCopy", package: pkg }), [emitAction])
    const {
        copySelectedNodes,
        pasteFromClipboard,
    } = useClipboard({ nodes, connections, selectedNodeIdsRef, documentRef: clipboardDocumentRef, onCopied: onClipboardCopied, frameClipboard: framePort.clipboard })

    // Omni menu state (owns isOpen + spawnPosition + mode + synchronous open ref)
    const { omniState, omniOpenRef, openOmni, closeOmni } = useNodeGraphOmniMenu()

    // Dragging set lives in the interaction store (#314): promotion and
    // release notify only the affected slots + connection layers.
    const setDraggingNodeIds = useCallback((ids: Set<string>) => {
        interactionStore.setDragging(ids)
    }, [interactionStore])
    // Visual z-order: node ID → z value (incrementing counter) inside the
    // store. Clicked/dragged nodes get the next counter value so they render
    // on top. Independent of the nodes array order, so it survives external
    // graph sync. Stacking applies via each slot wrapper's native zIndex
    // (paint + hit-test order) — bumpZ notifies just the affected slots, so
    // a dragged node rises at PROMOTION with no NodeGraph render and no
    // node-array re-sort.
    const bumpNodeZOrder = useCallback((ids: Iterable<string>) => {
        interactionStore.bumpZ(ids)
    }, [interactionStore])
    const removeNodeZOrder = useCallback((ids: Iterable<string>) => {
        interactionStore.removeZ(ids)
    }, [interactionStore])

    // SharedValues for drag offset — shared by all dragged nodes (same delta).
    // Updated natively on every pointer move (no React re-render needed).
    const nodeDragOffsetX = useSharedValue(0)
    const nodeDragOffsetY = useSharedValue(0)
    // Ref mirror for synchronous reads in React render (connections, ports)
    const dragOffsetRef = useRef({ x: 0, y: 0 })
    // Raw (unsnapped) accumulated drag offset — kept separate so toggling Ctrl mid-drag
    // doesn't accumulate rounding errors from grid snapping
    const rawDragOffsetRef = useRef({ x: 0, y: 0 })
    // Primary dragged node's base position — used to snap total position to grid
    const dragBasePositionRef = useRef({ x: 0, y: 0 })
    // Facade ref over the store's dragging set (reads live, writes route to
    // setDragging) so existing synchronous readers keep working.
    const draggingNodeIdsRef = useMemo(() => ({
        get current(): Set<string> {
            return interactionStore.getDragging() as Set<string>
        },
        set current(ids: Set<string>) {
            interactionStore.setDragging(ids)
        },
    }), [interactionStore]) as React.MutableRefObject<Set<string>>
    // Drag commit is deferred from pointer-down to the first move past threshold,
    // so click-without-move doesn't hide the image control bar / layers popover.
    // handleNodeDragStart stores pending ids here; handleNodeMove commits them.
    const pendingDragIdsRef = useRef<Set<string> | null>(null)
    // Trigger cheap re-render for instance-drag ghost positioning + resize/rotate
    // wire updates. Plain node moves now bypass this entirely and bump only
    // the DragConnectionsLayer (see dragLayerBumpRef below).
    const [, setDragRenderTick] = useState(0)
    // Pointer-frame bump for connections whose endpoints touch a dragged node.
    // DragConnectionsLayer assigns its setState into this ref while mounted;
    // handleNodeMove calls it after writing the SharedValue offset so only the
    // affected wires re-render — NodeGraph itself stays put during the drag.
    const dragLayerBumpRef = useRef<(() => void) | null>(null)
    // Bumps for the gesture overlay layers (AGR P1.5): box-select marquee
    // and connection-drag preview re-render in isolation per pointer move.
    const marqueeBumpRef = useRef<(() => void) | null>(null)
    const connPreviewBumpRef = useRef<(() => void) | null>(null)
    // (The old connection/node element caches died with #314: per-node
    // GraphNodeSlots and StaticConnectionsLayer own element reuse now.)
    // Track resizing node to hide control bar during gesture
    const resizingNodeIdRef = useRef<string | null>(null)
    // Wire-gesture nodes (resize/rotate, an animated node fit): route the wire updates
    // through DragConnectionsLayer exactly like node-move drags, so per-move
    // frames re-render only the affected wires instead of the whole
    // NodeGraph with its element caches cleared (#267 / AGR P1.5). The
    // state mounts the layer at gesture start (one render); the ref guards
    // the once-per-gesture transition inside the per-move handlers.
    const [wireGestureNodeIds, setWireGestureNodeIds] = useState<ReadonlySet<string> | null>(null)
    const wireGestureNodeIdsRef = useRef<ReadonlySet<string> | null>(null)

    // Every call of this body (getNodeGraphRenderCount): the render-count pins.
    const renderCount = countNodeGraphCall()
    // The open's JS half (#917): first body call to the mount commit.
    const mountStartedAtRef = useRef(0)
    if (mountStartedAtRef.current === 0) mountStartedAtRef.current = Date.now()
    const mountedNodeCountRef = useRef(nodes.length)
    useLayoutEffect(() => {
        logBoardMounted(mountedNodeCountRef.current, Date.now() - mountStartedAtRef.current)
    }, [])
    // Per-node hydration and patches; a large board mounts as placeholders
    // first (#917). This render hands every slot its current node and facts
    // (a patch updated them in place), so the patches step aside.
    const boardSlots = useSkeletonMount(nodes, skeletonMount, () => mountStartedAtRef.current)
    boardSlots.clearPatches()
    const graphFromActionsRef = useRef(graphFromActions)
    graphFromActionsRef.current = graphFromActions

    // Nodes render in document order — stacking is the slot wrapper's native
    // zIndex (store zOrder), so no z-sort of the array is needed anymore.
    // Filter visible nodes and connections based on hidden state.
    const visibleNodes = useMemo(() => {
        if (showHiddenNodes) return nodes
        return nodes.filter(n => !n.hidden)
    }, [nodes, showHiddenNodes])
    const visibleNodesRef = useRef(visibleNodes)
    visibleNodesRef.current = visibleNodes

    const visibleConnections = useMemo(() => {
        if (showHiddenNodes) return connections
        const hiddenIds = new Set(nodes.filter(n => n.hidden).map(n => n.id))
        if (hiddenIds.size === 0) return connections
        return connections.filter(c => !hiddenIds.has(c.fromNodeId) && !hiddenIds.has(c.toNodeId))
    }, [connections, nodes, showHiddenNodes])

    // Per-node export classification ("input" | "output" | "ignored") for nodes
    // flagged as exported. Used by the node components to show a visible role
    // indicator next to the export badge so users can see at a glance whether
    // their exported node is acting as a subgraph input, output, or unused.
    const exportClassifications = useMemo(() => {
        const map = new Map<string, ExportClassification>()
        for (const n of nodes) {
            if (!n.exported) continue
            map.set(n.id, classifyExportedPrimitive(n, connections))
        }
        return map
    }, [nodes, connections])

    // Imperative rename target (F2 hotkey). Bumping nonce re-fires the
    // EditableLabel's effect on the matching node so it enters edit mode
    // even if it's already the rename target. Cleared after consumption is
    // not necessary — only the node whose id matches reads it, and the
    // nonce is monotonic, so other nodes' editTrigger stays at undefined.
    const [renameTarget, setRenameTarget] = useState<{ nodeId: string; nonce: number } | null>(null)

    // Hover lives in the interaction store, not NodeGraph state, so a hover
    // change re-renders only the entering / leaving slot instead of the whole
    // NodeGraph. The store notifies just the two affected nodes. (#326 angle 2.)
    const handleNodeHover = useCallback((nodeId: string) => {
        interactionStore.setHovered(nodeId)
    }, [interactionStore])

    const handleNodeHoverEnd = useCallback((nodeId: string) => {
        if (interactionStore.getHovered() === nodeId) interactionStore.setHovered(null)
    }, [interactionStore])

    // Dropdown overlay state (for SelectControl dropdowns rendered at graph level)
    // Stores world-space position so dropdown tracks with node during pan/zoom
    const [activeDropdown, setActiveDropdown] = useState<DropdownState | null>(null)
    const activeDropdownRef = useRef(activeDropdown)
    activeDropdownRef.current = activeDropdown

    // Floating overlay slot for CodeNode's autocomplete popup. Scoped to
    // the NodeGraph subtree (clipped by `overflow: "hidden"` on `node-graph`).
    // For overlays that need to escape the graph (color pickers, etc.), use
    // the app-level `useAppOverlay` (components/AppOverlay.tsx) instead.
    const [codeNodeOverlay, setCodeNodeOverlay] = useState<React.ReactElement | null>(null)

    // Layers popover state (for Image node layer management).
    // Multiple popovers may be open at once — one per image node.
    // Layers/History popover state, the layer-action switch, the per-node
    // history scrubber, and the thumbnail drag-out all live in
    // useImageLayerSession (called after usePainting below — it needs the
    // painting surface). These two refs are NodeGraph-owned because earlier
    // closures capture them (useNodeMoveHandler's options take the popover
    // set; handleNodeDragEnd reads the latest handleLayerAction); the hook
    // keeps both in sync every render.
    const layersPopoverNodeIdsRef = useRef<Set<string>>(new Set())
    const handleLayerActionRef = useRef<(nodeId: string, action: LayerAction) => void>(() => {})

    // Late-bound refs for useInstanceLifecycle (synced right after each real definition; only invoked on user events).
    const performDeleteNodesRef = useRef<(nodeIds: string[]) => void>(() => {})
    const disposeBrushEnginesRef = useRef<(nodeIds: string[]) => void>(() => {})
    const releaseHistoryPlayerRef = useRef<(nodeId: string) => void>(() => {})
    const handleParamChangeRef = useRef<(nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void>(() => {})   // Baker filter alt-drop (#440)

    // ── Instance lifecycle: alt+drag ghost, filter-drop target, release /
    //    delete-all confirmation (#315) ────────────────────────────────
        // Alt-drop image -> flipbook frame (imageArray P3): late-bound because
    // useFlipbookFrames mounts after useInstanceLifecycle.
    const handleFlipbookActionRef = useRef<((nodeId: string, action: import("./types").FlipbookAction) => void) | null>(null)
const {
        instanceDragRef, instanceDragActive,
        filterDropTargetRef, filterDropTarget, setFilterDropTarget,
        timelineDropTargetRef, timelineDropTarget, setTimelineDropTarget, timelineDropRequest, transitionDropRequest,
        timelineDropPreviewRegistryRef, timelineDropPreviewBumpRef, dropMediaWireOnTimeline,
        dropSignalWireOnTimeline, signalBindRequest,
        altKeyOnSelectRef, beginInstanceDrag, finishInstanceDrag,
        resetInstanceDragForCaptureLoss, cancelInstanceDrag,
        deleteConfirmDialog, setDeleteConfirmDialog, maybeConfirmInstanceDelete,
        handleReleaseInstances, handleDeleteAllInstances, pruneTimelineWires,
    } = useInstanceLifecycle({
        latestNodesRef,
        latestConnectionsRef,
        frameImagesRef,
        measuredNodeHeights,
        interimGestureActiveRef,
        rawDragOffsetRef,
        dragOffsetRef,
        dragBasePositionRef,
        handleLayerActionRef,
        handleFlipbookActionRef,
        frameDrops: framePort.drops,
        handleParamChangeRef,
        performDeleteNodesRef,
        disposeBrushEnginesRef,
        releaseHistoryPlayerRef,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        removeNodeZOrder,
        emitAction,
        selectNodes,
        clearSelection,
    })

    // Crop dialog state
    const [cropDialog, setCropDialog] = useState<{
        nodeId: string
        width: number
        height: number
    } | null>(null)

    // Resize dialog state
    const [resizeDialog, setResizeDialog] = useState<{
        nodeId: string
        width: number
        height: number
    } | null>(null)

    // Split-into-Flipbook dialog state (Image node context menu)
    const [splitSheetDialog, setSplitSheetDialog] = useState<{ nodeId: string } | null>(null)

    // Fill color picker state — scoped to a single layer of an Image node.
    // `target` routes the confirmed color: absent = Image-layer pixel fill
    // (handleImageAction); "flipbookBackground" = the Flipbook's paper-color
    // param (#469 P2 field test).
    const [fillPicker, setFillPicker] = useState<{ nodeId: string; layerId: string; target?: "flipbookBackground" } | null>(null)
    const fillPickerRef = useRef(fillPicker)
    fillPickerRef.current = fillPicker

    // Scrub-confirm dialog: surfaces when a paint stroke completes from a
    // scrubbed-back cursor and would truncate ≥ `scrubConfirmThreshold`
    // redo entries. usePainting holds the pending native stroke + the
    // unappended Action — `commit` finalizes the truncation, `cancel`
    // reverts the native stroke so the redo branch survives.
    const [scrubConfirmDialog, setScrubConfirmDialog] = useState<{
        discardCount: number
        commit: () => void
        cancel: () => void
    } | null>(null)
    // A node body's question (ctx.confirm): the History popover's Purge, the
    // Mesh node's replace prompt.
    const [boardConfirm, setBoardConfirm] = useState<BoardConfirmRequest | null>(null)
    const handleScrubConfirmRequested = useCallback((info: {
        discardCount: number
        commit: () => void
        cancel: () => void
    }) => {
        setScrubConfirmDialog(info)
    }, [])

// Brush cursor position (SharedValues for native-level updates, no React re-render)
    const brushCursorX = useSharedValue(0)
    const brushCursorY = useSharedValue(0)
    // Mouse or pen, for the brush ring (#911): a pen hides the OS cursor on Windows.
    const ringPointer = useMemo(createRingPointerStore, [])
    // Track whether the brush cursor should be visible
    const [brushCursorVisible, setBrushCursorVisible] = useState(false)
    // Whether a brush stroke is in progress: a channel the BrushCursor and the
    // debug probe subscribe to, not state here, so a pen-down does not
    // re-render the board (#784 option 2, docs/pen-down-render-design.md).
    const strokeActive = useMemo(createStrokeActiveChannel, [])
    const setBrushStroking = strokeActive.set
    // Track whether the brush cursor should be temporarily suspended (cursor over UI)
    const [brushCursorSuspended, setBrushCursorSuspended] = useState(false)
    // The pointer is on the board: the content layer is in the hover path.
    // Chrome drawn over the board (the Action Bar, menus, dialogs) is its
    // sibling, so the pointer on any of it takes the content layer out of the
    // path, with no list to keep (#912). On the board, BrushCursor yields to
    // the arrow wherever a press would not reach the board (a node's controls,
    // its pill, a node panel), from the native press target.
    const boardHovered = useRef(true)
    // The pointer is on a node panel (Layers, a Frame's options). Panels draw
    // inside the content layer, so only where Tab spawns reads this (F7). Their
    // host outlives them, so there is nothing to count.
    const nodePanelHovered = useRef(false)

    // Ref to always-current tool mode for pointer handlers
    const toolModeRef = useRef(toolMode)
    toolModeRef.current = toolMode
    const pointerToolUp = useCallback(() => toolModeRef.current === "select" && (!activeDesignToolRef.current || activeDesignToolRef.current === "pointer"), [])

    // Any tool that routes through the brush stroke pipeline (paint / erase)
    // shares the brush cursor so the user sees the stamp radius they'll affect.
    const isBrushLikeMode = isBrushToolMode(toolMode)

    // Show/hide brush cursor when tool mode changes
    useEffect(() => {
        setBrushCursorVisible(isBrushLikeMode)
        if (isBrushLikeMode) {
            // Initialize suspension from current hover state:
            // if cursor is outside the graph (e.g. user clicked PaintToolbar to switch),
            // start suspended so brush cursor doesn't flash over the toolbar
            setBrushCursorSuspended(!boardHovered.current)
        } else {
            setBrushCursorSuspended(false)
        }
    }, [isBrushLikeMode])

    // The ring hides while the pointer is off the board.
    const updateBrushSuspended = useCallback(() => {
        setBrushCursorSuspended(!boardHovered.current)
    }, [])

    const isBrushLikeModeRef = useRef(isBrushLikeMode)
    isBrushLikeModeRef.current = isBrushLikeMode

    const handleBoardPointerEnter = useCallback(() => {
        boardHovered.current = true
        if (isBrushLikeModeRef.current) updateBrushSuspended()
    }, [updateBrushSuspended])

    const handleBoardPointerLeave = useCallback(() => {
        boardHovered.current = false
        if (isBrushLikeModeRef.current) updateBrushSuspended()
    }, [updateBrushSuspended])

    // Where Tab / Cmd+P spawn (F7): at the pointer while it is over the board
    // and not over app chrome, else null (the viewport centre).
    const getPointerSpawn = useCallback((): { x: number; y: number } | null => {
        if (!boardHovered.current || nodePanelHovered.current) return null
        if (!Number.isFinite(mousePos.current.x) || !Number.isFinite(mousePos.current.y)) return null
        return screenToWorld(mousePos.current.x, mousePos.current.y)
    }, [screenToWorld])

    const handleNodePanelEnter = useCallback(() => {
        nodePanelHovered.current = true
    }, [])

    const handleNodePanelLeave = useCallback(() => {
        nodePanelHovered.current = false
    }, [])

    // Ref for stable callbacks that need current selection without re-creating on selection change
    const selectedConnectionIdsRef = useRef(selectedConnectionIds)
    selectedConnectionIdsRef.current = selectedConnectionIds

    const handleNodeDragStart = useCallback((nodeId: string, start?: NodeDragStart) => {
        // A press on a node never reaches the board's onPointerDown (the
        // node's drag hook stops propagation), so a paced agent paint call
        // yields here too: the user grabbed the canvas it is drawing on.
        agentPaintInterruptRef.current?.()
        // Cmd/Ctrl + drag over a visible pixel: the gesture moves that
        // layer's content, and the node stays where it is.
        if (start?.layerMove && pointerToolUp() && layerContentDragRef.current?.begin(nodeId, start.screenX, start.screenY)) return
        // Alt+drag instance gesture (also cleans up any stranded prior gesture).
        // When it begins, the normal drag path is skipped entirely.
        if (beginInstanceDrag(nodeId)) return

        // When dragging starts, mark all selected nodes as dragging
        // (since dragging one selected node drags all selected)
        const sel = selectedNodeIdsRef.current
        const ids = new Set<string>()
        if (sel.has(nodeId)) {
            sel.forEach(id => ids.add(id))
        } else {
            ids.add(nodeId)
        }
        // Defer setDraggingNodeIds / z-order / interim-gesture until the first
        // move past threshold. This keeps the image control bar and layers
        // popover visible during click-without-move.
        pendingDragIdsRef.current = ids
        // Reset drag offset SharedValues for new drag gesture
        nodeDragOffsetX.value = 0
        nodeDragOffsetY.value = 0
        dragOffsetRef.current = { x: 0, y: 0 }
        rawDragOffsetRef.current = { x: 0, y: 0 }
        // Store primary node's base position for grid-snap calculations
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        dragBasePositionRef.current = { x: node?.x ?? 0, y: node?.y ?? 0 }
    }, [nodeDragOffsetX, nodeDragOffsetY, beginInstanceDrag, pointerToolUp])

    const handleNodeDragEnd = useCallback((nodeId: string) => {
        // Click-without-move: deferred drag commit never happened — nothing to finalize
        pendingDragIdsRef.current = null

        // Clear the interim-gesture flag UNCONDITIONALLY: the old reset rode
        // on emitFinalMove (early-returns on zero delta), so releasing a node
        // at its origin stranded the flag → undo/redo-restored graphs dropped.
        releaseGraphHold()

        if (layerContentDragRef.current?.end()) return

        // Instance gesture end: cancelled-drag swallow, instance creation, or
        // filter / composite drop — all consumed by the lifecycle hook.
        if (finishInstanceDrag()) return

        // Determine which nodes were moved based on selection
        // If the dragged node was selected, all selected nodes moved together
        const sel = selectedNodeIdsRef.current
        const movedIds: string[] = []
        if (sel.has(nodeId)) {
            sel.forEach(id => movedIds.push(id))
        } else {
            movedIds.push(nodeId)
        }

        // Read accumulated drag offset
        const totalDx = dragOffsetRef.current.x
        const totalDy = dragOffsetRef.current.y

        // Commit final positions to React state
        if (movedIds.length > 0 && (totalDx !== 0 || totalDy !== 0)) {
            const movedSet = new Set(movedIds)
            setNodes(prev => {
                const next = prev.map(node => {
                    if (movedSet.has(node.id)) {
                        return { ...node, x: node.x + totalDx, y: node.y + totalDy }
                    }
                    return node
                })
                latestNodesRef.current = next
                return next
            })
        }

        // Reset SharedValues and refs
        nodeDragOffsetX.value = 0
        nodeDragOffsetY.value = 0
        dragOffsetRef.current = { x: 0, y: 0 }
        rawDragOffsetRef.current = { x: 0, y: 0 }

        setDraggingNodeIds(new Set())

        // If strokes were captured for a joint drag (populated by
        // handleNodeMove's first-frame branch when strokes were in the
        // selection), their points are already translated via setPenStrokes —
        // just surface their ids for the combined action emission below.
        const jointStrokes = jointDragStrokesRef.current
        jointDragStrokesRef.current = null
        jointDragNodesRef.current = null
        const strokeIds = jointStrokes ? Array.from(jointStrokes.keys()) : []

        // move-follows-children: a dragged frame's members stayed put during
        // the drag (the member layer rode one offset per frame, #619 perf); the
        // carry lands the delta on the lists once, from the pre-drag originals,
        // so they match the graph the moveSelection below produces without a
        // one-frame snap, and names them so the move is recorded for undo,
        // coalesced into the same entry as the node.
        const carried = framePort.nodeDrag.end(totalDx, totalDy)

        // Emit final move action with total delta (for undo recording).
        // A no-op is dropped by useGraphActions' actionChangesGraph check.
        // emitFinalMove picks the narrowest action type (moveNodes /
        // moveSelection) so single-type gestures preserve their existing
        // semantics; mixed gestures (or frame+members) become one
        // `moveSelection` → one undo.
        emitFinalMove(movedIds, strokeIds, carried.paths, totalDx, totalDy, carried.images, carried.texts, carried.groups)
    }, [emitFinalMove, nodeDragOffsetX, nodeDragOffsetY, finishInstanceDrag, framePort, releaseGraphHold])

    // Stroke-initiated drag handlers. Placed here (after all the node-drag
    // refs) so TypeScript can see `nodeDragOffsetX/Y`, `setDraggingNodeIds`,
    // `dragLayerBumpRef` lexically before reading them in the closures.
    const handleStrokeDragMove = useCallback((dx: number, dy: number) => {
        // First move past any threshold: snapshot strokes AND nodes from the
        // current selection. Either may be empty (stroke-only drag → no
        // nodeIds; stroke drag with nodes in selection → both populated).
        if (!jointDragStrokesRef.current) {
            const strokeOriginals = new Map<string, PenStroke>()
            for (const s of penStrokesRef.current) {
                if (selectedStrokeIdsRef.current.has(s.id)) strokeOriginals.set(s.id, s)
            }
            if (strokeOriginals.size === 0) return
            jointDragStrokesRef.current = strokeOriginals
            const nodeIds = Array.from(selectedNodeIdsRef.current ?? [])
            jointDragNodesRef.current = nodeIds
            // Signal the nodes as "dragging" so visual affordances (control
            // bars, popovers) respond the same way as a node-initiated drag.
            // Skipping z-order bump — the user grabbed a stroke, not a node,
            // so raising nodes would be surprising.
            if (nodeIds.length > 0) {
                draggingNodeIdsRef.current = new Set(nodeIds)
                setDraggingNodeIds(new Set(nodeIds))
            }
            interimGestureActiveRef.current = true
        }
        const strokeOriginals = jointDragStrokesRef.current
        setPenStrokes(prev =>
            prev.map(s => {
                const orig = strokeOriginals.get(s.id)
                if (!orig) return s
                return {
                    ...s,
                    points: orig.points.map(p => ({ ...p, x: p.x + dx, y: p.y + dy })),
                }
            })
        )
        // Nodes follow the same delta via the SharedValue offset the node
        // layer already consumes — same mechanism as a node-initiated drag,
        // no per-frame React reconcile of node positions.
        // dragOffsetRef must mirror the SharedValue: getPortWorldPosition reads
        // it synchronously when resolving wire endpoints for dragging nodes,
        // and DragConnectionsLayer's bump re-render pulls from that result.
        // Without this sync, wires stay pinned to the pre-drag node positions.
        if (jointDragNodesRef.current && jointDragNodesRef.current.length > 0) {
            nodeDragOffsetX.value = dx
            nodeDragOffsetY.value = dy
            dragOffsetRef.current.x = dx
            dragOffsetRef.current.y = dy
            dragLayerBumpRef.current?.()
        }
    }, [nodeDragOffsetX, nodeDragOffsetY])

    const handleStrokeDragEnd = useCallback((strokeId: string, dx: number, dy: number) => {
        const strokeOriginals = jointDragStrokesRef.current
        const nodeIds = jointDragNodesRef.current ?? []
        jointDragStrokesRef.current = null
        jointDragNodesRef.current = null
        releaseGraphHold()

        // No drag happened — this was a plain click-release. If the clicked
        // stroke is part of a multi-selection (strokes + nodes/connections),
        // reduce to just this stroke so the next gesture acts on a single
        // target (matches Excalidraw / node click-end semantics).
        if (!strokeOriginals || strokeOriginals.size === 0) {
            const strokeIds = selectedStrokeIdsRef.current
            const hasCrossType = selectedNodeIdsRef.current.size > 0
                || selectedConnectionIdsRef.current.size > 0
            if (strokeIds.has(strokeId) && (strokeIds.size > 1 || hasCrossType)) {
                setSelectedStrokeIds(new Set([strokeId]))
                clearNodeSelection()
                clearEmptyAware(setSelectedConnectionIds)
            }
            return
        }

        // Commit node positions to React state and reset the SharedValue
        // offset (same protocol handleNodeDragEnd uses).
        if (nodeIds.length > 0 && (dx !== 0 || dy !== 0)) {
            const idSet = new Set(nodeIds)
            setNodes(prev => {
                const next = prev.map(n => idSet.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n)
                latestNodesRef.current = next
                return next
            })
        }
        nodeDragOffsetX.value = 0
        nodeDragOffsetY.value = 0
        dragOffsetRef.current.x = 0
        dragOffsetRef.current.y = 0
        setDraggingNodeIds(new Set())

        emitFinalMove(nodeIds, Array.from(strokeOriginals.keys()), [], dx, dy)
    }, [nodeDragOffsetX, nodeDragOffsetY, emitFinalMove, clearNodeSelection, releaseGraphHold])

    // Stroke-initiated drag was aborted (OS stole pointer capture, or the
    // user switched tools mid-drag). PenOverlay has already released its
    // capture and cleared its own ref; we just need to revert any in-flight
    // local translation back to the originals and reset the joint-drag
    // bookkeeping. No history action is emitted — the gesture never
    // committed, so the authoritative graph is unchanged.
    const handleStrokeDragCancel = useCallback(() => {
        const strokeOriginals = jointDragStrokesRef.current
        const nodeIds = jointDragNodesRef.current ?? []
        jointDragStrokesRef.current = null
        jointDragNodesRef.current = null
        releaseGraphHold()

        if (strokeOriginals && strokeOriginals.size > 0) {
            // Revert translated strokes back to their pre-drag points. The
            // map carries the original objects so we just substitute them
            // back in (cheap and exact).
            setPenStrokes(prev => prev.map(s => strokeOriginals.get(s.id) ?? s))
        }

        nodeDragOffsetX.value = 0
        nodeDragOffsetY.value = 0
        dragOffsetRef.current.x = 0
        dragOffsetRef.current.y = 0
        if (nodeIds.length > 0) setDraggingNodeIds(new Set())
    }, [nodeDragOffsetX, nodeDragOffsetY, releaseGraphHold])

    // OS stole pointer capture mid-drag (alt+tab, modal, etc.).
    // Clean up both normal-drag and instance-drag state. No actions emitted —
    // the gesture was aborted, not completed.
    const handleNodeCaptureLost = useCallback((_nodeId: string) => {
        pendingDragIdsRef.current = null
        // A layer move keeps what the pointer last showed: the pixels are
        // already there, and its undo step puts them back.
        if (layerContentDragRef.current?.end()) return
        resetInstanceDragForCaptureLoss()
        // Reset normal-drag state too (covers node drags that lose capture)
        nodeDragOffsetX.value = 0
        nodeDragOffsetY.value = 0
        dragOffsetRef.current = { x: 0, y: 0 }
        rawDragOffsetRef.current = { x: 0, y: 0 }
        setDraggingNodeIds(new Set())
        // Joint drag refs: drop any captured stroke originals so the gesture
        // can be restarted cleanly. Strokes already translated in local state
        // stay as-is; the next initialGraph sync will reconcile them to the
        // authoritative graph (which was never updated — no interim emits).
        jointDragStrokesRef.current = null
        jointDragNodesRef.current = null
        // No action was emitted: a dragged frame's members go back to their
        // pre-drag originals (exact, cheap).
        framePort.nodeDrag.cancel()
        releaseGraphHold()
    }, [nodeDragOffsetX, nodeDragOffsetY, resetInstanceDragForCaptureLoss, framePort, releaseGraphHold])

    // Connection management
    const addConnection = useCallback((connection: ConnectionData) => {
        setConnections(prev => {
            const next = [...prev, connection]
            latestConnectionsRef.current = next
            return next
        })

        // Emit add connection action
        emitAction({
            type: "addConnection",
            connection,
        })
    }, [emitAction])

    const removeConnection = useCallback((connectionId: string) => {
        // Guard: refuse to remove managed connections
        const conn = latestConnectionsRef.current.find(c => c.id === connectionId)
        if (conn?.managed) return

        setConnections(prev => {
            const next = prev.filter(c => c.id !== connectionId)
            latestConnectionsRef.current = next
            return next
        })

        // Emit remove connection action
        emitAction({
            type: "removeConnections",
            connectionIds: [connectionId],
        })
    }, [emitAction])

    // ── Port-position geometry (extracted hook, #315) ────────────────
    const {
        getPortWorldPosition,
        getPortScreenPosition,
        getPortContainerPosition,
    } = usePortPositions({
        nodeMapRef,
        paramPortWorldYRef,
        draggingNodeIdsRef,
        dragOffsetRef,
        worldToScreen,
        connections, shownConnections: visibleConnections,
        liveRectOf: interactionStore.getLiveRect,
    })

    // Connection creation, shared between drag-to-port and drag-to-node.
    const connectWire = useCallback((conn: Omit<ConnectionData, "id">) => {
        const newConnection: ConnectionData = {
            id: generateConnectionId(),
            ...conn,
        }

        // Remove existing connection to the same input port (inputs accept only one connection)
        const existingConn = latestConnectionsRef.current.find(
            c => c.toNodeId === conn.toNodeId && c.toPortId === conn.toPortId
        )
        if (existingConn) {
            // Don't replace managed connections — they are system-owned
            if (existingConn.managed) return

            // Replace atomically — single state update so React fires one render,
            // single action so the pipeline does remove+add before execute (no transient state)
            setConnections(prev => {
                const next = [...prev.filter(c => c.id !== existingConn.id), newConnection]
                latestConnectionsRef.current = next
                return next
            })
            emitAction({ type: "replaceConnection", removeConnectionId: existingConn.id, connection: newConnection })
        } else {
            addConnection(newConnection)
        }
    }, [addConnection, emitAction, setConnections])

    // The drop notice: why a wire drop made nothing (the drag), or what it unplugged.
    const dropRefusalRef: UseConnectionDragOptions["dropRefusalRef"] = useRef(null)

    // A video into a follower whose wires below can't take it goes in, a Mesh into a second
    // Skeleton moves: the wires unplugged come out in the same undo step, named at the input.
    const handleConnectionCreate = useCallback((conn: Omit<ConnectionData, "id">) => {
        const breaks = wiresDropUnplugs(latestNodesRef.current, latestConnectionsRef.current, conn, wireRules)
        if (breaks.length === 0) return connectWire(conn)
        const at = getPortScreenPosition(conn.toNodeId, conn.toPortId, false) ?? { x: 0, y: 0 }
        // A system-owned wire stays: the drop makes nothing and says why.
        const kept = breaks.find(b => b.wire.managed)
        if (kept) return dropRefusalRef.current?.({ text: kept.reason, ...at })
        runAsOneStep(() => {
            const gone = new Set(breaks.map(b => b.wire.id))
            setConnections(prev => {
                const next = prev.filter(c => !gone.has(c.id))
                latestConnectionsRef.current = next
                return next
            })
            emitAction({ type: "removeConnections", connectionIds: [...gone] })
            connectWire(conn)
        })
        dropRefusalRef.current?.({ text: disconnectedNotice(latestNodesRef.current, breaks.map(b => b.wire)), ...at })
    }, [connectWire, emitAction, setConnections, getPortScreenPosition])

    // Drag-out into empty space: create a default node for the dragged port
    // and connect it (output drag → destination node, input drag → source
    // node). See useDefaultNodeSpawn.
    const { tryCreateDefaultNodeForDrag, trySpawnNodeTypeForDrag } = useDefaultNodeSpawn({
        latestNodesRef,
        latestConnectionsRef,
        setNodes,
        setConnections,
        screenToWorld,
        bumpNodeZOrder,
        selectNodes,
        emitAction,
        measuredNodeHeights,
        containerSize,
        getViewport,
    })

    // Alt-click on an aligned-port param control: one-gesture Curve
    // creation (#467 K2). See useParamCurveSugar.
    const { altClickParam } = useParamCurveSugar({
        latestNodesRef,
        latestConnectionsRef,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        emitAction,
        selectNodes,
        playbackStore,
    })

    // Connection drag hook
    const {
        dragState,
        dragStateLiveRef,
        validDropTargets,
        hoveredPort,
        startDrag,
        updateCursor,
        setHoveredPort,
        endDrag,
        cancelDrag,
        refuseDrop,
    } = useConnectionDrag({
        nodes,
        connections,
        getPortScreenPosition,
        onConnectionCreate: handleConnectionCreate,
        dropRefusalRef,
    })

    // Clean up stale interaction state when entering a paint tool
    useEffect(() => {
        if (isBrushToolMode(toolMode)) {
            interactionStore.setHovered(null)
            setDraggingNodeIds(new Set())
            clearBoxSelect()
            cancelDrag()
        }
    }, [toolMode, clearBoxSelect, cancelDrag])

    // Wrapper for startDrag that captures pointer first
    // This ensures move/up events go to NodeGraph even if cursor is over child elements
    const startDragWithCapture = useCallback((
        nodeId: string,
        portId: string,
        isOutput: boolean,
        portType: PortType,
        e: PointerEvent
    ) => {
        // Instance nodes mirror their source via a phantom pipeline connection
        // and don't accept user-drawn wires on their input ports. Suppress
        // the drag at the source so the input port reads as inert.
        if (!isOutput) {
            const node = latestNodesRef.current.find(n => n.id === nodeId)
            if (node?.instanceOf) return
        }
        // Use testID to get the container element for pointer capture
        // (refs on View don't work because View doesn't forward them)
        const container = magerie.findElementByTestId("node-graph")
        container?.setPointerCapture?.()
        startDrag(nodeId, portId, isOutput, portType, e)
    }, [startDrag])

    // Build sets for efficient lookup in render
    const validDropTargetsByNode = useMemo(() => {
        const map = new Map<string, Set<string>>()
        for (const target of validDropTargets) {
            if (!map.has(target.nodeId)) {
                map.set(target.nodeId, new Set())
            }
            map.get(target.nodeId)!.add(target.portId)
        }
        return map
    }, [validDropTargets])

    // Refs for proximity-based port hover detection during connection drag.
    // These allow handlePointerMove to read always-current values without closure deps.
    const validDropTargetsRef = useRef(validDropTargets)
    validDropTargetsRef.current = validDropTargets
    const dragStateRef = useRef(dragState)
    dragStateRef.current = dragState
    const hoveredPortRef = useRef(hoveredPort)
    hoveredPortRef.current = hoveredPort
    const getPortScreenPositionRef = useRef(getPortScreenPosition)
    getPortScreenPositionRef.current = getPortScreenPosition

    // Node movement — update SharedValue offset (native, instant) instead of setNodes.
    // No React re-render for node positions; only a cheap tick for connection wire updates.
    const handleNodeMoveRaw = useNodeMoveHandler({
        pendingDragIdsRef,
        interimGestureActiveRef,
        selectedStrokeIdsRef,
        jointDragStrokesRef,
        penStrokesRef,
        frameCarry: framePort.nodeDrag,
        rawDragOffsetRef,
        dragBasePositionRef,
        dragOffsetRef,
        gridSnapEnabledRef,
        gridSizeRef,
        instanceDragRef,
        layersPopoverNodeIdsRef,
        latestNodesRef,
        filterDropTargetRef,
        timelineDropTargetRef,
        timelineDropPreviewBumpRef,
        screenToWorld,
        dragLayerBumpRef,
        setDraggingNodeIds,
        bumpNodeZOrder,
        setPenStrokes,
        setFilterDropTarget,
        setTimelineDropTarget,
        setDragRenderTick,
        viewportScale,
        nodeDragOffsetX,
        nodeDragOffsetY,
    })
    // A layer-content drag (begun in handleNodeDragStart) takes the moves.
    const handleNodeMove = useCallback((nodeId: string, dx: number, dy: number, snapHeld: boolean, screenX?: number, screenY?: number, shiftHeld?: boolean) => {
        const layerDrag = layerContentDragRef.current
        if (layerDrag?.isActive()) {
            if (screenX !== undefined && screenY !== undefined) layerDrag.move(screenX, screenY)
            return
        }
        handleNodeMoveRaw(nodeId, dx, dy, snapHeld, screenX, screenY, shiftHeld)
    }, [handleNodeMoveRaw])

    // ── Resize / rotate gesture handlers (extracted hook, #315) ──────
    const {
        handleNodeResize,
        handleNodeResizeEnd,
        handleNodeRotate,
        handleNodeRotateEnd,
    } = useNodeResizeRotate({
        interimGestureActiveRef,
        resizingNodeIdRef,
        wireGestureNodeIdsRef,
        setWireGestureNodeIds,
        nodeMapRef,
        dragLayerBumpRef,
        latestNodesRef,
        setNodes,
        emitAction,
        store: interactionStore,
    })

    // Node parameter change - update node params and trigger pipeline re-execution
    // phase "live" (slider drag): no undo entry; "commit" (default): recorded
    // transient: true = update state but skip history entirely (selection-style changes)
    const handleParamChange = useCallback((
        nodeId: string,
        paramKey: string,
        value: unknown,
        phase: ChangePhase = "commit",
        transient: boolean = false,
        // With `transient`: CONTENT, not selection - dirties the doc. See the
        // `dirties` note on the paramChange action in types.ts.
        dirties: boolean = false
    ) => {
        const interim = phase === "live"
        // Get previous value for undo support
        const previousValue = latestNodesRef.current.find(n => n.id === nodeId)?.params?.[paramKey]

        // Skip interim actions if value hasn't changed (optimization)
        // But ALWAYS allow final actions (interim=false) through - they may need to commit pending gesture history
        if (previousValue === value && interim) {
            return
        }

        // For final actions with same value (e.g., dropdown selecting current option),
        // we still need to emit the action so useGraphActions can finalize any pending gestures.
        // useGraphHistory will skip creating an undo entry if nothing actually changed.

        const applyUpdate = (nodes: GraphNode[]): GraphNode[] => nodes.map((node) => {
            if (node.id === nodeId) {
                const newParams = {
                    ...node.params,
                    [paramKey]: value,
                }
                // Params set the height (visibleWhen), user-sized nodes keep theirs. An interim write never
                // reaches the UI: it keeps the height on screen, and the final write sizes it (#1321).
                const height = interim ? node.height : committedNodeHeight(node, newParams)
                return {
                    ...node,
                    params: newParams,
                    height,
                }
            }
            // Sync params to instances of this source node
            if (node.instanceOf === nodeId) {
                const newParams = {
                    ...node.params,
                    [paramKey]: value,
                }
                const instanceHeight = interim ? node.height : committedNodeHeight(node, newParams)
                return {
                    ...node,
                    params: newParams,
                    height: instanceHeight,
                }
            }
            return node
        })

        if (interim) {
            // Interim updates skip setNodes to avoid re-rendering the full graph on
            // every pointer frame. The control (e.g. NumberControl) owns its own
            // drag display state; the pipeline still receives the update via emitAction
            // below. Only latestNodesRef is updated so callbacks read fresh params.
            latestNodesRef.current = applyUpdate(latestNodesRef.current)
        } else if (graphFromActionsRef.current) {
            // The parent's graph, handed back in this batch, is the write
            // (#960): a local copy would render the whole board for it.
            latestNodesRef.current = applyUpdate(latestNodesRef.current)
        } else {
            setNodes((prev) => {
                const next = applyUpdate(prev)
                latestNodesRef.current = next
                return next
            })
        }

        // Instance echoes BEFORE the main emit: echoes ride as interim
        // (merge) actions; the final main action closes the gesture — ONE
        // entry. Echo-after dangled the gesture and wiped redo land later.
        //
        // WRAPPER_LOCAL_PARAM_KEYS are exempt. A Subgraph wrapper's `portSlots`
        // and `assetSlots` are that WRAPPER's presentation of a shared interior
        // — its own port ORDER and re-export flags. `commitSubgraph`
        // reconciles each wrapper against its own previous slots for exactly
        // that reason, and the subgraph README states the rule; echoing them
        // made every rename or reorder on a source overwrite every instance's
        // array, so three places documented wrapper-local slots while a fourth
        // quietly made them global. Structural changes still reach instances:
        // commitSubgraph updates every `instanceOf` wrapper itself.
        for (const n of latestNodesRef.current) {
            if (n.instanceOf === nodeId && !WRAPPER_LOCAL_PARAM_KEYS.has(paramKey)) {
                emitAction({
                    type: "paramChange",
                    nodeId: n.id,
                    paramKey,
                    value,
                    interim: transient ? false : true,
                    transient,
                })
            }
        }

        // Emit param change action
        emitAction({
            type: "paramChange",
            nodeId,
            paramKey,
            value,
            previousValue,
            interim,
            transient,
            dirties,
        })

        // #410 r7: prune managed in-video wires whose source left every clip.
        if (!interim && paramKey === "tracks") pruneTimelineWires(nodeId, value, latestNodesRef.current)  // see useInstanceLifecycle
    }, [emitAction, pruneTimelineWires])
    handleParamChangeRef.current = handleParamChange   // sync late-bound ref (Baker alt-drop, #440)

    // Multi-key param commit (#445): one state pass + ONE history entry.
    // Body extracted to paramsCommit.ts (this file is at its line cap).
    const handleParamsChange = useCallback((
        nodeId: string,
        entries: Array<{ paramKey: string; value: unknown }>,
        size?: { width: number; height: number },
    ) => {
        commitParamsChange({ nodeId, entries, size, latestNodesRef, setNodes, emitAction })
    }, [emitAction])

    // Button press handler for button parameter controls (e.g., Export button)
    const handleButtonPress = useCallback((nodeId: string, nodeType: string, buttonKey: string) => {
        emitAction({
            type: "nodeButtonPress",
            nodeId,
            nodeType,
            buttonKey,
        })
    }, [emitAction])

    // "Make timelapse" (#458 Phase 1 W1): the History popover's one-click
    // spawn-wire-select-bake. Extracted to its own hook.
    const { handleMakeTimelapse } = useMakeTimelapse({
        latestNodesRef, latestConnectionsRef, setNodes, setConnections,
        bumpNodeZOrder, emitAction, handleNodeSelect, handleButtonPress,
    })

    // Document context for file embedding (moved before painting hook for dependency)
    const docContext = useDocumentOptional()

    // ── History popover scrub display ──
    //
    // Two-phase scrub (#458 Phase 0). DRAGGING the HistoryPopover slider
    // (and its playback) previews read-only frames: useImageLayerSession's
    // `handleHistoryPreview` maps the ledger cursor to a canvas history
    // index and calls the native `renderHistoryFrame`, whose stable-id
    // scratch composite flows into ImageNode's `timelapseDisplayTextureId`
    // display override — no cursor movement, no ledger walk, no cross-node
    // collateral. RELEASING commits through `handleHistoryScrub`'s ledger
    // walk, so at-rest semantics stay linear-history (the scrubbed state
    // IS the live state; Cmd+Z shares the same cursor).
    const releaseHistoryPlayer = useCallback((_nodeId: string) => {
        // Kept as a no-op shim so existing dispose call sites continue
        // to type-check while we finish removing scrub-player wiring.
    }, [])
    releaseHistoryPlayerRef.current = releaseHistoryPlayer
    const docContextRef = useRef(docContext)
    docContextRef.current = docContext

    // In-document asset registry — the live document as a LibraryRegistry,
    // so the Omni "Library" tab surfaces this board's exported assets
    // alongside MAL and User Library. Keyed on a structural signature
    // (ids / types / exported flags / labels + connection endpoints) so it
    // rebuilds when the asset surface or brush-shape wiring changes, but
    // NOT on pure node moves. Blobs come from the doc handle (null on a
    // fresh unsaved draft -> thumbnails fall back to live previews / icons).
    const documentAssetSig = useMemo(() => {
        let sig = ""
        for (const n of nodes) sig += `${n.id}:${n.type}:${n.exported ? 1 : 0}:${n.label}|`
        sig += "~"
        for (const c of connections) sig += `${c.fromNodeId}>${c.toNodeId}:${c.toPortId}|`
        return sig
    }, [nodes, connections])
    const documentRegistry = useMemo<LibraryRegistry>(
        () => buildDocumentAssetRegistry({ nodes, connections }, docContext?.handle ?? null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [documentAssetSig, docContext?.handle],
    )

    // Publish node source list (#566). The Publish node's "Asset" select lists
    // this document's exported assets, which is exactly what documentRegistry
    // already enumerates. A node definition is a static module and cannot read
    // React state, so the live registry reaches it through a module-level
    // provider (see share/README.md § "The provider bridge"). Re-registering on
    // every registry rebuild is what makes the select update live as assets are
    // exported / un-exported; setPublishSourceProvider returns its own
    // unregister, so a later document cannot be clobbered by this one's cleanup.
    useEffect(() => setPublishSourceProvider(
        () => documentRegistry.list().flatMap(meta => {
            const kind = kindFromAssetType(meta.type)
            return kind ? [{ id: meta.id, kind, label: meta.label }] : []
        }),
    ), [documentRegistry])

    // Live output texture for an in-document node, for the Library panel's thumbnails: an in-doc Image
    // keeps its pixels in the live paint canvas (`nodeOutputTextures`, what the node body shows), not an
    // `assetRef` blob a lookup would find, so this reads the texture the board renders.
    const getInDocTextureId = useCallback((nodeId: string): string | null =>
        playbackStore?.getSnapshot().nodeOutputTextures.get(nodeId) ?? null, [playbackStore])

    // Tracks whether this NodeGraph instance is still mounted. Async work
    // (file-drop ingestion via runChunked) checks this between chunks — if
    // the user switched documents mid-drop, the App bumps documentKey and
    // this NodeGraph remounts. The old instance's closure keeps running
    // and would otherwise embed bytes into the previous document's
    // BlobStore (orphan blobs) and dispatch addNodes that the App rejects.
    // See #212.
    const isMountedRef = useRef(true)
    useEffect(() => () => { isMountedRef.current = false }, [])

    // #151 Phase 2: applyLayerSnapshot is the callback the layer-op
    // action's apply/revert (and the forward `handleLayerAction`
    // dispatch) uses to update the JS shadow. It pushes the snapshot
    // to NodeGraph's local setNodes (immediate render) AND emits a
    // `layerOp` action upward so useGraphActions updates the
    // canonical graph (no extra history entry — layerOp is
    // non-undoable from useGraphActions' perspective; the
    // buildLayerOpAction in the per-node ActionLog scope owns
    // history).
    const applyLayerSnapshot = useCallback((
        nodeId: string,
        layers: ReadonlyArray<Layer>,
        activeLayerId: string | undefined,
    ) => {
        setNodes(prev => {
            const next = prev.map(n =>
                n.id === nodeId
                    ? {
                        ...n,
                        params: {
                            ...n.params,
                            layers: [...layers],
                            activeLayerId,
                        },
                    }
                    : n,
            )
            // Keep latestNodesRef in lockstep so the catch-all at the
            // bottom of handleLayerAction (and other ref readers) see
            // the post-snapshot state.
            latestNodesRef.current = next
            return next
        })
        emitAction({
            type: "layerOp",
            nodeId,
            layers: [...layers],
            activeLayerId,
        })
    }, [emitAction, latestNodesRef])

    // The brush settings as a source (#912): the host's, or one following
    // the brushSettings prop. Painting reads it at stroke start and the ring
    // subscribes, so a settings change does not re-render this body.
    const ownBrushSettings = useBrushSettingsSource(brushSettingsProp ?? DEFAULT_BRUSH_SETTINGS)
    const brushSettings = brushSettingsSource ?? ownBrushSettings
    const tooltipController = useTooltipController()

    // Painting (extracted hook) — must be after handleParamChange and docContext
    const {
        paintOverlayVersion, setPaintOverlayVersion,
        paintSignal,
        nativeSessionsRef,
        resolveSession,
        activeStrokes,
        handleImageAction,
        beginStroke,
        setCloneSource,
        cloneSourceAnchorRef,
        spotHeal,
        pickColorAt,
        continueStroke,
        continueAgentStroke,
        endStroke: endPaintStroke, beginSurfaceStroke, beginPaintGroup, endPaintGroup,
        isStroking,
        finishPendingSettle,
        cancelHeldStroke,
        getOrCreateBrushEngine,
        disposeBrushEngines,
        recompositeNode,
        disposeLayerEngine,
        getLayerThumbnailTextureId,
        updateLayerThumbnail,
        clearBrushPreview,
        getRecordedStroke,
        setRecordedStroke,
        getActiveLayerTexture: getActiveLayerTextureFromPainting,
        setActiveLayerTexture: setActiveLayerTextureFromPainting,
        revertLayerSwaps,
        redoLayerSwaps,
        discardOldestLayerSwaps,
        clearLassoMaskCache,
        getFilteredTexture,
        buildLayerOpAction,
        getColorDropTarget,
        commitColorDropFill,
        getOrBuildLassoMask, resolveNodeTexture,
        buildPaintAction, setLayerTexture, getLayerStack,
    } = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        playbackStore,
        brushSettings,
        paintClock,
        onPaintStroke,
        onRegisterPaintCanvas,
        onClearPaintCanvas,
        getNodeInstanceState,
        suspendTick,
        resumeTick,
        isPlayingRef,
        docContext,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        lassoSelectionRef,
        actionLog,
        strokeSettleEnabled: strokeSettle,
        onScrubConfirmRequested: handleScrubConfirmRequested,
        onScrubConfirmResolved: () => setScrubConfirmDialog(null),
        // The tooltip HUD, as a tool change shows its name: nothing painted,
        // and the reason where the person is looking for one.
        onPaintRefused: (message) => tooltipController?.trigger({ title: "Can't paint here", description: message }),
        // Every stroke end (pointer-up, the #511 physical-lift force-end, a
        // lost capture) lands here once. The channel re-renders only the
        // cursor and the debug probe: no deferral.
        onStrokeEnded: () => {
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()
            strokeActive.set(false)
        },
        onPaintSessionBegin: (nodeId: string) => {
            const ids = magerie.pipeline?.list?.() ?? []
            if (ids.length > 0) {
                const h = magerie.pipeline?.get?.(ids[0])
                h?.setNodePaintSessionActive?.(nodeId, true)
            }
        },
        onPaintSessionEnd: (nodeId: string) => {
            const ids = magerie.pipeline?.list?.() ?? []
            if (ids.length > 0) {
                const h = magerie.pipeline?.get?.(ids[0])
                h?.setNodePaintSessionActive?.(nodeId, false)
            }
        },
    })

    // Release the board's own fallback log AFTER usePainting's unmount
    // cleanup: React runs a component's cleanups in declaration order, and
    // that cleanup ends a live stroke, whose commit reads the log (#767).
    React.useEffect(() => {
        return () => {
            if (ownedActionLog) actionLog.release()
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    layerContentDragRef.current = useLayerContentDrag({
        latestNodesRef,
        latestConnectionsRef,
        screenToWorld: (sx, sy) => {
            const rect = magerie.findElementByTestId("node-graph")?.getScreenRect?.()
            return screenToWorld(sx - (rect?.x ?? 0), sy - (rect?.y ?? 0))
        },
        getLayerStack,
        setLayerTexture,
        buildPaintAction,
        actionLog,
        selectLayer: (nodeId, layerId) => handleLayerActionRef.current(nodeId, { type: "select", layerId }),
    })

    // Pixel-float gate (#474): true while a lasso Transform is up or a
    // V-drag is in flight; flipbook flips/ops are blocked behind it (a flip
    // mid-float retargets the paint session → cross-frame data loss).
    const lassoTransformActivePropRef = useRef(lassoTransformActive)
    lassoTransformActivePropRef.current = lassoTransformActive
    const isPixelFloatActiveRef = useRef<() => boolean>(() => false)

    // #469: flipbook frame canvases + frame ops (hydration effect below —
    // node creation, doc load, undo of a node delete all pass through it;
    // steady-state cost is a map lookup per flipbook frame).
    // Stable: an inline arrow re-made handleFlipbookAction (and slotCtx) per render.
    const getFlipbookNodeOutputTexture = useCallback((nodeId: string) => playbackStore?.getSnapshot().nodeOutputTextures.get(nodeId), [playbackStore])
    const { handleFlipbookAction, syncFlipbookNodes } = useFlipbookFrames({
        latestNodesRef, nativeSessionsRef, actionLog, setNodes, emitAction,
        isPixelFloatActiveRef, bumpNodeZOrder, selectNodes,
        getNodeOutputTexture: getFlipbookNodeOutputTexture,
        onFramesLanded: () => setPaintOverlayVersion((v: number) => v + 1),
    })
    handleFlipbookActionRef.current = handleFlipbookAction
    useEffect(() => {
        // Slots resolved paintedTextureId BEFORE this effect hydrated
        // sessions (doc open) — bump or reopened flipbooks display blank.
        if (syncFlipbookNodes(nodes)) setPaintOverlayVersion((v: number) => v + 1)
    }, [nodes, syncFlipbookNodes, setPaintOverlayVersion])

    // Phase 4 (#350): rasterize a vector path's fill into the active layer of
    // the Image node it overlaps, GPU-first (flatten -> rasterizeOpsToMask ->
    // createMaskTexture -> blendTexturesMasked -> commitColorDropFill, the Color
    // Drop precedent). Additive: the editable vector stays; stroke baking and a
    // pick-the-node UI are follow-ups. No-ops cleanly when there's nothing to
    // bake (no fill, no overlapping node, or no GPU).
    const handleVectorBake = useCallback((pathId: string): boolean => {
        const gpu = magerie?.gpu
        const lasso = magerie?.lasso
        if (!gpu?.createMaskTexture || !lasso?.rasterizeOpsToMask) return false
        const basePath = vectorPathsRef.current.find(p => p.id === pathId)
        if (!basePath) return false
        // Bake what the board SHOWS: a member under a state override renders
        // displaced, and the fill must land where the user sees it.
        const path = { ...basePath, anchors: displayAnchorsForPath(basePath, frameStateDataRef.current) }
        const fill = parseFill(paintToSolid(path.style.fill))
        if (!fill) return false // stroke-only bake is a follow-up

        const target = resolveBakeTargetNode(path, latestNodesRef.current)
        if (!target) return false

        const ct = getColorDropTarget(target.id)
        if (!ct) return false
        const ops = pathToFillOps(path)
        if (ops.length === 0) return false
        const map = bakeMapping(target.x, target.y, target.width ?? NODE_WIDTH, target.height ?? NODE_HEIGHT, ct.canvasW, ct.canvasH)
        const maskBytes = lasso.rasterizeOpsToMask(ops, map.originX, map.originY, map.pxPerUnit, map.w, map.h)
        const maskId = gpu.createMaskTexture(maskBytes, map.w, map.h)
        const fillTex = gpu.createBlankTexture(map.w, map.h, fill.r, fill.g, fill.b, 1)
        const transparent = gpu.createBlankTexture(map.w, map.h, 0, 0, 0, 0)
        const snapshot = transparent ? gpu.blendTextures(transparent, ct.layerTextureId, 0, 1) : null
        if (transparent) gpu.releaseTexture(transparent)

        let committed = false
        if (maskId && fillTex && snapshot && gpu.hasTexture(snapshot)) {
            const final = gpu.blendTexturesMasked(snapshot, fillTex, maskId, 0, fill.a, 0)
            if (final && gpu.hasTexture(final)) {
                commitColorDropFill(target.id, final)
                committed = true
                gpu.releaseTexture(final)
            }
        }
        if (maskId && gpu.hasTexture(maskId)) gpu.releaseTexture(maskId)
        if (fillTex && gpu.hasTexture(fillTex)) gpu.releaseTexture(fillTex)
        if (snapshot && gpu.hasTexture(snapshot)) gpu.releaseTexture(snapshot)
        return committed
    }, [getColorDropTarget, commitColorDropFill, frameStateDataRef])

    // Wire the forward ref now that recompositeNode exists. Read by the
    // initialGraph sync effect above.
    recompositeNodeRef.current = recompositeNode
    getFilteredTextureRef.current = getFilteredTexture
    disposeBrushEnginesRef.current = disposeBrushEngines

    // ── Image layer/history session (extracted hook, #315) ───────────
    //
    // handleImageActionWrapped is defined further down (it needs the hook's
    // toggleLayersPopover); the hook's pill-badge handlers reach it through
    // this stable ref-based dispatcher.
    const handleImageActionWrappedRef = useRef<(nodeId: string, action: ImageAction) => void>(() => {})
    const stableHandleImageAction = useCallback((nodeId: string, action: ImageAction) => {
        handleImageActionWrappedRef.current(nodeId, action)
    }, [])

    // ── Context menu ──────────────────────────────────────────────
    const onOpenContextMenuRef = useRef(onOpenContextMenu)
    onOpenContextMenuRef.current = onOpenContextMenu
    const onPickColorRef = useRef(onPickColor)
    onPickColorRef.current = onPickColor
    const openDropdownRef: UseImageLayerSessionOptions["openDropdownRef"] = useRef(undefined)
    // Brush preview stroke menu (Reset / Apply Default / Save as Default).
    const { openForNode: handleBrushPreviewContextMenu, buildForPoint: getBrushPreviewMenuItems } = useBrushPreviewMenu({
        latestNodesRef, onOpenContextMenuRef, getRecordedStroke, setRecordedStroke,
        clearBrushPreview, handleParamChange,
    })

    // Container ref for measuring bounds (for file drop coordinate conversion)
    const containerBounds = useRef<{ x: number; y: number }>({ x: 0, y: 0 })

    // Track container position for file drop coordinate conversion
    const updateContainerBounds = useCallback(() => {
        const el = magerie.findElementByTestId("node-graph")
        if (el) {
            const rect = el.getScreenRect()
            containerBounds.current = { x: rect.x, y: rect.y }
        }
    }, [])

    // Late-bound: commitThumbnailDrop closes over node-creation primitives
    // defined below; the hook only invokes it on pointer-up.
    const commitThumbnailDropRef = useRef<(drag: ThumbnailDragState, screenX: number, screenY: number) => void>(() => {})

    useLayerFilterSync({ playbackStore, nativeSessionsRef, latestNodesRef, getNodeInstanceState })   // #766: the native composite shows layer filters
    const {
        layersPopoverNodeIds,
        historyPopoverNodeId,
        historyPreview,
        handleLayerAction,
        handleLayerRowContextMenu,
        handleHistoryScrub,
        handleHistoryPreview,
        getHistoryLimitNote,
        handleToggleHistoryPopover,
        toggleLayersPopover,
        handleTogglePillLayers,
        handleTogglePillTimelapse,
        thumbnailDrag,
        memoizedLayersPopovers,
    } = useImageLayerSession({
        nodes,
        latestNodesRef,
        actionLog,
        selectedNodeIdsRef,
        playbackStore,
        isStroking,
        applyLayerSnapshot,
        buildLayerOpAction,
        updateLayerThumbnail,
        disposeLayerEngine,
        recompositeNode,
        getLayerThumbnailTextureId,
        paintOverlayVersion,
        paintSignal,
        nativeSessionsRef,
        resolveSession,
        getOrCreateBrushEngine,
        getFilteredTexture,
        onRegisterPaintCanvas,
        onClearPaintCanvas,
        setFillPicker,
        setLassoSelection,
        lassoSelectionRef,
        onOpenContextMenuRef,
        openDropdownRef,
        filterDropTarget,
        layersPopoverNodeIdsRef,
        handleLayerActionRef,
        dispatchImageAction: stableHandleImageAction,
        commitThumbnailDropRef,
        containerBounds,
        updateContainerBounds,
    })

    // ── Board ingestion: OS file drops + Omni Assets drops (#315) ─────
    // Declared here, assigned after usePackageImport below: usePasteNodes is
    // constructed before it and needs a stable handle to the importer.
    const importPackageAtScreenPositionRef = useRef<
        ((pkg: NodePackage, screenX: number, screenY: number) => boolean) | null
    >(null)

    // A node a paste or a drop makes is selected but leaves the keys with the
    // board (Cmd+V twice pastes twice); the first press into it hands them over.
    const selectMadeNodes = useCallback((ids: string[]) => {
        selectNodes(ids)
        interactionStore.deferKeys(ids)
    }, [selectNodes, interactionStore])

    const { handleAddMalAsset, stableHandleFileDrop } = useGraphFileDrop({
        latestNodesRef,
        latestConnectionsRef,
        selectedNodeIdsRef,
        isMountedRef,
        containerBounds,
        updateContainerBounds,
        screenToWorld,
        documentRegistry,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        emitAction,
        selectNodes: selectMadeNodes,
        setNodeInstanceState,
        onAction,
        frameDrops: framePort.drops,
    })
    // Kept current so instantiateOmniAction (a stabler callback) always dispatches
    // to the latest handleAddMalAsset (it closes over documentRegistry/docContext).
    const handleAddMalAssetRef = useRef(handleAddMalAsset)
    handleAddMalAssetRef.current = handleAddMalAsset

    // ── Color Drop gesture coordinator ────────────────────────────────
    //
    // PaintToolbar's swatch owns the actual pointer capture (the
    // gesture starts on the swatch element). It feeds window-relative
    // coordinates into `colorDropApiRef.current.*` and we adapt them
    // into NodeGraph-container coords for the hook below, which runs
    // seed→map→mask→preview for `ColorDropPreview` / `ColorDropChrome`.
    const { state: colorDropState, api: colorDropInnerApi } = useColorDropDrag({
        nodes,
        screenToWorld,
        getColorDropTarget,
        commitColorDropFill,
        getOrBuildLassoMask,
        lassoSelectionRef,
        history: actionLog,
    })

    // Adapter: window → container coords. The swatch passes `e.x, e.y`
    // (window) since it has no idea where NodeGraph sits on screen.
    const colorDropAdapterRef = useRef<import("./hooks/types").ColorDropApi | null>(null)
    useEffect(() => {
        const toContainer = (wx: number, wy: number): { x: number; y: number } => {
            const el = (typeof magerie !== "undefined" ? magerie.findElementByTestId?.("node-graph") : null) as
                { getScreenRect?: () => { x: number; y: number } } | null | undefined
            const rect = el?.getScreenRect?.()
            return rect ? { x: wx - rect.x, y: wy - rect.y } : { x: wx, y: wy }
        }
        const adapter: import("./hooks/types").ColorDropApi = {
            begin: (color, wx, wy) => {
                const c = toContainer(wx, wy)
                colorDropInnerApi.begin(color, c.x, c.y)
            },
            move: (wx, wy) => {
                const c = toContainer(wx, wy)
                colorDropInnerApi.move(c.x, c.y)
            },
            end: () => colorDropInnerApi.end(),
            cancel: () => colorDropInnerApi.cancel(),
            isActive: () => colorDropInnerApi.isActive(),
        }
        colorDropAdapterRef.current = adapter
        if (colorDropApiRef) colorDropApiRef.current = adapter
        return () => {
            colorDropAdapterRef.current = null
            if (colorDropApiRef && colorDropApiRef.current === adapter) {
                colorDropApiRef.current = null
            }
        }
    }, [colorDropInnerApi, colorDropApiRef])

    // V-drag undo. Records per-node layer-texture swap counts (so we
    // know how many `engine.undo()` / `engine.redo()` calls to make on
    // each affected node) plus the lasso selection state to restore.
    // Appended to the unified ActionLog with `scope: "node:<id>"`
    // (anchored to the first touched node — most V-drags are
    // single-node). Cmd+Z / Cmd+Shift+Z walk the same timeline as
    // paint strokes and graph snapshots.
    const paintScopeForNode = useCallback((nodeId: string): Scope => {
        const n = latestNodesRef.current.find(x => x.id === nodeId)
        return n ? imagePaintScope(n) : `node:${nodeId}` as Scope
    }, [])
    const { vDragSelectionBeforeRef, recordVDragUndo } = useVDragUndo({
        actionLog,
        lassoSelectionRef,
        revertLayerSwaps,
        redoLayerSwaps,
        discardOldestLayerSwaps,
        setLassoSelection: setLiveLassoSelection,
        paintScopeForNode,
    })

    // Release every cached per-node lasso clip mask GPU texture as soon as
    // the selection clears. The cache also self-evicts stale entries on the
    // next dab when version/transform changes, but the all-clear case won't
    // trigger another paint — without this effect the textures leak until
    // the app shuts down.
    useEffect(() => {
        if (lassoSelection === null) {
            clearLassoMaskCache()
        }
    }, [lassoSelection, clearLassoMaskCache])

    // Shared canvas-dim lookup used by lasso clip polygons + V-tool drag.
    // Pulls from the native session canvas when one exists, then the
    // pipeline output texture, then `node.params.canvasWidth/Height`,
    // finally giving up (the helper falls back to the node's display
    // rect = letterbox).
    const getNodeCanvasDims: GetNodeCanvasDims = useCallback((node) => {
        // #474: flipbook frame canvases are fixed-size for the node's life;
        // the store answers even before a session is registered (and the
        // params fallback covers GPU-less unit mounts).
        if (node.type === "flipbook") {
            const store = getFlipbookSessions(node.id)
            if (store) return { w: store.width, h: store.height }
            const p = (node.params ?? {}) as { width?: number; height?: number }
            if (p.width && p.height) return { w: p.width, h: p.height }
            return undefined
        }
        const sessionEntry = nativeSessionsRef.current.get(node.id)
        if (sessionEntry) {
            const handle = magerie.canvas?.get(sessionEntry.session.canvasId)
            if (handle) return { w: handle.width, h: handle.height }
        }
        const texId = playbackStore?.getSnapshot().nodeOutputTextures.get(node.id)
        const size = texId ? magerie.gpu?.getTextureSize(texId) : undefined
        if (size) return { w: size.width, h: size.height }
        const params = (node.params ?? {}) as Record<string, unknown>
        const w = params.canvasWidth as number | undefined
        const h = params.canvasHeight as number | undefined
        if (w && h) return { w, h }
        return undefined
    }, [playbackStore, nativeSessionsRef])

    // Marching ants + world-space selection mask. Selections are fixed
    // world-space shapes — an inverted selection is baked to a concrete
    // outer-rect-with-hole at invert time (see handleInvertLassoKey) — so
    // resolution never clips to live Image-node bounds: the ants are the
    // literal stored shape and may sit over empty board. The mask also drives
    // the V-drag inside-test and selection-aware painting.
    const lassoAntsPolylines = useMemo(
        () => resolveSelectionPolylines(lassoSelection),
        [lassoSelection],
    )
    const lassoSelectionMask = useMemo(
        () => rasterizeSelectionMask(lassoSelection),
        [lassoSelection],
    )
    lassoSelectionMaskRef.current = lassoSelectionMask

    // ── Lasso V-tool (Move): pixel-translation drag ──────────────────────
    // Wires the floating-pixel-drag state machine to the lasso selection +
    // painting infrastructure. The hook owns lift/cut/commit/cancel; the
    // outer pointer handlers (handlePointerDown/Move/Up below) decide when
    // to call into it based on `activeDesignTool === "move"`.
    const floatingPixelDrag = useFloatingPixelDrag({
        getSelection: useCallback(() => lassoSelectionRef.current, []),
        getSelectionMask: useCallback(() => lassoSelectionMaskRef.current, []),
        getNodes: useCallback(() => latestNodesRef.current, []),
        getNodeCanvasDims,
        getActiveLayerTexture: getActiveLayerTextureFromPainting,
        setActiveLayerTexture: setActiveLayerTextureFromPainting,
    })
    // Ref mirror so the stable pointer handlers can read .isDragging +
    // call methods without taking the hook result as a useCallback dep.
    const floatingPixelDragRef = useRef(floatingPixelDrag)
    floatingPixelDragRef.current = floatingPixelDrag

    // ── Lasso Transform sub-mode lifecycle ───────────────────────────────
    // Lift on enter (cut from source), update through handle drags,
    // commit-bake or restore on exit. Mutex with V-drag — see the
    // shouldYieldToFloatingDrag check below for the gating.
    const lassoTransform = useLassoTransform({
        getSelection: useCallback(() => lassoSelectionRef.current, []),
        getNodes: useCallback(() => latestNodesRef.current, []),
        getNodeCanvasDims,
        getActiveLayerTexture: getActiveLayerTextureFromPainting,
        setActiveLayerTexture: setActiveLayerTextureFromPainting,
    })
    const lassoTransformRef = useRef(lassoTransform)
    lassoTransformRef.current = lassoTransform

    // Install the pixel-float resolver now that both lasso hooks exist.
    isPixelFloatActiveRef.current = () =>
        lassoTransformActivePropRef.current || lassoTransformRef.current.isActive || floatingPixelDragRef.current.isDragging
    // Marching ants polylines, pre-transformed by the user's transformation
    // when transform mode is active. The ants share the same shape as the
    // selection polygon, so applying the transformation to each vertex
    // makes them follow scale/rotate/translate together with the bbox +
    // pixels. When transform is idle, this is just the raw polylines.
    const lassoAntsPolylinesForRender = useMemo(() => {
        if (!lassoTransform.isActive || !lassoTransform.transformation) {
            return lassoAntsPolylines
        }
        const t = lassoTransform.transformation
        return lassoAntsPolylines.map(poly => ({
            ...poly,
            points: poly.points.map(p => applyTransformation(t, p)),
        }))
    }, [lassoAntsPolylines, lassoTransform.isActive, lassoTransform.transformation])
    // ── Lasso pixel clipboard: Cmd+C / Cmd+X / Cmd+V on the selection ────
    // Copy flattens the selected pixels into a world-aligned buffer (and
    // publishes a PNG to the OS clipboard); paste re-enters the Transform
    // sub-mode carrying that buffer as a synthetic lifted source, so the
    // pasted pixels arrive FLOATING with the same handles Cmd+T gives.
    //
    // Two refs break a genuine cycle: the clipboard hook needs
    // `pasteEntryAsNewImageNode` (defined by usePasteNodes, further down),
    // and usePasteNodes needs `pastePixels` for its priority-0 branch.
    const pasteEntryAsNewImageNodeRef = useRef<((entry: PixelClipboardEntry) => boolean) | null>(null)
    const tryPastePixelsRef = useRef<(() => boolean) | null>(null)
    const onRequestFloatingPasteRef = useRef(onRequestFloatingPaste)
    onRequestFloatingPasteRef.current = onRequestFloatingPaste
    const pixelClipboard = useLassoPixelClipboard({
        lassoSelectionRef,
        lassoTransformRef,
        floatingPixelDragRef,
        latestNodesRef,
        selectedNodeIdsRef,
        getNodeCanvasDims,
        getActiveLayerTexture: getActiveLayerTextureFromPainting,
        setActiveLayerTexture: setActiveLayerTextureFromPainting,
        setLassoSelection,
        recordVDragUndo,
        requestFloatingPaste: useCallback(() => {
            const handler = onRequestFloatingPasteRef.current
            if (!handler) return false
            handler()
            return true
        }, []),
        pasteAsNewImageNode: useCallback(
            (entry: PixelClipboardEntry) => pasteEntryAsNewImageNodeRef.current?.(entry) ?? false,
            [],
        ),
    })
    tryPastePixelsRef.current = pixelClipboard.pastePixels
    const pixelClipboardRef = useRef(pixelClipboard)
    pixelClipboardRef.current = pixelClipboard

    // Transform sub-mode lifecycle: rising/falling edge of the App-owned
    // flag, plus the Esc / Enter / Cmd+Z keys that only exist while it's up.
    // Runs after the clipboard hook because a floating paste is a transform
    // session with a different undo boundary (consumePendingPaste).
    useLassoTransformLifecycle({
        lassoTransformActive,
        getLassoTransformExitIntent,
        onLassoTransformCancel,
        onLassoTransformCommit,
        lassoTransformRef,
        lassoSelectionRef,
        setLassoSelection,
        recordVDragUndo,
        recordLassoChangeRef,
        consumePendingPaste: pixelClipboard.consumePendingPaste,
    })

    // ── Lasso selection ops: Invert (Cmd+Shift+I), Delete-pixels
    // (Backspace/Delete), and the dedicated right-click selection menu
    // (Content-Aware Fill + the same ops). Extracted hook — the invert
    // bake semantics + Transform/V-drag mutex rationale live with it.
    const { handleInvertLassoKey, deleteLassoSelection, getSelectionMenuItems } = useLassoSelectionOps({
        lassoSelectionRef,
        lassoSelectionMaskRef,
        lassoTransformRef,
        floatingPixelDragRef,
        latestNodesRef,
        getNodeCanvasDims,
        setLassoSelection,
        recordLassoChangeRef,
        recordVDragUndo,
        getActiveLayerTexture: getActiveLayerTextureFromPainting,
        setActiveLayerTexture: setActiveLayerTextureFromPainting,
        screenToWorld,
        handleImageAction: stableHandleImageAction,
        copyLassoPixels: pixelClipboard.copyLassoPixels,
        cutLassoPixels: pixelClipboard.cutLassoPixels,
        pastePixels: pixelClipboard.pastePixels,
    })
    // Invert (Cmd+Shift+I) and Toggle Image History (Cmd+Shift+T) are exposed as
    // commands (graph.invertSelection / graph.toggleHistory in app-commands.ts)
    // so they're listed + rebindable in Settings; they reach this graph through
    // the GraphCommandBridge below. Both handlers self-gate (invert no-ops with
    // no live lasso / outside Image nodes; the history toggle — from
    // useImageLayerSession — no-ops unless exactly one Image node is
    // selected), so the commands need no `enabled`.


    // Predicate handed to every node shell: when in pointer mode and the
    // pointer-down lands inside an active lasso selection, the node yields
    // the click so the V-drag (handlePointerDown's outer branch) can lift
    // the pixels instead of moving the node. Uses window-relative `e.x/y`
    // and the NodeGraph element's screen rect to compute container coords —
    // the event's `containerX/Y` is relative to the node, not NodeGraph.
    const shouldYieldToFloatingDrag = useCallback((e: PointerEvent): boolean => {
        if (e.button !== 0) return false
        if (toolModeRef.current !== "select") return false
        if (activeDesignToolRef.current && activeDesignToolRef.current !== "pointer") return false
        // Mutex with Transform sub-mode: while transform is active the
        // selection's pixels are already lifted; a V-drag re-lift would
        // double-acquire the same pixels and corrupt the texture refcounts.
        if (lassoTransformRef.current.isActive) return false
        const mask = lassoSelectionMaskRef.current
        if (!mask) return false
        const ngEl = magerie.findElementByTestId("node-graph")
        const rect = ngEl?.getScreenRect?.()
        if (!rect) return false
        const wp = screenToWorld(e.x - rect.x, e.y - rect.y)
        return isInsideSelectionMask(mask, wp.x, wp.y)
    }, [screenToWorld])

    // Dropdown overlay handlers (for SelectControl)
    // Converts screen position to world position so dropdown tracks with node during pan/zoom
    const openDropdown = useCallback((
        nodeId: string,
        paramKey: string,
        screenPosition: { x: number; y: number },
        width: number,
        options: SelectOption[],
        currentValue: string,
        parseValue?: (value: string) => unknown,
        onSelect?: (value: string) => void
    ) => {
        // Convert screen position to world position for tracking
        const worldPos = screenToWorld(screenPosition.x, screenPosition.y)
        setActiveDropdown({ nodeId, paramKey, worldPosition: worldPos, width, options, currentValue, parseValue, onSelect })
    }, [screenToWorld])
    openDropdownRef.current = openDropdown

    const closeDropdown = useCallback(() => {
        setActiveDropdown(null)
    }, [])

    const handleDropdownSelect = useCallback((value: string) => {
        if (activeDropdown) {
            // Custom commit (#540): structured-param values (Frame transition
            // fields) bypass the top-level paramKey write.
            if (activeDropdown.onSelect) {
                activeDropdown.onSelect(value)
                setActiveDropdown(null)
                return
            }
            const parsedValue = activeDropdown.parseValue ? activeDropdown.parseValue(value) : value
            // Declarative companion fills (#449): a select option with an
            // alsoSet entry writes its fills in the SAME commit (one entry).
            const node = latestNodesRef.current.find(n => n.id === activeDropdown.nodeId)
            const spec = node ? nodeRegistry.get(node.type)?.parameters?.[activeDropdown.paramKey] : undefined
            const fills = spec && spec.type === "select" ? spec.alsoSet?.[String(parsedValue)] : undefined
            if (fills) {
                handleParamsChange(activeDropdown.nodeId, [
                    { paramKey: activeDropdown.paramKey, value: parsedValue },
                    ...Object.entries(fills).map(([paramKey, v]) => ({ paramKey, value: v })),
                ])
            } else {
                handleParamChange(activeDropdown.nodeId, activeDropdown.paramKey, parsedValue)
            }
            setActiveDropdown(null)
        }
    }, [activeDropdown, handleParamChange, handleParamsChange])

    // same screen-space overlay model as the dropdown, with a richer body.
    // Image action handlers for actions that need NodeGraph-level state (dialogs, popovers)
    const handleImageActionWrapped = useCallback((nodeId: string, action: ImageAction) => {
        if (action.type === "openCrop") {
            // Open the crop dialog for this image node
            const node = latestNodesRef.current.find(n => n.id === nodeId)
            if (!node) return
            const sessionEntry = nativeSessionsRef.current.get(nodeId)
            let w: number, h: number
            if (sessionEntry) {
                const handle = magerie.canvas?.get(sessionEntry.session.canvasId)
                w = handle?.width ?? (node.params as Record<string, unknown>).canvasWidth as number ?? 1024
                h = handle?.height ?? (node.params as Record<string, unknown>).canvasHeight as number ?? 1024
            } else {
                const texId = playbackStore?.getSnapshot().nodeOutputTextures.get(nodeId)
                const size = texId ? magerie.gpu?.getTextureSize(texId) : undefined
                w = size?.width ?? (node.params as Record<string, unknown>).canvasWidth as number ?? 1024
                h = size?.height ?? (node.params as Record<string, unknown>).canvasHeight as number ?? 1024
            }
            setCropDialog({ nodeId, width: w, height: h })
            return
        }
        if (action.type === "toggleLayers") {
            toggleLayersPopover(nodeId)
            return
        }
        // All other image actions go to the painting handler
        handleImageAction(nodeId, action)
    }, [handleImageAction, latestNodesRef, handleParamChange, playbackStore, onRegisterPaintCanvas, getOrCreateBrushEngine, updateLayerThumbnail, toggleLayersPopover])

    // Keep the dispatch ref (declared above the layer-session hook) current.
    // The pill-badge handlers inside useImageLayerSession route through it.
    handleImageActionWrappedRef.current = handleImageActionWrapped

    // ── Omni Menu → board instantiation + drag-to-board fallback drop
    //    zone (extracted hook, #315) ─────────────────────────────────
    const { handleOmniSelect } = useOmniInstantiate({
        omniState,
        closeOmni,
        selectedNodeIdsRef,
        latestNodesRef,
        measuredNodeHeights,
        containerSize,
        containerBounds,
        updateContainerBounds,
        getViewport,
        screenToWorld,
        handleAddMalAssetRef,
        setNodes,
        bumpNodeZOrder,
        selectNodes,
        emitAction,
        trySpawnNodeTypeForDrag,
    })

    // Alt-released wire (F1): the menu opens where the wire was let go,
    // filtered to nodes it can connect to; the chosen node is wired to it.
    const openOmniForWire = useCallback((drag: ConnectionDragState) => {
        openOmni(screenToWorld(drag.cursorX, drag.cursorY), "nodes", drag)
    }, [openOmni, screenToWorld])
    const omniWire = useMemo(() => {
        const wire = omniState?.wire
        if (!wire) return undefined
        const source = latestNodesRef.current.find(n => n.id === wire.sourceNodeId)
        return {
            portType: wire.sourcePortType, nodeType: source?.type,
            sourceIsOutput: wire.sourceIsOutput,
            defaultNodeType: source ? defaultSpawnForDrag(wire)?.nodeType : undefined,
        }
    }, [omniState?.wire])

    // ── Drag-to-board NodePackage import (extracted hook, #315) ──────
    const { isScreenPosOverCanvas, importPackageAtScreenPosition } = usePackageImport({
        latestNodesRef,
        latestConnectionsRef,
        containerSize,
        containerBounds,
        updateContainerBounds,
        screenToWorld,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        selectNodes,
        emitAction,
        handleParamChange,
        setNodeInstanceState,
    })
    importPackageAtScreenPositionRef.current = importPackageAtScreenPosition
    const isScreenPosOverCanvasRef = useRef(isScreenPosOverCanvas)
    isScreenPosOverCanvasRef.current = isScreenPosOverCanvas

    // Auto-focus the graph on mount so keyboard shortcuts work immediately
    useEffect(() => {
        magerie.setFocusByTestId("node-graph")
    }, [])

    // Register native file drop handler
    useEffect(() => {
        if (typeof magerie !== "undefined" && typeof magerie.registerFileDrop === "function") {
            magerie.registerFileDrop(stableHandleFileDrop)
            return () => {
                magerie.registerFileDrop(null)
            }
        }
    }, [stableHandleFileDrop])


    // Scroll handler - pan the viewport (macOS convention: two-finger scroll = pan)
    // SharedValues drive the container natively — no React re-render needed.
    // Exception: when an overlay is open, trigger re-render so its screen position updates.
    const handleScroll = useCallback((e: ScrollEvent) => {
        viewportX.value = (viewportX.value as number) + e.deltaX
        viewportY.value = (viewportY.value as number) + e.deltaY
        notifyPan()

        // SharedValues drive the native transform — no NodeGraph re-render
        // needed for pan. Overlays (dropdowns) anchor via React render so we
        // still trigger when one is open. debug-viewport stays stale until a
        // naturally-triggered render (drag-pan end, button action, etc.);
        // bench and tests don't rely on mid-scroll freshness.
        if (activeDropdownRef.current) {
            triggerRender()
        }

        // Show grabbing cursor during two-finger pan, debounce reset
        scrollCursor.set("grabbing")
        if (scrollCursorTimer.current) clearTimeout(scrollCursorTimer.current)
        scrollCursorTimer.current = setTimeout(() => {
            scrollCursor.release()
            scrollCursorTimer.current = null
        }, 150)

    }, [viewportX, viewportY, triggerRender, scrollCursor, notifyPan])

    // A moving view (a pinch tick, a view transition frame) needs, besides
    // the native transform: a full render while a dropdown is open (its
    // anchor is laid out from React state here), else a scale tick for the
    // scale-anchored chrome (#629, `useWorldScale`: text-object toolbar and
    // handles, the vector style bar, the transform box #838) while it is up,
    // else the open side panels (SidePanel) alone, else nothing.
    const memberTransformUpRef = memberStore.transformUp
    // A Pixel brush ring counts canvas pixels: the size of one under the
    // pointer, read per move, and the zoom.
    const pixelBrushActive = useCallback(
        () => isBrushToolMode(toolModeRef.current) && !!brushSettings.get().pixelShape, [brushSettings])
    const canvasPixelAt = useCallback((containerX: number, containerY: number) => {
        const w = screenToWorld(containerX, containerY)
        return canvasPixelAtPoint(w.x, w.y, latestNodesRef.current, node => quickCanvasSize(node,
            nativeSessionsRef.current.get(node.id)?.session.canvasId, playbackStore?.getSnapshot().nodeOutputTextures))
    }, [screenToWorld, nativeSessionsRef, playbackStore])
    viewTickRef.current = () => {
        if (activeDropdownRef.current) {
            triggerRender()
        } else if (
            selectedTextObjectIdsRef.current.size > 0
            || editingTextIdRef.current
            || selectedVectorPathIdsRef.current.size > 0
            || lassoTransformRef.current.isActive
            || memberTransformUpRef.current
            || pixelBrushActive()
        ) {
            notifyScale()
        } else if (panListenersRef.current.size > 0) {
            notifyPan()
        }
    }

    // Magnify handler - zoom toward gesture position (macOS convention: pinch = zoom)
    // SharedValues drive the container natively — no React re-render needed.
    // Exception: when an overlay is open, trigger re-render so its screen position updates.
    // After 500ms idle, re-rasterizes text at the new zoom level for crisp quality.
    const handleMagnify = useCallback((e: MagnifyEvent) => {
        // magnification is a delta: positive = zoom in, negative = zoom out
        const zoomFactor = 1 + e.magnification

        const currentX = viewportX.value as number
        const currentY = viewportY.value as number
        const currentScale = viewportScale.value as number

        const newScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, currentScale * zoomFactor))
        if (Math.abs(newScale - currentScale) < 0.0001) return

        // Zoom toward gesture position
        const worldX = (e.x - currentX) / currentScale
        const worldY = (e.y - currentY) / currentScale
        const newX = e.x - worldX * newScale
        const newY = e.y - worldY * newScale

        viewportX.value = newX
        viewportY.value = newY
        viewportScale.value = newScale

        // SharedValues drive the native transform directly — nodes, connections,
        // and grid reposition without a React re-render. Two kinds of chrome
        // anchor in world coords PRE-SCALED at React render time and would
        // strand at the old scale without one: the text-object chrome (#408:
        // format-toolbar anchor + resize handles) and the vector style bar
        // (#351: its layout `left`/`top` are pre-scaled while its
        // sharedTransform translate follows the pan natively; skip the update
        // and the bar slides clean off the path). viewTickRef handles both.
        viewTickRef.current?.()

        // Debounce text re-rasterization: after zoom stops for 500ms,
        // re-rasterize text textures at the new viewport scale for crisp quality.
        // During zoom, the GPU scales pre-rasterized text (fast but blurry at high zoom).
        if (zoomQualityTimer.current) clearTimeout(zoomQualityTimer.current)
        zoomQualityTimer.current = setTimeout(() => {
            const scale = viewportScale.value as number
            applyRasterScale(scale)
            zoomQualityTimer.current = null
        }, 500)
    }, [viewportX, viewportY, viewportScale])

    // Source node id -> the instances and filter usages pointing at it, for
    // the link badge on source nodes. The delete confirmation counts
    // instances itself (maybeConfirmInstanceDelete).
    const instanceCountByNode = useMemo(() => {
        const counts = new Map<string, number>()
        for (const n of nodes) {
            if (n.instanceOf) {
                counts.set(n.instanceOf, (counts.get(n.instanceOf) ?? 0) + 1)
            }
        }
        addFilterUsageCounts(nodes, counts)   // #440: Image-layer + Frame Baker filter refs count too (source keeps count)
        return counts
    }, [nodes])

    // ── Deletion + z-stack reordering (extracted hook, #315) ─────────
    const {
        performDeleteNodes,
        deleteSelectedNodes,
        deleteSelectedConnections,
        deleteSelectedStrokes,
        reorderNodes,
    } = useGraphDeletion({
        selectedNodeIdsRef,
        selectedConnectionIds,
        selectedStrokeIdsRef,
        latestNodesRef,
        latestConnectionsRef,
        measuredNodeHeights,
        disposeBrushEngines,
        releaseHistoryPlayer,
        maybeConfirmInstanceDelete,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        removeNodeZOrder,
        setPenStrokes,
        setSelectedConnectionIds,
        setSelectedStrokeIds,
        clearSelection,
        emitAction,
    })
    performDeleteNodesRef.current = performDeleteNodes

    // ── Cmd+V paste resolution (extracted hook, #315) ────────────────
    const { pasteNodes, pasteAs, pasteChoices, pasteEntryAsNewImageNode } = usePasteNodes({
        containerBounds,
        updateContainerBounds,
        importPackageAtScreenPositionRef,
        latestNodesRef,
        latestConnectionsRef,
        containerSize,
        getViewport,
        pasteFromClipboard,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        selectNodes: selectMadeNodes,
        emitAction,
        tryPastePixelsRef,
        dropFiles: stableHandleFileDrop,
        frameDrops: framePort.drops,
        measuredNodeHeights,
    })
    // Close the pixel-clipboard ↔ paste-ladder cycle (see the ref decls up
    // by useLassoPixelClipboard).
    pasteEntryAsNewImageNodeRef.current = pasteEntryAsNewImageNode

    // ── Framing + image sizing: F-key zoomToFit, reset zoom, auto-frame,
    //    fit-to-ratio / real-size shortcuts (#315) ─────────────────────
    // Node fits (Alt+F, Alt+Shift+F) ease into place under the same setting
    // as the view's transitions.
    const { beginNodeFitTransition } = useNodeFitTransition({
        enabled: animateTransitions,
        latestNodesRef,
        nodeMapRef,
        dragLayerBumpRef,
        wireGestureNodeIdsRef,
        setWireGestureNodeIds,
        store: interactionStore,
    })
    const {
        zoomToFit,
        frameToBounds,
        resetZoom,
        maybeAutoFrame,
        getBoardView,
        getImageNodeDisplaySize,
        imageFitRatio,
        imageRealSize,
    } = useGraphFraming({
        nodes,
        boardBoundsRef: frameGlideRef,
        store: interactionStore,
        selectedNodeIdsRef,
        selectedConnectionIds,
        selectedStrokeIds,
        measuredNodeHeights,
        latestNodesRef,
        latestConnectionsRef,
        nodeMapRef,
        penStrokesRef,
        nativeSessionsRef,
        playbackStore,
        containerSize,
        viewportX,
        viewportY,
        viewportScale,
        setView,
        topInset,
        autoFrameKey,
        initialView,
        codeFontSize,
        setNodes,
        emitAction,
        beginNodeFitTransition,
        scaleVectorFrameLocal: framePort.framing.scaleLocal,
    })

    // ==========================================================================
    // COMMAND BRIDGE
    // Keyboard shortcuts are handled by the app-level command system.
    // The bridge exposes graph operations so commands can invoke them.
    // ==========================================================================

    // Build bridge object using refs to avoid stale closures
    // Selection-aware F-key wrapper. NodeGraph-owned because the Action
    // Bar session (below) captures it before useGraphCommandBridge (further
    // below) syncs the real implementation each render.
    const zoomToFitRef = useRef<(options?: { animate?: boolean }) => void>(() => {})
    // A lasso slot's repeat press zooms to fit it, like a group's (AB-13).
    const frameActionBarBounds = useCallback((minX: number, minY: number, maxX: number, maxY: number) => {
        frameToBounds(minX, minY, maxX, maxY, "fit")
    }, [frameToBounds])
    // Cmd+# / Shift+# with a brush-using tool active store that brush (AB-1).
    const activeBrushPresetIdRef = useRef(activeBrushPresetId)
    activeBrushPresetIdRef.current = activeBrushPresetId

    // ── Action Bar (per-graph slot bar — extracted hook, #315; see
    //    js/src/action-bar and #256) ─────────────────────────────
    const {
        actionBarData,
        triggeredSlot,
        assignedSlot,
        recallActionBarSlot,
        clearActionBarSlot,
        dropOnActionBarSlot,
        recallActionBarSlotRef,
        assignActionBarSlotRef,
        addToActionBarSlotRef, replayBoardCommandRef, bindCommandSlotRef,
    } = useActionBarSession({
        initialActionBarProp,
        onActionBarChangeProp,
        onWorkspaceDirty,
        selectedNodeIdsRef,
        selectedConnectionIdsRef,
        selectedStrokeIdsRef,
        lassoSelectionRef,
        activeDesignToolRef,
        latestNodesRef,
        latestConnectionsRef,
        penStrokesRef,
        zoomToFitRef,
        recordLassoChangeRef,
        setLassoSelection,
        frameWorldBounds: frameActionBarBounds,
        selectNodes,
        setSelectedConnectionIds,
        setSelectedStrokeIds,
        onRecallColor,
        onRecallBrush,
        onRecallBrushAsset,
        toolSlots,
        onActivatePointerTool,
        onActivateLassoTool,
        actionLog,
        activeBrushPresetIdRef,
    })

    // What each node-group chip draws, from the LIVE board (audit AB-3/5):
    // deleted members drop out of the count, the silhouette and the tooltip.
    // Recomputed when the board changes; ten slots, a handful of ids each.
    const actionBarNodeGroupViews = useMemo<Array<NodeGroupSlotView | null>>(() => {
        if (!actionBarData.slots.some(s => s?.kind === "nodeGroup")) return []
        const connectionIds = new Set(connections.map(c => c.id))
        return actionBarData.slots.map(s => s?.kind === "nodeGroup" ? nodeGroupView(s, nodes, connectionIds, penStrokes) : null)
    }, [actionBarData, nodes, connections, penStrokes])

    // ── GraphCommandBridge + command wrappers (extracted hook, #315) ──
    // The level's whole annotations as the board holds them now, for the
    // bridge's setGraph edits (Convert, Export Open Ports): the App takes
    // their graph as the level, and a save writes it (#894).
    const getLevelAnnotations = useCallback((): Annotations => ({
        strokes: penStrokesRef.current,
        paths: vectorPathsRef.current,
        groups: vectorGroupsRef.current,
        texts: textsRef.current,
        images: frameImagesRef.current,
    }), [textsRef])

    // Align / distribute on board nodes (#852); the bridge routes to it.
    const { alignNodes, distributeNodes } = useNodeArrange({
        selectedNodeIdsRef,
        latestNodesRef,
        measuredNodeHeightsRef: measuredNodeHeights,
        setNodes,
        emitAction,
        moveFrameMembers: framePort.nodeArrange, actionLog,
    })

    const {
        bridgeRef: commandBridgeRef,
        isGraphMutationBlocked,
        handleToggleExport,
        handleRenameNode,
        handleRenameSubgraphPort,
        handleToggleMinimal,
        handleToggleMinimalSingle,
        handleNavigateToSource,
        convertSelectionToSubgraphRef,
        openOmniRef,
        toggleShowHiddenRef,
        hideSelectedRef,
        unhideSelectedRef,
    } = useGraphCommandBridge({
        // The Frame's: align, distribute, tidy, the member clipboard, Select All's level.
        ...framePort.bridge,
        alignNodes,
        distributeNodes,
        onBridgeReady, handleLayerActionRef, handleImageActionRef: handleImageActionWrappedRef, actionLog, replayBoardCommandRef,
        nodes,
        selectedConnectionIds,
        selectedStrokeIds,
        dragState,
        toolModeRef,
        interimGestureActiveRef,
        showHiddenNodesRef,
        selectedNodeIdsRef,
        selectedStrokeIdsRef,
        latestNodesRef,
        latestConnectionsRef,
        getAnnotations: getLevelAnnotations,
        omniOpenRef,
        instanceDragRef, instanceDragActive,
        floatingPixelDragRef,
        vDragSelectionBeforeRef,
        zoomToFitRef,
        importPackageAtScreenPositionRef,
        isScreenPosOverCanvasRef,
        recallActionBarSlotRef,
        assignActionBarSlotRef,
        addToActionBarSlotRef, bindCommandSlotRef,
        containerSize,
        deleteSelectedNodes,
        deleteSelectedConnections,
        deleteSelectedStrokes,
        copySelectedNodes,
        pasteNodes,
        pasteAs,
        copyLassoPixels: pixelClipboard.copyLassoPixels,
        cutLassoPixels: pixelClipboard.cutLassoPixels,
        zoomToFit,
        frameToBounds,
        resetZoom,
        imageFitRatio,
        imageRealSize,
        getViewport,
        getBoardView,
        isStroking,
        finishPendingSettle,
        cancelHeldStroke,
        agentPaintInterruptRef,
        isPanningRef: isPanning,
        paintSurfaceArgs: { latestNodesRef, resolveNodeTexture, beginStroke, continueStroke, continueAgentStroke, endStroke: endPaintStroke, beginSurfaceStroke, getBrushSettings: () => brushSettings.get(), subscribeBrushSettings: brushSettings.subscribe, beginPaintGroup, endPaintGroup, getLiveComposite: (nodeId) => nativeSessionsRef.current.get(nodeId)?.session.compositeTextureId, getColorDropTarget, commitColorDropFill, getLassoMaskFor: (node, w, h) => getOrBuildLassoMask(node, lassoSelectionRef.current, w, h), flipbookAction: (nodeId, action) => handleFlipbookActionRef.current?.(nodeId, action) },
        openOmni,
        getPointerSpawn,
        closeOmni,
        cancelInstanceDrag,
        cancelDrag,
        handleInvertLassoKey,
        handleToggleHistoryPopover,
        selectNodes,
        setNodes,
        setConnections,
        setShowHiddenNodes,
        setRenameTarget,
        emitAction,
        triggerRender,
        setView,
        viewportX,
        viewportY,
        viewportScale,
    })

    // ── Context menu ──────────────────────────────────────────────
    // (onOpenContextMenuRef is declared above the useImageLayerSession
    // call — the layer-row context menu shares it.)
    const videoCopyIn = useCopyVideoIntoBoard({ handle: docContext?.handle ?? null, latestNodesRef, latestConnectionsRef, setNodes, getAnnotations: getLevelAnnotations, emitAction, isBlocked: isGraphMutationBlocked })
    const contextMenu = useNodeGraphContextMenu({
        nodesRef: latestNodesRef,
        connectionsRef: latestConnectionsRef,
        selectedNodeIdsRef,
        selectedConnectionIdsRef,
        copySelectedNodes,
        deleteSelectedNodes,
        // The key's paste, gates and the member clipboard included: right-click
        // and Cmd+V agree (#1090).
        pasteNodes: useCallback(() => commandBridgeRef.current?.paste(), [commandBridgeRef]),
        canPasteAnything: useCallback(() => (
            pixelClipboardRef.current.canPastePixels()
            || getClipboardPackage() !== null
            || pasteChoices().length > 0
        ), [pasteChoices]),
        // Only the system clipboard's choices: with a node or pixel copy
        // waiting, Paste is that, and there is nothing to choose between.
        pasteChoices: useCallback(() => (
            pixelClipboardRef.current.canPastePixels() || getClipboardPackage() !== null ? [] : pasteChoices()
        ), [pasteChoices]),
        pasteAs: useCallback((kind: PasteIntentKind) => {
            if (!isGraphMutationBlocked()) pasteAs(kind)
        }, [pasteAs, isGraphMutationBlocked]),
        canPastePixels: useCallback(() => pixelClipboardRef.current.canPastePixels(), []),
        isPixelPasteTarget: useCallback((node: GraphNode) => (
            isLassoPixelNodeType(node.type) && !node.instanceOf && !node.hidden
        ), []),
        pastePixelsInto: useCallback((nodeId: string) => {
            pixelClipboardRef.current.pastePixels(nodeId)
        }, []),
        zoomToFit,
        resetZoom,
        reorderNodes,
        convertSelectionToSubgraph: () => convertSelectionToSubgraphRef.current(),
        hideSelected: () => hideSelectedRef.current(),
        unhideSelected: () => unhideSelectedRef.current(),
        toggleShowHidden: () => toggleShowHiddenRef.current(),
        isShowingHidden: () => showHiddenNodesRef.current,
        toggleHideUI: onToggleChromeHidden,
        uiHidden: chromeHidden,
        commitParams: (nodeId, entries) => { if (!isGraphMutationBlocked()) handleParamsChange(nodeId, entries) },
        canCopyVideoIntoBoard: videoCopyIn.canCopy, copyVideoIntoBoard: videoCopyIn.copy,
        emitAction,
        config,
    })

    // Root pointer handlers — full gesture state machine: pan, design-tool
    // passthrough, V-drag commit, brush stroke, double-click omni,
    // box-select (track / promote / complete), connection-drag commit.
    // Hook owns the full options surface.
    // Per-move gesture updates write refs, then bump only the relevant
    // overlay layer (AGR P1.5) — NodeGraph itself must not re-render.
    const updateCursorAndBump = useCallback((containerX: number, containerY: number, windowX: number, windowY: number) => {
        updateCursor(containerX, containerY, windowX, windowY)
        connPreviewBumpRef.current?.()
    }, [updateCursor])
    const updateBoxSelectAndBump = useCallback((containerX: number, containerY: number) => {
        updateBoxSelect(containerX, containerY)
        marqueeBumpRef.current?.()
    }, [updateBoxSelect])

    const { onPointerDown: handlePointerDown, onPointerDownCapture: handlePointerDownCapture, onPointerMoveCapture: handlePointerMoveCapture, onPointerMove: handlePointerMove, onPointerUp: handlePointerUp, onLostPointerCapture: handleLostPointerCapture } = useNodeGraphPointerHandlers({
        agentPaintInterruptRef,
        onPan: notifyPan,
        isPanningRef: isPanning, panCursor,
        spaceHeldRef: spaceHeld, spacePannedRef,
        modifiersRef: modifiers,
        boxSelectStartPosRef: boxSelectStartPos,
        activeDesignToolRef,
        toolModeRef,
        lassoSelectionRef,
        vDragSelectionBeforeRef,
        floatingPixelDragRef,
        dragStateRef,
        hoveredPortRef,
        validDropTargetsRef,
        getPortScreenPositionRef,
        mousePosRef: mousePos,
        nodeMapRef,
        measuredNodeHeightsRef: measuredNodeHeights,
        showHiddenNodesRef,
        penStrokesRef,
        frameMarquee: framePort.marquee,
        selectedNodeIdsRef,
        selectedConnectionIdsRef,
        selectedStrokeIdsRef,
        onOpenContextMenuRef,
        boxSelect,
        dragState,
        hoveredPort,
        nodes,
        visibleConnections,
        validDropTargetsByNode,
        validDropTargets,
        setBrushStroking,
        setHoveredPort,
        setPanVersion,
        setLassoSelection,
        setSelectedConnectionIds,
        setSelectedStrokeIds,
        openOmni,
        closeOmni,
        screenToWorld,
        beginStroke,
        cloneSourceAnchorRef,
        setCloneSource,
        spotHeal,
        pickColorAt,
        pixelBrushActive,
        canvasPixelAt,
        onPickColorRef,
        continueStroke,
        updateCursor: updateCursorAndBump,
        updateBoxSelect: updateBoxSelectAndBump,
        tryStartBoxSelect,
        endBoxSelectGesture,
        endPaintStroke,
        isStroking,
        worldToScreen,
        getPortScreenPosition,
        endDrag,
        cancelDrag,
        refuseDrop,
        handleConnectionCreate,
        dropMediaWireOnTimeline, dropSignalWireOnTimeline, timelineDropPreviewBumpRef,
        clearSelection,
        clearNodeSelection,
        selectNodes,
        tryCreateDefaultNodeForDrag,
        openOmniForWire,
        recordVDragUndo,
        recordLassoChangeRef,
        releaseCommitChanges,
        getBackgroundMenuItems: contextMenu.getBackgroundMenuItems,
        getSelectionMenuItems,
        getBrushPreviewMenuItems,
        viewportX,
        viewportY,
        viewportScale,
        brushCursorX,
        brushCursorY,
        ringPointer,
    })

    // The slot facts as of the last render, for a menu's Render (built below).
    const slotFactsRef = useRef<ReturnType<typeof useSlotFacts>>(new Map())
    // Remember last fill color for the "Fill Layer" context menu action
    // ── Node / connection context-menu handlers, split-sheet and fill dialogs ──
    const {
        lastFillColorRef,
        handleSplitSheet,
        handleFillConfirm,
        handleFillCancel,
        handleNodeContextMenu,
        handleConnectionContextMenu,
    } = useNodeMenuHandlers({
        slotFactsRef,
        playbackStore,
        setNodes,
        latestNodesRef,
        latestConnectionsRef,
        emitAction,
        interactionStore,
        selectedNodeIdsRef,
        selectNodes,
        setResizeDialog,
        setSplitSheetDialog,
        setFillPicker,
        fillPickerRef,
        handleParamChange,
        docContextRef,
        stableHandleImageAction,
        onOpenContextMenuRef,
        getSelectionMenuItems,
        getImageNodeDisplaySize,
        contextMenu,
    })

    // SharedTransform for dragged nodes — one stable object for the
    // component's life. Every consumer gates it per-node (isDragging ?
    // transform : undefined), so keeping it always-defined removes the last
    // reason to re-render anything at drag start/end for the transform (#314).
    const dragSharedTransform = useMemo(() => (
        { translateX: nodeDragOffsetX.id, translateY: nodeDragOffsetY.id }
    ), [nodeDragOffsetX.id, nodeDragOffsetY.id])

    // Paint mode: hide non-image nodes, connections, selection chrome, ports.
    // Eraser is a paint mode too — strokes go through the same brush pipeline.
    const isBrushMode = isBrushToolMode(toolMode)
    const hideBrushNodes = isBrushMode && hideOtherNodesWhilePainting

    // ── Layer-thumbnail drag-out (state + handler in useImageLayerSession) ──
    //
    // On a valid drop, build the new node + clone its pixels through the
    // same `clonePaintedTextures` action that paste / cross-graph duplicate
    // use. Late-bound through commitThumbnailDropRef because this closure
    // needs node-creation primitives the layer-session hook predates.
    const commitThumbnailDrop = useCallback((
        drag: ThumbnailDragState,
        screenX: number,
        screenY: number,
    ) => {
        // Release-over-source-popover = cancel (lets the user abort by
        // dragging back). Also bail if the drop isn't over the canvas
        // at all (e.g. released on a side panel).
        const popEl = magerie.findElementByTestId?.(`layers-popover-${drag.sourceNodeId}`) as
            { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | null | undefined
        const popRect = popEl?.getScreenRect?.()
        if (popRect
            && screenX >= popRect.x && screenX <= popRect.x + popRect.width
            && screenY >= popRect.y && screenY <= popRect.y + popRect.height) {
            return
        }
        if (!isScreenPosOverCanvas(screenX, screenY)) return

        const sourceNode = latestNodesRef.current.find(n => n.id === drag.sourceNodeId)
        if (!sourceNode) return
        const sourceParams = (sourceNode.params ?? {}) as Record<string, unknown>
        const canvasWidth = (sourceParams.canvasWidth as number | undefined) ?? 1024
        const canvasHeight = (sourceParams.canvasHeight as number | undefined) ?? 1024

        const newNode = createGraphNode({
            type: "image",
            x: 0,
            y: 0,
            params: { canvasWidth, canvasHeight },
        })
        const newParams = (newNode.params ?? {}) as Record<string, unknown>
        const newLayers = newParams.layers as Layer[] | undefined
        if (!newLayers || newLayers.length === 0) return
        // Carry over the source layer's name so the new node's only
        // layer keeps its identity (e.g. "Highlights" stays
        // "Highlights" rather than defaulting back to "Layer 1").
        newLayers[0] = { ...newLayers[0], name: drag.sourceLayerName }
        const newLayerId = newLayers[0].id

        // Inherit display size so the dropped node visually matches
        // the source. Same canvas resolution means no rescale.
        const finalW = sourceNode.width ?? newNode.width ?? NODE_WIDTH
        const finalH = sourceNode.height ?? newNode.height ?? NODE_HEIGHT
        newNode.width = finalW
        newNode.height = finalH

        // Center the new node on the cursor (mirrors file-drop +
        // import-package placement).
        const localX = screenX - containerBounds.current.x
        const localY = screenY - containerBounds.current.y
        const worldPos = screenToWorld(localX, localY)
        newNode.x = worldPos.x - finalW / 2
        newNode.y = worldPos.y - finalH / 2

        setNodes(prev => {
            const next = [...prev, newNode]
            latestNodesRef.current = next
            return next
        })
        interactionStore.bumpZ([newNode.id])
        emitAction({ type: "addNode", node: newNode })

        // Clone the source layer's painted pixels into the new node's
        // Layer 1. Same mechanism as paste (`clonePaintedTextures` in
        // js/src/app/useGraphPipelineSync.ts): reads
        // `paintCanvasTextureId:<layerId>` from the source's instance state
        // and writes a blended-clone into the destination's matching key.
        // The Image executor on the new node picks this up when it builds
        // its paint session. An empty layer comes out transparent, not as a
        // new node's white Layer 1 (`emptyLayerSize`, #972).
        const idMap = new Map<string, string>([[drag.sourceNodeId, newNode.id]])
        const layerIdMaps = new Map<string, Map<string, string>>([
            [drag.sourceNodeId, new Map([[drag.sourceLayerId, newLayerId]])],
        ])
        emitAction({ type: "clonePaintedTextures", idMap, layerIdMaps, emptyLayerSize: { width: canvasWidth, height: canvasHeight } })

        selectNodes([newNode.id])
    }, [emitAction, isScreenPosOverCanvas, screenToWorld, selectNodes])

    commitThumbnailDropRef.current = commitThumbnailDrop

    // Frame clip rects (#314 hoisted lookups; the per-node ones moved into
    // the slot facts, #793).
    const { frameClips } = useHoistedNodeLookups({ nodes })

    // Every Frame's world rect for the chrome layer (outline above the
    // members). Clip rects only cover CLIPPING frames; an outline is owed to
    // all of them, hidden ones included.
    const frameChromeRects = useMemo(
        () => nodes
            .filter(n => n.type === "vectorFrame" && (!n.hidden || showHiddenNodes))
            .map(n => ({ id: n.id, x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT, hidden: !!n.hidden })),
        [nodes, showHiddenNodes],
    )

    // The node-panel portal target (#750), set once the host mounts.
    const [nodePanelHost, setNodePanelHost] = useState<Element | null>(null)
    // Memoized: DesignToolOverlays is a memo, and a new element each render
    // would re-render it with every board render.
    const nodePanelLayer = useMemo(
        () => <NodePanelHost onHost={setNodePanelHost} worldTransform={worldTransform} onPointerEnter={handleNodePanelEnter} onPointerLeave={handleNodePanelLeave} />,
        [worldTransform, handleNodePanelEnter, handleNodePanelLeave],
    )
    // A panel kept inside the board re-places on each view change.
    const nodePanelBoard = useMemo(() => ({ subscribeView, worldToScreen, chromeBottom: chromeBottom ?? topInset }), [subscribeView, worldToScreen, chromeBottom, topInset])

    // Container key handlers + the Space TAP (#632): hooks/useNodeGraphKeyHandlers.
    const { handleKeyDown: handleBoardKeyDown, handleKeyUp: handleBoardKeyUp } = useNodeGraphKeyHandlers({
        spaceHeldRef: spaceHeld, isPanningRef: isPanning, spaceCursor, panCursor, spacePannedRef, setPanVersion,
        openOmniRef, isPixelFloatActiveRef, lassoSelectionRef, setLassoSelection, recordLassoChangeRef,
        glideRef: frameGlideRef,
        hasSelection: () => selectedNodeIdsRef.current.size > 0 || selectedConnectionIds.size > 0 || selectedStrokeIds.size > 0
            || memberStore.hasSelection() || lassoSelectionRef.current !== null,
    })
    // The late Frame hooks run below NodeGraph, in FrameBoardProvider (#926
    // A10 step 6b-4), so a member selection change does not render it: these
    // are their services. `selection` is the mixed member delete's: Delete
    // removes the whole mixed selection (frame/useMemberSelection).
    const frameHost = {
        selection: { hasLassoSelection, deleteLassoSelection },
        members: {
            graph: initialGraph, hold: graphHeld,
            lists: { paths: graphAnn?.paths ?? NO_PATHS, groups: graphAnn?.groups ?? NO_GROUPS, images: graphAnn?.images ?? NO_IMAGES, texts: graphAnn?.texts ?? NO_TEXTS },
            playbackStore, latestConnectionsRef, getInDocTextureId, embedBuffer: docContext?.embedBuffer,
        },
        board: {
            memberStore,
            refs: { vectorPathsRef, vectorGroupsRef, frameImagesRef, selectedVectorPathIdsRef, selectedFrameImageIdsRef, selectedFrameGroupIdsRef },
            nodes, connections, latestNodesRef, setNodes, emitAction, handleParamChange,
            frameClips, viewportScale, previewClock, activeDesignTool, onActivatePointerTool,
            interactionStore, selectedNodeIdsRef, pointerWorld: getPointerSpawn, containerSize, screenToWorld,
            bumpVectorFrameMembership,
            onBoardKeyDown: handleBoardKeyDown, onBoardKeyUp: handleBoardKeyUp,
            measure: { onPointerMoveCapture: handlePointerMoveCapture, onScroll: isWindowsPlatform() ? undefined : handleScroll, onMagnify: handleMagnify, enabled: pointerToolUp },
            readAsset: docContext?.readAsset,
            styleBar: { brushSettings, getColorDropTarget, commitColorDropFill },
            overlays: {
                aids: boardAids, pathStyle: vectorStyle, textDefaults: textToolDefaults ?? DEFAULT_TEXT_TOOL_DEFAULTS, topInset,
                bakePath: handleVectorBake, actionLog, onTextDefaultsChange: onTextToolDefaultsChange,
            },
        },
    } satisfies Omit<React.ComponentProps<typeof FrameBoardProvider>, "children">

    const frameGlide = useFrameGlide({
        nodesRef: latestNodesRef, vectorPathsRef, penStrokesRef, textsRef, textRectsRef: memberStore.textRects.ref,
        nodeRect: n => ({ minX: n.x, minY: n.y, maxX: n.x + (n.width ?? NODE_WIDTH), maxY: n.y + (measuredNodeHeights.current.get(n.id) ?? n.height ?? NODE_HEIGHT) }),
        frameToBounds, isViewTransitioning, glideSeconds, glideStyle, glideFit,
        viewCentre: () => {
            const v = getViewport()
            return { x: (containerSize.current.width / 2 - v.x) / v.scale, y: ((containerSize.current.height + topInset) / 2 - v.y) / v.scale, scale: v.scale }
        },
    })
    frameGlideRef.current = frameGlide


    // What the graph says about each node, one object per node, reused while
    // unchanged (#793): a graph change re-renders only the slots it touched.
    // Gesture state rides the facts too, projected onto the node it names, so
    // F2, an alt-drag hover, a scrub preview or a stroke re-renders that node
    // and not the board.
    const transitionDragActive = instanceDragActive && instanceDragRef.current?.isValidTransition === true  // #456 junction-drag reveal
    // The Frame's slot stamp hashes its node-sourced images upstream: a new
    // map when the images do. Its members render its body through the store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const kindStamps = useMemo(() => new Map([["vectorFrame", framePort.slotStamp]]), [framePort, frameImages])
    const slotFactsRefreshRef = useRef<SlotFactsRefresh | null>(null)
    const slotFacts = useSlotFacts({
        nodes, connections, shownConnections: visibleConnections, nodeMap, exportClassifications, instanceCountByNode, validDropTargetsByNode,
        hoveredPort, layersPopoverNodeIds, memoizedLayersPopovers, historyPopoverNodeId,
        generationStatuses, codeRuntimeErrors, nodeErrors, kindStamps,
        renameTarget, filterDropTarget, timelineDropTarget, timelineDropRequest, signalBindRequest,
        transitionDropRequest, transitionDragActive, historyPreview,
        lassoTransformActive: lassoTransform.isActive,
        lassoOverlaysByNodeId: lassoTransform.floatingOverlaysByNodeId,
        floatingOverlaysByNodeId: floatingPixelDrag.floatingOverlaysByNodeId,
        paintOverlayVersion,
    }, slotFactsRefreshRef)
    slotFactsRef.current = slotFacts
    // The graph as of this render, for the slots' stable getters.
    const slotGraphRef = useRef({ connections, nodeMap })
    slotGraphRef.current = { connections, nodeMap }
    const getSlotConnections = useCallback(() => slotGraphRef.current.connections, [])
    const getSlotNodeMap = useCallback(() => slotGraphRef.current.nodeMap, [])

    // The shell's patch (#960, graphChannel.ts): a change only some nodes'
    // slots show goes into this render's per-node containers IN PLACE (the
    // board's nodes array, the visible list, nodeMap, the slot facts), so a
    // handler reading them at event time, and this body's next render, see
    // the new params; then those slots render, and NodeGraph does not.
    const boardGraphRef = useRef(initialGraph)
    boardGraphRef.current = initialGraph
    graphChannel.target.current = {
        canPatch: () => !graphHeld() && nodesMirror.showsProp() && connectionsMirror.showsProp() && penStrokesMirror.showsProp(),
        apply: (changed) => {
            const board = boardGraphRef.current
            const byId = new Map(changed.map(n => [n.id, n]))
            const swap = (list: GraphNode[]) => {
                for (let i = 0; i < list.length; i++) {
                    const n = byId.get(list[i].id)
                    if (n) list[i] = n
                }
            }
            swap(board.nodes)
            if (visibleNodesRef.current !== board.nodes) swap(visibleNodesRef.current)
            for (const n of changed) nodeMapRef.current.set(n.id, n)
            latestNodesRef.current = board.nodes
            const facts = slotFactsRefreshRef.current?.() ?? new Map<string, SlotFacts>()
            // A kind that reads the whole graph (graphStamp) re-renders when a
            // node it may read changed: one downstream of the patch.
            const shown = slotFactsRef.current as Map<string, SlotFacts>
            for (const id of downstreamOf(board, byId.keys())) {
                const f = shown.get(id)
                if (f && f.graphStamp !== null) {
                    const bumped = { ...f, graphStamp: {} }
                    shown.set(id, bumped)
                    facts.set(id, bumped)
                }
            }
            batchedUpdates(() => boardSlots.patch(changed, facts))
        },
    }

    // One stable object for every body; the slot narrows it per node.
    const nodeChrome = useMemo<NodeChromeHandlers>(() => ({
        onSelect: handleNodeSelect,
        onMove: handleNodeMove,
        onDragStart: handleNodeDragStart,
        onDragEnd: handleNodeDragEnd,
        onCaptureLost: handleNodeCaptureLost,
        onClickEnd: wrappedHandleNodeClickEnd,
        onContextMenu: handleNodeContextMenu,
        onResize: handleNodeResize,
        onResizeEnd: handleNodeResizeEnd,
        onHover: handleNodeHover,
        onHoverEnd: handleNodeHoverEnd,
        onRename: handleRenameNode,
    }), [
        handleNodeSelect, handleNodeMove, handleNodeDragStart, handleNodeDragEnd,
        handleNodeCaptureLost, wrappedHandleNodeClickEnd, handleNodeContextMenu,
        handleNodeResize, handleNodeResizeEnd, handleNodeHover, handleNodeHoverEnd,
        handleRenameNode,
    ])

    // Everything the per-node GraphNodeSlot bodies need that is NOT about the
    // graph (#314). One memoized object, and every member must survive a graph
    // change (a member change re-renders all slots): graph-derived data is per
    // node in slotFacts, selection / dragging in the interaction store.
    const slotCtx = useMemo<GraphNodeSlotCtx>(() => ({
        store: interactionStore, slots: boardSlots, hasMemberSelection: memberStore.hasSelection,
        hideBrushNodes,
        isBrushMode,
        showHiddenNodes,
        isPlaying,
        getConnections: getSlotConnections,
        getNodeMap: getSlotNodeMap,
        nativeSessionsRef,
        resizingNodeIdRef,
        timelineDropPreviewRegistryRef,
        actionLog,
        paintSignal,
        playbackStore,
        getNodeInstanceState,
        codeFontSize,
        codeEditClock,
        colors,
        typo,
        libraryLinkColors: LIBRARY_LINK_COLORS,
        dragSharedTransform,
        shouldYieldOnPointerDown: shouldYieldToFloatingDrag,
        getScale,
        chrome: nodeChrome,
        onPreviewContextMenu: handleBrushPreviewContextMenu,
        onRotate: handleNodeRotate,
        onRotateEnd: handleNodeRotateEnd,
        onParamChange: handleParamChange,
        onParamsChange: handleParamsChange,
        onParamAltClick: altClickParam,
        onButtonPress: handleButtonPress,
        emitAction,
        onFlipbookAction: handleFlipbookAction,
        viewStateScope,
        openDropdown,
        onToggleExport: handleToggleExport,
        onToggleMinimal: handleToggleMinimalSingle,
        onMeasuredHeight: handleNodeMeasuredHeight,
        onParamPositions: handleParamPositions,
        onPortRename: handleRenameSubgraphPort,
        onNavigateToSource: handleNavigateToSource,
        clearBrushPreview,
        getRecordedStroke,
        setCodeNodeOverlay,
        handleTogglePillLayers,
        handleTogglePillTimelapse,
        handleHistoryScrub,
        handleHistoryPreview,
        getHistoryLimitNote,
        confirm: setBoardConfirm,
        previewClock,
        handleMakeTimelapse,
        getImageNodeDisplaySize,
        getPortContainerPosition,
        startDragWithCapture,
        getLiveNodeSize: (nodeId: string) => {
            const n = nodeMapRef.current.get(nodeId)
            if (!n) return null
            return { width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT }
        },
    }), [
        interactionStore, boardSlots, hideBrushNodes, isBrushMode, showHiddenNodes, isPlaying,
        getSlotConnections, getSlotNodeMap, timelineDropPreviewRegistryRef, actionLog, paintSignal, viewStateScope,
        playbackStore, getNodeInstanceState, codeFontSize, codeEditClock, colors, typo,
        dragSharedTransform, shouldYieldToFloatingDrag,
        getScale, nodeChrome,
        handleNodeRotate, handleNodeRotateEnd, handleParamChange,
        handleButtonPress, handleFlipbookAction, openDropdown,
        handleToggleExport, handleToggleMinimalSingle, handleNodeMeasuredHeight,
        handleParamPositions, handleRenameSubgraphPort, handleNavigateToSource,
        clearBrushPreview, getRecordedStroke, setCodeNodeOverlay,
        handleTogglePillLayers, handleTogglePillTimelapse,
        handleHistoryScrub, handleHistoryPreview, getHistoryLimitNote,
        previewClock, handleMakeTimelapse, getImageNodeDisplaySize,
        getPortContainerPosition, startDragWithCapture, memberStore,
    ])


    const gridSnapValue = useMemo(() => ({
        enabled: gridSnapEnabled,
        gridSize: gridSize ?? GRID_SIZE,
    }), [gridSnapEnabled, gridSize])


    return (
        <GridSnapProvider value={gridSnapValue}>
        <FrameBoardProvider {...frameHost}>
        <BoardChromeHiddenContext.Provider value={chromeHidden}>
        <NodePanelHostProvider value={nodePanelHost}>
        <NodePanelBoardProvider value={nodePanelBoard}>
        <View
            testID="node-graph"
            style={{
                flex: 1,
                backgroundColor: colors.background,
                overflow: "hidden",
            }}
            focusable={true}
            // A frame that changes only the window outside the board (a
            // recording's clock, a menu) draws the board from its kept
            // picture: one quad, not every node (#1116).
            retainLayer
            onLayout={(e: any) => {
                handleLayout(e)
                maybeAutoFrame()
            }}
            onKeyDown={framePort.view.onKeyDown}
            onKeyUp={framePort.view.onKeyUp}
            onPointerDown={handlePointerDown}
            onPointerDownCapture={handlePointerDownCapture}
            onPointerMoveCapture={handleRootPointerMoveCapture}
            onPointerLeave={handleRootPointerLeave}
            onScroll={isWindowsPlatform() ? undefined : framePort.view.onScroll}
            onMagnify={framePort.view.onMagnify}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onLostPointerCapture={handleLostPointerCapture}
        >
            {/* Interactive content layer - disabled during box selection to prevent hover effects */}
            <View
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                    pointerEvents: boxSelect ? "none" : "auto",
                }}
                onPointerEnter={handleBoardPointerEnter}
                onPointerLeave={handleBoardPointerLeave}
            >
                {/* World container - panned natively via sharedTransform (no React re-render on scroll) */}
                <View
                    testID="node-graph-world"
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                        // Identity transform so transformOrigin takes effect on the element.
                        // sharedTransform overrides translate/scale, but origin stays at top-left,
                        // which matches the zoom math: screen = translate + scale * world.
                        transform: [{ translateX: 0 }],
                        transformOrigin: [0, 0],
                    }}
                    sharedTransform={worldTransform}
                    viewportCull={200}
                    // Board text is document content: it keeps its authored size
                    // under the OS Text size, only app chrome follows (#889).
                    osTextScaleExempt
                >
                    {/* Grid background — native GridElement reads live world */}
                    {/* transform each frame, so zoom/pan stays correct with no */}
                    {/* React re-render. */}
                    {!chromeHidden && <BoardGrid
                        gridSize={gridSize}
                        majorEvery={gridMajorEvery}
                    />}
                    {/* Connections layer (rendered first, below nodes) */}
                    {(() => {
                        return (
                            <>
                                {!hideBrushNodes && (
                                    <StaticConnectionsLayer
                                        store={interactionStore}
                                        paramLayoutBumpRef={paramWireLayoutBumpRef}
                                        visibleConnections={visibleConnections}
                                        nodeMap={nodeMap}
                                        getPortContainerPosition={getPortContainerPosition}
                                        selectedConnectionIds={selectedConnectionIds}
                                        showHiddenNodes={showHiddenNodes}
                                        onConnectionSelect={handleConnectionSelect}
                                        onConnectionContextMenu={handleConnectionContextMenu}
                                        wireGestureNodeIds={wireGestureNodeIds}
                                        pointerDisabled={isBrushMode}
                                    />
                                )}

                                {/* Connections touching dragged nodes — rendered by a
                                    self-bumping layer so per-pointer-frame updates don't
                                    re-render the rest of NodeGraph. */}
                                {!hideBrushNodes && (
                                    <DragConnectionsLayer
                                        store={interactionStore}
                                        wireGestureNodeIds={wireGestureNodeIds}
                                        visibleConnections={visibleConnections}
                                        nodeMap={nodeMap}
                                        getPortContainerPosition={getPortContainerPosition}
                                        selectedConnectionIds={selectedConnectionIds}
                                        showHiddenNodes={showHiddenNodes}
                                        onConnectionSelect={handleConnectionSelect}
                                        onConnectionContextMenu={handleConnectionContextMenu}
                                        pointerDisabled={isBrushMode}
                                        bumpRef={dragLayerBumpRef}
                                    />
                                )}

                                {/* Temporary connection during drag - rendered between static
                                    connections and nodes+ports so ports appear on top of the wire */}
                                {/* Connection-drag preview wire — self-bumping layer:
                                    per-move cursor updates re-render only this (AGR P1.5). */}
                                {!hideBrushNodes && <ConnectionDragPreviewLayer active={dragState !== null} liveRef={dragStateLiveRef} screenToWorld={screenToWorld} bumpRef={connPreviewBumpRef} />}

                                {/* Nodes + ports sorted by z-order. Each slot
                                    subscribes to its own selection/drag slice on the
                                    interaction store (#314) — NodeGraph renders the
                                    light slot elements only on structural changes. */}
                                {visibleNodes.map((node) => (
                                    <GraphNodeSlot key={node.id} node={node} facts={slotFacts.get(node.id) ?? EMPTY_SLOT_FACTS} ctx={slotCtx} />
                                ))}

                                {/* A Frame's members and outline, in the SAME parent as the
                                    node slots so they stack with their node: art just above
                                    its own body, outline above that, and a node raised over
                                    a Frame covers its art. Wild paths and the selection chrome
                                    stay above every node. */}
                                <BoardVectorContent
                                    store={interactionStore}
                                    frameClips={frameClips}
                                    getNodeImageTexture={getInDocTextureId}
                                    playbackStore={playbackStore}
                                    interactive={activeDesignTool === "pointer"}
                                    viewportScale={viewportScale}
                                    viewportScaleValue={viewportScale}
                                />
                                <FrameChromeLayer frames={frameChromeRects} store={interactionStore} dragOffsets={memberStore.dragOffsets} dragTransform={dragSharedTransform} selectedOnly={chromeHidden} />

                                {/* #419 V2x/V2y: live ghost + highlight for video drags over a timeline
                                    (self-bumping, #267). ABOVE the nodes: it must paint OVER the frozen
                                    timeline (below them it is fully covered). */}
                                {!hideBrushNodes && <TimelineDropPreviewLayer active={dragState !== null || instanceDragActive} liveRef={dragStateLiveRef} instanceRef={instanceDragRef} screenToWorld={screenToWorld} bumpRef={timelineDropPreviewBumpRef} registryRef={timelineDropPreviewRegistryRef} nodesRef={latestNodesRef} connectionsRef={latestConnectionsRef} frameImagesRef={frameImagesRef} />}
                            </>
                        )
                    })()}

                    {/* Color Drop fill preview — covers the target node's
                        texture rect with the live composite (snapshot +
                        masked fill color) until the gesture commits.
                        Zero-size zIndex wrapper keeps it above every slot
                        (slots carry the store zOrder as native zIndex). */}
                    <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "box-none", zIndex: ABOVE_NODES_Z }}>
                        <ColorDropPreview state={colorDropState} />
                    </View>

                    {/* Instance drag ghost — semi-transparent node at cursor position */}
                    {instanceDragActive && instanceDragRef.current && (() => {
                        const ghost = instanceDragRef.current
                        const w = ghost.sourceNode.width ?? NODE_WIDTH
                        const h = ghost.sourceNode.height ?? NODE_HEIGHT
                        return (
                            <View
                                testID="instance-ghost"
                                style={{
                                    position: "absolute",
                                    left: ghost.worldX,
                                    top: ghost.worldY,
                                    width: w,
                                    height: h,
                                    backgroundColor: colors.nodeBackground,
                                    borderRadius: ng.nodeBorderRadius,
                                    borderWidth: 2,
                                    borderColor: colors.accent,
                                    opacity: 0.5,
                                    pointerEvents: "none",
                                    zIndex: ABOVE_NODES_Z,
                                }}
                            >
                                <View style={{ height: HEADER_HEIGHT }} />
                                <View style={{
                                    position: "absolute",
                                    top: h + 8,
                                    left: 0,
                                    right: 0,
                                    flexDirection: "row",
                                    justifyContent: "center",
                                }}>
                                    <View style={{
                                        flexDirection: "row",
                                        alignItems: "center",
                                        height: 28,
                                        backgroundColor: colors.backgroundSecondary,
                                        borderWidth: 1,
                                        borderColor: colors.border,
                                        borderRadius: 6,
                                        paddingHorizontal: 10,
                                    }}>
                                        <Text style={{
                                            color: colors.text,
                                            fontSize: typo.fontSizeBase,
                                            fontWeight: "semibold",
                                        }}>
                                            {ghost.sourceNode.label}
                                        </Text>
                                    </View>
                                </View>
                            </View>
                        )
                    })()}
                </View>

                {/* Pen / Laser / Lasso / TransformOverlay — see DesignToolOverlays.tsx */}
                <DesignToolOverlays
                    activeDesignTool={activeDesignTool}
                    toolMode={toolMode}
                    viewportX={viewportX}
                    viewportY={viewportY}
                    viewportScale={viewportScale}
                    screenToWorld={screenToWorld}
                    penStrokes={penStrokes}
                    selectedStrokeIds={selectedStrokeIds}
                    penColor={penColor}
                    penSize={penSize}
                    onPenStrokeCommit={handlePenStrokeCommit}
                    onStrokePointerDown={handleStrokeSelect}
                    onStrokeDragMove={handleStrokeDragMove}
                    onStrokeDragEnd={handleStrokeDragEnd}
                    onStrokeDragCancel={handleStrokeDragCancel}
                    subscribeScale={subscribeScale}
                    laserColor={laserColor}
                    laserSize={laserSize}
                    lassoMode={lassoMode}
                    lassoAntsPolylines={lassoAntsPolylinesForRender}
                    lassoTransformActive={lassoTransformActive}
                    antsTranslate={
                        // V-drag: use the simple translate offset (the
                        // polyline points stay as-is; the offset slides them).
                        // Transform: the polyline points have already been
                        // pre-transformed inside lassoAntsPolylinesForRender,
                        // so no additional translate.
                        floatingPixelDrag.isDragging
                            ? floatingPixelDrag.dragWorldDelta
                            : undefined
                    }
                    onLassoCommit={handleLassoCommit}
                    lassoTransform={lassoTransform}
                    panels={nodePanelLayer}
                />

            </View>

            {/* Layer-thumbnail drag-out ghost — follows the cursor while
                a thumbnail is being dragged out of a LayersPopover.
                Pointer-events:none so the LayerRow keeps its capture. */}
            {thumbnailDrag && (
                <View
                    testID="layer-thumb-drag-ghost"
                    style={{
                        position: "absolute",
                        left: thumbnailDrag.containerX - 24,
                        top: thumbnailDrag.containerY - 24,
                        width: 48,
                        height: 48,
                        borderRadius: 6,
                        backgroundColor: colors.nodeBackground,
                        borderWidth: 1,
                        borderColor: colors.nodeSelected,
                        boxShadow: "0 4px 14px rgba(0, 0, 0, 0.5)",
                        overflow: "hidden",
                        opacity: 0.92,
                        pointerEvents: "none",
                    }}
                >
                    {thumbnailDrag.thumbnailTextureId && (
                        <Image
                            textureId={thumbnailDrag.thumbnailTextureId}
                            style={{
                                position: "absolute",
                                top: 0,
                                left: 0,
                                width: 48,
                                height: 48,
                            }}
                        />
                    )}
                </View>
            )}

            {/* Box selection marquee — self-bumping layer: per-move rect
                updates re-render only this (AGR P1.5; hidden in brush mode) */}
            <BoxSelectMarqueeLayer
                active={boxSelect !== null && !hideBrushNodes}
                rectRef={boxSelectRectRef}
                bumpRef={marqueeBumpRef}
                fill={ng.boxSelectFill}
                border={ng.boxSelectBorder}
            />
            <DropRefusalNotice showRef={dropRefusalRef} />

            {/* Brush cursor overlay. BrushSettings.size is a screen-px RADIUS
                and painting is screen-constant under zoom (stroke start divides
                by viewportScale), so ring diameter = 2 x size x Size-Max
                dynamics — NO viewportScale factor (the old one oversized the
                ring zoomed-in AND went stale: render-time SharedValue read).
                Pinned by brush-cursor.test.tsx "matches the painted footprint".
                A Pixel brush is the exception: its size is a width in canvas
                pixels, so its ring follows the canvas and the zoom. */}
            <BrushCursor
                visible={brushCursorVisible}
                settings={brushSettings}
                cursorTranslateX={brushCursorX}
                cursorTranslateY={brushCursorY}
                strokeActive={strokeActive}
                suspended={brushCursorSuspended}
                shapeCursor={brushShapeCursor}
                softwareOnly={softwareBrushCursor}
                pickOnAlt={picksColorOnAlt(toolMode)}
                ringPointer={ringPointer}
                viewportScale={viewportScale}
                subscribeScale={subscribeScale}
            />

            {/* Omni menu: a mount per mode, so "Library" from the search reopens it in one render */}
            {omniState?.isOpen && (
                <OmniMenu
                    key={omniState.mode}
                    spawnPosition={omniState.spawnPosition}
                    wire={omniWire}
                    onSelect={handleOmniSelect}
                    onClose={closeOmni}
                    mode={omniState.mode}
                    documentRegistry={documentRegistry}
                    getInDocTextureId={getInDocTextureId}
                />
            )}

            {/* Dropdown overlay (for SelectControl dropdowns) */}
            {activeDropdown && (
                <DropdownOverlay
                    dropdown={activeDropdown}
                    screenPosition={worldToScreen(activeDropdown.worldPosition.x, activeDropdown.worldPosition.y)}
                    bounds={magerie.findElementByTestId("node-graph")?.getScreenRect()}
                    onSelect={handleDropdownSelect}
                    onClose={closeDropdown}
                />
            )}


            {/* Floating overlay slot for CodeNode (autocomplete). */}
            {codeNodeOverlay}

            <NodeGraphDialogs
                cropDialog={cropDialog}
                onCloseCropDialog={() => setCropDialog(null)}
                resizeDialog={resizeDialog}
                onCloseResizeDialog={() => setResizeDialog(null)}
                splitSheetDialog={splitSheetDialog}
                onCloseSplitSheetDialog={() => setSplitSheetDialog(null)}
                onSplitSheet={handleSplitSheet}
                fillPicker={fillPicker}
                lastFillColorHex={lastFillColorRef.current}
                onFillConfirm={handleFillConfirm}
                onFillCancel={handleFillCancel}
                deleteConfirmDialog={deleteConfirmDialog}
                onReleaseInstances={handleReleaseInstances}
                onDeleteAllInstances={handleDeleteAllInstances}
                onCancelDeleteConfirm={() => setDeleteConfirmDialog(null)}
                scrubConfirmDialog={scrubConfirmDialog}
                onScrubConfirmKeep={() => scrubConfirmDialog?.commit()}
                onScrubConfirmUndo={() => scrubConfirmDialog?.cancel()}
                boardConfirm={boardConfirm}
                onBoardConfirm={() => { boardConfirm?.onConfirm(); setBoardConfirm(null) }}
                onBoardConfirmCancel={() => setBoardConfirm(null)}
                onImageAction={stableHandleImageAction}
            />

            {magerie.testSurface && <NodeGraphDebugState
                store={interactionStore}
                selectedConnectionIds={selectedConnectionIds}
                selectedStrokeIds={selectedStrokeIds}
                dragState={dragState}
                boxSelect={boxSelect}
                hoveredPort={hoveredPort}
                validDropTargets={validDropTargets}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                toolMode={toolMode}
                actionLog={actionLog}
                nativeSessionsRef={nativeSessionsRef}
                floatingPixelDragDebugState={floatingPixelDrag.debugState}
                activeStrokes={activeStrokes}
                brushCursorVisible={brushCursorVisible}
                strokeActive={strokeActive}
                paintSignal={paintSignal}
                showHiddenNodes={showHiddenNodes}
                actionBar={actionBarData}
                historyPreview={historyPreview}
                renderCount={renderCount}
            />}

            {!chromeHidden && <RecorderPanel />}
            <VoiceNotesPanel pointerFeed={actionBarPointer} chromeHidden={chromeHidden} />
            {!chromeHidden && <ActionBar data={actionBarData} nodeGroupViews={actionBarNodeGroupViews} onRecallSlot={recallActionBarSlot} onAssignSlot={dropOnActionBarSlot} onClearSlot={clearActionBarSlot} resolveBrushThumbnail={resolveBrushThumbnail} brushThumbnailVersion={brushThumbnailVersion} activeBrushPresetId={activeBrushPresetId} triggered={triggeredSlot ?? undefined} assigned={assignedSlot ?? undefined} pointerFeed={actionBarPointer} />}

            {/* Color Drop cursor bubble + threshold chip — chrome in container
                coords, pointer-events: none. Rendered AFTER the Action Bar so
                the color cursor draws on TOP of the bar/slots while dragging a
                color onto it (#256). */}
            <ColorDropChrome state={colorDropState} />
        </View>
        </NodePanelBoardProvider>
        </NodePanelHostProvider>
        </BoardChromeHiddenContext.Provider>
        </FrameBoardProvider>
        </GridSnapProvider>
    )
})

/**
 * The board, behind its graph channel (#960, graphChannel.ts). Each graph it
 * is handed goes through the channel: a change only some nodes' slots show
 * reaches the board as a patch after the commit, and the board's own render
 * (NodeGraphBoard, memoized) is skipped; anything else renders the board.
 */
export const NodeGraph = React.memo(function NodeGraph(props: NodeGraphProps) {
    const channel = useMemo(createGraphChannel, [])
    const arrival = channel.arrive(props.initialGraph)
    useLayoutEffect(() => {
        if (arrival.patch) channel.target.current?.apply(arrival.patch)
    }, [arrival, channel])
    return <NodeGraphBoard {...props} initialGraph={arrival.board} graphChannel={channel} />
})
