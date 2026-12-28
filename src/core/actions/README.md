# ActionLog (native)

Native unified undo/redo journal. Exposes `magerie.actionLog.*` via
`ActionLogBindings`. **Production callers go through this ledger**:
the JS `ActionLog` class (in `js/src/actions/ActionLog.ts`) is a thin
wrapper that delegates storage / cursor / retention / merge slot to
the native handle here and keeps an id-keyed map of JS `Action`
objects for `apply` / `revert` / `onEvict` callback dispatch.

## Status

| Phase | Scope | Status |
|-------|-------|--------|
| **A0** | Design draft: `ActionLog.h` + `magerie.actionLog.*` binding shape. Define record shape, event kinds, retention rules, subscription model. | ✅ |
| **A1** | Native ledger: append, undo, redo, cursor, scope caps, merge, eviction. Single `onChange` subscription. Records are opaque payloads; **JS still owns `apply` / `revert` / `onEvict` / `canMerge` / `merge` semantics**: actions are keyed by id and the JS wrapper invokes callbacks from event handlers. | ✅ |
| **A2** | Graph-scope dispatch (graph actions route through native GraphCore mutations on replay). | ⏳ (deferred: current snapshot-based replay is fine for today's graph sizes; granular dispatch is a perf optimization with marginal value) |
| **A3** | Paint-scope dispatch (per-Canvas history). | ✅: `buildPaintAction` (`js/src/node-graph/hooks/useImageLayerSession.tsx`, `usePaintingLayerOps.ts`) routes Cmd+Z on a paint stroke through the native session's `undo()/redo()`; the native canvas history (#135 N4 / #138) is the source of truth. |
| **A4** | Timelapse Recorder hook (subscribes to `onChange`). | Superseded: timelapse recording lives native in `src/core/canvas/CanvasRecorder.{h,cpp}` (#458/#461) and hooks pixel mutations directly; no ActionLog subscriber was needed. The JS wrapper's `subscribe` remains available. |
| **A5** | Production swap: `useGraphActions` returns the native-backed ActionLog. | ✅ (#143 A5 shipped; the JS-only ActionLog was retired in a cleanup commit) |

## Why The Model Lives Native

The ActionLog is the journal every model write should flow through:
graph edits, paint strokes, V-drag transfers, lasso ops. Once the
model lives native (canvas via #135, graph via #142), keeping the
journal in JS forces every commit to round-trip through the scripting
VM and gives the Timelapse recorder/replay system two systems of
record to reconcile.

Issue #143 (closed) absorbed the remaining graph + V-drag + lasso scopes
and unifies the journal, so `canUndo` / `canRedo` / `getLabel` /
`undo` / `redo` have a single native answer regardless of scope, and
the Timelapse `Recorder` can subscribe to native commits instead of
bridging JS event listeners.

The journal is **not gesture-rate** (append fires on stroke-end /
Cmd+Z, not per-dab), so the migration is motivated by coherence with
the rest of the native model, not perf.

## Boundary Design

- **Native owns the ledger**: records (id/scope/kind/label/
  timestamp/oneShot), cursor, retention caps, merge slot. Single
  source of truth for the storage half.
- **JS owns the action semantics**: `apply` / `revert` / `onEvict`
  / `canMerge` / `merge` are JS closures held in a `Map<actionId,
  Action>` on the JS-side wrapper. JS responds to native events by
  looking up the action and invoking its callbacks.
- **Merge is caller-precomputed**: when JS detects mergeable
  actions (same scope, `prev.canMerge(next) === true`), it calls
  `prev.merge(next)` to build the merged record, then passes both
  `append(next, { merge: true, mergedRecord })` to the ledger. The
  ledger atomically replaces the previous slot and emits a `Merged`
  event with both ids; consumers (and the JS map) drop the original
  slot's action and add the merged one.

## API Boundaries (committed in A0)

| Responsibility | Owner |
|----------------|-------|
| Action record storage + cursor | Native |
| Per-scope retention enforcement | Native |
| Merge-slot replacement (caller-precomputed merge result) | Native |
| Eviction event emission | Native |
| Action `apply` / `revert` closures | JS |
| `onEvict` resource cleanup (GPU snapshot release, etc.) | JS (subscribed via event) |
| `canMerge` / `merge` decision | JS (pre-`Append`) |

## Module Shape

- **`ActionLog.h`**: public class declaration + sub-types
  (`ActionRecord`, `ActionLogState`, `ActionLogEvent`, `AppendOptions`,
  `EvictReason`, `ActionLogEventKind`). PIMPL'd.
- **`ActionLog.cpp`**: implementation. Owns `ActionLogImpl` with
  action vector + cursor + scope caps + onChange callback.
- **`bindings/ActionLogBindings.{h,cpp}`** (in
  `src/core/scripting/bindings/`): exposes `magerie.actionLog.*` to JS.
  Mirrors `GraphBindings.cpp` style (shared prototype, `_logId`
  private property, registry lookup at method dispatch).

## Design Decisions (resolved during A0)

1. **Records are opaque payloads.** Native does not store JS
   callbacks; JS keeps an `actionId → Action` map. Eliminates
   SafeJSCall reentry from inside ledger mutations and decouples
   the ledger from QuickJS entirely. Matches the GraphCore design
   (params stored as opaque JSON strings).

2. **Caller-provided ids.** JS generates action UUIDs. Same rationale
   as GraphCore: keeps round-trip identity stable and avoids native↔
   JS id reconciliation. Empty id is rejected on `Append`.

3. **Caller-precomputed merge.** The native ledger does not invoke
   JS `canMerge` / `merge`: JS handles those before calling
   `Append({ merge: true, mergedRecord })`. The trade-off: a tiny
   extra round-trip in the merge path (already cold relative to
   the input-to-commit latency) buys an entirely callback-free
   ledger. Considered the alternative of `SafeJSCall`-based merge
   queries from inside `Append`; rejected to keep this layer
   QuickJS-independent.

4. **Single `OnChange` callback per handle.** Mirrors GraphCore;
   consumers dispatch on `event.kind`. Adding per-kind callbacks
   later is non-breaking.

5. **Per-scope retention caps with `graph=100, default=20`.** (`kDefaultGraphCap` /
   `kDefaultNodeCap` in `ActionLog.cpp`). Configurable
   per-log via `SetScopeCap` / `SetDefaultScopeCap`.

6. **Eviction returns ids, not records, to JS callers.** Truncation
   methods (`Truncate`, `TruncateScopeAfter`, `DropScope`) return
   `std::vector<ActionId>`. JS uses those ids to look up the
   corresponding `Action` objects in its map and run `onEvict`. The
   `OnChange(Evicted)` event also carries the id, redundantly: both
   paths exist because `dropScope` is typically batch (avoid N event
   round-trips per call) while ad-hoc cap evictions during `Append`
   surface via the event stream.

7. **`Clear` emits per-action `Evicted` events plus a single
   `Cleared` event.** The JS wrapper uses the `Evicted` events to
   run per-action `onEvict`, then resets its action map on `Cleared`.

## Cross-Cutting

- **JSRuntime.** Borrowed by the binding layer; this header is
  QuickJS-free.
- **App ownership.** `ActionLogRegistry` is held by `App` next to
  `GraphRegistry` / `CanvasRegistry`. App owns the lifetime.
- **Subscriptions.** Single `OnChange` callback per log (JS's); consumers
  dispatch on `event.kind`. Callbacks fire synchronously inside mutators.
  One native observer for every log (`ActionLogRegistry::SetObserver`,
  GraphRegistry's shape) runs first: Record Mode's take listens there.

## Rules

- ActionLog does NOT inspect record contents: opaque payload.
- ActionLog does NOT call back into JS (the binding layer's
  `OnChange` wrapper uses `SafeJSCall`; the ledger itself is plain
  C++).
- Caller (JS) generates action ids and decides merge eligibility
  before calling `Append`.
- Eviction policies are deterministic and visible via the
  `OnChange(Evicted)` event so JS can run per-action cleanup.
