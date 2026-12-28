#pragma once

#include "scripting/JSRuntime.h"
#include "websocket/WebSocketClient.h"
#include <memory>
#include <mutex>

namespace magerie {

// Per-runtime state for WebSocket bindings (single connection for V1)
struct WebSocketBindingState {
    static constexpr const char* kName = "WebSocketBindingState";
    std::unique_ptr<IWebSocketClient> client;

    // JS callbacks (main thread only)
    JSContext* ctx = nullptr;
    ::JSValue onOpenCallback = JS_UNDEFINED;
    ::JSValue onMessageCallback = JS_UNDEFINED;
    ::JSValue onCloseCallback = JS_UNDEFINED;
    ::JSValue onErrorCallback = JS_UNDEFINED;

    void FreeCallbacks() {
        if (!ctx) return;
        if (!JS_IsUndefined(onOpenCallback)) { JS_FreeValue(ctx, onOpenCallback); onOpenCallback = JS_UNDEFINED; }
        if (!JS_IsUndefined(onMessageCallback)) { JS_FreeValue(ctx, onMessageCallback); onMessageCallback = JS_UNDEFINED; }
        if (!JS_IsUndefined(onCloseCallback)) { JS_FreeValue(ctx, onCloseCallback); onCloseCallback = JS_UNDEFINED; }
        if (!JS_IsUndefined(onErrorCallback)) { JS_FreeValue(ctx, onErrorCallback); onErrorCallback = JS_UNDEFINED; }
    }

    ~WebSocketBindingState() {
        FreeCallbacks();
    }
};

class WebSocketBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
