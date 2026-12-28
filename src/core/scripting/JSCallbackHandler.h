// JSCallbackHandler - RAII for a JS callback dup stored in C++.
//
// Never JS_DupValue a callback and capture it by value in a lambda: that
// leaks one ref each time the lambda is destroyed (a slot re-registered),
// and if the std::function is replaced *while the lambda runs*, the
// captured JSValue bytes are garbage and its JS_FreeValue reads freed
// memory. Instead the dup lives in a JSCallbackHandler on the binding's
// state and is read out of the state at invocation time, never captured.
//
// Lifecycle:
//   1. JS calls `magerie.foo.onBar(jsFn)`; the binding does
//      `state->bar.Set(c, jsFn)`, which dups it and clears any previous
//      dup (re-registering is idempotent and leak-free).
//   2. Native fires: the lambda looks the handler up in the state (NOT
//      captured), checks `Valid()`, and calls SafeJSCall on `callback`.
//   3. `Clear()` releases the dup; the destructor clears too, and the
//      binding states are destroyed while the JSContext still lives
//      (JSRuntime::Shutdown).
//
// Move-only: a copy would dup the JSValue twice with no single owner of
// the free. Pass by reference, store in state by value.

#pragma once

#include "quickjs/quickjs.h"

namespace magerie {

struct JSCallbackHandler {
    JSContext* ctx = nullptr;
    ::JSValue  callback = JS_UNDEFINED;

    JSCallbackHandler() = default;
    ~JSCallbackHandler() { Clear(); }

    JSCallbackHandler(const JSCallbackHandler&) = delete;
    JSCallbackHandler& operator=(const JSCallbackHandler&) = delete;

    JSCallbackHandler(JSCallbackHandler&& other) noexcept
        : ctx(other.ctx), callback(other.callback) {
        other.ctx = nullptr;
        other.callback = JS_UNDEFINED;
    }
    JSCallbackHandler& operator=(JSCallbackHandler&& other) noexcept {
        if (this != &other) {
            Clear();
            ctx = other.ctx;
            callback = other.callback;
            other.ctx = nullptr;
            other.callback = JS_UNDEFINED;
        }
        return *this;
    }

    // Set to a fresh dup of `v`, releasing any prior dup. Pass JS_UNDEFINED
    // for `v` (or use Clear() directly) to remove the callback.
    void Set(JSContext* c, ::JSValue v) {
        Clear();
        if (JS_IsUndefined(v) || JS_IsNull(v) || !c) return;
        ctx = c;
        callback = JS_DupValue(c, v);
    }

    void Clear() {
        if (ctx && !JS_IsUndefined(callback)) {
            JS_FreeValue(ctx, callback);
        }
        ctx = nullptr;
        callback = JS_UNDEFINED;
    }

    // True when Set() has installed a callback and Clear() hasn't run.
    // Always gate SafeJSCall on this so a handler whose owning state
    // has been Cleared (e.g. during App::Shutdown teardown) doesn't
    // call into a freed JS function.
    //
    // Caveat: this is a freshness check on OUR fields, not a probe of
    // the underlying JSContext. It does NOT detect a JSContext that
    // has been torn down without Clear() having run first. Safety
    // depends on the caller invoking Clear() (or destroying the
    // handler) BEFORE the JSContext goes away. App::Shutdown does
    // this by resetting the binding state struct that holds the
    // handler before resetting `_jsRuntime`.
    bool Valid() const { return ctx != nullptr && !JS_IsUndefined(callback); }
};

} // namespace magerie
