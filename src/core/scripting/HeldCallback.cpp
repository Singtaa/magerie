#include "scripting/HeldCallback.h"
#include "scripting/JSCallSafe.h"
#include "scripting/JSRuntime.h"
#include <algorithm>

namespace magerie {

namespace {
std::atomic<uint64_t> g_lateAfterTeardown{0};
std::atomic<uint64_t> g_freedAtTeardown{0};
}

JSContext* HeldCallback::Context() {
    if (!_ctx && _tornDown) g_lateAfterTeardown.fetch_add(1, std::memory_order_relaxed);
    return _ctx;
}

::JSValue HeldCallback::Call(int argc, ::JSValue* argv) {
    if (!_ctx) return JS_UNDEFINED;
    return SafeJSCall(_ctx, _fn, JS_UNDEFINED, argc, argv, _what);
}

void HeldCallback::Release() {
    if (!_ctx) return;
    JS_FreeValue(_ctx, _fn);
    _ctx = nullptr;
}

std::shared_ptr<HeldCallback> HoldJSCallback(JSContext* ctx, ::JSValue fn, const char* what) {
    auto held = std::make_shared<HeldCallback>(ctx, fn, what);
    JSRuntime* runtime = JSRuntime::From(ctx);
    if (!runtime) return held;
    // Normally made by CreateBindingStates; a scratch runtime makes it here.
    HeldCallbackState& state = runtime->CreateState<HeldCallbackState>();
    // Released ones need no teardown: drop them as new ones arrive.
    std::erase_if(state.held, [](const std::shared_ptr<HeldCallback>& h) { return !h->_ctx; });
    state.held.push_back(held);
    return held;
}

HeldCallbackState::~HeldCallbackState() {
    for (const std::shared_ptr<HeldCallback>& h : held) {
        if (!h->_ctx) continue;
        JS_FreeValue(h->_ctx, h->_fn);
        h->_ctx = nullptr;
        h->_tornDown = true;
        g_freedAtTeardown.fetch_add(1, std::memory_order_relaxed);
    }
}

HeldCallbackCounts HeldCallbackCountsForTests() {
    return { g_lateAfterTeardown.load(std::memory_order_relaxed),
             g_freedAtTeardown.load(std::memory_order_relaxed) };
}

} // namespace magerie
