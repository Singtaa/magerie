# Node Library

Self-contained node definitions for the Magerie node graph system. Each node type is defined in a single file that contains all metadata, port configuration, parameters, and execution logic.

## Architecture

```
nodes/
├── index.ts              # Entry point, triggers all registrations
├── types.ts              # NodeDefinition, ParameterSchema interfaces
├── registry.ts           # NodeRegistry singleton
├── imageHandles.ts       # createGPUImageHandle, createCPUImageHandle, cloneHandle, passThroughGPUHandle
├── _mixSize.ts           # The size rule for nodes that mix image inputs: fitInputs, mixOutputSize (#875)
├── colorUtils.ts         # computeLuminance, BT.601 constants, toByteColor (conversions + hex parsing live in utils/color.ts)
├── _luma.ts              # Shared luma / grayscale helper
├── _srgb.ts              # KERNEL_SRGB_PRELUDE: srgbToLinear / linearToSrgb for a kernel
├── _waiting.ts           # waitingFor: the answer of a node with nothing on an input it needs, a quiet note, not an error (#1402)
├── portTypeDefaults.ts   # Default destination per output port type
├── sourceDirectives.ts   # Source-comment directive helpers
├── exportedPrimitives.ts # Shared primitives for exporter nodes
├── generationStatus.ts   # Shared async-generation status sink (drives Generate button state)
├── agentSurface.ts       # findAgentButton: match a pressed key to a declared agent button (whole key)
├── shaderOutputFormat.ts # Output pixel format for compileAndRunShader (RGBA8 / RGBA16F / MatchInput / RGBA32F)
├── 3d/                   # Meshes, rigs, scenes, effects, terrain, baking and modifiers
├── addon/                # On-device model addon nodes (bundled inpaint, known-addons registry)
├── generators/           # Procedural generators, 24 nodes (noise, gradient, solidColor, sdfShape, sl, pattern, scatter, particles, ... - see generators/)
├── filters/              # Single-image filters (blur, colorAdjust, levels, sharpen, transform, drop shadow, channel ops, etc.)
├── blend/                # Multi-image compositing (blend, mask, multiBlend)
├── io/                   # Inputs and outputs (image, clipMedia, export, publish, brush, text, markdown, number, color, boolean, seed, webpage, vectorFrame, terminal, spreadsheet, signal)
├── graph/                # Subgraph wrapper node (interiors run on native child-graph re-entry)
├── material/             # PBR material nodes (material output family)
├── materialPreview/      # Lit material, shown and wired on (Material Light folded in)
├── scriptapi/            # `magerie.ops` / `magerie.generators`: the node library as synchronous functions inside the JavaScript node
└── video/                # Video domain nodes (video, videoProxy, audioSource, videoMonitor, videoTimeline, videoExporter, videoRender, videoTimelapse, flipbook, framesToVideo; proxyExtract.ts)
```

`index.ts` is deliberately not a pure re-export barrel: importing it registers every category (side-effect imports), wires addon nodes (`initAddonNodes()`), registers the registry as the native shadow's schema source, and records the `nodes-registered` startup mark. Import it once, early.

GPU shader helper modules (co-located, shared between sibling nodes): `_kernel.ts` (`defineFilterKernel`: one per-pixel body, MSL + HLSL emitted), `_jfaDistance.ts`, `_floodFillRegions.ts`, `_floodFillSeed.ts`, `_gaussianBlur.ts`, `_dither.ts` (ordered Bayer dither at the 8-bit store, #574). `_bitDepth.ts` is the generators' shared `Bit Depth` param (8-bit or 32-bit float output).

Edges (`_edges.ts`): an image handle can say it `tiles` (Noise with Tileable on, a whole-cell Pattern). A filter that reads neighbours takes the shared `EDGES_PARAM` (Auto / Clamp / Wrap) and resolves it with `resolveEdges`; an edges kernel (`defineFilterKernel({ edges: true })`) writes `EDGE_COORD` for its integer reads and gets a wrap variant from `forPlatform(true)`, which samples through the repeat sampler at s1. A pointwise node sets `keepsTiles: true` and the engine passes the flag on (every sized input must tile). A node that reads neighbours without an Edges param drops it. The native twin of the rule is `ResolveWrap` / `FittedInputs.tiles` in `src/core/pipeline/ExecutorRegistry.cpp`.

GPU-first executors use `runKernelOrFallback(context, node, kernel, fallback)` (`_kernelFallback.ts`): kernel first; when it yields nothing with a GPU present, warn (naming the node), count, then readback + CPU loop. No GPU (unit tests): CPU path, silent. `_kernelFallbackCountForTests` / `_resetKernelFallbackCountForTests` (`testing.ts`) let a test assert no fallback; `js/tests/node-gpu-no-readback.test.tsx` does so for every registered image-in node.

## Adding a New Node

1. **Create the directory structure:**
   ```
   nodes/
   └── <category>/
       └── <nodeName>/
           ├── index.ts       # Re-exports definition
           └── definition.ts  # Complete node definition
   ```

2. **Define the node in `definition.ts`:**
   ```typescript
   import type { NodeDefinition, PortOutput, ExecutionContext } from "../../types"
   import type { MyNodeParams } from "../../../node-types"

   export const myNode: NodeDefinition<"myNodeType"> = {
       type: "myNodeType",
       displayName: "My Node",
       description: "What this node does",
       category: "GENERATORS", // or "FILTERS", "BLEND", "INPUT", "3D", "OUTPUT"
       // family: "signals",   // optional: one of NODE_FAMILIES in node-types/constants.ts

       ports: {
           inputs: [{ id: "in-image", name: "Image", type: "image" }],
           outputs: [{ id: "out-image", name: "Image", type: "image" }],
       },

       parameters: {
           someValue: {
               type: "slider",
               label: "Some Value",
               description: "What this parameter controls",
               default: 0.5,
               min: 0,
               max: 1,
               step: 0.01,
           },
       },

       getDefaultParams(): MyNodeParams {
           return { someValue: 0.5 }
       },

       async execute(params, context): Promise<PortOutput[]> {
           // Node execution logic
           const input = context.getInput("in-image")
           // ... process and return output
           return [{ portId: "out-image", output: { type: "image", handle } }]
       },
   }
   ```

3. **Create `index.ts`:**
   ```typescript
   export { myNode } from "./definition"
   ```

4. **Register in the category's `index.ts`:**
   ```typescript
   import { nodeRegistry } from "../registry"
   import { myNode } from "./myNodeName"

   nodeRegistry.register(myNode)
   ```

5. **Add the param type to `node-types/`:** the interface goes in the
   matching `types/params*.ts` sibling (`paramsFilters.ts`, `paramsGenerators.ts`,
   `paramsIO.ts`, ...; `types/index.ts` is line-capped and re-exports them), the
   row goes in `NodeParamsMap` in `node-types/types/index.ts`:
   ```typescript
   // node-types/types/paramsGenerators.ts
   export interface MyNodeParams {
       someValue: number
   }

   // node-types/types/index.ts
   export interface NodeParamsMap {
       // ... existing types
       myNodeType: MyNodeParams
   }
   ```
   (`document/nodeParams.ts` re-exports the param surface for back-compat, so existing `../document` import paths still resolve.)

6. **Set capabilities** for any non-default behavior (side-floating ports,
   auto-hide ports, suppressed auto header, user-sized body, time-dependent
   execution, custom preview area). Authored on the definition itself rather
   than as scattered type-name lists. See `NodeCapabilities` in `./types.ts`
   and the recipe in `docs/adding-a-node.md`.

7. **Sizing rule** (`capabilities.sizing`, `NodeSizing` in `./types.ts`) for a
   custom body: `resizable` (declared size is the floor), `fixed`,
   `sizeParams`, `body` (the node-graph body registration carries the size), `filterChain`, `portSlots`, `floor`.
   Generic body: none needed (`auto`: header, port and param rows). A custom
   body without one gets `resizable`. Run by `calculateNodeMinSize`
   (`node-graph/nodeSizing.ts`); bodies are listed in `node-graph/nodeBodies.ts`.

## Using the Registry

```typescript
import { getNodeRegistry } from "../nodes"

// Get all registered nodes
const allNodes = getNodeRegistry().getAll()

// Get a specific node definition (typed when called with a known NodeType)
const noiseNode = getNodeRegistry().get("noise")

// Get nodes by category
const generators = getNodeRegistry().getByCategory("GENERATORS")

// Check if a node type exists
const hasNoise = getNodeRegistry().has("noise")

// Enumerate all registered types
const types = getNodeRegistry().getTypes()
```

## Parameter Types

| Type | Interface | Use Case |
|------|-----------|----------|
| `number` | `NumberParameterSchema` | Free-form numeric input |
| `slider` | `SliderParameterSchema` | Bounded numeric input with visual slider |
| `select` | `SelectParameterSchema` | Dropdown with predefined options |
| `color` | `ColorParameterSchema` | Color picker (hex string) |
| `text` | `TextParameterSchema` | Free-form text input (supports multiline, readOnly, clearable, copyOnClick) |
| `checkbox` | `CheckboxParameterSchema` | Boolean toggle |
| `toggle` | `ToggleParameterSchema` | Boolean toggle (segmented pill style) |
| `image` | `ImageParameterSchema` | Image asset / file path picker with drop-target |
| `stepped` | `SteppedParameterSchema` | Preset numeric values + manual entry (used for Auto sizes) |
| `button` | `ButtonParameterSchema` | Action button (e.g. Export, Compile) |
| `gradient` | `GradientParameterSchema` | Editable gradient stops |
| `curve` | `CurveParameterSchema` | Editable point list (Curve node) |
| `toneCurve` | `ToneCurveParameterSchema` | Tone-curve editor with histogram (Curves filter, #508) |

The full canonical list lives in `ParameterType` in [types.ts](./types.ts).

## Categories

`NODE_CATEGORIES` is defined in `js/src/node-types/constants.ts` and re-exported from [types.ts](./types.ts).

| Category | Description |
|----------|-------------|
| `INPUT` | Source nodes (image, clipMedia, brush, color, number, boolean, text, markdown, vectorFrame, seed, spreadsheet, webpage) |
| `GENERATORS` | Create images / values from parameters (noise, gradient, solidColor, sdfShape, etc.) |
| `FILTERS` | Transform a single image (blur, colorAdjust, dropShadow, sharpen, transform, etc.) |
| `BLEND` | Combine images (blend, mask, multiBlend) |
| `3D` | Build and edit geometry, scenes and effects |
| `OUTPUT` | Sink nodes (export, publish, terminal, signal) |

## Pipeline Integration

The JS-side shim `NativePipelineEngine` uses node definitions directly when the native scheduler dispatches an executor for a dirty node:

```typescript
// In pipeline/NativePipelineEngine.ts (executor dispatcher, called from SafeJSCall):
const def = getNodeRegistry().get(type)
// Typed Promise<PortOutput[]>, but a sync return is accepted too; the native
// binding's promise-drain loop unwraps the promise before the scheduler resumes.
outputs = def.execute(params, context)
```

This means:
- `ExecutorRegistry.cpp` registers native implementations for a subset of nodes. Other nodes run their JavaScript `execute` method.
- **Automatic discovery** - the dispatcher finds executors via the node registry
- **Consistent interface** - Same NodeDefinition used for UI metadata and execution

## Versioning Node Parameters

When you need to make a **breaking change** to a node's params (rename a field, change its type, remove a field), use the per-node migration system instead of silently breaking old files:

1. **Bump `paramsVersion`** on the definition (defaults to 1 if omitted)
2. **Add `migrateParams()`** to upgrade old params to the new shape

```typescript
export const myNode: NodeDefinition<"myNodeType"> = {
    type: "myNodeType",
    // ... other fields ...

    paramsVersion: 2,

    migrateParams(fromVersion, params) {
        if (fromVersion < 2) {
            // "radius" was renamed to "blurRadius"
            params.blurRadius = params.radius ?? 5
            delete params.radius
        }
        return params
    },

    getDefaultParams() {
        return { blurRadius: 5 }
    },

    // ...
}
```

**When NOT needed:** Additive changes (new optional field with a default) don't need migration: the `{ ...defaults, ...savedParams }` merge handles them automatically.

**How it works:**
- Each node in the saved document stores its `paramsVersion`
- On load, if saved version < definition's version, `migrateParams()` runs
- `migrateParams` must handle migration from **any** older version to current
- Missing `paramsVersion` in saved data = version 1
- If `getDefaultParams()` is a curated preset (Brush opens on Pencil), also declare `getMigrationDefaults()` returning neutral params, or the load-time fill re-tunes older nodes
- **A migration that changes what a value MEANS must cover wires too.** A param driven through an aligned input port (declared, or the synthesized `in-param-<key>` every `animatable` param gets) ignores its saved value, so `migrateParams` alone leaves a wired old board looking different. Declare `migrateWiredParams(fromVersion, oldParams, migratedParams, wired)`: it returns the params to keep and, per wired key, the Math steps (`WireConverterStep`) the loader inserts on that wire. Shape (`360 - x`, `x + 180`) and Tile (`-x`) are the examples (#719, #718); pinned by `js/tests/wired-param-migration.test.tsx`

## Design Principles

1. **Single source of truth**: Each node's metadata, ports, params, and executor live in one file
2. **Self-registration**: Importing a category module automatically registers its nodes
3. **Type safety**: NodeDefinition<T> ensures params match the declared type
4. **Lazy execution**: Executors run only when the native scheduler marks a node dirty; a Frame Baker `imageOp` polls `ImageOpContext.isCancelled()` between steps
5. **Unified registry**: One registry (nodeRegistry) serves both UI and pipeline needs
