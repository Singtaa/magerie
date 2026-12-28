#include "actions/ActionLog.h"

#include <algorithm>
#include <cstdio>
#include <unordered_map>

namespace magerie {

namespace {

constexpr size_t kDefaultGraphCap = 100;
constexpr size_t kDefaultNodeCap  = 20;

} // namespace

// Impl

class ActionLogImpl {
public:
    explicit ActionLogImpl(const ActionLogId& id) : _id(id) {}

    const ActionLogId& Id() const { return _id; }

    bool Append(const ActionRecord& action, const AppendOptions& opts) {
        if (action.id.empty() || action.scope.empty()) return false;
        if (opts.merge && !opts.mergedRecord.has_value()) return false;
        // Reentrancy guard (#497): an append fired from inside an
        // Undo/Redo/Append event listener would discard redo land and
        // desync the cursor from the JS wrapper's replay bookkeeping
        // (the wrapper reverts BEFORE moving the cursor). Refuse loudly
        // rather than corrupt the ledger. All checks run BEFORE the
        // redo-land discard so a refused append has zero side effects.
        if (_mutating) {
            fprintf(stderr, "[ActionLog] Append('%s') refused: reentrant call during a ledger mutation\n",
                    action.id.c_str());
            return false;
        }
        // Duplicate ids would collapse into one entry in the JS id->Action
        // map while native holds two records — every later undo/redo on
        // either record then dispatches the wrong callbacks.
        if (Get(action.id) != nullptr) {
            fprintf(stderr, "[ActionLog] Append('%s') refused: duplicate action id\n", action.id.c_str());
            return false;
        }
        if (opts.merge && opts.mergedRecord.has_value() &&
            Get(opts.mergedRecord->id) != nullptr) {
            fprintf(stderr, "[ActionLog] Append('%s') refused: duplicate merged-record id '%s'\n",
                    action.id.c_str(), opts.mergedRecord->id.c_str());
            return false;
        }
        MutationGuard guard(_mutating);

        // Discard redo land (anything past the cursor).
        if (_cursor < _actions.size()) {
            std::vector<ActionRecord> dropped(
                _actions.begin() + static_cast<long>(_cursor), _actions.end());
            _actions.erase(_actions.begin() + static_cast<long>(_cursor), _actions.end());
            for (const auto& a : dropped) {
                EmitEvicted(a.id, EvictReason::RedoDiscard);
            }
        }

        if (opts.merge && _cursor > 0) {
            // Replace the previous slot with the merged record. The
            // caller has already verified scope match + canMerge.
            const ActionRecord& prev = _actions[_cursor - 1];
            if (prev.scope == action.scope) {
                ActionRecord merged = *opts.mergedRecord;
                ActionId originalSlotId = prev.id;
                _actions[_cursor - 1] = merged;
                EmitMerged(merged.id, originalSlotId);
                EmitStateChanged();
                return true;
            }
            // Falls through to plain append when the merge slot scope
            // doesn't match — same behavior as the JS impl when
            // canMerge returns false.
        }

        _actions.push_back(action);
        _cursor++;
        EmitAppended(action.id);
        EnforceCap(action.scope);
        EmitStateChanged();
        return true;
    }

    ActionId Undo() {
        if (_cursor == 0) return {};
        MutationGuard guard(_mutating);
        size_t idx = _cursor - 1;
        ActionRecord action = _actions[idx];
        _cursor--;
        EmitUndone(action.id);
        if (action.oneShot) {
            _actions.erase(_actions.begin() + static_cast<long>(idx));
            EmitEvicted(action.id, EvictReason::OneShot);
        }
        EmitStateChanged();
        return action.id;
    }

    ActionId Redo() {
        if (_cursor >= _actions.size()) return {};
        MutationGuard guard(_mutating);
        const ActionRecord& action = _actions[_cursor];
        ActionId id = action.id;
        _cursor++;
        EmitRedone(id);
        EmitStateChanged();
        return id;
    }

    bool CanUndo() const { return _cursor > 0; }
    bool CanRedo() const { return _cursor < _actions.size(); }
    size_t Cursor() const { return _cursor; }
    size_t Size() const { return _actions.size(); }

    const ActionRecord* Get(const ActionId& id) const {
        for (const auto& a : _actions) {
            if (a.id == id) return &a;
        }
        return nullptr;
    }

    const ActionRecord* UndoTop() const {
        if (_cursor == 0) return nullptr;
        return &_actions[_cursor - 1];
    }

    const ActionRecord* RedoTop() const {
        if (_cursor >= _actions.size()) return nullptr;
        return &_actions[_cursor];
    }

    std::vector<ActionId> ListIds() const {
        std::vector<ActionId> out;
        out.reserve(_actions.size());
        for (const auto& a : _actions) out.push_back(a.id);
        return out;
    }

    std::vector<ActionId> ListIdsByScope(const ActionScope& scope) const {
        std::vector<ActionId> out;
        for (const auto& a : _actions) {
            if (a.scope == scope) out.push_back(a.id);
        }
        return out;
    }

    size_t CursorByScope(const ActionScope& scope) const {
        size_t count = 0;
        for (size_t i = 0; i < _cursor; i++) {
            if (_actions[i].scope == scope) count++;
        }
        return count;
    }

    ActionLogState GetState() const {
        ActionLogState s;
        s.canUndo = CanUndo();
        s.canRedo = CanRedo();
        s.undoCount = _cursor;
        s.redoCount = _actions.size() - _cursor;
        if (_cursor > 0)                 s.undoLabel = _actions[_cursor - 1].label;
        if (_cursor < _actions.size())   s.redoLabel = _actions[_cursor].label;
        return s;
    }

    std::vector<ActionId> Truncate(const std::vector<ActionId>& ids) {
        if (ids.empty()) return {};
        MutationGuard guard(_mutating);
        std::unordered_map<ActionId, char> drop;
        drop.reserve(ids.size());
        for (const auto& id : ids) drop.emplace(id, 1);

        std::vector<ActionId> dropped;
        std::vector<ActionRecord> kept;
        kept.reserve(_actions.size());
        size_t cursorAdjust = 0;
        for (size_t i = 0; i < _actions.size(); i++) {
            const ActionRecord& a = _actions[i];
            if (drop.find(a.id) != drop.end()) {
                dropped.push_back(a.id);
                if (i < _cursor) cursorAdjust++;
            } else {
                kept.push_back(a);
            }
        }
        if (dropped.empty()) return dropped;
        _actions = std::move(kept);
        _cursor -= cursorAdjust;
        for (const auto& id : dropped) EmitEvicted(id, EvictReason::Truncate);
        EmitStateChanged();
        return dropped;
    }

    std::vector<ActionId> TruncateScopeAfter(
        const ActionScope& scope,
        size_t fromLocalIndex,
        bool skipEvictEvents)
    {
        MutationGuard guard(_mutating);
        size_t localIndex = 0;
        size_t cursorAdjust = 0;
        std::vector<ActionId> dropped;
        std::vector<ActionRecord> kept;
        kept.reserve(_actions.size());
        for (size_t i = 0; i < _actions.size(); i++) {
            const ActionRecord& a = _actions[i];
            if (a.scope == scope) {
                if (localIndex > fromLocalIndex) {
                    dropped.push_back(a.id);
                    if (i < _cursor) cursorAdjust++;
                    continue;
                }
                localIndex++;
            }
            kept.push_back(a);
        }
        if (dropped.empty()) return dropped;
        _actions = std::move(kept);
        _cursor -= cursorAdjust;
        if (!skipEvictEvents) {
            for (const auto& id : dropped) EmitEvicted(id, EvictReason::Truncate);
        }
        EmitStateChanged();
        return dropped;
    }

    std::vector<ActionId> DropScope(const ActionScope& scope) {
        MutationGuard guard(_mutating);
        // A dropped scope is gone, so drop its retention cap too.
        // Otherwise per-epoch image-history scopes (`node:<id>:<epoch>`, minted
        // on each disconnect-bake) would leak `_scopeCaps` entries that are
        // never reclaimed, even on node delete (#245). Erased
        // unconditionally so an action-less scope's cap is cleared as well.
        _scopeCaps.erase(scope);
        size_t removedBeforeCursor = 0;
        std::vector<ActionId> dropped;
        std::vector<ActionRecord> kept;
        kept.reserve(_actions.size());
        for (size_t i = 0; i < _actions.size(); i++) {
            const ActionRecord& a = _actions[i];
            if (a.scope == scope) {
                if (i < _cursor) removedBeforeCursor++;
                dropped.push_back(a.id);
                continue;
            }
            kept.push_back(a);
        }
        if (dropped.empty()) return dropped;
        _actions = std::move(kept);
        _cursor -= removedBeforeCursor;
        for (const auto& id : dropped) EmitEvicted(id, EvictReason::DropScope);
        EmitStateChanged();
        return dropped;
    }

    void Clear() {
        MutationGuard guard(_mutating);
        if (_actions.empty()) {
            // Still emit Cleared + StateChanged so subscribers know
            // the reset happened.
            EmitCleared();
            EmitStateChanged();
            return;
        }
        std::vector<ActionRecord> dropping = std::move(_actions);
        _actions.clear();
        _cursor = 0;
        for (const auto& a : dropping) {
            EmitEvicted(a.id, EvictReason::Clear);
        }
        EmitCleared();
        EmitStateChanged();
    }

    void SetScopeCap(const ActionScope& scope, size_t cap) {
        // Guarded: EnforceCap emits Evicted from INSIDE its eviction
        // loop, and this runs per render from useImageLayerSession — a
        // listener appending mid-loop would corrupt the walk (#497).
        MutationGuard guard(_mutating);
        _scopeCaps[scope] = cap;
        EnforceCap(scope);
    }
    size_t GetScopeCap(const ActionScope& scope) const {
        auto it = _scopeCaps.find(scope);
        if (it != _scopeCaps.end()) return it->second;
        // Default `graph` cap is higher than the per-node default —
        // mirrors the JS DEFAULT_GRAPH_CAP / DEFAULT_NODE_CAP split.
        if (scope == "graph") return kDefaultGraphCap;
        return _defaultScopeCap;
    }
    void SetDefaultScopeCap(size_t cap) { _defaultScopeCap = cap; }
    size_t GetDefaultScopeCap() const { return _defaultScopeCap; }

    void SetOnChange(ActionLog::OnChangeCallback cb) {
        _onChange = std::move(cb);
    }

private:
    void EnforceCap(const ActionScope& scope) {
        size_t cap = GetScopeCap(scope);
        size_t count = 0;
        for (const auto& a : _actions) {
            if (a.scope == scope) count++;
        }
        while (count > cap) {
            // Eviction order keeps the REDO suffix contiguous from the
            // cursor. On the append path redo land is already empty and
            // this reduces to "drop the oldest". But SetScopeCap can run
            // with the cursor mid-stack (user lowers the retention
            // setting after undoing): dropping the oldest there eats the
            // FRONT of redo land, and the surviving deeper records would
            // replay onto a base state that never had the dropped ones
            // applied — silent corruption. So: first drop the DEEPEST
            // record above the cursor (least-valuable redo), and only
            // once redo land has no scope matches drop the oldest below.
            size_t dropIdx = SIZE_MAX;
            if (_cursor < _actions.size()) {
                for (size_t i = _actions.size(); i-- > _cursor;) {
                    if (_actions[i].scope == scope) { dropIdx = i; break; }
                }
            }
            if (dropIdx == SIZE_MAX) {
                for (size_t i = 0; i < _actions.size(); i++) {
                    if (_actions[i].scope == scope) { dropIdx = i; break; }
                }
            }
            if (dropIdx == SIZE_MAX) break;
            ActionId droppedId = _actions[dropIdx].id;
            _actions.erase(_actions.begin() + static_cast<long>(dropIdx));
            if (dropIdx < _cursor) _cursor--;
            count--;
            EmitEvicted(droppedId, EvictReason::Capacity);
        }
    }

    void Emit(const ActionLogEvent& event) {
        if (observer && *observer) (*observer)(_id, event);
        if (_onChange) _onChange(event);
    }
    void EmitAppended(const ActionId& id) {
        ActionLogEvent e;
        e.kind = ActionLogEventKind::Appended;
        e.actionId = id;
        Emit(e);
    }
    void EmitUndone(const ActionId& id) {
        ActionLogEvent e;
        e.kind = ActionLogEventKind::Undone;
        e.actionId = id;
        Emit(e);
    }
    void EmitRedone(const ActionId& id) {
        ActionLogEvent e;
        e.kind = ActionLogEventKind::Redone;
        e.actionId = id;
        Emit(e);
    }
    void EmitEvicted(const ActionId& id, EvictReason r) {
        ActionLogEvent e;
        e.kind = ActionLogEventKind::Evicted;
        e.actionId = id;
        e.evictReason = r;
        Emit(e);
    }
    void EmitMerged(const ActionId& mergedId, const ActionId& fromId) {
        ActionLogEvent e;
        e.kind = ActionLogEventKind::Merged;
        e.actionId = mergedId;
        e.mergedFromId = fromId;
        Emit(e);
    }
    void EmitStateChanged() {
        ActionLogEvent e;
        e.kind = ActionLogEventKind::StateChanged;
        Emit(e);
    }
    void EmitCleared() {
        ActionLogEvent e;
        e.kind = ActionLogEventKind::Cleared;
        Emit(e);
    }

    // Held for the duration of EVERY mutating entry point (including
    // their event emits, which call back into JS). Append refuses while
    // the depth is non-zero — see the reentrancy guard comment there
    // (#497). A DEPTH COUNTER, not a bool: a nested guarded call (e.g.
    // a raw-handle listener driving Undo from an event) must not clear
    // the outer guard on return.
    struct MutationGuard {
        explicit MutationGuard(int& depth) : _depth(depth) { _depth++; }
        ~MutationGuard() { _depth--; }
        int& _depth;
    };

    ActionLogId _id;
    std::vector<ActionRecord> _actions;
    size_t _cursor = 0;
    std::unordered_map<ActionScope, size_t> _scopeCaps;
    size_t _defaultScopeCap = kDefaultNodeCap;
    int _mutating = 0;
    ActionLog::OnChangeCallback _onChange;

public:
    // The registry's observer, shared by every log it holds (ActionLogRegistry::SetObserver).
    std::shared_ptr<ActionLogRegistry::Observer> observer;
};

// ActionLog

std::unique_ptr<ActionLog> ActionLog::Create(const ActionLogId& id) {
    if (id.empty()) return nullptr;
    return std::unique_ptr<ActionLog>(new ActionLog(id));
}

ActionLog::ActionLog(const ActionLogId& id)
    : _impl(std::make_unique<ActionLogImpl>(id)) {}

ActionLog::~ActionLog() = default;

const ActionLogId& ActionLog::Id() const { return _impl->Id(); }

bool ActionLog::Append(const ActionRecord& a, const AppendOptions& o) { return _impl->Append(a, o); }
ActionId ActionLog::Undo() { return _impl->Undo(); }
ActionId ActionLog::Redo() { return _impl->Redo(); }
bool ActionLog::CanUndo() const { return _impl->CanUndo(); }
bool ActionLog::CanRedo() const { return _impl->CanRedo(); }
size_t ActionLog::Cursor() const { return _impl->Cursor(); }
size_t ActionLog::Size() const { return _impl->Size(); }

const ActionRecord* ActionLog::Get(const ActionId& id) const { return _impl->Get(id); }
const ActionRecord* ActionLog::UndoTop() const { return _impl->UndoTop(); }
const ActionRecord* ActionLog::RedoTop() const { return _impl->RedoTop(); }

std::vector<ActionId> ActionLog::ListIds() const { return _impl->ListIds(); }
std::vector<ActionId> ActionLog::ListIdsByScope(const ActionScope& s) const { return _impl->ListIdsByScope(s); }
size_t ActionLog::CursorByScope(const ActionScope& s) const { return _impl->CursorByScope(s); }

ActionLogState ActionLog::GetState() const { return _impl->GetState(); }

std::vector<ActionId> ActionLog::Truncate(const std::vector<ActionId>& ids) { return _impl->Truncate(ids); }
std::vector<ActionId> ActionLog::TruncateScopeAfter(const ActionScope& s, size_t i, bool skip) {
    return _impl->TruncateScopeAfter(s, i, skip);
}
std::vector<ActionId> ActionLog::DropScope(const ActionScope& s) { return _impl->DropScope(s); }
void ActionLog::Clear() { _impl->Clear(); }

void ActionLog::SetScopeCap(const ActionScope& s, size_t c) { _impl->SetScopeCap(s, c); }
size_t ActionLog::GetScopeCap(const ActionScope& s) const { return _impl->GetScopeCap(s); }
void ActionLog::SetDefaultScopeCap(size_t c) { _impl->SetDefaultScopeCap(c); }
size_t ActionLog::GetDefaultScopeCap() const { return _impl->GetDefaultScopeCap(); }

void ActionLog::SetOnChange(OnChangeCallback cb) { _impl->SetOnChange(std::move(cb)); }

// ActionLogRegistry

struct ActionLogRegistry::Impl {
    std::unordered_map<ActionLogId, std::unique_ptr<ActionLog>> logs;
    uint64_t nextSeq = 1;
    // Shared with each log, so SetObserver reaches logs made before it.
    std::shared_ptr<ActionLogRegistry::Observer> observer = std::make_shared<ActionLogRegistry::Observer>();
};

ActionLogRegistry::ActionLogRegistry()
    : _impl(std::make_unique<Impl>()) {}

ActionLogRegistry::~ActionLogRegistry() = default;

ActionLog* ActionLogRegistry::Create() {
    if (!_impl) return nullptr;
    ActionLogId id = "actionlog-" + std::to_string(_impl->nextSeq++);
    auto log = ActionLog::Create(id);
    if (!log) return nullptr;
    ActionLog* raw = log.get();
    raw->_impl->observer = _impl->observer;
    _impl->logs[id] = std::move(log);
    return raw;
}

ActionLog* ActionLogRegistry::Register(std::unique_ptr<ActionLog> log) {
    if (!_impl || !log) return nullptr;
    ActionLogId id = log->Id();
    if (id.empty()) return nullptr;
    if (_impl->logs.find(id) != _impl->logs.end()) return nullptr;
    ActionLog* raw = log.get();
    raw->_impl->observer = _impl->observer;
    _impl->logs[id] = std::move(log);
    return raw;
}

ActionLog* ActionLogRegistry::Get(const ActionLogId& id) {
    if (!_impl) return nullptr;
    auto it = _impl->logs.find(id);
    return it == _impl->logs.end() ? nullptr : it->second.get();
}

const ActionLog* ActionLogRegistry::Get(const ActionLogId& id) const {
    if (!_impl) return nullptr;
    auto it = _impl->logs.find(id);
    return it == _impl->logs.end() ? nullptr : it->second.get();
}

bool ActionLogRegistry::Release(const ActionLogId& id) {
    if (!_impl) return false;
    auto it = _impl->logs.find(id);
    if (it == _impl->logs.end()) return false;
    _impl->logs.erase(it);
    return true;
}

void ActionLogRegistry::ForEach(const std::function<void(ActionLog&)>& fn) {
    if (!_impl || !fn) return;
    for (auto& kv : _impl->logs) {
        if (kv.second) fn(*kv.second);
    }
}

size_t ActionLogRegistry::Size() const {
    return _impl ? _impl->logs.size() : 0;
}

void ActionLogRegistry::SetObserver(Observer observer) {
    if (_impl) *_impl->observer = std::move(observer);
}

} // namespace magerie
