#pragma once

// A JS function a native callback calls later, on the main thread: a worker's
// completion, an engine's progress or done, a provider the engine keeps
// (#828). A raw JSContext* captured in such a lambda outlives a JS reload,
// which tears the runtime down while the work is still in flight; the late
// call then runs the old app's JS in that dead runtime (JSRuntime::Shutdown
// leaves its memory allocated today), and would run on freed memory once
// runtimes are freed. Hold the function here instead:
//
//   auto held = HoldJSCallback(c, JS_DupValue(c, argv[1]), "video.probe callback");
//   ...[held](Result r) {
//       JSContext* c = held->Context();
//       if (!c) return;              // the runtime went: nothing to call
//       ::JSValue arg = ...;
//       ::JSValue result = held->Call(1, &arg);
//       JS_FreeValue(c, result); JS_FreeValue(c, arg);
//       held->Release();             // one-shot: free the function now
//   }
//
// The runtime's HeldCallbackState frees every function still held when it is
// torn down, and from then on Context() is null. Main thread only, except
// that the shared_ptr itself may be copied or dropped on any thread: nothing
// is freed on a drop, so an engine thread that discards a callback is safe.

extern "C" {
#include "quickjs.h"
}

#include <atomic>
#include <cstdint>
#include <memory>
#include <vector>

namespace magerie {

class HeldCallback {
public:
    HeldCallback(JSContext* ctx, ::JSValue fn, const char* what) : _ctx(ctx), _fn(fn), _what(what) {}
    HeldCallback(const HeldCallback&) = delete;
    HeldCallback& operator=(const HeldCallback&) = delete;

    // The context to build arguments in, or null once the function is gone:
    // released, or its runtime torn down.
    JSContext* Context();
    // Calls the function through SafeJSCall, which logs a throw under the
    // name it was held with; the caller frees the result. JS_UNDEFINED when
    // the context is gone.
    ::JSValue Call(int argc, ::JSValue* argv);
    // Frees the function now. A one-shot callback calls this after its call.
    void Release();

private:
    friend struct HeldCallbackState;
    friend std::shared_ptr<HeldCallback> HoldJSCallback(JSContext*, ::JSValue, const char*);
    JSContext* _ctx;
    ::JSValue _fn;
    const char* _what;   // a string literal: names the callback in a throw's log line
    bool _tornDown = false;
};

// Takes ownership of `fn`, already duplicated. Every function is freed by its
// Release or at teardown, whichever comes first. `what`, a string literal,
// names it in the log line SafeJSCall writes when it throws (#1096).
std::shared_ptr<HeldCallback> HoldJSCallback(JSContext* ctx, ::JSValue fn, const char* what);

// One per runtime (JSRuntime::CreateState, bindings/BindingStates.cpp).
struct HeldCallbackState {
    static constexpr const char* kName = "HeldCallbackState";
    std::vector<std::shared_ptr<HeldCallback>> held;
    ~HeldCallbackState();
};

// Tests (#828): callbacks reached after their runtime was torn down, and
// functions freed by a teardown, since the process started.
struct HeldCallbackCounts {
    uint64_t lateAfterTeardown = 0;
    uint64_t freedAtTeardown = 0;
};
HeldCallbackCounts HeldCallbackCountsForTests();

} // namespace magerie
