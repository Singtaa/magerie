# node-types

Pure-type module holding every node's parameter shape, the `NodeType` /
`NodeParamsMap` pair, and the `NodeCategory` enum, plus a few small runtime
values beside them.

## Layout

The types live in `types/`, split by concern because one file would pass the
max-lines cap (docs/architecture.md, "Contract files"). `index.ts` re-exports
`types/` and the two runtime files, so every `from "../node-types"` import
resolves unchanged.

- `types/index.ts`: the `NodeType` / `NodeParamsMap` pair, `NodeCategory`, and the
  cross-module data shapes (`ExportFormat`, `BlendMode`, `Layer`); re-exports the
  siblings below and `BrushRenderingMode` from the native contract
- `types/paramsFilters.ts`: Filter nodes
- `types/paramsGenerators.ts`: Generator nodes
- `types/paramsIO.ts`: Input / Output nodes, incl. the Frame (`VectorFrameParams`) state and
  Keyframes shapes (`FrameState`, `KeyChannel`, `KeyEase`, `Keyframe`, `MemberKeyTracks`)
- `types/paramsGraph.ts`: Graph (Subgraph) nodes
- `types/paramsMisc.ts`: Material and Blend nodes
- `types/paramsBrush.ts`: Brush node params (`BrushDefinition`, the persisted brush)
- `types/paramsVideo.ts`: Video node params, and the timeline track / clip model
  (`TimelineTrack`, `TimelineClip`, `SignalBinding`, `TransitionOut`, ...)
  the Video Timeline node stores
- `types/textImageParams.ts`: Text image-source node
- `types/paramsChart.ts`: Chart node
- `types/registryReader.ts`: `NodeRegistryReader`, the read-only registry contract the document layer
  migrates through (its definitions' input ports and `migrateWiredParams` included), and
  `WireConverterStep`, one Math node a wire-aware migration inserts (#719)
- `constants.ts`: `PAINT_SCOPE_CAP`, `NODE_CATEGORIES` (the list `NodeCategory` is
  drawn from), `SIGNAL_BINDABLE_PARAMS`
- `brushDefaults.ts`: `createDefaultBrushDefinition()`, the default every brush starts
  from, and the persistence-only diff (`PERSISTENCE_ONLY_BRUSH_PARAMS`, `isPersistenceOnlyDiff`)

The video params moved here from `video/` (#926 A3): they are the data a
document stores, and data-model types live in the data-model tier, below the
engine that operates on them. `video/` keeps the descriptor and the edit ops,
and its index re-exports these shapes for its callers.

Everything under `types/` is type-only: no functions, classes or values
(`scripts/check-shape-files.mjs` counts any function or class there). Its imports
are all type-only: `graph-model/`, the native contract, and `constants.ts`
for the two types drawn from a list there.

`types/index.ts` is line-capped by the `max-lines` ratchet in `js/.eslintrc.cjs`. Since
every new node adds a `NodeParamsMap` row, that cap is reached periodically:
extract the next cohesive block into a sibling in `types/` and tighten the cap in the same
commit. Do not raise it.

## Why it exists

`document/` (parameter storage + I/O) and `nodes/` (registry + executors)
historically formed a typed cycle: every node definition imported its
`*Params` interface from `document/nodeParams.ts`; `document/nodeParams.ts`
needed `NodeCategory` from `nodes/types.ts` for its runtime helpers. Closing
that loop required a `require()` workaround and produced ~90 madge-detected
cycles.

Moving the pure types here lets:
- `pipeline/` type-check graphs without depending on `document/` runtime
- `nodes/<type>/definition.ts` import its params from a module that has
  no transitive dependency on `nodes/` itself
- `document/nodeParams.ts` keep the runtime helpers (`getDefaultParams`,
  `getDisplayName`, ...) and re-export the types for back-compat

## Adding a new node param shape

1. Add the `interface XxxParams { ... }` to the relevant `types/params*.ts` sibling
   (type-only, no runtime imports). `types/index.ts` re-exports it automatically.
2. Add a row to `NodeParamsMap` in `types/index.ts` (import the interface there).
3. Author the node definition under `js/src/nodes/<category>/<name>/definition.ts`,
   importing the params type from `../../../node-types`.
4. Register it in the matching `nodes/<category>/index.ts`.
