#pragma once

// ActionLog — the native unified undo/redo journal.
//
// **Status: A0–A1 (storage-only). Production callers still use the JS
// ActionLog** (`js/src/actions/ActionLog.ts`). When the JS wrapper is
// switched over (#143 A5), every model-level write — graph edit, paint
// stroke, layer op, V-drag, lasso — flows through this ledger.
//
// A1 boundary: native owns the journal *records* (id, scope, kind,
// label, timestamp, oneShot, optional payload JSON) plus the cursor,
// retention caps, and merge slot. **JS still owns `apply` / `revert` /
// `onEvict` / `canMerge` / `merge` semantics** — actions are opaque
// payloads here; the JS wrapper keeps an id→callbacks map and invokes
// them in response to events emitted by this ledger. The native ledger
// never reaches across the boundary to call JS code, so it does not
// depend on QuickJS at all (the binding layer does).
//
// Threading: all public methods are main-thread. Mutation rate is
// bounded by user input (paint strokes, Cmd+Z, gesture commits) — no
// gesture-rate writes. No worker-thread access is supported.
//
// Ownership: `ActionLogRegistry` (owned by App) holds the
// `std::unique_ptr<ActionLog>`. JS receives an opaque handle id and
// never owns the underlying object directly. Handles survive JS hot
// reload — the registry outlives the QuickJS VM.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

class ActionLogImpl;

using ActionLogId = std::string;
using ActionId    = std::string;
using ActionScope = std::string;  // "graph" | "node:<id>"

// One record in the log. Mirrors the small JS-side `Action` interface
// (`js/src/actions/types.ts`) minus the callback fields — those stay
// on the JS Action object. The id is the join key between the two.
struct ActionRecord {
    ActionId    id;
    ActionScope scope;
    std::string kind;       // "graph-snapshot", "paint-stroke", ...
    std::string label;      // shown in undo menu, history panel
    double      timestamp = 0.0;  // wall-clock ms (JS Date.now())
    // True if this action is dropped after its first revert rather
    // than moving to redo land (paint strokes — `engine.undo()` can't
    // accurately re-apply). Default false.
    bool oneShot = false;
};

// Why an action was dropped from the log — surfaced on `ActionLogEvent`
// so consumers (Timelapse Recorder in A4, the JS wrapper's onEvict
// lookup) can branch on cause.
enum class EvictReason : uint8_t {
    Capacity,      // scope retention cap exceeded
    Truncate,      // `Truncate` / `TruncateScopeAfter` predicate match
    DropScope,     // `DropScope` clear-all-for-scope
    Clear,         // `Clear` wholesale reset
    RedoDiscard,   // new `Append` while cursor sits below `actions.size()`
    OneShot,       // `Undo` of a `oneShot` action
};

// Event payload for `OnChange` subscriptions. One callback per handle —
// consumers dispatch on `kind`. Per-kind callbacks are not exposed
// because the JS wrapper's `subscribe` API is also single-callback.
enum class ActionLogEventKind : uint8_t {
    Appended,       // `actionId` populated
    Undone,         // `actionId` populated
    Redone,         // `actionId` populated
    Evicted,        // `actionId` + `evictReason` populated
    Merged,         // `actionId` is the merged slot's new id, `mergedFromId` the appended one
    StateChanged,   // canUndo/canRedo/cursor/etc. shifted (always emitted with other events)
    Cleared,        // wholesale clear; followed by StateChanged
};

struct ActionLogEvent {
    ActionLogEventKind kind = ActionLogEventKind::StateChanged;
    ActionId           actionId;       // empty for Cleared / StateChanged
    std::optional<EvictReason> evictReason;
    ActionId           mergedFromId;   // only on Merged
};

// Snapshot of the visible state — used by the JS wrapper to drive UI
// reactivity. Built lazily; consumers don't poll, they subscribe.
struct ActionLogState {
    bool        canUndo  = false;
    bool        canRedo  = false;
    std::string undoLabel;
    std::string redoLabel;
    size_t      undoCount = 0;
    size_t      redoCount = 0;
};

// Options for `Append`. Mirrors `AppendOptions` in the JS types.
struct AppendOptions {
    // If true and the previous action's scope matches the new one,
    // the caller is expected to have ALREADY checked
    // `canMerge(prev, new)` JS-side and to have computed the merged
    // record. `mergedRecord` is then required and replaces the
    // previous slot atomically. (Why caller-precomputed: the merge
    // logic is JS-side closure state that the native ledger can't
    // reach across the boundary to invoke.)
    bool merge = false;
    // Only consulted when `merge` is true. The new merged action
    // record that takes the previous slot's place. The original
    // `Append` action is dropped (no event — the Merged event carries
    // both ids).
    std::optional<ActionRecord> mergedRecord;
};

// The ledger. One per `ActionLogId` in the registry; in production
// there is a single `root` log (matching the singleton JS ActionLog).
// Sub-logs are reserved for tests and future multi-document scoping.
class ActionLog {
public:
    static std::unique_ptr<ActionLog> Create(const ActionLogId& id);
    ~ActionLog();
    ActionLog(const ActionLog&) = delete;
    ActionLog& operator=(const ActionLog&) = delete;

    const ActionLogId& Id() const;

    // Append / Undo / Redo
    // Append a new action. Redo land (any actions past the cursor) is
    // discarded first — same behavior as the JS impl. Returns false on
    // invalid input (empty id, scope, or merge w/o mergedRecord).
    bool Append(const ActionRecord& action, const AppendOptions& opts = {});

    // Revert the most recently applied action. Returns the reverted
    // record's id (empty string if nothing to undo). For `oneShot`
    // actions, the record is also dropped (Evicted event with
    // `EvictReason::OneShot`).
    ActionId Undo();

    // Re-apply the most recently reverted action (advance cursor).
    // Returns the redone record's id (empty if redo land is empty).
    ActionId Redo();

    bool CanUndo() const;
    bool CanRedo() const;
    size_t Cursor() const;
    size_t Size() const;

    // Lookup record by id. Returns null when the id is unknown. The
    // returned pointer is valid only until the next mutation.
    const ActionRecord* Get(const ActionId& id) const;

    // The record at the front of the undo half (cursor - 1) or the
    // redo half (cursor), or nullptr when empty.
    const ActionRecord* UndoTop() const;
    const ActionRecord* RedoTop() const;

    // Listing for UI. Returns ids in chronological order; the caller
    // resolves to full records as needed (scope filtering reduces the
    // working set so most consumers can afford the per-id resolve).
    std::vector<ActionId> ListIds() const;
    std::vector<ActionId> ListIdsByScope(const ActionScope& scope) const;

    // Cursor offset within a single scope's filtered timeline. Used
    // by per-Image-node UI to render its slider position. After three
    // strokes + three Cmd+Z, returns 0; after a single redo, 1.
    size_t CursorByScope(const ActionScope& scope) const;

    // State snapshot
    ActionLogState GetState() const;

    // Truncation / Clear
    // Drop every action whose id is in `ids`. Used by the JS-side
    // scrub-commit dialog handlers. Returns the dropped ids in
    // chronological order. Cursor shifts back by the count that fell
    // in the applied half.
    std::vector<ActionId> Truncate(const std::vector<ActionId>& ids);

    // Drop scope-matching actions whose 0-indexed position within the
    // scope exceeds `fromLocalIndex`. Phase-2 history scrubber on
    // commit-while-scrubbed uses this with `skipEvictEvents=true` (JS
    // releases its own engine snapshots and just wants the entries
    // gone). Returns dropped ids.
    std::vector<ActionId> TruncateScopeAfter(
        const ActionScope& scope,
        size_t fromLocalIndex,
        bool skipEvictEvents = false);

    // Drop every action in `scope`. Used when an Image node is
    // permanently removed and its paint history is unreachable.
    std::vector<ActionId> DropScope(const ActionScope& scope);

    // Wipe the log. Cursor → 0. Each dropped action fires an `Evicted`
    // event with `EvictReason::Clear`. The `Cleared` event fires after
    // all eviction events.
    void Clear();

    // Retention caps
    // Per-scope action limit. Excess (oldest scope-matching actions)
    // is dropped on append. Defaults: "graph" → 100, others → 20
    // (matches the JS defaults). The defaults are configurable per-
    // log via constructor… actually we just call SetScopeCap directly
    // since `Create` is a flat constructor here.
    void SetScopeCap(const ActionScope& scope, size_t cap);
    size_t GetScopeCap(const ActionScope& scope) const;
    void SetDefaultScopeCap(size_t cap);
    size_t GetDefaultScopeCap() const;

    // Subscription
    using OnChangeCallback = std::function<void(const ActionLogEvent&)>;
    // Pass an empty callback (default-constructed std::function) to
    // clear. Mutations dispatch synchronously before the mutator returns.
    void SetOnChange(OnChangeCallback callback);

private:
    friend class ActionLogRegistry;
    explicit ActionLog(const ActionLogId& id);
    std::unique_ptr<ActionLogImpl> _impl;
};

// Registry — App-owned, manages multiple ActionLog lifetimes. In
// production there is one (`root`); reserved for tests and future
// multi-document scoping. Mirrors `GraphRegistry` shape.
class ActionLogRegistry {
public:
    ActionLogRegistry();
    ~ActionLogRegistry();
    ActionLogRegistry(const ActionLogRegistry&) = delete;
    ActionLogRegistry& operator=(const ActionLogRegistry&) = delete;

    ActionLog* Create();
    ActionLog* Register(std::unique_ptr<ActionLog> log);
    ActionLog* Get(const ActionLogId& id);
    const ActionLog* Get(const ActionLogId& id) const;
    bool Release(const ActionLogId& id);
    void ForEach(const std::function<void(ActionLog&)>& fn);
    size_t Size() const;

    // One native listener for every log the registry holds, now and later,
    // beside each log's own callback (which JS owns, and sets only on the
    // logs it subscribes to). Record Mode's take hears the undo journal
    // through it (src/core/record/TakeRecorder.h). Runs before the log's
    // callback, on the mutating thread. Null clears. GraphRegistry's shape.
    using Observer = std::function<void(const ActionLogId& logId, const ActionLogEvent& event)>;
    void SetObserver(Observer observer);

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
