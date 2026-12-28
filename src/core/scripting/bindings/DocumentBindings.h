// DocumentBindings - JavaScript bindings for document lifecycle (NSDocument integration)
#pragma once

#include "scripting/JSRuntime.h"
#include "scripting/JSCallbackHandler.h"
#include "storage/DocumentOwner.h"

#include <cstdint>
#include <optional>
#include <string>
#include <unordered_map>

namespace magerie {

// Per-runtime state for document bindings, owned by the JSRuntime
// (BindingStates.cpp). Holds the JS callback the JS layer
// registers through `magerie.document.onSaveRequested(...)`.
//
// Why a state struct rather than capturing the JSValue in the C++
// lambda we install on App::SetDocumentSaveRequestCallback: a captured
// dup inside a std::function leaks one ref every time the lambda is
// replaced AND, if a render-time re-registration replaces the lambda
// while a save is in flight, the captured bytes turn into freed memory
// underneath the running JS_FreeValue calls and the app segfaults.
//
// ElementBindings already has the state-struct + Clear() shape (with
// per-callback anonymous structs in `ElementBindingState`), and
// SessionBindings stores callbacks in an id-keyed map. This binding
// is the first to use `JSCallbackHandler` directly, the centralised
// version of the same pattern. New bindings should prefer the
// centralised type so they don't re-derive a slightly-different
// anonymous variant. See `JSCallbackHandler.h` for the full story.
struct DocumentBindingState {
    static constexpr const char* kName = "DocumentBindingState";
    JSCallbackHandler saveRequestedHandler;
    // magerie.document.onOwnerLost: a heartbeat found another window has
    // taken the owner file of a document this one holds.
    JSCallbackHandler ownerLostHandler;
    // magerie.document.onBeforeReload: the board's hand-off to the script
    // that runs after a reload (#1028).
    JSCallbackHandler beforeReloadHandler;
    // claimOwner / releaseOwner's callbacks while their worker runs, by an id
    // unique for the process: a completion after a script reload finds none
    // (this state went with the old context) instead of calling into it.
    std::unordered_map<uint64_t, JSCallbackHandler> pendingCallbacks;
};

class App;

class DocumentBindings {
public:
    // Register document functions on the magerie global object
    static void Register(JSRuntime& runtime, JSValue& magerie);

    // Tell JS that `docPath`'s owner file is someone else's now (main thread).
    static void NotifyOwnerLost(App& app, const std::string& docPath,
                                const std::optional<DocumentOwnerRecord>& holder);

    // Run the script's onBeforeReload and return the string it hands the
    // next script, or nullopt (no hook, or it returned no string).
    static std::optional<std::string> CollectReloadHandoff(App& app);
};

} // namespace magerie
