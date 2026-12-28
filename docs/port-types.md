# Port Types & Data Flow

How data types flow through node graph connections, including type compatibility and auto-coercion.

## Port Types

| Type | Family | Color | Description |
|------|--------|-------|-------------|
| `number` | numeric | Green | Scalar float |
| `vector2` | numeric | Green | 2-component vector (x, y) |
| `vector3` | numeric | Green | 3-component vector (x, y, z) |
| `vector4` | numeric | Green | 4-component vector (x, y, z, w) |
| `color` | numeric | Green | RGBA color (r, g, b, a): semantically distinct from vector4 but interconvertible |
| `image` | image | Blue | GPU texture or CPU pixel buffer |
| `imageArray` | frames | Violet | Ordered image-sequence descriptor (`ImageArrayDesc` from `js/src/image-array/`): pure JSON pointing at live paint canvases / document assets. Never textures or handles: consumers materialize one frame at a time via `image-array/materialize.ts`. Producer: Flipbook `out-frames`; consumer: Frame Grid. |
| `video` | image | Blue | Composition descriptor (`VideoCompositionDesc` from `js/src/video/`): pure JSON describing sources + clips + tracks. Never frames or native handles: playback/encode run in native sessions (`magerie.video.*`, `src/core/video/`). |
| `text` | text | Orange | String (text manipulation) |
| `renderer2d` | renderer2d | Cyan | Live render boundary (renderer2d closure output) |
| `material` | material | Pink | PBR material bundle |
| `signal` | signal | Yellow | Baked sampled channel over time (`SignalChannel` from `js/src/signal/`): pure JSON `{ hz, start, duration, values }`. A VALUE, not a stream, which is what makes scrub, cache and export agree. Producers: Audio Level, Animation Curve `out-signal`. Consumers: Gate, Smooth, Remap, Sample Signal, Video Timeline. See [signal-design.md](signal-design.md). |
| `mesh` | mesh | Coral | A 3D polygon mesh: an immutable snapshot of a Mesh node's mesh in the native engine (`magerie.mesh`), carried as a handle (`handleKind: "mesh"`), never its bytes. The pipeline releases the snapshot when the output is evicted (`pipeline/nativeHandles.ts`). Producer: Mesh. Consumers: Skeleton, Scene, Bake. See design/3d-mesh.md. |
| `skeleton` | mesh | Coral | A Skeleton node's Character: its rig and the meshes wired into it. Producers: Skeleton `out-skeleton`, each body part's. Consumers: Skeleton `in-skeleton` (its rig and meshes become the node's, as an Image node feeds another; dragged onto empty board it makes one), and a Scene's Object input, one way (see Type Compatibility). See design/3d-skeleton-wiring.md. |
| `effect` | mesh | Coral | An Effect node's effect (docs/design/effect-node.md 2): its native id (`effect_<n>`, the node's own) and its revision, which grows with each edit, as JSON. Nothing for the cache to hold or release. Producer: Effect. It goes into a Scene's Object input, one way (see Type Compatibility), where the effect plays at the scene's time. |
| `path` | renderer2d | 2D's colour | A line over a picture, its points in order: `{ points: [{ x, y, width?, height? }] }`, as JSON (`PathPoint`, `pipeline/types.ts`). x and y are shares of the picture's width and height, width a share of its longer side, height absolute (0..1). Nothing for the cache to hold or release. Producer: Route. Consumer: the Path node. |
| `table` | numeric | the numbers' colour | A Spreadsheet's cells: `{ sheets: [{ name, rows }] }`, as JSON (`TableSheet`, `pipeline/types.ts`). A cell is its real value, not the text on screen; a number with a number format carries that text beside it. Every sheet goes, at most 1,000 rows by 64 columns of each. Nothing for the cache to hold or release. Producer: Spreadsheet. Consumer: Chart, the one node that takes a table today; for a single cell's number elsewhere, type it into a Number node. |
| `any` | any | Gray | Accepts any type. No node declares it: native types a port it has no schema for as `any` (`GraphCore.cpp`, `ResolvePortType`), and MCP `search_nodes` takes it as a filter |

**Shapes.** Every type is a circle (`PORT_TYPE_VISUALS` in `graph-model/constants.ts`). A diamond drives a param (`alignWithParam`, drawn in `node-graph/Port.tsx`), such as a number or a text value. It sits on the param row when visible and on the group header when folded. An input that drives no row (Multi-Blend's layers) sits in the ports section. A Character and an effect are coral circles like a mesh; their labels tell them apart. `js/tests/port-diamonds.test.tsx` pins all three (port review B3). `PortShape` is `"circle" | "diamond"`.

## Visual Identity System

Port types use **color** to indicate the **family** (broad category). `color` is part of the `numeric` family: it is color-indistinguishable from `number`/`vector2`/`vector3`/`vector4` but still type-checked at connection time.

### Color Families

| Family | Color | Themed? | Types |
|--------|-------|---------|-------|
| numeric | Green | Yes | number, vector2, vector3, vector4, color |
| image | Blue | Yes | image, video |
| frames | Violet | Yes | imageArray |
| text | Orange | Yes | text |
| renderer2d | Cyan | Yes | renderer2d |
| material | Pink | Yes | material |
| signal | Yellow | Yes | signal |
| mesh | Coral | Yes | mesh, skeleton, effect |
| any | Gray | Yes | any |

Themes override family colors, keeping theme maintenance at 9 values per theme instead of N per type. `PortFamily` in `graph-model/types.ts` is `"numeric" | "image" | "frames" | "text" | "renderer2d" | "material" | "signal" | "mesh" | "any"`. Image and video share the image family (#1060): a filter fed a video keeps its colour, and a preview that plays a video shows its length instead.

`getPortShape()` from `graph-model/portColors.ts` returns a type's shape from `PORT_TYPE_VISUALS`; the param-row diamond is decided where the port draws, not by type.

### Adding a New Type to an Existing Family

If the new type belongs to an existing family (e.g., adding `audio` to a media family):
1. Add to `PORT_TYPE_VISUALS` with `{ family: "existingFamily", shape: "circle" }`
2. Zero theme changes needed: the family color is already defined

### Adding a New Family

If the new type needs its own family (as `material` was when it landed):
1. Add to `PortFamily` union
2. Add to `PORT_FAMILY_COLORS`
3. Add one entry per theme in `portFamilyColors`

## Type Compatibility

### Numeric Family (fully interconvertible)

`number`, `vector2`, `vector3`, `vector4`, and `color` can all connect to each other. The pipeline auto-coerces at runtime.

### Isolated Types

`image`, `imageArray`, `text`, `video`, `renderer2d`, `material`, `signal`, `mesh`, `path` and `table` only connect to their own type or `any`. A `skeleton` (a Character) and an `effect` also go into a `mesh` input: a Scene's Objects input takes them as one object each; a node that cannot use one says so on its chip (Bake). (`imageArray` has its own family, `frames`, and does not coerce to/from `image`: use a Frame Grid or a future Select Frame node to bridge.)

### A Character goes into a Scene (one way)

A `skeleton` connects to a `skeleton` input, and to a `mesh` input only on a node that declares `capabilities.takesCharacter` (Scene's Object inputs, and nothing else: port review B5). A `mesh` never goes into a `skeleton` input. The rule is the node's, as `followsInput` is: `portTakesType` and `wireTypeCheck` for the JS checks (drag, the Omni menu's wire list, the default spawn, MCP), the schema flag in `GraphCore::CanConnect` natively; the type table itself isolates `skeleton`. A refused wire says why: a node's `capabilities.characterRefusal` ("Bake takes one Mesh node, not a Skeleton's Character. Wire a Mesh node here."; the Skeleton's own sentence for its Mesh inputs), or a plain sentence for any other mesh input. This is not a value conversion: `coerceOutput` does not touch it, and the raw Character reaches the Scene (`pipeline/nativePipelineHelpers.ts`), which stands it as one object (its meshes). An `effect` goes the same one way, by the same capability: into a Scene's Object input, where it plays as one object; any other mesh input refuses it in the plain sentence. A board saved before the rule keeps its wire: a load never type-checks wires, and Bake's maps show the same sentence as an error when it runs.

### Filters follow their input (#1060)

A node that follows its input (`capabilities.followsInput: true`, which each node with an image input and an image output sets itself, true or false; the followers are listed in `js/tests/port-follows.test.tsx`) also takes a `video` on its image ports. The image filters and blends follow, and so do Switch and Subgraph; Color Palette, the model addons, Image, Scatter and Circular Splatter do not. While any image input is fed a video, its image ports carry video: Levels on footage is footage, so it may go on to a Monitor but not into a paint Image node. A wire that would flip a follower so that some wire below it no longer fits is refused. The rule is derived from the wires, never stored: `graph-model/resolvedPortTypes.ts` for the JS checks (drag, MCP, the code-node port prune) and the port and wire colours, and `GraphCore::CanConnect` natively, where a port native can't type (a dynamic-port node) reads as `any`. Design: filters-on-video-design.md.

## Auto-Coercion Rules

When source and target types differ but are compatible, the pipeline coerces automatically via `coerceOutput()` (`js/src/pipeline-core/coercion.ts`). The engine's `dispatchExecutor` input decode (`js/src/pipeline/nativePipelineHelpers.ts`) applies it to every wire against the target port's declared type. Subgraph-interior wires run through that same path (interiors execute on the native child-graph re-entry path, not a separate JS scheduler), so they coerce identically.

### Number → Vector/Color

Broadcasts the scalar to all components. Alpha defaults to 1 for color.

```
number(0.5) → vector2(0.5, 0.5)
number(0.5) → vector3(0.5, 0.5, 0.5)
number(0.5) → vector4(0.5, 0.5, 0.5, 0.5)
number(0.5) → color(0.5, 0.5, 0.5, 1.0)
```

### Vector Upcast (lower → higher)

Missing components padded with 0, except `w` (4th component) defaults to 1. This matches GLSL conventions: w=1 for homogeneous coordinates and alpha.

```
vector2(x, y)    → vector3(x, y, 0)
vector2(x, y)    → vector4(x, y, 0, 1)
vector3(x, y, z) → vector4(x, y, z, 1)
```

### Vector Downcast (higher → lower)

Extra components trimmed.

```
vector4(x, y, z, w) → vector3(x, y, z)
vector4(x, y, z, w) → vector2(x, y)
vector4(x, y, z, w) → number(x)
```

### Color ↔ Vector4

Direct component mapping: `r=x, g=y, b=z, a=w`. These are interchangeable.

```
color(r, g, b, a)    → vector4(r, g, b, a)
vector4(x, y, z, w)  → color(x, y, z, w)
```

### Color → Lower Vectors

Same trim rules, with `a=1` padding for upcast from lower vectors.

```
color(r, g, b, a) → vector3(r, g, b)
color(r, g, b, a) → vector2(r, g)
color(r, g, b, a) → number(r)
vector2(x, y)     → color(x, y, 0, 1)
```

### Full Compatibility Matrix

| From ↓ \ To → | number | vector2 | vector3 | vector4 | color | image | text | video |
|----------------|--------|---------|---------|---------|-------|-------|------|-------|
| **number** | - | broadcast | broadcast | broadcast | rgb=v, a=1 | ✗ | ✗ | ✗ |
| **vector2** | take x | - | pad z=0 | pad z=0,w=1 | rg=xy, b=0, a=1 | ✗ | ✗ | ✗ |
| **vector3** | take x | trim z | - | pad w=1 | rgb=xyz, a=1 | ✗ | ✗ | ✗ |
| **vector4** | take x | trim zw | trim w | - | rgba=xyzw | ✗ | ✗ | ✗ |
| **color** | take r | rg | rgb | rgba | - | ✗ | ✗ | ✗ |
| **image** | ✗ | ✗ | ✗ | ✗ | ✗ | - | ✗ | ✗ |
| **text** | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | - | ✗ |
| **video** | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | - |

`imageArray`, `renderer2d`, `material`, `signal` and `mesh` are omitted for width; they behave like `image`: self (or `any`) only. `skeleton` goes to `skeleton` and, one way, to a Scene's `mesh` input (above). `any` connects to everything.

`signal`'s isolation is a decision, not an omission. Coercing a channel to a number needs a sampling TIME, and the seam that would have to do it (`MergeParamDrivingInputs` in `src/core/pipeline/PipelineDrivenParams.cpp`, called from `Pipeline.cpp`, which folds `in-param-*` wires into the params JSON) parses numbers only and has no clock. Because the synthesized `in-param-*` ports are declared `number`, dropping a signal on one is already refused at connection time; the Sample Signal node is the explicit bridge and names the time it sampled at.

## Connection Rules

1. **Output → Input only**: cannot connect two outputs or two inputs
2. **No self-connections**: cannot connect a node to itself
3. **No duplicates**: same source port to same target port rejected
4. **Single input**: each input port accepts at most one connection. Connecting to an occupied input auto-disconnects the old connection
5. **No cycles**: `wouldCreateCycle()` prevents DAG violations
6. **Type compatibility**: checked during drag via `arePortTypesCompatible()`
7. **Ports are named by id**: a renamed port lists its old ids in `formerIds`, and every load path and agent call that names an old id reaches it ([adding-a-node.md](adding-a-node.md#renaming-a-port-formerids))

## Architecture

### Where types are defined

| File | What |
|------|------|
| `graph-model/types.ts` | `PORT_TYPES` (runtime list), `PortType`, `PortFamily`, `PortShape`, `PortVisual` types |
| `graph-model/constants.ts` | `PORT_TYPE_VISUALS`, `PORT_FAMILY_COLORS`, `PORT_COLORS` (derived) |
| `graph-model/validation.ts` | Compatibility matrix, `arePortTypesCompatible()`, `canConnect()`, `wouldCreateCycle()` |
| `pipeline-core/coercion.ts` | `coerceOutput()`: auto-coerce `NodeOutput` between compatible port types |
| `pipeline/types.ts` | `NodeOutput` discriminated union, `PortTypeToOutput` mapping |
| `pipeline/nativePipelineHelpers.ts` | Input decode for `dispatchExecutor`: decodes each wired output and calls `coerceOutput()` against the target port type |
| `nodes/portTypeDefaults.ts` | `PORT_TYPE_DEFAULTS` / `PORT_TYPE_SOURCE_DEFAULTS`: node auto-created when a port is dragged into empty space |
| `graph-model/nativeShadow.ts` | JS `PortType` → native `GraphPortType` mapping (exhaustiveness-checked) |
| `node-graph/portShapes.ts` | SVG path for each `PortShape` (circle, diamond) |
| `graph-model/portColors.ts` | `portTypeColor(palette, type)` (a theme's family colour for a type), `getPortColor()`, `getPortShape()`, `getPortFamily()`, `getPortVisual()` (the default palette) |
| `theme/tokens.ts` | Per-theme `portFamilyColors` (9 colors per theme: numeric, image, frames, text, renderer2d, material, signal, mesh, any) |

### Data flow during execution

1. The native scheduler (`src/core/pipeline/Pipeline.cpp`) walks the dirty set in topological order, in per-frame slices
2. For each node it calls the executor callback with an `ExecuteRequest` (inputs already resolved to textureIds / `valueJson`); `NativePipelineEngine.dispatchExecutor()` handles it
3. `dispatchExecutor` decodes every wired input (`nativePipelineHelpers.ts`), looks up the target port's declared type, calls `coerceOutput()` if types differ, and builds an `inputMap`
4. `context.getInput("in-image")` is then a plain lookup into that pre-coerced map

### Adding a new port type

1. Add to the `PORT_TYPES` array in `graph-model/types.ts` (`PortType` derives from it; MCP schema enums read the array)
2. Add visual entry to `PORT_TYPE_VISUALS` in `graph-model/constants.ts` (family + shape)
3. If new family: add to `PortFamily` union, `PORT_FAMILY_COLORS`, and each theme's `portFamilyColors`
4. Add variant to `NodeOutput` union in `pipeline/types.ts`
5. Add entry to `PortTypeToOutput` in `pipeline/types.ts`
6. Add compatibility entries to `COMPATIBLE_TYPES` in `graph-model/validation.ts`
7. Add coercion cases to `coerceOutput()` in `pipeline-core/coercion.ts`
8. Add encode/decode cases to `pipeline/nativeOutputCodec.ts` (descriptor types ride `valueJson` like `video`)
9. Mirror the type natively: `PortType` enum in `src/core/graph/GraphCore.h` (and `GraphCore::ArePortTypesCompatible` in `GraphCore.cpp` if it is not isolated), `StringToPortType`/`PortTypeToString` in `src/core/scripting/bindings/GraphBindings.cpp`, and the `GraphPortType` union in `js/src/magerie-graph.d.ts` (the `graph-model/nativeShadow.ts` exhaustiveness check fails `tsc` until all are done). `js/tests/graph-native-binding.test.tsx` walks every pair of `PORT_TYPES` through the JS and the native `arePortTypesCompatible` and fails on any disagreement; a type native does not know reads as `any` there
10. Add a `PORT_TYPE_DEFAULTS` entry (and a `PORT_TYPE_SOURCE_DEFAULTS` one) in `nodes/portTypeDefaults.ts` when one node is the obvious other end. A type with none never cancels silently: dragging it into empty space opens the Omni menu on the nodes that fit, as Alt+release does. `default-destination-drag.test.tsx` drags out every output and input type in the catalog and fails on one that makes nothing and is not on its list of types that offer the menu (outputs: `any`; inputs: `any`, `renderer2d`, `path`)
11. Update tests in `tests/node-graph-connections.test.tsx`
