# actions/: unified undo/redo log

One global, append-only sequence of `Action` records. Replaces the prior
fragmented stacks (`useGraphHistory.undoStack`, `paintUndoStackRef`,
`vDragUndoStackRef`, `CommandHistory.undoStack`).

## Files

- `types.ts` - `Action` (incl. `oneShot`, `canvasHistoryCost`, `onEvict`, `canMerge` / `merge`), `Scope`, `ActionLogState`, `ActionLogEvent`, `ActionLogListener`, `ActionLogConfig`, `AppendOptions`.
- `kinds.ts` - `ACTION_KINDS`, every `ActionKind`.
- `ActionLog.ts` - the log itself (append, undo, redo, retention, events, `getActionsByScope`, `setScopeCap`, `dropScope`, `clear`, levels: `setLevelSource`, `levelOf`, `peekUndo`, `peekRedo`, `sameLevel`; `runAsOneStep`; `appendedBy`, the entry a call appended; the save point: `markSavePoint`, `isAtSavePoint`, `invalidateSavePoint`). Storage, cursor, retention, and merge live native via `magerie.actionLog.*` (#143 A0-A1, A5; declarations in `js/src/magerie-actionlog.d.ts`). JS owns the per-`Action` callbacks (`apply` / `revert` / `onEvict` / `canMerge` / `merge`) via an id-keyed map.

## Model

- A document owns one `ActionLog` instance.
- Every undoable operation appends one `Action` (graph edits, paint
  strokes, layer ops, V-tool pixel drags). The caller has already
  applied the side effects when it appends.
- A single global cursor walks the log on `undo`/`redo`. There is no
  per-subsystem priority: Cmd+Z reverts the most recently appended
  action, regardless of scope.
- Actions tagged `scope: "graph"` are redoable (their `apply()` reruns
  the snapshot swap). Actions tagged `scope: "node:<id>"` (paint,
  V-drag) are redoable too: their `apply()` re-runs the native history
  step (`NativeStrokeSession.redo()` via `buildPaintAction`). `oneShot`
  exists for actions whose redo state cannot be kept; no current
  producer sets it.
- `runAsOneStep(fn)`: every action appended while `fn` runs, in any scope,
  is one step: one `undo` reverts them all and one `redo` re-applies them
  all. Each keeps its own scope, so per-node history is unchanged. The
  keybinding provider wraps a fanned-out key in it (a Flipbook key on three
  selected Flipbooks is one Cmd+Z). A nested call joins the outer step.
- `runAsOneStepOrNone(label, fn)`: the same step, all or nothing. Undo and
  Redo show `label` for it, whatever its actions are called. If `fn` throws,
  every action it appended is reverted, newest first, and dropped from the
  log (`takeBack`), so no Redo brings half of it back and the save point
  stands. Then the log emits `takenBack` with the actions it reverted: a
  graph step's revert moves the graph behind the board's onAction, as an
  undo does, so the app resets on it (`app/useUndoRedoGraphReset.ts`;
  `js/tests/run-rollback-board.test.tsx`). A build script's run is one
  (`js/src/mcp/runScript.ts`), and an extension command's.
- `runAsOneStepOrNoneMade(label, fn)`: the same, and whether `fn` appended
  anything: a run whose calls changed nothing (a param set to the value it
  holds) made no step, and its answer says so (`undoSteps: 0`).

## Scope tagging

```ts
type Scope = "graph" | `node:${string}`
```

The per-Image-node history scrubber calls `getActionsByScope("node:<id>")`
for its filtered timeline. The scope split has crystallized as:

- `"graph"`: every action that mutates **graph topology** (add/remove/
  move nodes, connect/disconnect, non-layer param changes) plus
  **lasso selection state** (Cmd+D / lasso-create / invert /
  add+subtract: the `lasso-change` kind, #151 follow-up).
- `"node:<id>"`: every action that mutates **pixel data** on a
  specific Image node: paint strokes (`paint-stroke`), layer ops
  (`layer-op`, #151 Phase 2), V-drag commits (`v-drag`).

The per-Image-node scrubber only walks `node:<id>`-scope entries, so
graph topology + lasso selection state never replay during scrub-
playback. `handleHistoryScrub` (`useImageLayerSession`) also runs a final
`setLassoSelection(null)` after its walk to suppress any selection
state that briefly restored as a side effect of the global cursor
moving past a `lasso-change` entry on the way to a node-scope target.

V-drag's selection restoration is the one place where graph-state
(lasso) and node-state (pixels) are coupled in one action: by design,
so a single Cmd+Z after a V-drag brings BOTH pixels and the pre-move
selection back. The scrubber's final clear handles the playback case.

## Levels (#823)

Every action records the level it was made at: the subgraph path, outermost
first, of the board on screen when it was appended (`[]` is the Main Board).
The App sets the source (`setLevelSource`, through `useGraphHistory`'s
`getLevel`, from the subgraph path); `levelOf(action)` reads it back, and
`peekUndo()` / `peekRedo()` name the next step without walking it, so a
walk goes to that step's level first (app/useHistoryWalk: Cmd+Z, Cmd+Shift+Z,
MCP undo_redo); the History scrub stops at a step from another level. Only a
document switch empties the log; navigation keeps it. A merge never joins two
levels.

The log outlives the board: the keyed NodeGraph remounts under it. So a step's
`apply` / `revert` must not close over the mount that made it (that mount's
session map is cleared at unmount and its setters go dead). A producer binds
what its steps act on to the log with `useLogBound` (node-graph/hooks) and the
step reads it when it is applied, reaching the board mounted then; a paint
session not on that board yet is adopted through `resolveSession`. Pinned per
kind by `js/tests/history-remount.test.tsx`, whose table fails until a new
kind has a row.

## Save point (#823)

The document's save point is a history position, kept by the log: the action
on top of the undo stack at the last save (`markSavePoint`), or none. The
document is at its saved state while that action is on top again
(`isAtSavePoint`). No write
outside the history moves it, so a level change cannot either. It becomes
unreachable, so the document stays unsaved until the next save, when:

- an action made after the save leaves the log while it may be applied (a
  scope cap, a truncate, a drop); a redo-branch discard or a one-shot drop
  takes only unapplied steps and leaves it;
- a quiet write that is content runs (`invalidateSavePoint`, through
  `setGraphQuietly(g, { preserveSavePoint: false })`).

A merge into the saved action replaces it, so that position is gone too.

## Retention

Per-scope caps. Defaults: `{ graph: 100 }`, anything else: 20 (native
`kDefaultNodeCap` in `src/core/actions/ActionLog.cpp`). When a scope
exceeds its cap on append, the oldest action of that scope is evicted
(its `onEvict(reason)` runs first for resource cleanup; `reason` is the
native `EvictReason`, `"capacity"` for the cap). Image-node and flipbook
paint scopes are uncapped (`useImageLayerSession` sets `PAINT_SCOPE_CAP`,
#766): the native history tiers' shared budget bounds paint undo, and when
it drops a canvas's oldest steps the session drops the matching actions
(`onAfterAppend`). A paint action evicted for capacity still trims its own
canvas entries by serial, so a capped paint scope would stay consistent.

`apply()` / `revert()` may return `false`: the action could not follow
(its canvas no longer holds the snapshot) and changed nothing. The log
then drops it with the older (revert) or newer (apply) actions of its
scope and leaves the cursor on the pixels. `onAfterAppend(listener)`
runs after an append has fully landed, outside the native mutation, so a
listener may truncate (the Image-node reconcile uses it).

`Action.canvasHistoryCost` counts how many native canvas paint-history
entries an action's revert/apply consumes; the scrubber sums it to clamp
the reachable range to the canvas's restorable pixel window. An op that
pushes one native entry per layer (image flip, fill all layers) builds its
action with `buildPaintAction(..., nativeSteps)`, which walks that many
entries and costs that many, so one undo restores every layer it changed.

## Action kinds (`Action.kind`)

`Action.kind` is the `ActionKind` union (`types.ts`); `ACTION_KINDS` (`kinds.ts`) lists it, held to the union by the compiler. A producer with a new kind adds it to both, and the remount table in `history-remount.test.tsx` fails until it lists the kind too (#823).

| `kind` | Scope | Source | Notes |
|---|---|---|---|
| `graph-snapshot` | `graph` | `useGraphHistory.updateGraph` | Before/after `Graph` snapshots; `apply`/`revert` restore via `setGraph`. |
| `paint-stroke` | `node:<id>` | `buildPaintAction` (`usePaintingLayerOps`, called from `usePainting`) | Walks the canvas undo/redo stacks; refuses (returns `false`) when the canvas no longer holds its entries; on capacity eviction trims its entries by serial (#766). |
| `paint-group` | `node:<id>` | `usePaintGroup` (#524) | Folds a run of engine strokes (polygon fill, split polylines) into ONE undo entry. |
| `layer-op` | `node:<id>` | `buildLayerOpAction` (`usePaintingLayerOps`, #151 Phase 2) | Layer snapshot (before/after); apply/revert push to native via `syncNativeLayersForNode` + emit `layerOp` to update canonical graph. Supports a merge slot (same kind and `mergeKey`, e.g. `setOpacity:<layer>`) - used by opacity slider. |
| `v-drag` | `node:<id>` | `recordVDragUndo` (`useVDragUndo`) | Pixel-layer swaps; couples with lasso selection restore in apply/revert. |
| `lasso-change` | `graph` | `recordLassoChange` in NodeGraph (#151 follow-up) | Pure selection state mutation (Cmd+D / create / invert / add+subtract). |
| `image-flipH`, `image-flipV`, `image-fill`, `image-rotate90`, `image-resize`, `image-crop`, `image-contentAwareFill` | `node:<id>` | `handleImageAction` (`usePaintingImageActions`) | Wraps the native paint-history swap with the image action label. |
| `flipbook-frame-op` | `node:<id>` | `useFlipbookFrames` | Flipbook frame-list edits (forward/backward closures). |
| `color-drop` | `node:<id>` | `usePaintingColorDrop` (`buildPaintAction`) | Color Drop tool flood fill of the active layer; wraps the native paint-history swap. |
| `action-bar-slot` | `graph` | `useActionBarSession.recordSlotEdit` | One Action Bar slot edit (assign / add / drop / Clear); writes the bar of the board mounted when applied (#823). |
| `layer-move` | `node:<id>` | `useLayerContentDrag` (`buildPaintAction`) | A layer's content dragged on the canvas. |
| `sheet-edit` | `node:<id>` | `spreadsheet/sheetHistory.ts` | Workbook edits |
| `mesh-edit` | `node:<id>` | `node-graph/mesh/meshHistory.ts` | Mesh edits |
| `scene-edit` | `node:<id>` | `scene-editor/sceneOpStep.ts` | Scene edits |
| `effect-edit` | `node:<id>` | `node-graph/effect/effectOpStep.ts` | Effect edits |

## What this replaces

- `js/src/commands/CommandHistory.ts`: graph-side stack, deleted.
  `CommandRegistry` and `CommandProvider` remain: those are dispatch
  concerns, not undo.
- `js/src/node-graph/hooks/useGraphHistory.ts` (`undoStack`/`redoStack`
  internals): now wraps an `ActionLog`. Public API unchanged.
- `js/src/node-graph/hooks/usePainting.ts` (`paintUndoStackRef`): paint
  strokes now append actions to the log. The `paintUndo`
  function and the `dispatchGraphUndo` priority router are removed.
- `js/src/node-graph/NodeGraph.tsx` (`vDragUndoStackRef`): V-drag
  commits append actions to the log.
