# Node Graph Hooks

Reusable hooks for common node graph interactions. These are battle-tested patterns extracted from the main NodeGraph component.

## Hooks Overview

| Hook | Purpose |
|------|---------|
| `useConnectionDrag` | Port-to-port connection with drag threshold |
| `useNodeSelection` | Multi-select with Cmd/Ctrl modifiers |
| `useDrag` | Generic drag gesture with delta callbacks + `dragChildStyle` |
| `useResize` | Resize gesture with min/max constraints |
| `useViewport` | Pan/zoom with coordinate conversion |
| `useGraphHistory` | Undo/redo for graph state |
| `useActionLogTick` | Re-renders a component that reads the ActionLog at render on each log change; the board itself does not re-render for one (#943). `useUndoState`: the undo state for one that shows it (the history hooks render nothing per change) |
| `useGraphActions` | Bridge between NodeGraphAction and undo/redo history |
| `useNodeShell` | Node shell behavior (selection + dragging + coordinates) |
| `useMeshPicture` | A mesh drawn into a texture its preview owns, following its material natively while the board plays |
| `useMeshViewLook` | A Mesh node's look (mesh's `viewLook`: Lit, Unlit, Value, Pixels) as React state, for its preview and the 3D editor |
| `useTimelineWiring` | Video Timeline connection-derived lists in one memo: downstream Video Monitors (#410), which `in-signal-*` ports carry a wire, and the left-edge port list the layout centres (docs/signal-design.md) |
| `useTimelineWheel` | A time ruler's wheel and pinch, shared by the Video Timeline and the Frame's keyframe sheet: Windows declines the vertical wheel so it zooms toward the pointer, horizontal pans; Mac pans on both axes and pinch-zooms |
| `useTimelineMiddlePan` | A time ruler's middle drag, shared by the Video Timeline and the Frame's keyframe sheet: registers the ruler and the lanes as middle-pan owners, so the board leaves those presses to the pan, and the time under the pointer follows it |
| `useClipboard` | Copy/paste graph nodes and their internal connections; with `documentRef`, a copy carries the bytes its `assets/` refs name and a paste into another document lands them (#707); a large one (a video) travels as an OS-cache file, and the paste's `ready` resolves once it is staged on a worker |
| `useBoxSelect` | Box selection with drag threshold and bounds calculation |
| `usePainting` | Per-node native stroke sessions (`NativeStrokeSession`), stroke routing, paint undo via the ActionLog |
| `usePaintingLassoMask` | Per-image-node lasso clip-mask cache (native maskForCanvas + JS rasterizer fallback) |
| `usePaintingLayerOps` | Layer-op Action builder (#151) + Lasso V-tool texture-swap adapters; binds the `PaintingBoard` its steps act on to the log (#823) |
| `useLogBound` | Binds what a mount's undo steps act on to the ActionLog by name; a step reads the mount bound NOW, so it survives the board remounting under its history (#823) |
| `usePaintingImageActions` | Image control-bar actions (flip/rotate/fill/resize/crop) via cross-canvas clonePixels |
| `usePaintingQuickShape` | QuickShape's paint-path integration: snap re-stamps into the stroke layer, and the snapped shape (not the coordinator) owns every pointer + live-pointer-catch-up sample |
| `useInstanceLifecycle` | Alt+drag instance ghost, filter-drop target (an image onto a Frame through the Frame port's `drops.nodeImage`), release/delete-all confirm flow |
| `useGraphFraming` | F-key zoomToFit, reset zoom, auto-frame, image fit-ratio / real-size |
| `useImageLayerSession` | Layers/History popovers, layer-action switch, history scrubber, thumbnail drag-out |
| `useGraphFileDrop` | OS file drops (.mage / .svg and Lottie -> Frame + members (#619), through the Frame port's `drops.vector` / images (onto a Frame through `drops.image`) / video / audio) + Omni Assets drops onto the board. A video asks first (`videoDropChooser.ts`): Copy into Board (a Video node, worker copy-in) or Link to File (a Video Proxy), or the pick kept in Settings > Files |
| `useOmniInstantiate` | Omni Menu click-path instantiation + drag-to-board fallback drop zone |
| `usePackageImport` | Drag-to-board NodePackage import (chat link pills; asset-marker fetch + embed) |
| `useCopyVideoIntoBoard` | Copy into Board on a Video Proxy's menu (`proxyToVideo.ts`): the worker copy a paste makes, then the proxy swapped in place for a Video node (same id, wires, place, size, name, guid) in one undo step; greyed when the file is gone or too large |
| `usePasteNodes` | Cmd+V resolution: lasso pixels / node paste, then the clipboard snapshot through `paste`'s classifier (#1090): it acts on the first ranked intent it has a handler for (a package, image files, the clipboard image) and logs the decision. A video file or a video's address becomes a Video node holding the bytes (`../videoImport.ts`: probe, worker copy-in, download with progress, a page or sign-in refused) |
| `useActionBarSession` | Per-graph Action Bar: slot assign/recall/clear + persistence routing |
| `useGraphCommandBridge` | GraphCommandBridge surface: command wrappers, node-mutation commands, onBridgeReady; Select All takes a Frame selection's level first (`selectFrameLevel`), so the key and the Edit menu agree; the Arrange commands go to the selected Frame members, else to the selected nodes (#852) |
| `useNodeArrange` | Align / distribute on the selected board nodes (#852): frame-snap's deltas over the nodes' board rects (the marquee's measure), one local update and one `arrangeNodes` action; a moved Frame's members follow through the Frame port (`nodeArrange`) |
| `useGraphDeletion` | Node/connection/stroke deletion + z-stack reordering |
| `usePortPositions` | Port world/screen/container geometry incl. param-aligned rows + rotation |
| `useNodeResizeRotate` | Per-move resize/rotate gesture handlers (native-direct, #267 layer bumps) |
| `useNodeFitTransition` | Node fit (Alt+F, Alt+Shift+F): one undoable resize at once; only the display eases; only fitted slots and their wires re-render |
| `useRotate` | Rotation gesture with 15-degree snapping |
| `useNodeGraphOmniMenu` | Spawn state for the OmniMenu (isOpen + spawnPosition + mode + synchronous open ref) |
| `useActionBar` | Generic Action Bar slot state (10 sparse slots); assign/recall logic stays in the caller |
| `useColorDropDrag` | Procreate-style Color Drop: swatch drag onto image node, dwell to preview, slide to tune threshold, release to fill |
| `useInstanceSourceMissing` | True when a cross-doc instance (`mal:<id>`) has no source in its library; re-resolves on `subscribeToLibraries`, so the link badge clears when the source comes back (#77) |
| `useDefaultNodeSpawn` | Drag-a-port-into-empty-space node spawning (default destination for output drags, default source for input drags) |
| `useFloatingPixelDrag` | V-key Move tool: lift / drag / commit / cancel state machine for lasso pixel translation |
| `useLayerContentDrag` | Cmd/Ctrl + drag on an Image node: picks the topmost layer with a visible pixel under the pointer, previews the move in place, commits one paint-history undo step |
| `useLassoTransform` | Lasso Transform sub-mode: lift, live translate/scale/rotate, commit via affine blit, cancel restore |
| `useLassoTransformLifecycle` | Drives the above from the App-owned `lassoTransformActive` flag (rising edge lifts, falling edge cancels/commits by exit intent) + the Esc / Enter / Cmd+Z keys that only exist while it is up |
| `useLassoPixelClipboard` | Cmd+C / Cmd+X / Cmd+V on the selection's pixels: copy flattens to a world-aligned buffer, paste re-enters Transform carrying it as a floating piece (`../../lasso/pixelClipboard.ts`) |
| `useLassoSelectionOps` | Selection ops on the active lasso: Invert (Cmd+Shift+I), Delete-pixels (Backspace), and the dedicated right-click selection menu (Content-Aware Fill + the same ops; items built by `../selectionContextMenu.ts`) |
| `useNodeGraphContextMenu` | Right-click context menu items + dispatch (copy/paste/delete/z-order/subgraph wrap) |
| `useNodeGraphPointerHandlers` | Root-level pointer handlers: dispatch between pan, design tools, V-drag, strokes, box-select, connection-drag |
| `useNodeMoveHandler` | Per-frame node-drag logic: move threshold, instance-drag ghost, joint stroke translation, SharedValue writes |
| `useQuickShape` | QuickShape recognizer state machine: dwell snaps stroke to line/ellipse/circle/rect/quad, live edit until release (line drags its endpoint; closed shapes scale uniformly about their centre). Its state is refs (`getState()`), not React state, so a phase change never renders the host (#784) |
| `usePropMirror` | A local copy of a prop that the next prop replaces with no second render; a write wins until then, and `hold()` (an interim gesture) keeps it. NodeGraph's nodes, connections and strokes (#922; #950 removes them). The hook over one `createPropMirror` (`propMirror.ts`): the same mirror held outside React, which the Frame member store holds for its three lists, read with `useMirroredProp` |
| `strokeActive` | `createStrokeActiveChannel` / `useStrokeActive`: "a stroke is in progress" as a channel the BrushCursor and the debug probe subscribe to, so a pen-down does not render NodeGraph (#784 option 2) |
| `nodePaintSignal` | `createNodePaintSignal` / `useNodePaintSignal`: per-node "your paint session began"; `markBegun` at a session begin, `flush` at the stroke's flush points, and only that node's slot re-renders (#784 option 2) |
| `useVDragUndo` | V-drag undo bookkeeping: pre-drag selection snapshot + recordVDragUndo onto the unified ActionLog |
| `useVideoPlaybackSession` | Lives in `../video/` (the video domain, #926 A10); node-graph's entry exports it. Native video playback session lifecycle (#560 P1): descriptor-gated create/setDescriptor/destroy, 5Hz status poll (its time on a `clock` that only time-showing leaves follow, so the owner re-renders on play / pause / duration only, #1056), stable transport surface, togglePlay with the end-replay race fix, scrub guard. Monitor passes its output straight through (always-on); a lazy preview (Proxy bin, Video Render, Timelapse) passes `playing ? json : undefined` with `autoplay` (create-on-play, destroy-on-stop, so Stop returns the poster and Play starts from 0) |
| `useBakedPoster` | The poster thumbnail of a bake node's embedded video asset (#819): extract, thumbnail at a given time, grow-only texture bucket, release on replace and unmount. Video Render and Timelapse |
| `useMakeTimelapse` | History popover "Timelapse" affordance (#458): spawn + wire + auto-bake a videoTimelapse node, one undo entry |
| `usePaintBridgeSurface` | Paint surface for MCP agent strokes (#524): usePainting trio + `getPaintTarget` geometry, shared with the stamp plan so agent coords never drift |
| `usePaintGroup` | Folds a run of engine strokes (agent polygon fill, split polylines) into ONE undo entry (#524) |
| `usePaintingColorDrop` | Color Drop read/write entries for usePainting: `getColorDropTarget` + `commitColorDropFill` |
| `useParamCurveSugar` | Alt-click on an aligned-port param control spawns + wires a Curve node seeded at the playhead (#467 K2) |
| `useSubgraphPortReorder` | Subgraph wrapper I/O port drag-to-reorder (label row + port circle move together) |
| `useHoistedNodeLookups` | Board-wide maps computed once per graph change (#314): frame clip rects |
| `useSlotFacts` | Per-node slot facts (#793): what the graph says about each node (wires, aligned-port drivers, instance count, export class, drop ports, Markdown upstream text, brush sources, ...), one object per node, reused while unchanged so a graph change re-renders only the slots it touched |
| `useNodeGraphKeyHandlers` | Container key handlers: Space held = pan, Space TAP (`SPACE_TAP_MS`) = play the selected animated Frame, Tab opens Omni; none while a text field has focus |
| `useFrameGlide` | The Frame glide (#848): next / previous Frame, paced by the Glide Length setting, and the board's bounds F frames with nothing selected; node-graph README § The Frame glide and Hide UI |
| `useNodeMenuHandlers` | Node / connection context-menu handlers: per-node menu builder, split-sheet to Flipbook, fill-picker confirm/cancel |

See also: `DesignToolOverlays` (sibling component, not a hook): wraps the design-tool overlay siblings (pen / laser / lasso / transform, and the Frame's path, vector edit and text layers between them) so the activation predicates and shared viewport props live in one place.

## Types

The hooks' public types (their options and results, and the shapes those name) are in `types/`, split by concern because one file would pass the max-lines cap: `painting.ts` (Image-node painting, the lasso, text, Color Drop), `gestures.ts` (drag, move, resize, rotate, select, connect, the viewport) and `editing.ts` (history, clipboard, deletion, instances, spawning, menus, the Action Bar, the command bridge). `index.ts` re-exports `types/`. The Frame hooks' types and `useNodeGraphPointerHandlers`' stay beside their hooks until #926 A10 step 4.

## Helper Modules (not hooks)

Plain modules in this directory, extracted from `usePainting` (#315 monolith split and later):

| Module | Purpose |
|--------|---------|
| `imageCanvasDims` | Texture + dimension resolution for paintable nodes; prefers real texture size over stale-square `canvasWidth`/`canvasHeight` params |
| `liveFilterStroke` | Keeps a layer's filter applied live during a brush stroke (per-frame `runFilterGraph` + native display overrides, #388) |
| `layerFilterSync` | Pushes each filtered layer's pipeline output to its native layer (`setLayerFilterTexture`), so the native composite, and the timelapse that records it, show layer filters at rest (#766); `useLayerFilterSync` re-syncs on every pipeline delivery |
| `paintCompositing` | Tiny shared helpers: `engineKey` (nodeId:layerId map key) + `findPlaybackImage` (native Image element lookup) |
| `spotHeal` | Spot/blemish removal orchestration (#339): resolve target node, one readback, auto-pick source, drive a single heal dab |
| `pickColor` | Alt-to-pick: the colour an Image node shows at a board point, read from the texture it draws (`imageDisplayTexture`), one texel through a GPU crop |
| `spotSource` | Auto-source picker for spot heal: lowest-luminance-variance disc from a ring of candidates |
| `dabRouting` | Pure, allocation-light dab-routing geometry (#503): `nodeWorldAABB`, `soloNodeHasOverlappers`, `buildStrokeWalkList`, `dabOverlapsNode`, and the `ImageStampPlan` shape; unit-testable without the hook |
| `nativeDabRouter` | The native dab router's JS side (#770 P1.4): `setNativeDabRouter` (on by default, `brush/strokeEngineDefault.ts`), `useNativeDabRouter` (usePainting's router: context push, the first-hit hooks); it attaches the router to `activeStrokes`, which mirrors every in-flight key into it |
| `activeStrokes` | The board's in-flight strokes (#820 item 4): one map from tracking key (`engineKey`) to node and session, the one JS answer to "is a stroke in progress". usePainting's begin helper adds, the commit, cancel and dispose paths remove; batching, QuickShape, the mid-stroke guards and the native dab router read it |
| `paintLivePointer` | Live-pointer catch-up (#488) that defeats macOS 26.2+ paced pointer-event replay; exports the tuning constants (`LEAD_ACTIVATE_PX`, `STALE_MS`, ...) |
| `paintingLayerState` | `getActiveLayer` (pure reader over an image node's params), `activePaintingNodeIds` (module-level in-flight stroke registry) and `clearTransitionStorage`. Not hook state, so it lives outside `usePainting` (#667 extraction) |
| `paintStrokeDiag` | Env-gated per-stroke stderr diagnostics: run with `MAGERIE_STROKE_DIAG=1` for one `[STROKE-DIAG]` line per stroke |
| `paintHeldStroke` | The stroke held behind the scrub-confirm dialog (#767): one piece of state that the dialog, a new stroke (keep), undo/redo (`cancelHeldStroke`) and unmount (keep) each resolve exactly once |
| `unloadedArt` | No paint lands on pixels that have not loaded (#935): `useUnloadedArtGate` reads an Image node's staged saved layers again before a session exists (`settleStagedLayers`, adopted as the executor would), and refuses a stroke, saying why, while a layer or the flipbook's active frame is still unread |
| `usePaintSessionAdoption` | A board taking a paint session it does not hold from the paint-session directory (`canvas/paintSessionDirectory`, #820 item 6): `adoptParkedSession` (a zombie, a handed-over or an evicting session, its layers synced) and `resolveSession` (#823's undo steps; never mints, undefined for a flipbook) |

## useConnectionDrag

Handles dragging connections between ports with a 5px threshold before drag starts.

```tsx
import { useConnectionDrag } from "../node-graph"

const {
    dragState,        // Current drag state (null when not dragging)
    validDropTargets, // Ports that can receive this connection
    hoveredPort,      // Port currently under cursor
    startDrag,        // Called by Port on pointer down
    updateCursor,     // Called on pointer move
    setHoveredPort,   // Called when entering/leaving ports
    endDrag,          // Called on pointer up
    cancelDrag,       // Called on Escape
    refuseDrop,       // Pointer up over a node that takes none of the wire's ports
    dropRefusalRef,   // DropRefusalNotice registers its show function here
} = useConnectionDrag({
    nodes,
    connections,
    getPortScreenPosition: (nodeId, portId, isOutput) => ({ x, y }),
    onConnectionCreate: (connection) => addConnection(connection),
})
```

A wire let go over a node that takes none of its ports makes nothing (#1060): `refuseDrop` ends the drag and `DropRefusalNotice` shows the reason at the drop ("Image can't take a video") for a moment, without a NodeGraph render. Only a release over empty board (or a Frame's empty area) spawns the wire's default node. A wire whose only trouble is a wire below it (a video into Levels above a paint Image) is offered: NodeGraph's drop unplugs that wire in the same undo step (`editRules.wiresDropUnplugs`, `runAsOneStep`) and the notice says "Disconnected Levels > Image". A Mesh dropped into a second Skeleton moves the same way ("Disconnected Body > Rig A"). The board owns the notice's ref (`dropRefusalRef` option).

**When to use:** Building a node graph with port connections.

## useNodeSelection

Manages multi-node selection with Cmd/Ctrl+click toggling.

```tsx
import { useNodeSelection } from "../node-graph"

const {
    selectedNodeIds,   // Set<string> of selected node IDs
    handleNodeSelect,  // (nodeId, { metaKey, ctrlKey }) => void
    clearSelection,    // Deselect all
    selectNodes,       // Select specific nodes
    selectAll,         // Select all nodes
    isSelected,        // (nodeId) => boolean
    setSelectedNodeIds, // Direct setter for undo/redo
} = useNodeSelection({
    onSelectionChange: (ids) => console.log("Selected:", ids),
    execute: commandExecutor, // Optional: for undo/redo support
})
```

**When to use:** Any component with multi-select behavior.

## useDrag

Generic drag gesture handler with start/move/end callbacks.

```tsx
import { useDrag } from "../node-graph"

const { isDragging, handlers, dragChildStyle } = useDrag({
    onDragStart: (e) => console.log("Started at", e.x, e.y),
    onDrag: ({ dx, dy }, e) => moveNode(dx, dy),
    onDragEnd: (e) => commitPosition(),
})

return (
    <View {...handlers}>
        <View style={dragChildStyle}>{/* children won't interfere with drag */}</View>
    </View>
)
```

`dragChildStyle` is `{ pointerEvents: "none" }` during drag, `{ pointerEvents: "auto" }` otherwise. Apply it to child containers to prevent hover interference during drags.

**When to use:** Moving nodes, dragging handles, any drag interaction.

## useResize

Resize gesture with world-space conversion, 4-corner support, rotation, and grid snap.

```tsx
import { useResize } from "../node-graph"

const { isResizing, handlers } = useResize({
    initialX: node.x,
    initialY: node.y,
    initialWidth: node.width,
    initialHeight: node.height,
    rotation: node.rotation ?? 0,      // optional, defaults to 0
    corner: "br",                      // optional, defaults to "br"
    gridSnapEnabled: false,            // optional, matches drag-snap semantics
    gridSize: 20,                      // optional, grid size for snap
    getScale: () => viewportScale,     // getter for current viewport scale
    minWidth: 100,
    minHeight: 50,
    onResizeStart: () => setResizing(true),
    onResize: (x, y, width, height) => updatePreview(x, y, width, height),
    onResizeEnd: (x, y, width, height) => commitRect(x, y, width, height),
})

return <View {...handlers} style={resizeHandleStyle} />
```

**When to use:** Resizable nodes, panels, or any element with size constraints.
For multi-corner resize, call `useResize` once per corner with different `corner` values; the hook rotates world-space deltas into the node's local frame and keeps the opposite corner anchored.

## useViewport

Pan/zoom viewport with coordinate conversion utilities.

```tsx
import { useViewport } from "../node-graph"

const {
    viewportX,        // SharedValue for X offset
    viewportY,        // SharedValue for Y offset
    viewportScale,    // SharedValue for zoom level
    getViewport,      // () => { x, y, scale }
    worldToScreen,    // (worldX, worldY) => { x, y }
    screenToWorld,    // (screenX, screenY) => { x, y }
    handleScroll,     // For onScroll event
    handleMagnify,    // For onMagnify event
    handleLayout,     // For onLayout event
    zoomToFit,        // (nodes, selectedIds?) => void
    triggerRender,    // Force a host re-render (fits, dropdown anchors)
    subscribeScale,   // (listener) => unsubscribe; fires per zoom tick + fit (#629)
    notifyScale,      // Fire the scale listeners without a host re-render
    containerSize,    // Ref to container dimensions
} = useViewport({
    initialX: 0,
    initialY: 0,
    initialScale: 1,
    minScale: 0.25,
    maxScale: 2.0,
})
```

**When to use:** Any zoomable/pannable canvas.

**Screen-constant chrome inside a memoized overlay** (a style bar anchored to a
world point, handles sized in screen px) reads the scale through
`useWorldScale(viewportScale, subscribeScale)`: the hook subscribes to the
scale ticks and re-renders only the caller, so a zoom never re-renders the host
(#629). A render-time `viewportScale.value` read in a `React.memo` component
would freeze at the last prop change instead.

## useGraphHistory

Undo/redo history with merge support for rapid updates (like dragging).

```tsx
import { useGraphHistory } from "../node-graph"

const {
    graph,         // Current graph state
    updateGraph,   // (newGraph, label?, merge?) => void
    setGraph,      // Replace without history (for loading)
    undo,          // Go back one step
    redo,          // Go forward one step
    getGraph,      // The current graph now: after a walk, what it restored (#825)
    clearHistory,  // Reset history
    actionLog,     // The undo state: useUndoState(actionLog) where it is shown
} = useGraphHistory(initialGraph, {
    maxHistorySize: 100,
    mergeDebounceMs: 300,
})

// During drag - merge rapid updates into one undo step
const handleDrag = (dx, dy) => {
    updateGraph(moveNode(graph, dx, dy), "Move node", true)
}

// On drag end - commit as discrete action
const handleDragEnd = () => {
    updateGraph(graph, "Move node", false)
}
```

**When to use:** Any component that needs undo/redo for complex state.

## useGraphActions

Bridge between `NodeGraphAction` and `useGraphHistory`. Records actions for undo/redo.

```tsx
import { useGraphActions } from "../node-graph"

const {
    handleAction,   // (action: NodeGraphAction) => void - process graph actions
    undo,           // Go back one step
    redo,           // Go forward one step
    clearHistory,   // Reset undo/redo history
    setGraph,       // Replace graph without recording history
    graph,          // Current graph state
} = useGraphActions(initialGraph)
```

Neither hook renders its caller on a history change: an append is not a board
render. A component that shows the undo state subscribes itself:
`const { canUndo, undoCount } = useUndoState(actionLog)`.

**When to use:** Connecting NodeGraph's `onAction` callback to undo/redo history management.

## useNodeShell

Encapsulates node shell behavior: selection, dragging, and coordinate management.

```tsx
import { useNodeShell } from "../node-graph"

const {
    isDragging,    // Whether the node is currently being dragged
    dragHandlers,  // Pointer handlers for the title pill
    bodyHandlers,  // The same for the body, or none while a paint tool is active (#912)
    bodyStandsDown, // True while a paint tool is active
    nodeTestId,    // Test ID string for the node element
} = useNodeShell({
    nodeId: "node-1",
    onSelect: (nodeId, modifiers) => selectNode(nodeId, modifiers),
    onMove: (nodeId, dx, dy) => moveNode(nodeId, dx, dy),
})

return <View testID={nodeTestId} {...bodyHandlers} />
```

Bind the body to `bodyHandlers`, not `dragHandlers`: under a paint tool the body takes no press, so the stroke reaches what is under it and the brush ring there tells the truth. A body press the node wraps (a double-click, a blur) passes `undefined` while `bodyStandsDown`.

**When to use:** Rendering individual node shells with built-in selection and drag behavior. Uses `useDrag` internally.

## useRotate

Rotation gesture handler with 15-degree snapping (SNAP_ANGLE = PI/12).

```tsx
import { useRotate } from "../node-graph"

const { isRotating, handlers } = useRotate({
    initialRotation: node.rotation,    // Starting rotation in radians
    handleOffset: { x: 0, y: -40 },   // Offset of rotation handle from center
    onRotate: (radians) => updateRotation(radians),
})

return <View {...handlers} style={rotationHandleStyle} />
```

**When to use:** Rotating nodes, images, or any element. Snaps to 15-degree increments for precision.

## useClipboard

Copy/paste logic for graph nodes and their internal connections.

```tsx
import { useClipboard } from "../node-graph"

const { copySelectedNodes, pasteFromClipboard } = useClipboard({
    nodes,
    connections,
    selectedNodeIdsRef,  // Ref to the live selection (read at copy time)
    onCopied,            // NodeGraph emits clipboardCopy: the App keeps the paint
    frameClipboard,      // the Frame port's: a node copy empties the member clip
})

// Copy selected nodes to clipboard
copySelectedNodes()

// Paste from clipboard (returns null if empty)
const pasted = pasteFromClipboard()
if (pasted) {
    addNodes(pasted.nodes)
    addConnections(pasted.connections)
}
```

**When to use:** Node graph with copy/paste support (Cmd+C/V).

## useBoxSelect

Box selection with drag threshold detection and bounds calculation.

```tsx
import { useBoxSelect } from "../node-graph/hooks"

const {
    boxSelect,          // Current box state (null if not selecting)
    boxSelectStartPos,  // Ref tracking pointer-down position
    updateBoxSelect,    // Update box with new cursor position
    tryStartBoxSelect,  // Start if threshold exceeded, returns true if started
    endBoxSelect,       // End and get bounds { minX, maxX, minY, maxY }
    clearBoxSelect,     // Clear without returning bounds
} = useBoxSelect({ threshold: 3 })
```

**When to use:** Any multi-select UI that uses drag-to-select boxes.

## usePainting

Painting on image and brush nodes. One `NativeStrokeSession` per paintable node (the C++ canvas owns pixels, layers and undo; the JS BrushEngine is retired, #147 R5). Handles stroke routing and emits paint / layer-op undo records onto the unified ActionLog.

```tsx
import { usePainting } from "../node-graph/hooks"

const {
    paintOverlayVersion, // Version counter for re-render triggers
    beginStroke,         // Start a paint stroke on a node
    continueStroke,      // Add a pointer's dab (false while the stroke is an agent's)
    continueAgentStroke, // Add the agent's dab (paint bridge; only into a stroke begun "scripted")
    endStroke,           // Finish current stroke
    isStroking,          // () => boolean
    buildPaintAction,    // Paint undo record for the ActionLog
    buildLayerOpAction,  // Layer-op undo record
    recompositeNode,     // Re-composite an Image node's layers
} = usePainting({
    latestNodesRef,
    latestConnectionsRef,
    playbackStore,
    brushSettings,       // BrushSettingsSource: read at stroke start (#912)
    docContext,
    screenToWorld,
    handleParamChange,
    applyLayerSnapshot,
    actionLog,
    onPaintStroke,
})
```

**When to use:** Image nodes that support direct painting.

## useNodeGraphOmniMenu

Owns the OmniMenu spawn state: `isOpen`, world-space `spawnPosition` (null = center viewport at open time), `mode`, plus a synchronous `omniOpenRef` that cancel/keybinding handlers read without waiting for React.

```tsx
import { useNodeGraphOmniMenu } from "../node-graph/hooks"

const { omniState, omniOpenRef, openOmni, closeOmni } = useNodeGraphOmniMenu()

// In JSX:
{omniState?.isOpen && (
    <OmniMenu spawnPosition={omniState.spawnPosition} onClose={closeOmni} ... />
)}

// In a key handler:
if (omniOpenRef.current) closeOmni()
```

**When to use:** Any container that hosts OmniMenu. Selection handling (what to do with the chosen action) stays at the call site: it's application logic, not menu state.

**`closeOmni` only clears state.** Focus goes back to whatever had it when the menu opened via `OmniMenu`'s own `useOverlayFocus` (restored on unmount), so keybindings (Tab, Delete, etc.) resume after dismiss.

## Dependencies

These hooks depend on:
- `../types` - Graph type definitions
- `../../styles` - Event types (PointerEvent, ScrollEvent, etc.)
- `../../animation` - SharedValue for viewport

## Pattern: Avoiding Stale Closures

All hooks use the ref pattern to avoid stale closure issues in pointer handlers:

```tsx
// State for React re-renders
const [isDragging, setIsDragging] = useState(false)
// Ref for immediate access in event handlers
const isDraggingRef = useRef(false)

const onPointerDown = useCallback((e) => {
    isDraggingRef.current = true  // Immediate
    setIsDragging(true)           // Triggers re-render
}, [])

const onPointerMove = useCallback((e) => {
    // Use ref, not state (state would be stale)
    if (!isDraggingRef.current) return
    // ...
}, [])
```

See [docs/drag-patterns.md](../../../../docs/drag-patterns.md) for the full stale-closure and drag-interference guidance.
