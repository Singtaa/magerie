# Graph Model

Pure data model for node graphs. This module defines the shared types and validation logic used by:

- **node-graph/** - UI components for visualizing and editing graphs
- **document/** - Persistence layer for saving/loading graphs
- **pipeline/** - Execution engine for processing graphs

## Why This Module Exists

The graph data model is the foundation of Magerie. By extracting it into a standalone module:

1. **Clear ownership** - Types are defined once, not scattered across 3 modules
2. **No circular dependencies** - node-graph, document, and pipeline all depend on graph-model, not on each other
3. **AI-friendly** - Shape file (`types.ts`) describes the entire public API without implementation details

## Types

### Core Data Model

| Type | Description |
|------|-------------|
| `Port` | Input/output connector on a node |
| `PortType` | Data type flowing through ports (`PORT_TYPES`): "image", "imageArray", "number", "vector2", "vector3", "vector4", "color", "text", "video", "renderer2d", "material", "signal", "mesh", "skeleton", "effect", "path", "table", "any" |
| `PortFamily` | Broad type category for visual grouping: "numeric", "image", "frames", "text", "renderer2d", "material", "signal", "mesh", "any" (`color` lives in the `numeric` family, `video` in `image`, `imageArray` in `frames`, `skeleton` in `mesh`) |
| `PortShape` | "circle" or "diamond": every type is a circle; a param-row input, which drives its row, draws a diamond |
| `PortVisual` | Maps a port type to its visual identity: `{ family: PortFamily, shape: PortShape }` |
| `AssetRef` | Every way a node param points at asset bytes (embedded, external, mal, userLib, proxy). `assetRef.ts` is its string grammar: `refToString` / `parseRef` / `isAssetRefString` / `parseAssetRefString`, and `assetIdFromRef` / `assetRefFor` / `isEmbeddedAssetRef`, the one definition of the `assets/<id>` form (#821 item 8); nothing else spells the prefix. assets/ resolves refs to bytes |
| `Connection` | Edge connecting two ports (always output → input) |
| `GraphNode` | Node with position, ports, and type |
| `Graph` | Complete graph with nodes and connections |
| `PortIdentifier` | Reference to a specific port on a specific node |
| `PortSide` | Which side of the node a port renders on: "left" (inputs' default) or "right" (outputs') |
| `isPortVisibleForParams(port, params)` (`ports.ts`) | Whether a param-gated port shows for the node's current params |
| `growingInputsChange(stored, connections, nodeId, spec)`, `growingInputsWanted`, `growingInputIds`, `growingInputSpecs` (one spec or a node's list, as a list) (`growingInputs.ts`, spec `GrowingInputs`) | The count param of inputs that grow as they are wired (the Scene's Objects, the Skeleton's Meshes, an Effect's Textures and Frames, Multi-Blend's Layers, Switch's Inputs): one spare past the highest wired, at least the inputs always shown, any other stored value replaced. Read per node through `growingInputsChangeOf` (nodes, `capabilities.growingInputs`); the graph reducer applies it in the wire's step |
| `currentPortId(nodeId, portId, ports)` (`ports.ts`) | The id a renamed port has now, for an id a wire or a call names (`formerIds`); keeps the bare or prefixed form |
| `firstPortId(nodeId, portId, ports)` (`ports.ts`) | The id a stored hash signs a port by: its first id, so a rename is not an edit (video/graphHash); keeps the form |
| `PenStroke` / `PenPoint` | Annotation pen strokes stored on nodes |
| `VectorPath` / `VectorAnchor` / `VectorGroup` / `VectorPathStyle` (+ fill rule, cap, join) | Vector Frame geometry |
| `VectorPaint` (solid string or `VectorGradientPaint` with `GradientStop`s) + `isGradientPaint` / `paintToSolid` / `paintKind` / `paintOfKind` / `paintsEqual` (`paint.ts`) | Frame fill/stroke paints |
| `VectorMask` / `VectorMaskMode`, `VectorBlendMode` + `VECTOR_BLEND_COMPOSITE` | Frame member masks and blend modes (blend mode -> canvas composite op) |
| `TextObject`, `FrameImageElement` / `FrameImageSource`, `Annotations` | Frame text members, picture members fed by a node source, and the per-node annotation bag |

### Selection Model (for multi-select)

Types in `types.ts`, helpers in `selection.ts`.

| Type | Description |
|------|-------------|
| `SelectableItemType` | Types of items that can be selected: "node", "connection" |
| `SelectionState` | Holds selected node IDs and connection IDs |
| `createEmptySelection()` | Create empty selection state |
| `isSelectionEmpty()` | Check if selection is empty |
| `getSelectionCount()` | Total selected items |

## Validation

| Function | Description |
|----------|-------------|
| `arePortTypesCompatible(a, b)` | Check if two port types can connect (includes coercible types) |
| `needsCoercion(source, target)` | Check if connection requires auto-coercion |
| `canConnect(source, target, existing)` | Validate a connection attempt (returns `replacesConnectionId` for occupied inputs) |
| `portTakesType(source, target, taker)` / `portTakerOf(rules, nodeType)` / `videoFedNodeIds(nodes, wires, follows)` / `resolvedPortType(node, port, isOutput, fed)` | Types as the wires resolve them (`resolvedPortTypes.ts`, #1060): a node that follows its input (an image filter) takes a video on an image port and carries it on while one is fed, and a node that takes a Character (Scene, port review B5) takes a Skeleton's on a mesh port. `taker` is `{ follows, takesCharacter }`; `WireRules` (types.ts) is the per-type form, `wireRules` in nodes. Derived, never stored |
| `wireTypeError(nodes, wires, wire, rules, fedBefore?)` | Why a wire can't go in (null if it can), counting every follower it flips downstream; the drag, MCP and native `GraphCore::CanConnect` share the rule. The text is what a refused drop or an agent's refused wire says: "Image can't take a video", or "Levels feeds Image, which can't take a video" for a wire below |
| `wireTypeCheck(nodes, wires, wire, rules, fedBefore?)` | The same rule split: `own` (the wire itself can't go in) and `breaks` (the wires below it would break, each with its sentence). A board drop takes a wire with only breaks and unplugs them in its undo step; an agent's wire is refused |
| `wouldCreateCycle(from, to, existing)` | True when a `from` -> `to` wire would close a cycle (`to` already reaches `from`, or a self-wire); same answer as native `GraphCore::WouldCreateCycle` |

### Type Compatibility & Coercion

The numeric family (`number`, `vector2`, `vector3`, `vector4`, `color`) is fully interconvertible:

| From → To | number | vector2 | vector3 | vector4 | color |
|-----------|--------|---------|---------|---------|-------|
| **number** | exact | broadcast | broadcast | broadcast | rgb=v, a=1 |
| **vector2** | take x | exact | pad z=0 | pad z=0,w=1 | rg=xy, b=0, a=1 |
| **vector3** | take x | trim z | exact | pad w=1 | rgb=xyz, a=1 |
| **vector4** | take x | trim zw | trim w | exact | rgba=xyzw |
| **color** | take r | rg | rgb | rgba | exact |

`portTakesType` also checks the receiving node. A follower accepts video on its image input. Scene accepts a skeleton or effect on a mesh input. See `resolvedPortTypes.ts`.

Input ports accept at most one connection. Connecting to an occupied input auto-disconnects the old connection.

## Native Shadow (`nativeShadow.ts`)

The JS graph's parallel storage authority in native `GraphCore`. All production full-graph writes funnel through one function:

| Function | Description |
|----------|-------------|
| `getRootGraphHandle()` | Lazily create + return the singleton native `GraphHandle`; registers all node-type schemas on first call |
| `syncGraphToNativeShadow(graph, { keepView }?)` | Push a full graph snapshot to native. Atomic: an invalid snapshot is rejected without poisoning prior native state. `keepView`: nodes native has keep their position, size, rotation, label, hidden and minimal (the pipeline's incremental pushes: its node list owns topology and params, never the board's view, #1126) |
| `setShadowPhantomConnections(conns)` | Pipeline layer only: register the pipeline-owned phantom connection set: `_phantom:*` (image-instance feeds) and `_phantomImg:*` (Frame node-source members, #628). The funnel merges it into **every** push (dedup by id, endpoint-filtered), so non-pipeline writers like `useGraphHistory` commit/restore cannot wipe phantom topology (#266) |
| `setChildGraphSyncProvider(p)` | Registers the provider that syncs subgraph child graphs to native alongside the root push |
| `setShadowTransientParamsProvider(p)` | Registers engine-only params the funnel re-asserts on every push (a Frame's `_members`, from node-graph's `installFrameMembersShadowProvider`). Fills only keys the pushed node lacks, so a writer that already injected them wins. Without it the history push after a document open wiped every Frame's members: Frames rendered as bare fills and baked empty videos |
| `registerAllNodeTypeSchemas()` / `registerNodeTypeSchemaSource(src)` | Node-type schema registration into native GraphCore (`NodeTypeSchemaDef`) |
| `nodeToNative(node)` / `connectionToNative(conn)` | Per-entity conversion to the native shape |
| `_resetRootGraphHandleForTests()` | Test-only: release the singleton and clear the phantom registry |

Writers today: `NativePipelineEngine.syncGraph` (full executable topology, phantoms included; refreshes the phantom registry) and `useGraphHistory` commit/restore (React graph, no phantoms; the registry covers them). Targeted per-node param updates bypass the funnel via `handle.setNodeParams` on the same root handle (#266). Pinned by `js/tests/graph-native-shadow.test.tsx`.

## Constants

Default dimensions and visual styling (all in world/graph space):

| Constant | Value | Description |
|----------|-------|-------------|
| `NODE_WIDTH` | 220 | Default node width |
| `NODE_HEIGHT` | 100 | Default node height |
| `MIN_NODE_WIDTH` | 140 | Minimum for resize |
| `MIN_NODE_HEIGHT` | 80 | Minimum for resize |
| `MAX_NODE_WIDTH` / `MAX_NODE_HEIGHT` | 8192 | Resize ceiling |
| `PORT_SIZE` / `PARAM_PORT_SIZE` | 14 / 10 | Port diameter (data / param ports) |
| `PORT_SPACING`, `PORT_ROW_HEIGHT`, `PORT_SECTION_PADDING` | 24, 24, 8 | Port column layout |
| `HEADER_HEIGHT` / `EDITOR_HEADER_HEIGHT` | 12 / 28 | Top pad above ports section / editor-node header |
| `RESIZE_HANDLE_SIZE`, `CONTROL_HEIGHTS`, `PARAM_CONTAINER_PADDING` | 14, map, 16 | Resize grip + parameter control sizing shared with `calculateNodeMinSize` |
| `snapToGrid(v)`, `FILE_DROP_SPACING`, `FILE_DROP_JITTER_RATIO` | fn, 50, 0.25 | Grid snapping + file-drop placement |
| `GRID_SIZE` | 20 | Grid increment for snap-to-grid |
| `PORT_TYPE_VISUALS` | Record | Maps each `PortType` to its `PortVisual` (family + shape) |
| `PORT_FAMILY_COLORS` | Record | Default color for each `PortFamily` |
| `PORT_COLORS` | Record | Colors by port type (derived from family colors) |

## Port ids (`ports.ts`)

Runtime port id: `"{nodeId}-{localPortId}"` (`"node-123-in-image"`), what the wire layers (`node-graph/DragConnectionsLayer.tsx`) look up. Definitions, params and some stored wires use the bare local id (`"in-image"`). See `js/src/fixtures/README.md` "Port ID prefix convention". Never strip or swap the prefix by hand:

- `toLocalPortId(nodeId, portId)` - local id; bare ids pass through
- `isSamePortId(nodeId, a, b)` - same port, either id prefixed or bare
- `retargetPortId(portId, oldNodeId, newNodeId)` - re-home onto another node (clones, package imports, fixture remaps)
- `isPortVisibleForParams(port, params)` - whether a param-gated port shows for the node's params

## Instancing (`instancing.ts`)

- `validateInstanceOfReferences(nodes)` - load-path repair of `instanceOf`: clears self/dangling refs, breaks cycles, flattens chains (mutates in place, logs)
- `isCrossDocRef` / `crossDocLibraryKind` - `mal:<id>` / `userLib:<lib>|<id>` refs point outside the local graph; local refs are bare ids
- `renameNodeAndInstances` - rename a source and every instance pointing at it
- `getInstancePhantomConnection(s)` / `getFrameImagePhantomConnection(s)` - the `_phantom:*` / `_phantomImg:*` connections the pipeline owns (image instances, Frame picture members #628)
- `addFilterUsageCounts` - per-filter usage tally (Image layers, Frame Bakers) for a filter Subgraph's link badge

## Annotations (`annotations.ts`)

`Annotations.strokes` is the one required list. `normalizeAnnotations(raw)` completes a file's annotations once where they enter (`buildGraphFromMageDoc`, #810); an edit that rebuilds the object spreads `completeAnnotations(graph.annotations)` and overrides the lists it changes, instead of restoring `strokes` by hand.

## IDs (`ids.ts`)

`generateGuid` / `generateNodeId` / `generateConnectionId` (UUID v4) live here so both `document/` and node executors can mint ids without a mutual value import (#316); `document/` re-exports them.

## Deep Walk (`walk.ts`)

`forEachNodeDeep(nodes, visit)` visits every node and, depth first, every node of each subgraph interior (`subgraph.nodes`, any depth). `visit` returning `false` skips that node's interior (the asset GC skips a node object it already walked through another history snapshot). Use it instead of a hand-rolled recursive loop: the save bakes and the asset GC walk documents with it (#821).

`forEachLevel(graph, visit)` visits the board and every inside below it, each with its path (the Subgraph ids from the board down, as `engine.getInteriorOutput` and `resolveStoredInterior` take it): what reads or syncs the whole document walks this, not the level on screen (#894; the Timeline stills, the audio-envelope re-run, the Missing Media scan).

`forEachInteriorLevel(nodes, visit)` visits each subgraph interior under `nodes`, any depth, as its own node list (a level), for what resolves against its siblings: a layer's filter node, a clip's signal graph. `useGraphPipelineSync` mirrors those for every inside on each push with it (#894).

## Contain Transform (`containTransform.ts`)

`computeContainTransform(...)` -> `ContainTransform`: the one blessed scale + offset for `resizeMode="contain"` image nodes. Painting, hit-testing and snap-to-texture all use it; never inline the math.

## Graph Operations (`operations.ts`)

Pure `Graph -> Graph` helpers (`addNode`, `removeConnection`, `duplicateNodes`, ...). **Not used by application code**: mutations live in `useGraphActions.applyAction` and the native GraphCore. Test utilities only; do not import from `src/`.

## Paintable Area (`paintableArea.ts`)

`nodePaintableSize(nodeType, nodeW, nodeH)` returns the node-local box a
node's canvas contain-fits into: the full display rect for Image nodes,
the rect minus `FLIPBOOK_CHROME_HEIGHT` (transport + frame strip) for
Flipbook nodes. Lives here (a leaf module) so painting (node-graph) and
lasso geometry (#474) share one implementation and can never disagree;
`node-graph/flipbookLayout.ts` re-exports the chrome constants.

## Usage

```typescript
import {
    Port,
    Connection,
    GraphNode,
    canConnect,
    NODE_WIDTH,
} from "../graph-model"

// Create a node
const node: GraphNode = {
    id: "node-1",
    type: "blur",
    x: 100,
    y: 200,
    label: "Blur",
    inputs: [{ id: "in-image", name: "Image", type: "image" }],
    outputs: [{ id: "out-image", name: "Result", type: "image" }],
}

// Validate a connection
const result = canConnect(
    { nodeId: "node-1", portId: "out-image", isOutput: true },
    { nodeId: "node-2", portId: "in-image", isOutput: false },
    existingConnections
)
if (result.valid) {
    // Create the connection
}
```

## Dependencies

`instancing.ts` imports `parseRef` from `../assets` (cross-doc ref parsing); `nativeShadow.ts` imports native graph types from `../magerie` (type-only); otherwise none.

> **Note:** `coerceOutput()` (auto-coerce NodeOutput between port types) was moved to `pipeline-core/coercion.ts` (re-exported from `../pipeline`) - import from `../pipeline` instead.

## Dependents

- `node-graph/` - UI layer
- `document/` - Persistence layer
- `pipeline/` - Execution layer
