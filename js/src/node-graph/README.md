# Node Graph System

Core infrastructure for Magerie's node-based document model: node graph interfaces where canvases, filters and other processing nodes connect.

## Components

### Data Model (`graph-model/types.ts`, re-exported via `node-graph/index.ts`)

- `GraphNode`: id, type, position, label, ports
- `Port`: input/output connection point with type (re-exported as `PortData`)
- `Connection`: link between two ports (re-exported as `ConnectionData`)
- `Graph`: nodes + connections
- `node-graph/types.ts` itself: interaction/state types (`ConnectionDragState`, `ConnectionValidationResult`, etc.), not the data model

### UI Components

- `NodeGraph`: root container, graph state + rendering
- `Node`: draggable node, header + ports
- `Port`: colored connection point, hover feedback
- `Connection`: Bezier curve between connected ports
- `NodeGraphDialogs`: crop / resize / fill / delete-confirm dialog container
- `NodeGraphDebugState`: off-screen test-only state mirror
- `StateStrip`: shared horizontal thumbnail strip for a node's ordered state sequence (#537)
    - One surface for the Flipbook's frame strip and the Frame node's state strip: select / reorder-drag / optional extract-drag, native scroll, hold chips, config-built right-click menu
    - Domain-free: thumbnails in via `getThumbTexture`, every gesture out via `onAction`, testIDs namespaced by `testIDPrefix` + `nodeId`
    - Extract GHOST is the consumer's to render (must escape the strip's clip); `onExtractDrag` reports the live drag in strip-local coords
    - Contract detail: the file header
- `NodePanelLayer`: world-space layer node panels portal into; `AnchoredPanel` puts a panel always below its anchor, at most `maxHeight` tall and scrolled past it, never flipped or cut by the window, shifted across onto the board (placeSouthPanel). The caps: Frame 440, Image Layers 470, History 130, Flipbook settings 600; `usePanelReveal()` inside it scrolls a capped panel to a section that opens under the cap (the Frame's Snapping rows). `SidePanel` puts a panel beside its node, top-aligned, on its side only, stopped at the board's edge and below the top bar's pills, never larger on screen than at 100% zoom (placeSidePanel): the Frame's inspector east, its Contents west
    - Above slots, Frame art and tool input layers; under transform overlays
    - So an open panel takes presses under any tool
- `DesignToolOverlays`: the ink pen, laser, lasso and lasso transform overlays, with the Frame's layers (`frame/FrameOverlayLayers`: Path, Pen, text, vector edit, the member box, snap guides, rulers) placed between them; one wrapper, several siblings
    - The Frame's layers read their values from `FrameBoardProvider`, not its props, so a Frame-only change renders them and not it (pinned by `frame-board-slot-renders`)
    - `ZoomTrackingTransformOverlay`: the lasso's `TransformOverlay` re-rendered on zoom alone (#838), for the lasso's box and a Frame member's
    - Paints above the WHOLE world container, node slots included: right home for tool chrome, wrong home for anything belonging to a node

### Hooks (Reusable)

**Designed for reuse** in custom graph implementations:

| Hook | Purpose |
|------|---------|
| `useConnectionDrag` | Port-to-port connection drag: threshold, valid target highlighting, auto-cleanup |
| `useNodeSelection` | Click/multi-select with Cmd/Ctrl modifiers, select-all, clear selection |
| `useDrag` | Generic drag gesture, start/move/end callbacks + `dragChildStyle` convenience |
| `useResize` | Resize gesture: min/max constraints, rotation, grid snap |
| `useViewport` | Pan/zoom, `worldToScreen`/`screenToWorld` conversion; `setView`, the one way to jump the view (animated per the Animate Transitions setting) |
| `useFrameGlide` | The Frame glide (#848): Right / Left glide the camera Frame to Frame while nothing is selected (`boardGlide.ts` picks the stops); the board's bounds, loose drawings included, for F with nothing selected |
| `useNodeFitTransition` | Eases a node fit (Alt+F, Alt+Shift+F) from the old rects to the committed ones through the interaction store's `liveRect` |
| `useGraphHistory` | Undo/redo for graph state, merge support |
| `useGraphActions` | Bridge between `NodeGraphAction` and `useGraphHistory` |
| `useNodeShell` | Node shell behavior (selection + dragging) |
| `useRotate` | Rotation gesture, 15-degree snapping |
| `useClipboard` | Copy/paste graph nodes and their internal connections |
| `useBoxSelect` | Box selection, drag threshold + bounds calculation |
| `usePainting` | Per-node native stroke sessions (`NativeStrokeSession`), stroke routing, paint undo via the ActionLog |
| `useFloatingPixelDrag` | V-key pixel drag (lift-and-move selection contents) |
| `useLassoTransform` | Cmd+T transform sub-mode for the active lasso selection |
| `useNodeGraphContextMenu` | Right-click menu wiring for nodes/connections/empty space |
| `useColorDropDrag` | Color Drop: drag the swatch onto an image node, slide to tune threshold, release to flood fill |
| `useVideoPlaybackSession` | Native video playback session shared by Monitor, proxy previews and the bake nodes' in-place playback (#560, #819) |
| `useLassoSelectionOps` / `useLassoPixelClipboard` / `useVDragUndo` | Lasso invert / delete / context menu, pixel copy-cut-paste, V-drag undo |

- Full list (60+ hooks, most internal to `NodeGraph`): indexed in `hooks/index.ts`, per-hook note in `hooks/README.md`
- **Important:** custom node graph examples import these hooks, never reimplement them. Prototypes wiring them together: [examples/node-graph/](../examples/node-graph/)

### Other files worth knowing

- Node bodies:
    - `Node.tsx` (shell)
    - `ImageNode.tsx` (+ `ImageNodePillBlock`, `LayersPopover`, `LayerRow`, `HistoryPopover`)
    - The Brush body is the `brush/` domain folder (#926 A10; `brush/README.md`): it registers itself with its size
    - `CodeNode.tsx` (+ `CodeSettingsPanel`: a code node's gear, settings panel and error chip)
    - `TextNode.tsx`, `MarkdownNode.tsx`, `TerminalNode.tsx`
    - The Flipbook body and its frame ops are the `flipbook/` domain folder (#926 A10; `flipbook/README.md`)
    - The Effect node's body is the `effect/` domain folder (`effect/README.md`)
    - The Frame body, its member model and the vector and text tools are the `frame/` domain folder (#926 A10; `frame/README.md`)
    - The Spreadsheet body is the `spreadsheet/` domain folder (#1088; `spreadsheet/README.md`); the grid and the workbooks are the `spreadsheet` module's
    - `Renderer2DNode.tsx`, `MaterialPreviewNode.tsx` / `MaterialLightPanel.tsx`
    - `FrameBakerNode.tsx` (sized by `frameBakerChrome.ts`, a leaf module nodeSizing reads)
    - The video and audio bodies and the Timeline's chrome are the `video/` domain folder (#926 A10; `video/README.md`): it registers its own bodies
- `keys.ts`: the keys the board's edit modes take (`keyTables`, data only, fixed): members selected, a shape's points open, a pen path drawing, a selection transforming; the Handbook's "Frame members" and "Selection" key tables are generated from it
- `nodeKeys.ts`: declared keys. `registerNodeKeys` turns each definition's `keyTable` and keys.ts's tables into bound commands (the app calls it beside `registerAppCommands`); `useNodeKey` binds a node component's handler to one, `useMemberKey` a member or edit-mode one's
- `nodeFactory.ts`: `createGraphNode`, `rebuildSubgraphPorts`, `rebuildCodeNodePorts`, `syncCodeNodeManifest`, `syncCodeSourceNode` (sync driven by the node's `codeSource` spec)
- `nodeSizing.ts`: `calculateNodeMinSize` (resize floor, content height), `isParamRowRendered` (the one param-row visibility predicate), `getControlRowHeight`; nodeFactory re-exports them
- `NodePortsSection.tsx`: port LABEL rows inside `<Node>` + the Subgraph reorder grip
- `NodePortCircles.tsx`: port CIRCLES, absolutely positioned siblings of the node body
- `repeatedInputs.ts`: a run of like inputs (`capabilities.repeatedInputs`, the Mesh's Materials): hover and selection show the first few, a later one only while wired or while a wire that fits is dragged. Drawing, placement and the release rule all read it
- `EditableLabel.tsx`: double-click-to-edit label, shared by node titles and Subgraph slot rows
- `graphStepPatch.ts`: one graph step reversed on the board as it is now (`revertGraphStepOn`), and what a step touched (`graphStepTouches`: node ids, both ends of a wire, the annotations); own-steps undo's out-of-turn graph step
- `applyGraphAction.ts`: pure `NodeGraphAction` reducer (also used by the MCP graph verbs); a Frame's own actions go on to `frame/applyFrameAction.ts`; an action that changes the wires, or adds a node, also sets each growing-input count (`capabilities.growingInputs`) in the same step, and a paramChange to a count takes what the wires ask for
- `frameMemberCarry.ts`: `carryFrameMembers`, how a moved Frame's members (paths, mask anchors, images, texts) move with it, each Frame by its own delta (#1080): the reducer's `moveNodes` / `arrangeNodes` and the frame domain's drag carry share it
- `editRules.ts`: the board's edit rules, pure. Asked by `useGraphDeletion`, `useConnectionDrag` and `mcp/graphVerbs.ts`
    - `deletableNodeIds`: a managed satellite goes only with its owner
    - `removableConnections`: managed wires stay, except a Video Timeline clip wire, which takes its clips
    - `isWirablePort`: instance inputs, hidden ports, timeline media ports, managed inputs
    - `compositeWireCheck`: a Video Timeline's picture into a filter, directly or through a Monitor (#1060), refused with "Not yet: filter the clips before the Timeline"
- `documentBridge.ts`: see Document Bridge (below)
- `graph-container.ts`: subgraph interior load / commit
    - `commitSubgraph`, `subgraphToRuntimeGraph`, `runtimeGraphToSubgraph`
    - `resolveStoredInterior` + `commitStoredInterior`: read / write a stored inside by Subgraph path without entering it, one undo step. Used by MCP's stored edits and a Render inside a Subgraph (#874)
    - `withNodeParamsAt`: one node's params there
    - `planDocumentParamEdits`: splits edits addressed by root path into the level on screen and the navigation frames (#894)
- `convertToSubgraph.ts`, `wrapDocumentAsSubgraph.ts`, `openPortInterfaces.ts`
- `boardCommands.ts`: the board's Action Bar commands. Align, distribute, tidy, the node fits, Convert to Subgraph, the Image node ops and the layer ops are noted where every entry to them passes (`noteBoardCommand`); `replayBoardCommand` runs one again on the selection, as one step (`GraphCommandBridge.replayBoardCommand`, and a recalled command slot)
- `controls/`: parameter controls (`NodeParameters`, `SelectControl`, `NumberControl`, `ColorControl`, `ImageControl`, `GradientStopsEditor`, `BrushCurveEditor`, `ToneCurveEditor`, ...)
- `commands/`: `createSelectionCommand`
- `boardView.ts`: a board's pan/zoom to and from the saved view (`workspace.view`: world point at the visible centre + zoom)
    - So a reopened document keeps the same centre at any window size
    - Auto-frame on open (`useGraphFraming.maybeAutoFrame`) restores `initialView`, fits only without one
- `middlePanOwners.ts`: elements with a middle drag of their own (a Video Timeline's lanes and ruler); the board pans on every other middle press, in its capture phase (`docs/drag-patterns.md`, "Which Button Drags")
- `interactionStore.ts`: selection / dragging sets outside React state + the board's STACKING
    - Document order as the base, raises above it
    - `slotZIndex` / `frameContentZIndex` / `frameChromeZIndex` stride: interleaves a Frame's body, art and outline as one node
    - Keys deferred (#1088): a node a paste or a drop makes is selected but leaves the keys with the board (`deferKeys`, from NodeGraph's `selectMadeNodes`), so Cmd+V twice pastes twice; the first press into it (`takeKeys`, the slot's capture handler) or leaving the selection ends that. Bodies that take the keyboard (Spreadsheet, Terminal) focus on `takesKeys`, not `soleSelected`
- `GridSnapContext.ts`
- `PreviewClockContext.ts`: live playback time for the Keyframes needle; subscription-based so a tick never re-renders the slots
- `OmniMenu.tsx` + `OmniAssetsTab.tsx`: the Omni menu, two modes (`OmniMode`), no tabs
    - The search (`nodes`, Tab / Cmd+P): the search row on top, then the category chips, then the results. A wire's search names what it lists above the search (`omni-wire-label`)
    - The Library panel (`library`): titled Library (`omni-library-title`), the kind chips and the tile grid (`OmniAssetsTab`). Opened now and then: `graph.openLibrary` (Shift+Tab on the board, the title bar menu's Library item, "library" in the search). NodeGraph keys the menu by mode, so running Library from the search opens a fresh panel
    - Library items in the search: a typed search (no wire, no chip) lists up to six Library items its words name (by name or kind, `rankWordEntries`) in a Library group under the nodes and commands (`omni-library-<kind>-<source>-<id>`, header `omni-library-header`); Enter or a click adds it as its tile does, and it drags as the tile (`assetDragPayload`)
    - Ranking rules in the pure `omniSearch.ts`: name, then aliases and the family label at half weight, then description word-prefixes; words in any order; how often an item was added (`settings.omniUses`) scales a score by at most 15%, so it orders near ties only; a name typed out in full leads
    - Commands: a typed search (no wire, no chip) lists the app commands its words name in a Commands group (`omni-command-<type>`, header `omni-commands-header`), above the nodes when a command is the better match; each shows its key, Enter or a click closes the menu and runs it, the footer names where it lives ("Help › About Magerie"), and one that cannot run now is greyed and does nothing (commands/ `findableCommands`). Commands rank by `rankWordEntries` (`omniSearch.ts`): every typed word starts a word of the label, a keyword or the category, no fuzzy, so "version" never lists Invert Selection
    - Families (`NODE_FAMILIES`, `node-types/constants.ts`): an empty search folds two or more of a family's nodes into one row (`omni-family-<id>`) that opens in place (click, Enter, Right; Left closes); category chips (`omni-chip-<CATEGORY>`) narrow the list and the search. Design and measurements: docs/ux/omni-families.md
    - `startAsks.ts`: the person's add or paste asks a Terminal or Webpage to start as it mounts; held in the session, never in params, so a node that arrives as saved data waits for a click (#1384)
    - `spawnPlacement.ts`: keeps keyboard adds off existing nodes, and beside the selection when there is one; a node made by a wire let go on the board takes the nearest clear spot to the release; a node's room is its body and the name tag under it (`NAME_TAG_BAND`, `nodesOverlap`, `withNameTag`), the one rule for Omni adds, pastes and agent adds
    - `wireSearch.ts`: lists the nodes an Alt-released wire can go to
- `DropdownOverlay.tsx`: screen-space portal for node selects
- Flipbook: `flipbookLayout.ts` (the frame geometry paint and framing share; the rest is `flipbook/`'s)
- Deferred thumbnails: `budgetedTaskQueue.ts` (per-tick-budgeted work, key dedupe, callback fan-out) and `useBudgetedResource.ts` (peeked cache + budgeted subscription), shared by `brushPickerThumbs.ts` and `OmniAssetsTab.tsx`
- Brush previews: `brushAutoPreview.ts`, `brushPickerThumbs.ts`, `libraryBlobTextures.ts` (the regen queue and the preview stroke menu are `brush/`'s)
- Image files into the doc: `imageImport.ts`
    - `embedAndProbeImage` + `createImportedImageNode`: one builder for a user's drop and an agent's `import_images`, so both embed the file and size the node alike
    - Also `probeImageDimensions`
- Video files into the doc: `videoImport.ts`
    - `importVideoFile` / `importVideoAddress` (copy in, an address downloaded first), `linkVideoFile` (a Video Proxy), `videoNodeFor` / `videoProxyNodeFor`: one set for a paste, a drop and an agent's `import_images`
- Sound files into the doc: `audioImport.ts`
    - `importAudioFile` / `importAudioAddress` (copied in by a worker, never linked), `audioNodeFor`: an agent's `import_images`; a drop builds its node with `audioNodeFor` too
- A video's or a sound's address: `mediaDownload.ts` (`downloadMedia`, `MediaImportIO`): the download, a page or sign-in wall told apart, the temporary file removed after the copy-in
- Shader files into the doc: `slFileDrop.ts` (`createShaderNodeFromFile`)
    - A dropped `.sl` becomes a Shader node; a `.glsl` / `.frag` one too, converted by `sl/slFromGLSL`, its notes as comments on top
    - Synced before it joins the graph, so the drop is one action
- File names from paths: `fileStem.ts` (`fileName`: "Sunset Beach.png", `fileStem`: "Sunset Beach"; either separator)
    - `useGraphFileDrop` labels every node a drop makes with the stem, in one place after the import loop (a `.mage` keeps its document name)
    - Audio Source body shows the `fileName` of the document's `originalPath` for its embedded asset; the Video Proxy body that of its `sourcePath`
- Library assets into the doc: `addMalAsset.ts` (the pure Omni add / Board-drop payload), `portableBrushSlot.ts` (a User Library brush's snapshot, on a brush slot or a tool slot's brush, #273), `copyAssetTransfers.ts` (stages the queued bytes until the next save, #1081; shared by both)
- Misc:
    - `childGraphShadow.ts` (below)
    - `imageContainTransform.ts` (`computeContainTransform`), `imageNodeMode.ts`, `portPosition.ts` / `portShapes.ts`
    - `penStrokes.ts` / `penStrokeGeometry.ts` / `PenOverlay.tsx`, `LaserPointerOverlay.tsx` (Alt held keeps its strokes; Alt up copies the window to the clipboard through `laserCapture.ts`, no file, at the largest size a paste into Claude Code keeps (2000 px and 4,784 visual tokens), then they fade; with no viewport props it draws in screen space, as the 3D editor mounts it)
    - `ColorDropOverlay.tsx` / `colorDropFill.ts`: the one flood-fill composite, shared with the MCP flood-fill verb
- Slot + render plumbing:
    - `GraphNodeSlot.tsx`: one node's render unit, subscribes to its own interaction slice; looks its custom body up in `nodeBodies.ts` (the one table; each adapter lives beside its component)
    - `graphNodeSlotCtx.ts`: its `ctx`, `SlotFacts` and `NodeBodyProps` shape file (facts built by `useSlotFacts`, #793)
    - `boardSlots.ts`: one store per board that each slot subscribes to by its own id: hydration (#917) and a param commit's patch (#960). Below, "A large board's open" and "A param commit"
    - `graphChannel.ts` + `paramCommit.ts`: the shell between the graph NodeGraph is handed and the one its board renders; `slotLocalChange` decides which changes only their slots show (#960)
    - `boardTiming.ts`: the `[Board]` stderr lines (a large board's mount and hydration; each committed action under `MAGERIE_UPDATE_SPIKE_US`), read by `scripts/bench-app.mjs --board`
    - `nodeBorder.ts`: `nodeBorderStyle`, every node box's border: selected (or a drop target), the outline is drawn OUTSIDE the node at a constant 2 screen px (the screen-space border, #1014), so content or a native view over the node never covers it
    - `NodeBadges.tsx`: title-pill badges, the error chip, the stale dot
    - `TransportButton.tsx`: a body's transport press (play, step, loop), the Flipbook's and the Effect node's
    - `windowFocus.ts`: the window's focus from native, one listener fanned out (a playing Effect body pauses in the back)
    - `nodeStatus.ts`: the slot's run status the chip and dot read (the node's own error, a failed node before it; #881)
    - `BoardGrid.tsx`: native `GridElement` adapter
    - `DragConnectionsLayer.tsx` + `GestureOverlayLayers.tsx`: per-move gesture layers (#267), and `DropRefusalNotice`, why a wire drop made nothing (#1060)
    - `bezierGeometry.ts`, `useHoistedNodeLookups` (hooks)
    - `strokeEndUpdates.ts`: a stroke end's deferred React updates as one batch, one board render per lift
- Graph actions:
    - `actionPolicy.ts` (`isUndoableAction`, `getActionLabel`; the Frame actions ask the frame domain's `frameActionPolicy`), `imageActions.ts` (`ImageAction`)
    - `paramsCommit.ts`: multi-key param commit, one history entry
    - `paramWiring.ts`: aligned-port param routing
    - `nodeContextMenuExtras.ts` / `selectionContextMenu.ts`: menu item builders
    - `fitToContent.ts`, `scatterOffsets.ts` (fan-out of files dropped into a Frame), `dropLayout.ts` (files dropped on the board land side by side, each model with room for the Image and Material nodes it brings)
- Image node: `ResizeDialog.tsx`, `ResizeCropDialog.tsx` (`CropDialog`), `FillColorPicker.tsx`, `imageRealSizeToggle.ts`, `inpaintStatus.ts` (Content-Aware Fill in-flight registry), `parseDimensions.ts`, `timelapseControls.ts`
- Brush node:
    - `BrushCursor.tsx` (hardware/software brush cursor) / `ringPointer.ts` (mouse or pen: a pen gets the in-frame ring on Windows, #911)
    - `stampPathStroke.ts`: Stamp Stroke along a vector path
- Video / signal: `videoWaveform.tsx`, `screenRect.ts`, `videoNodeShared.ts` (the node chrome sizes, the Timeline drop plan and stale-wire check, which ask the node registry; the pure timeline model it held is `video/`'s since #926 A10 step 1a), `signalPresets.ts` (stock signal subgraphs)
- Code nodes: `codeInputControls.ts`
- `nodePreviewLayout.ts`: `nodeHasPreview`, shared with `calculateNodeMinSize`

### Adding a node body

1. Component in `node-graph/` (`MyNode.tsx`).
2. In the same file, an exported adapter `MyBody(props: NodeBodyProps)` mapping the slot props (`graphNodeSlotCtx.ts`) to the component's narrow props. Pass `chrome` through as is; build no new objects per render the component did not get before.
3. One row in `nodeBodies.ts` (`myType: MyBody`); a body for every node with a capability: `registerCapabilityNodeBody` there. A lazily loaded domain calls `registerNodeBody` on load instead.
4. A `capabilities.sizing` rule on the definition (`NodeSizing`, `nodes/types.ts`) matching what the body draws. None: a registered body gets `resizable` (declared size is the floor), so it never spawns collapsed.

Pinned by `js/tests/node-body-registry.test.tsx`.

## Document Bridge (`documentBridge.ts`)

`graphToDocumentGraph` / `documentNodeToGraphNode`: runtime `GraphNode` <-> persisted `DocumentNode`.

- **A type this build registers: the registry is the authority.** Node rebuilt through `createGraphNode` (ports, size floor, default params, `paramsVersion`), the document's fields layered on top
- **A type this build does NOT register** (a document from a newer build, or a removed node): **the document is the only authority.** Node carried verbatim, no factory, registry lookup or min-size clamp, so load + save is the identity (#607, #615, health finding H7)
- `BRIDGED_OPTIONAL_FIELDS`: tsc-enforced checklist of fields both directions must carry
- Tests: `js/tests/node-state-persistence.test.tsx`

## Usage

```tsx
import { NodeGraph, type Graph } from "../node-graph"

const graph: Graph = {
    nodes: [
        {
            id: "source",
            type: "canvas",
            x: 50,
            y: 100,
            label: "Canvas",
            inputs: [],
            outputs: [{ id: "out1", name: "Image", type: "image" }],
        },
        {
            id: "filter",
            type: "filter",
            x: 280,
            y: 100,
            label: "Blur",
            inputs: [{ id: "in1", name: "Input", type: "image" }],
            outputs: [{ id: "out1", name: "Output", type: "image" }],
        },
    ],
    connections: [
        {
            id: "conn1",
            fromNodeId: "source",
            fromPortId: "out1",
            toNodeId: "filter",
            toPortId: "in1",
        },
    ],
}

function App() {
    return <NodeGraph initialGraph={graph} />
}
```

## Reusing Hooks in Custom Implementations

Custom node graph (different node types, custom previews): import the hooks.

```tsx
import {
    useConnectionDrag,
    useNodeSelection,
    PORT_SIZE,
    HEADER_HEIGHT,
} from "../node-graph"
import type { GraphNode, ConnectionData, PortType } from "../node-graph"

function MyCustomGraph() {
    const [nodes, setNodes] = useState<GraphNode[]>([...])
    const [connections, setConnections] = useState<ConnectionData[]>([])

    // Selection hook - handles click, multi-select, clear
    const { selectedNodeIds, handleNodeSelect, isSelected } = useNodeSelection()

    // Connection drag hook - handles drag threshold, valid targets, connection creation
    const {
        dragState,
        validDropTargets,
        startDrag,
        updateCursor,
        setHoveredPort,
        endDrag,
    } = useConnectionDrag({
        nodes,
        connections,
        getPortScreenPosition,  // You provide this function
        onConnectionCreate: (conn) => {
            setConnections(prev => [...prev, { id: `conn-${Date.now()}`, ...conn }])
        },
    })

    // ... render nodes, ports, connections using the hook state
}
```

**Key patterns:**

- `PORT_SIZE * scale` for geometric scaling during zoom
- Ports render as a separate layer after nodes (z-ordering)
- `hitSlop` on ports for an expanded hit area
- `e.stopPropagation()` in port/node event handlers
- World to screen: `screenX = worldX * scale + viewportX`

## Layout Constants

| Constant | Value | Description |
|----------|-------|-------------|
| NODE_WIDTH | 220 | Default node width |
| NODE_HEIGHT | 100 | Default node height |
| PORT_SIZE | 14 | Port circle diameter |
| HEADER_HEIGHT | 12 | Top breathing pad above the ports section (the title lives in a pill below the node, not in a header) |

Values live in `graph-model/constants.ts`, re-exported here.

## Port Visual Identity

**Color = family** (broad category).

- A port is a circle; an input on a param row (`alignWithParam`, drawn so in `Port.tsx`) is a diamond, and drives that row

### Color Families (9 total; `color` is part of `numeric`)

| Family | Color | Types |
|--------|-------|-------|
| numeric | Green | number, vector2, vector3, vector4, color |
| image | Blue | image, video |
| frames | Violet | imageArray |
| text | Orange | text |
| renderer2d | Cyan | renderer2d |
| material | Pink | material |
| signal | Yellow | signal |
| mesh | Coral | mesh, skeleton |
| any | Gray | any |

- Rendered as `Path` elements (GPU-tessellated SVG paths) via `getPortShapePath()` from `portShapes.ts`
- Theme-aware: each theme defines 9 family colors in `portFamilyColors`, expanded to per-type `portColors` at theme creation
- Access: `portTypeColor(ng.portFamilyColors, portType)` (graph-model) with `ng` from `useNodeGraph()`: the model gives the family, the theme colours it
- Port NAMES in a node: `portTypeColor(ng.portFamilyLabelColors, portType)`, the same colours lifted toward white just far enough to read at WCAG AA on the node body
- Full details: [docs/port-types.md](../../../docs/port-types.md)

## Viewport Controls

- **Pan**: Space+drag or middle-button drag, or two-finger scroll on trackpad (a plain drag on empty background box-selects)
- **Zoom**: Pinch gesture on trackpad (macOS magnify event); mouse wheel on Windows
- **Zoom limits**: `MIN_SCALE` 0.05x to `MAX_SCALE` 20x (`hooks/useViewport.ts`)

### View transitions

**Every programmatic jump of the view goes through `useViewport.setView`**: F, an Action Bar recall's framing press, Reset Zoom, a jump to an instance's source. Never write `viewportX/Y/Scale` for a jump.

- **Animate Transitions** setting on (app default; NodeGraph's prop defaults off): smooth zoom-and-pan
    - `viewTransition.ts`: van Wijk, zoom in log space, ease out, duration from path length capped at 450 ms
- Per frame: writes only the three shared values (+ `notifyScale` for scale-anchored overlays)
    - No NodeGraph render until the one at the end, which is the instant jump's (`triggerRender` + text re-raster), landing on exactly the same view
- Stops where it is when anything else writes the view (scroll, pinch, pan, another jump) or a pointer gesture holds capture
- `animate: false`: opening a document (`maybeAutoFrame`), agent framing (MCP `frameBounds` / `zoomToFit`)
- Frame glide: its own pacing (`SetViewOptions.durationMs` + `ease: easeInOutCubic`, the Glide Length setting), same path

### The Frame glide and Hide UI (#848)

**No mode: both leave every editing key and gesture as it is.**

**Glide** (`hooks/useFrameGlide.ts`):

- Right / Left in the board's own key handler (`useNodeGraphKeyHandlers`), only while NOTHING is selected and the board itself has focus
- Every shortcut and every focused control (a slider, a text field, which still bubbles its keys) sees the arrows first; a held arrow glides once
- Stops: `boardGlide.glideStops`. The visible Frames, or every visible node on a board with no Frames; left to right, a stacked column top to bottom
- `glideTarget` finds the camera in that order from the view's centre (on a stop: step on; between stops: the nearer side), counting from the stop the last glide is still flying to
- On the whole board's fit, the tour starts over at the first stop
- Each glide lands on F's own fit (`frameToBounds(..., "fit")`), never selects

**Board bounds** (`boardGlide.boardBounds`):

- Every visible node + the loose paths (stroke or arrowhead reach), pen strokes and texts
- Taken by F with nothing selected, the menu's Frame All, and the view a document opens on (`useGraphFraming`'s `boardBoundsRef`)

**Hide UI**: the app's state (`app/App.tsx` `uiHidden`, Cmd+/ `view.hideUI` with no context, so it answers anywhere a text field does not have focus).

- App drops the titlebar, toasts and tool rails
- NodeGraph's `chromeHidden` drops the grid, the Action Bar and the empty-board hint
- `FrameChromeLayer` draws only a SELECTED Frame's outline (`selectedOnly`)
- Every node kind's title pill reads `BoardChromeHiddenContext`, goes transparent in place: nothing under it moves
- Stay: selection, hover, handles, ports (they are editing)
- Way back: the board's menu carries Hide UI / Show UI
- Pinned by `js/tests/frame-glide.test.tsx`

**Node fits commit at once (state, undo, document); only what is shown eases.**

- Interaction store's per-node `liveRect`: the slot renders the node at an in-between rect (`useNodeSlot`), so every node kind lays out as mid resize drag
- Wire layer follows through `wireGestureNodeIds`
- Port dots: `usePortPositions`' `liveRectOf` (the store's `getLiveRect`) overlays the shown rect on the node it places dots for
    - `nodeMapRef` alone is not enough: the fit's own commit renders NodeGraph and rebuilds it from the committed nodes
    - Pinned by `js/tests/node-fit-port-dots.test.tsx` (also lands an ease in two steps)
- A Frame's Alt+Shift+F scales its members with it (#759)
    - Its track also hands the store `liveContent`: the committed members' uniform scale about the committed origin to the shown rect
    - BoardVectorContent applies it per frame, as it does a Frame drag offset; the outline (`FrameChromeLayer`) lays out at the `liveRect`
- Pinned by `js/tests/view-transition.test.tsx`
- Frame times in the live app: `MAGERIE_VIEW_DIAG=1` (plus `--dev-ui` for native layout / render) prints one `[VIEW-DIAG]` stderr line per transition (`viewTransitionDiag.ts`)
- Tests and demo takes (frame timestamps also count real render time) install their own clock with `setViewTransitionClock` (restore `null` in a finally)

### Performance Optimization

**Viewport state = SharedValues, not React state**: less GC pressure during continuous gestures.

```tsx
const viewportX = useSharedValue(0)
const viewportY = useSharedValue(0)
const viewportScale = useSharedValue(1)
```

- SharedValues store transform data without new objects per frame
- `triggerRender()` forces a React re-render when the viewport changes (fits, dropdown anchors), so components read the current values during render
- Zoom ticks do not re-render NodeGraph: memoized overlays anchoring screen-constant chrome to world coords subscribe to the scale ticks via `useWorldScale` (#629) and re-render themselves

**A large board's open (#917)**: a board of `SKELETON_MIN_NODES` (50) or more mounts every slot as a placeholder (its frame and name where the node lands, no ports, controls or handlers: a press passes through to the board), so the first frame costs the placeholders, not the board. `hooks/useSkeletonMount` then hydrates the slots in reading order, one batch per frame (`setTimeout(0)`: the timers phase runs before layout and render), the batch sized to about 40 ms of JS from what the last one cost a node. Each batch renders its own slots through `boardSlots`, never NodeGraph. Only the mount: a graph handed down later renders whole, and a node added mid-hydration renders at once. `skeletonMount={false}` turns it off; tests that mount a large board and read it at once call `_hydrateBoardsForTests()` (`node-graph/testing`). Wires draw from the first frame (their ends are computed from the graph); ports appear as each node hydrates.

**A param commit (#960)**: the exported `NodeGraph` is a shell over the board (`NodeGraphBoard`, memoized). Each graph it is handed goes through `graphChannel.arrive`: when `paramCommit.slotLocalChange` says the change is params alone, on fixed-height controls (slider, number, select, toggle, color), of kinds nothing else on the board reads, and no local write or gesture holds the board's graph (`PropMirror.showsProp`), the board gets the SAME graph object and skips its render. After the commit the shell patches the board's per-node containers IN PLACE (its own copy of the nodes array, the visible list, `nodeMap`, the slot facts, rebuilt by `useSlotFacts`' refresh) and renders only the changed slots and any graph-coupled slot downstream of them (`graphStamp` kinds: a timeline, a render, a flipbook). A handler that reads the board's nodes at event time reads the patched array. The board's next render hands every slot those same objects, so the patches step aside. The board copies the nodes array only when the App's changes, so an annotation edit keeps it (nothing keyed on `nodes` reruns). `graphFromActions` (GraphContentArea) tells the board its parent hands every committed action back in the same batch, so a committed param change makes no local copy first; a parent without it keeps the local write, and that commit renders the board. Pinned by `board-param-commit-renders.test.tsx`; the kinds and controls the predicate refuses are its comment's list, each a board-level reader of node params.

### Why Not CSS Transforms?

**Direct position calculation, not CSS transforms**: C++ hit testing uses layout rects, which don't account for transforms. All node positions convert from world space to screen space in the React layer.

### Pointer Coordinate Systems

Drags (e.g. connection wires) need container-relative coordinates:

| Coordinate | Source | Relative To | Use Case |
|------------|--------|-------------|----------|
| `e.x, e.y` | PointerEvent | Window | Always reliable base coordinates |
| `e.containerX, e.containerY` | PointerEvent | Handler element | **Use for drags** - recalculated during bubbling |
| `e.offsetX, e.offsetY` | PointerEvent | Target element | Fixed during bubbling - don't use for drags |

**Use `e.containerX/e.containerY` directly in pointer handlers.** Engine computes them relative to the element with the handler (not the target), recalculated per element during event bubbling.

```tsx
// In NodeGraph pointer handler - just use containerX/containerY directly
const handlePointerMove = useCallback((e: PointerEvent) => {
    // containerX/containerY are relative to this View (the handler element)
    // even when the cursor is over child elements like nodes or ports
    updateCursor(e.containerX, e.containerY, e.x, e.y)
}, [updateCursor])
```

**Why `e.offsetX/e.offsetY` don't work for drags:**

- Relative to the *target* element (the deepest element hit)
- Fixed at dispatch, unchanged during bubbling
- So values jump erratically as the cursor moves over child elements

## Action-Based API (Undo/Redo)

**Every operation is an action**: proper undo/redo.

### Using `useGraphActions` Hook

```tsx
import { NodeGraph, useGraphActions, useUndoState, type Graph } from "../node-graph"

function MyApp() {
    const {
        graph,
        handleAction,
        undo,
        redo,
        actionLog,
    } = useGraphActions(initialGraph)
    // Re-renders this component, not the hook's owner, on a history change.
    const { canUndo, canRedo } = useUndoState(actionLog)

    return (
        <NodeGraph
            initialGraph={graph}
            onAction={handleAction}
        />
    )
}
```

### Action Types

`NodeGraphAction` discriminated union. Core subset:

| Action Type | Description | Interim Support |
|-------------|-------------|-----------------|
| `addNode` | Add a node | No |
| `removeNodes` | Delete nodes | No |
| `moveNodes` | Move nodes by delta | Yes |
| `resizeNode` | Resize a node | Yes |
| `resizeNodes` | Resize several nodes as one edit (the fit chords, #757); `scales` carries the Frames the same press scales with their members | No |
| `paramChange` | Update node parameter | Yes |
| `addConnection` | Add connection | No |
| `removeConnections` | Delete connections | No |
| `selectNodes` | Select nodes | N/A (not undoable) |
| `clearSelection` | Clear selection | N/A (not undoable) |
| `setGraph` | Replace entire graph (a graph with no `annotations` keeps the level's: `setGraphLevel`, #894) | No |

Rest of the union (`types.ts`); `getActionLabel` covers all of them:

- `renameNode`, `rotateNode`, `reorderNodes`, `replaceConnection`, `addNodeWithConnection`, `duplicate`-style batches (`addNodes`)
- `setNodeHidden` / `setNodeMinimal` / `setNodeExported`, `nodeButtonPress`, `layerOp`, `paintStroke`, `clonePaintedTextures`
- Pen strokes: `addStroke` / `moveStrokes` / `removeStrokes` / `clearStrokes`
- Text objects: `addTextObject` / `updateTextObject` / `setTextObjectStyle` / `removeTextObjects`
- Vector paths and groups: `addVectorPath` / `updateVectorPath` / `setVectorPathStyle[s]` / `createVectorGroup` / `reparentVectorItem` / ...
- Frame ops: `setVectorFrameSize` / `scaleVectorFrame` / `addFrameImage` / ...
- Flipbook ops: `flipbookOp`, `extractFlipbookFrame`, `importFlipbookFrames`

### Interim vs Final Actions

Continuous gestures (drag, slider) set the `interim` flag:

- `interim: true`: live preview during the gesture, not recorded to undo
- `interim: false`: gesture ended, recorded as a single undo entry
- Net: rapid changes (a slider drag) batch into one undo step

### Helper Functions

```tsx
import { isUndoableAction, getActionLabel } from "../node-graph"

// Check if action should be recorded
if (isUndoableAction(action)) {
    recordToHistory(action)
}

// Get human-readable label for undo UI
const label = getActionLabel(action)  // e.g., "Move 3 nodes"
```

## Parent↔Child State Sync

**Every state change goes through `onAction`.** The parent processes actions (e.g. via `useGraphActions`); the updated state flows back through the `initialGraph` prop.

- User edit: NodeGraph dispatches a `NodeGraphAction` via `onAction` (`emitAction`, which stamps `documentKey` so the App can drop stale actions)
- Parent applies it (e.g. via `useGraphActions`); the new graph flows back through `initialGraph`
- A `[initialGraph]` effect re-seeds NodeGraph's internal state (nodes, connections, annotations) and recomposites Image nodes whose `layers` array changed identity (undo/redo of layer props)
    - Calls setters only, never `onAction`: cannot record duplicate undo entries
- Interim gesture in flight (`interimGestureActiveRef`, set from the last emitted action's `interim` flag): sync skipped; NodeGraph owns the state until the gesture's final action
- Pure-reorder sync (same ids, new order) also resets the raised z-order (`interactionStore.resetZOrder`); any other sync keeps it

## Child-Graph Native Shadow (`childGraphShadow.ts`, AGR P5.1)

**A subgraph node's interior is edited as a JS sidecar** (`GraphNode.subgraph`, an embedded stored `SubgraphInternalGraph`). For the native scheduler to execute it as a nested graph (approach B, #321), the interior must also exist as a native GraphCore, linked from the parent node's `NodeData.subgraph`.

`childGraphShadow.ts` owns that mirror:

- Registers a provider with the graph-model funnel (`setChildGraphSyncProvider`); `syncGraphToNativeShadow` invokes it on every push to create, sync or release one child GraphCore per subgraph node (at any nesting depth)
- Hands back a flat `nodeId -> childGraphId` map, so the parent nodes carry their `subgraph` link
- A Subgraph instance (`instanceOf`, no sidecar) links to its source's child graph at the same level: both run one interior with their own inputs (#877)
    - Natively the wrapper's cache key carries its own id and its inside's content hash: an instance never takes its source's entry, and an edit inside re-runs every wrapper of it
- A cross-document source (`mal:`) has no child graph yet (#880)
- Why a provider: the sidecar-to-runtime expansion (`subgraphToRuntimeGraph`) lives in node-graph, so graph-model (the lower layer) can't do this itself

**Registration is runtime-only**, not a module-load side effect:

- `installChildGraphSyncProvider()` is called from `useGraphHistory`'s mount sync
- Why: esbuild's lazy `__esm` init can run a module's top-level code before graph-model's own init, so a load-time `setChildGraphSyncProvider` call would be wiped when graph-model later resets its provider field to null. Same reason `setShadowPhantomConnections` is asserted at runtime
- Pipeline-only contexts never import node-graph: the provider stays unset and subgraph nodes produce empty outputs

**Exactly one scheduler:**

- Native scheduler re-enters each child GraphCore to execute interiors (P5.1.2); the default subgraph path since P5.1.3 (`setNativeSubgraphEnabled`, default ON)
- Image node's per-layer filter graph runs on the same native re-entry path via `pipe.runFilterChildGraph(childGraphId, inputTextureId, w, h)` (AGR P5.1.x, #322)
- Old JS `executeSubgraph` mini-scheduler deleted in #322

## Brush Preview Default Stroke

- Brush nodes show a stroke preview from a hand-drawn path baked into `brushAutoPreview.ts`
- Users can also record their own per-node strokes by painting on the preview area

### Re-recording the default stroke (dev only)

1. `./run.sh --dev`
2. Create a Brush node, enter paint mode, draw a stroke
3. Exit paint mode: a **"Set Default"** button appears at the bottom-right of the preview
4. Click it: saves the stroke to `_default_stroke.json` (project root, gitignored)
5. Copy the JSON data into `DEFAULT_STROKE_PATH` in `brushAutoPreview.ts`

Button gated behind `__DEV__` (set by esbuild when building with `--dev` or `--watch`): never in production.

### Picker thumbnails are deferred (`brushPickerThumbs.ts`)

**Picker chips (PaintToolbar dropdown + active slot) resolve through `usePickerBrushThumbnail`.**

- Warm cache entries return synchronously; cold ones stream in through a budgeted queue (`budgetedTaskQueue.ts`, the #557 drain policy) while the chip shows its category-letter fallback
- MAL presets skip the dab replay: their baked `previewThumbnail` PNGs (dark stroke on white, the Omni-tile look) are RGB-inverted once via `gpu.applyInvert` into the picker's white-silhouette polarity, cached for the app lifetime
- A brush whose Backdrop is not Plain (`previewBackdropFor`: Blender's Paint, Glow's Dusk, or a user's pick) is a PICTURE, not a mask: `getBrushThumbnail` renders it on its backdrop's scene and a baked one keeps its `"original"` polarity. Both mark the texture (`markPictureThumbnail`, `js/src/brush/thumbnailLook.ts`), and every draw site (PaintToolbar slot + dropdown, Action Bar chip, drag ghost) styles its Image with `brushThumbnailLook(textureId)`, never its own `luminanceAsAlpha`. Pins: `js/tests/brush-backdrop.test.tsx`
- Shared with the Omni tab through `libraryBlobTextures.ts` (#563): blob extraction, inversion, the (variant, blobId) texture cache. It also owns the polarity invariant
- Action Bar chip resolver (`resolveBrushThumbnail` in `GraphContentArea.tsx`) and the drag-ghost stay synchronous but go through the same seam (`resolvePickerBrushThumbnail` / `peekPickerBrushThumbnail`): a MAL brush shows one image everywhere
- Regression pins: `js/tests/brush-picker-thumbs.test.tsx`

**Live-render thumbnail cache in `brushAutoPreview.ts` is bounded** (#547 item 2):

- A `createTextureLRU` (`js/src/canvas`) of 128 entries; frees textures one tick after they leave
- One live thumbnail per preset slot (id + shape texture + size): a slider drag supersedes rather than accumulates
- Node state dies with its node: `forgetRemovedBrushNodes` (GraphContentArea's `postApply`, walking removed containers' sidecars) drops a removed brush's recorded stroke and thumbnails
- `forgetAllBrushPreviewNodes` (`applyOpenedDocument` / `useDocumentNew`, before the board remounts) drops every node's on a document switch
- Pins: `js/tests/brush-preview-cache-bounds.test.tsx`

**The node's auto-preview renders in place** (#547 item 3):

- `generateAutoPreview` with the node's persistent preview canvas (`acquirePreviewCanvas`) returns that canvas's own layer texture, borrowed, the same id for the canvas's life
- Nothing copied, allocated or released per regen; the node bumps a version so the board redraws
- A canvas replaced on resize is released one tick later, since the Image does not retain
- One-shot callers (thumbnails, `renderBrushCover`) pass no canvas, get an owned copy
- Pins: `js/tests/brush-preview-in-place.test.tsx`; cost: `./bench.sh --filter brush-preview-regen`

**A pad stroke replays nothing** (#922):

- After a stroke the node shows its live composite; the replay waits (`replayStaleRef`) until it stops: a settings edit, leaving paint mode, the session gone
- A regen with the same stroke, regen and params as the last scheduled one is skipped
- The 600 ms thumbnail saves what the node shows (`displayedTextureRef`)
- Pins: `js/tests/brush-preview-stroke-renders.test.tsx`

## Implemented Features

- [x] Create new connections (drag from port with 5px threshold)
- [x] Port type compatibility checking (image, number, color, any)
- [x] Cycle detection (prevents creating loops)
- [x] Node selection (click, Cmd+click for multi-select, Cmd+A for all)
- [x] Box selection (drag on empty background)
- [x] Delete nodes (Delete/Backspace key)
- [x] Copy/cut/paste nodes (Cmd+C/X/V)
- [x] Omni menu (Tab or double-click): node search + Library
- [x] Node resizing (drag handle on selected nodes)
- [x] Node type registry (`createGraphNode` with default port configurations)
- [x] Action-based undo/redo with gesture batching
- [x] Text tool (#408): board-native text objects. Place, inline edit, select/move/delete, floating format toolbar (font/size/bold/italic/align/color), serialized in `annotations.texts`. Phase 6 (stamp text onto an Image node) is a follow-up
