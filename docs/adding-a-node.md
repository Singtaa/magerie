# Adding a Node Type

Recipe for adding a new node to the graph. For type changes to existing nodes, see [Migrating Node Parameters](#migrating-node-parameters) below.

## Steps

1. Create folder: `js/src/nodes/<category>/<nodeName>/`
2. Create `definition.ts` implementing `NodeDefinition` from `../types`
3. Create `index.ts` barrel exporting the definition
4. Register in category `index.ts`: `nodeRegistry.register(myNode)`
5. Add the params interface to the matching `js/src/node-types/params*.ts` sibling
   (`paramsFilters`, `paramsGenerators`, `paramsIO`, `paramsGraph`, `paramsBrush`, `paramsMisc`),
   then add a row to `NodeParamsMap` in `js/src/node-types/types/index.ts`
   - `NodeType` is derived automatically as `keyof NodeParamsMap`
   - `js/src/document/nodeParams.ts` is a pure re-export shim; nothing to add there
   - `types.ts` sits under an eslint `max-lines` ratchet that a new row can trip.
     Extract a cohesive block into a sibling and tighten the cap in the same
     commit; never raise it. See [`js/src/node-types/README.md`](../js/src/node-types/README.md).
6. **Verify sizing**: if the node has a custom renderer, dynamic ports, or non-UI params, add a size case in `calculateNodeMinSize()` in `js/src/node-graph/nodeFactory.ts`: the default only counts static ports + visible UI params, producing a collapsed node otherwise. See the `image`, `brush`, `subgraph`, `vectorFrame` cases.
7. **Native twin?** If the node gets a C++ executor (`src/core/pipeline/ExecutorRegistry.cpp`), the JS `execute()` only serves unit tests / CPU fallback. Every param must also be read natively in the same commit, pinned by an engine-level test (`js/tests/noise-native-executor.test.tsx` is the template).
8. Run `./test.sh --affected` to verify registration and type safety: a new type also runs the quick tests that walk every node (`// @census nodes`). The slower walks (`omni-menu`, `node-body-audit`, `node-stored-height`) run nightly; for a node with a custom body, run those by name first

## Where it sits (`category`, `family`)

`category` is one of `NODE_CATEGORIES` (`js/src/node-types/constants.ts`), the
Omni menu's chips. When the node is one of several close variants (Flood Fill
and its five "to ..." nodes, the Creature parts), also give it a `family` from
`NODE_FAMILIES` in the same file, and add the family there if it is new: id,
label, category. An empty search folds a family into one row that opens in
place; a search lists its nodes flat, each tagged with the family label, and
the label itself finds them ("adjustments" lists Levels and Curves). The
registry throws when a node's category differs from its family's. Leave a
node everyone reaches for (Blur, Noise, Image) out of any family: folding it
costs every user a click. That list is the only place a family name lives;
the agent catalog (`list_nodes`) reports the same label.

## Discoverability (`searchAliases`)

The Omni menu fuzzy-matches `displayName` first. When the correct name is industry
jargon the user would not type, add the words they *would*:

```typescript
displayName: "Color Key",
searchAliases: ["remove background", "green screen", "chroma key", "transparent"],
```

Alias hits score at half a `displayName` hit (`ALIAS_SCORE_FACTOR` in
`js/src/node-graph/omniSearch.ts`), so an alias can surface a node the user could
not otherwise name without ever displacing a real name match. Keep entries to
phrases someone would plausibly type; this is discoverability, not a tag cloud.

## Capabilities

Behavioral opt-ins go in the `capabilities` field on the node definition.
They replace what used to be hardcoded type-name lists scattered across
`nodeFactory.ts` / `NodeGraph.tsx` / the pipeline scheduler. See `NodeCapabilities`
in `js/src/nodes/types.ts` for the complete list and JSDoc.

```typescript
export const myNode: NodeDefinition<"myNode"> = {
    type: "myNode",
    // ...
    capabilities: {
        sideFloatingPorts: true,   // Image-style port positioning
        autoHidePorts: true,       // ports hide unless hovered/selected/wired to a node on show; a custom body calls chrome.onHover / onHoverEnd (mesh-quiet-ports.test.tsx checks every type)
        repeatedInputs: { ids: MATERIAL_PORTS, shown: 1 }, // of a run of like inputs, hover shows the first; the rest only when wired or a fitting wire is dragged
        suppressAutoHeader: true,  // body owns its own header chrome
        userSized: true,           // resizable; skip auto height-recalc
        rotates: true,             // body draws node.rotation; other types keep none
        heightFromParams: true,    // with userSized: width only; height = calculateNodeMinSize, never written by a body effect
        timeDependent: true,       // re-execute every playback tick
        hasOwnPreview: true,       // body fills its own preview area
        inputHistogram: true,      // histogram strip of the INPUT above the params (#508)
    },
}
```

Pick only the ones you actually need. Default behavior (no capabilities) gives
you: stacked top ports, always visible, auto header, auto-sized, no per-tick
re-execution, auto preview offset for image- or material-output generator/
filter/blend nodes (material outputs preview their albedo channel). An image
output that reads badly as itself (a data field with a near-clear alpha) can
carry its own `preview` image, which the body shows instead; the output owns
it (Path: `js/src/nodes/filters/path/definition.ts`).

A code node (a source editor for a body, ports declared in the source) sets
`codeSource`, a `CodeSourceSpec`: its editor `language`, the `parse` that turns
source into ports and errors, an optional compile `probe`, and
`dynamicOutputs` when declared outputs replace the static ones. The board,
the pipeline sync, MCP and fit-to-content all ask `getCodeSource(type)`
(`nodes/registry.ts`); nothing lists the code node types.

Inputs that grow as they are wired (the Scene's Objects, the Skeleton's
Meshes, Multi-Blend's Layers, Switch's Inputs) set
`growingInputs: { param, prefix | ids, max, always? }`: inputs `<prefix>1` to
`<prefix><max>`, or `ids` in order (Switch's `in-a` to `in-d`). The first
`always` (default 1) show from the start; each later input n is declared with
`visibleWhen: { param, min: n }` (the registry refuses any other shape, and a
count that is also a parameter). `param` is a hidden count, absent while it is
`always`. The graph reducer (`applyGraphAction`) keeps it one past the highest
wired input in the same step as the wire, so undo and redo bring back the wire
and the count together; a write to the count (a script's, an old extension's)
takes what the wires ask for instead, and an added node gets its count from its
wires. Every load path sets the counts from the saved wires
(`document/growingInputCounts.ts`). A board drag reaches only the shown spare,
and a script or MCP wire may name any input up to `max` (past it, the wire is
refused in words). A slider that picks among the inputs sets
`maxShownInputs` and tops out at the ones shown (Switch's Selection). A node
with two families that grow apart (an Effect's Textures and Frames) gives a
list of specs, one count param each (`EFFECT_GROWING_INPUTS`). Read it through
`growingInputsChangeOf` (`nodes/registry.ts`; one change per family), never by
node type.

If you find yourself wanting a behavior that isn't covered by an existing
capability (and you're tempted to grep for a node-type string list), that's
a sign a new capability flag should be added rather than another scattered
special case.

## Drivable numeric params (`animatable: true`, #465 K0)

Flag a `slider` / `number` param with `animatable: true` and the registry
synthesizes an `in-param-<key>` numeric input port aligned with the param row
(`withAnimatableParamPorts` in `js/src/nodes/registry.ts`). When wired, the
upstream value DRIVES the param: the native scheduler merges it into the
request's `paramsJson` at dispatch prep (`MergeParamDrivingInputs` in
`src/core/pipeline/PipelineDrivenParams.cpp`, called from `Pipeline.cpp`), so **both** executor kinds: native
`ExecutorRegistry` executors and JS `execute()`: see the driven value with
zero executor changes. The control renders read-only showing the driven value
(handle hidden, drag/edit inert); unwiring restores the static param. Cache
correctness is automatic (a driven param is an input; entry versions re-key
the downstream).

Rules:

- The flag is the whole opt-in: do NOT also hand-declare a port. A number
  input on a param row is always `in-param-<key>`, so no executor reads a
  driving port by name (`js/tests/port-param-ids.test.tsx` holds every
  node to it). A port declared in the list keeps its place there (port order
  is contract) and the synthesizer mints no second one: the 16 that once had
  ids of their own (Noise's `in-scale`, Math's `in-a`, on 7 nodes) are
  declared so, each with its old id in `formerIds` for saved boards.
- An input on a param row (`alignWithParam`) draws as a diamond, and must
  drive that row: a number, or text into a text param (Text Image's text
  input). An input that drives no row goes in the ports section, a circle
  (Multi-Blend's layers). `js/tests/port-diamonds.test.tsx` holds every node
  to it.
- Never mint an `in-param-*` port id by hand: the prefix IS the
  cross-boundary driving contract.
- Animatable params can fold into a group. Their ports follow the header as
  described under [collapsible parameter groups](#collapsible-parameter-groups).

Pinned by `js/tests/param-driven-ports.test.tsx` (output-measuring e2e
through both executor kinds).

## Randomness: the `seed` param and the graph Seed

A node that uses randomness has ONE param keyed `seed` (`number` or
`slider`, whole numbers), top-level, above any collapsible group. That is
all it declares: the registry gives it the Seed input (`in-seed`,
`SEED_INPUT_PORT_ID` in `js/src/nodes/types.ts`) on the Seed row. A wired
number ADDS to the node's own Seed instead of replacing it, merged
natively (`MergeParamDrivingInputs`), so the executor reads `params.seed`
already summed and needs no code for it. One Number node wired into every
Seed rolls the whole graph again, and each node keeps apart from the others
by its own Seed; the row stays editable while wired. Read the seed from
`params.seed` only (never a second random source), so the same Seed always
draws the same picture. Pinned by `js/tests/graph-seed.test.tsx`.

## Collapsible parameter groups

Nodes with more than ~8 parameters should fold the non-essential ones so the
node spawns at a sane height. Tag params with `group: "Jitter"` etc. and list
the groups in `parameterGroups` on the definition:

```typescript
parameters: {
    count: { ... },                              // primary: always visible
    radialJitter: { ..., group: "Jitter" },      // folded behind a header
    // ...
},
parameterGroups: {
    Jitter: { collapsed: true },   // collapsible section, folded at spawn
    Output: { collapsed: true },
},
```

Groups listed in `parameterGroups` render as collapsible chevron headers
(the `NodeSectionHeader` shell): click toggles, Alt-click solos the section,
and a small accent dot marks a folded section holding non-default values.
Groups NOT listed keep the flat always-visible label. Fold state is transient
UI state; `calculateNodeMinSize` counts a default-collapsed group as one
header row, which is what keeps the spawn height sane.

Authoring rules (dev builds warn via `validateParameterGroups`):

- A group's params must be contiguous in `parameters` order.
- Aligned ports sit on their control rows while the group is open. While the
  group is folded, its header holds the ports in parameter order and grows to
  fit when needed. Existing wires follow the ports as the group folds.
- `visibleWhen` params that reveal contextually (e.g. SDF Shape's per-shape
  geometry) should stay primary: `visibleWhen` is already their fold.

Reference: `generators/splatterCircular/definition.ts` (4 primary + 4 groups);
tests in `js/tests/node-param-groups.test.tsx`.

## Keys while selected (`keyTable`)

A node that takes keys while selected declares them in a data-only `keys.ts`
beside its definition (type imports only), never as a `useShortcut` in its
component. The definition sets `keyTable` from it:

```ts
// keys.ts
export const keyTable: NodeKeyTable = {
    name: "Flipbook",
    keys: [
        { command: "flipbook.addFrame", chord: "N", label: "Add frame", repeat: false },
        { command: "flipbook.play", chord: "Enter", label: "Play or pause", repeat: false },
    ],
}
```

A key on a chord the board already takes (N is the Path tool,
`[` `]` the brush size) shadows it while the node is selected: the
`key-overlaps` gate fails until `scripts/key-overlaps.json` says why
(`node scripts/check-key-overlaps.mjs --list` shows each overlap).

Each key is a command in the one registry, in the `node:<type>` scope: the
Shortcuts page lists it under "<name>, while selected", the user can remap it unless it is
`fixed`, and it runs on every selected node of the type unless
`fanOut: false`. An animation node marks its play key `spaceTap: true`, and
a Space tap on the board runs it too. The component pushes the scope and binds each handler:

```tsx
useScope("node:flipbook", isSelected)
useNodeKey("flipbook", "flipbook.addFrame", addFrame, { enabled: isSelected })
```

Rules: `js/src/keybindings/README.md` (scopes, bound commands); pinned by
`js/tests/node-key-declarations.test.tsx`.

## Picture size: draw at `drawSize`, not `params.width`

A generator draws at `drawSize(params, context)` (`nodes/_drawSize.ts`), never at `params.width` / `params.height` directly: its own Width and Height times the board's Working Size (Full, Half, Quarter, Eighth; `js/src/pipeline/README.md` § Working Size), else the size the scheduler resolved. A native twin does the same (`DrawSize` in ExecutorRegistry.cpp). Work sized by something other than the picture (a grid of mesh cells, a sample count) multiplies by `context.workingScale`. A filter follows its input and needs nothing.

## Sizing semantics

- `definition.width/height`: creation default (size on first drop)
- `definition.minWidth/minHeight` (optional): resize floor; bypasses global `MIN_NODE_WIDTH`/`MIN_NODE_HEIGHT`
- When `minWidth/minHeight` unset, creation default doubles as the floor

Example: Image node creates at 240×240, shrinks to 64×64.

## File map

| File | Purpose |
|------|---------|
| `js/src/nodes/<category>/<nodeName>/definition.ts` | Node logic (execute, params, ports, **capabilities**) |
| `js/src/nodes/<category>/index.ts` | Registration via `nodeRegistry.register()` |
| `js/src/node-types/params*.ts` | The `XxxParams` interface for the node |
| `js/src/node-types/types/index.ts` | `NodeParamsMap` row (adds to `NodeType` union); line-capped |
| `js/src/nodes/types.ts` | `NodeDefinition` + `NodeCapabilities` interfaces (shape file) |
| `js/src/node-graph/portPosition.ts` | Shared port-position math: capability-aware |

## Renaming a port (`formerIds`)

A wire names its ports by id, and saved boards, packages, scripts and agents all
hold those ids, so a port keeps its id. When one must change, list the old ids
on the port: `{ id: "in-strength", formerIds: ["in-amount"], ... }`. Then:

- a saved wire moves to the id now on load: a document, the sidecars inside it
  (`document/formerPortIds.ts`, from `mage-format/convert.ts`), and a package
  (`importPackage`: the clipboard, a drop, the library);
- a `graph_action` addConnection (and so a script's `board.connect`),
  `read_output` and `picture` accept a former id (`nodePortId`).
- a stored hash (a bake's, a fed render's, a Frame's) signs the port by its
  first id (`signingPortId`, `video/graphHash.ts`): a rename is not an edit, so
  a bake saved before it opens fresh. List the ids oldest first.

A former id names one port forever: the registry refuses one that is any
port's id now, or one that two ports claim. Labels (`name`) are free to change.
A rename that native code reads (an executor's port literal) changes there in
the same commit; the `nxp` gate (`scripts/check-native-executor-params.mjs`)
fails on a drift. Pinned by `js/tests/port-former-ids.test.tsx`.

## Folding a node into another (`formerTypes`)

When one node does everything another did (Composite was Multi-Blend at
Normal 100%), the other can go. The survivor lists it, with how its ports and
params map, so the picture stays the same:

```ts
formerTypes: {
    composite: {
        ports: { "in-base": "in-layer1", "in-layer1": "in-layer2" },  // bare ids that moved
        params: saved => ({}),  // the survivor's params; its defaults fill the rest
    },
},
```

Then, with the old definition deleted:

- a saved node loads as the survivor, its wires on the new ids, its params
  mapped at the survivor's current `paramsVersion`, with a load warning: a
  document, its sidecars (`document/formerNodeTypes.ts`, first in
  `mage-format/convert.ts`) and a package (`importPackage`);
- a `graph_action` addNode naming the old type adds the survivor and warns,
  naming the port moves; a later connect to an old port id fails as any
  unknown port does.

A former type names one removed node forever: the registry refuses one that
is a type now, or one that two survivors claim. No schema bump: the fold
runs on every load. Prove each fold with a test that opens a board saved with
the old node and compares its picture (`js/tests/former-node-types.test.tsx`).
Keep the old name in `searchAliases` so the Omni menu still finds it.

## Migrating Node Parameters

When renaming, removing, or changing the type of a node's params:

1. Bump `paramsVersion` on the `NodeDefinition` (defaults to 1)
2. Add `migrateParams(fromVersion, params)` to transform old → new shape
3. Additive changes (new optional field) don't need migration: `{ ...defaults, ...saved }` handles them

```typescript
paramsVersion: 2,
migrateParams(fromVersion, params) {
    if (fromVersion < 2) { params.blurRadius = params.radius ?? 5; delete params.radius }
    return params
},
```

Stored per-node in the `.mage` manifest. Missing/unset = version 1. Unknown node types are preserved with `_unknownType: true` and keep their stored ports, size and `paramsVersion` (#615), so a re-save loses no data.

**The version itself must survive a build that lacks the type**, or "missing = version 1" turns a re-save into a corruption: the next build to open it re-runs the whole migration chain over already-current params, and the destructive early steps (brush v1 → v2 rewrites `sizeMin`/`sizeMax` from a field current params don't have) overwrite real values. Save therefore reads the registry first and the node's own stored version second: `graphToDocumentGraph` and `packageNode` both use that precedence, and the load side carries `paramsVersion` onto the runtime `GraphNode` only for types the registry can't resolve. Pinned by `js/tests/node-state-persistence.test.tsx` (#607).
