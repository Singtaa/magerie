// DialogBindings - JavaScript bindings for native dialogs
#pragma once

#include "scripting/JSRuntime.h"
#include "dialogs/DialogExpectations.h"

#include <cstddef>
#include <memory>
#include <vector>

namespace magerie {

// A JS callback a native dialog answers later. ctx is null once the callback
// has been called or released; destroying it then touches nothing, so the
// last reference may go on any thread (the Windows provider's worker).
struct PendingDialogCallback {
    JSContext* ctx = nullptr;
    ::JSValue callback = JS_UNDEFINED;

    PendingDialogCallback() = default;
    PendingDialogCallback(const PendingDialogCallback&) = delete;
    PendingDialogCallback& operator=(const PendingDialogCallback&) = delete;
    ~PendingDialogCallback() {
        if (ctx) JS_FreeValue(ctx, callback);
    }
};

// Per-runtime state for magerie.dialog (#748), owned by the JSRuntime. A
// dialog can outlive the runtime that asked: its window closes
// (App::Shutdown), or a hot reload (App::ReloadJavaScript) replaces the
// runtime, while it is up. Both destroy the runtime's states while its
// context is alive (JSRuntime::DestroyStates), and this destructor releases every callback
// still pending (frees its value while the context is alive, nulls its ctx),
// so an answer after that calls nothing. Main thread only.
struct DialogBindingState {
    static constexpr const char* kName = "DialogBindingState";
    std::vector<std::weak_ptr<PendingDialogCallback>> pending;
    // Under --test: the dialogs the running test said it would raise (#922 M22).
    DialogExpectations expectations;

    void Track(const std::shared_ptr<PendingDialogCallback>& cb);
    // Release every pending callback; returns how many were still pending.
    size_t ReleaseAll();

    DialogBindingState() = default;
    ~DialogBindingState() { ReleaseAll(); }
    DialogBindingState(const DialogBindingState&) = delete;
    DialogBindingState& operator=(const DialogBindingState&) = delete;
};

class DialogBindings {
public:
    // Register dialog functions on the magerie global object
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

} // namespace magerie
