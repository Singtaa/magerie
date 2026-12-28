#pragma once

#include "scripting/JSRuntime.h"
#include <cstdint>
#include <string>
#include <unordered_map>

namespace magerie {

// Per-runtime state for session bindings, owned by the JSRuntime. Owns the shared
// JS-side handle prototype, the backup-data callback (one per
// manager), and the per-manager onChange callbacks.
// The native SessionManager objects themselves live in
// `SessionManagerRegistry`.
struct SessionBindingState {
    static constexpr const char* kName = "SessionBindingState";
    JSContext* ctx              = nullptr;
    ::JSValue  sessionProto      = JS_UNDEFINED;
    // Per-manager backup-data callbacks, keyed by SessionManagerId.
    // Native invokes these via SafeJSCall on the main thread when an
    // autosave tick or RequestBackup needs the payload for a doc.
    std::unordered_map<std::string, ::JSValue> backupCallbacks;
    // Per-manager onChange callbacks, mirrors the ActionLog state.
    std::unordered_map<std::string, ::JSValue> changeCallbacks;
    // Per-manager `_onLockReleasedForTests` hooks (#865).
    std::unordered_map<std::string, ::JSValue> lockReleasedCallbacks;
    ~SessionBindingState();
};

class SessionBindings {
public:
    // Register `magerie.session.*` on the magerie object.
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

}  // namespace magerie
