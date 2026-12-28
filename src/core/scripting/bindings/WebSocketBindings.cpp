#include "scripting/bindings/WebSocketBindings.h"
#include "scripting/JSCallSafe.h"

namespace magerie {

static WebSocketBindingState* GetWSState(JSContext* ctx) {
    return JSRuntime::FindState<WebSocketBindingState>(ctx);
}

void WebSocketBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();

    auto ws = runtime.NewObject();

    ws.SetProperty("connect", runtime.NewFunction("connect",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);
            if (!JS_IsString(argv[0]) || !JS_IsObject(argv[1])) {
                return JSValue(c, JS_UNDEFINED);
            }

            auto* state = GetWSState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);

            // Close existing connection if any
            if (state->client && state->client->IsConnected()) {
                state->client->Close();
            }
            state->FreeCallbacks();
            state->ctx = c;

            // Parse URL
            const char* urlStr = JS_ToCString(c, argv[0]);
            std::string url;
            if (urlStr) {
                url = urlStr;
                JS_FreeCString(c, urlStr);
            }
            if (url.empty()) return JSValue(c, JS_UNDEFINED);

            // Store callbacks
            ::JSValue onOpenVal = JS_GetPropertyStr(c, argv[1], "onOpen");
            if (JS_IsFunction(c, onOpenVal)) {
                state->onOpenCallback = JS_DupValue(c, onOpenVal);
            }
            JS_FreeValue(c, onOpenVal);

            ::JSValue onMsgVal = JS_GetPropertyStr(c, argv[1], "onMessage");
            if (JS_IsFunction(c, onMsgVal)) {
                state->onMessageCallback = JS_DupValue(c, onMsgVal);
            }
            JS_FreeValue(c, onMsgVal);

            ::JSValue onCloseVal = JS_GetPropertyStr(c, argv[1], "onClose");
            if (JS_IsFunction(c, onCloseVal)) {
                state->onCloseCallback = JS_DupValue(c, onCloseVal);
            }
            JS_FreeValue(c, onCloseVal);

            ::JSValue onErrVal = JS_GetPropertyStr(c, argv[1], "onError");
            if (JS_IsFunction(c, onErrVal)) {
                state->onErrorCallback = JS_DupValue(c, onErrVal);
            }
            JS_FreeValue(c, onErrVal);

            // Create client and wire callbacks
            state->client = CreateWebSocketClient();
            auto* ws = state->client.get();

            ws->onOpen = [state]() {
                if (!state->ctx || JS_IsUndefined(state->onOpenCallback)) return;
                ::JSValue result = SafeJSCall(state->ctx, state->onOpenCallback,
                                              JS_UNDEFINED, 0, nullptr, "WebSocket onOpen");
                JS_FreeValue(state->ctx, result);
            };

            ws->onMessage = [state](const std::string& text) {
                if (!state->ctx || JS_IsUndefined(state->onMessageCallback)) return;
                ::JSValue msgObj = JS_NewObject(state->ctx);
                JS_SetPropertyStr(state->ctx, msgObj, "text",
                    JS_NewString(state->ctx, text.c_str()));
                ::JSValue result = SafeJSCall(state->ctx, state->onMessageCallback,
                                              JS_UNDEFINED, 1, &msgObj, "WebSocket onMessage");
                JS_FreeValue(state->ctx, result);
                JS_FreeValue(state->ctx, msgObj);
            };

            ws->onClose = [state](int code, const std::string& reason) {
                if (!state->ctx || JS_IsUndefined(state->onCloseCallback)) return;
                ::JSValue info = JS_NewObject(state->ctx);
                JS_SetPropertyStr(state->ctx, info, "code",
                    JS_NewInt32(state->ctx, code));
                JS_SetPropertyStr(state->ctx, info, "reason",
                    JS_NewString(state->ctx, reason.c_str()));
                ::JSValue result = SafeJSCall(state->ctx, state->onCloseCallback,
                                              JS_UNDEFINED, 1, &info, "WebSocket onClose");
                JS_FreeValue(state->ctx, result);
                JS_FreeValue(state->ctx, info);
            };

            ws->onError = [state](const std::string& error) {
                if (!state->ctx || JS_IsUndefined(state->onErrorCallback)) return;
                ::JSValue info = JS_NewObject(state->ctx);
                JS_SetPropertyStr(state->ctx, info, "error",
                    JS_NewString(state->ctx, error.c_str()));
                ::JSValue result = SafeJSCall(state->ctx, state->onErrorCallback,
                                              JS_UNDEFINED, 1, &info, "WebSocket onError");
                JS_FreeValue(state->ctx, result);
                JS_FreeValue(state->ctx, info);
            };

            ws->Connect(url);

            return JSValue(c, JS_UNDEFINED);
        }));

    ws.SetProperty("send", runtime.NewFunction("send",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsString(argv[0])) return JSValue(c, JS_UNDEFINED);

            auto* state = GetWSState(c);
            if (!state || !state->client) return JSValue(c, JS_UNDEFINED);

            const char* text = JS_ToCString(c, argv[0]);
            if (text) {
                state->client->Send(std::string(text));
                JS_FreeCString(c, text);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    ws.SetProperty("close", runtime.NewFunction("close",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* state = GetWSState(c);
            if (!state || !state->client) return JSValue(c, JS_UNDEFINED);

            int code = 1000;
            std::string reason;

            if (argc >= 1 && JS_IsNumber(argv[0])) {
                double d;
                JS_ToFloat64(c, &d, argv[0]);
                code = static_cast<int>(d);
            }
            if (argc >= 2 && JS_IsString(argv[1])) {
                const char* r = JS_ToCString(c, argv[1]);
                if (r) {
                    reason = r;
                    JS_FreeCString(c, r);
                }
            }

            state->client->Close(code, reason);
            state->FreeCallbacks();

            return JSValue(c, JS_UNDEFINED);
        }));

    ws.SetProperty("isConnected", runtime.NewFunction("isConnected",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* state = GetWSState(c);
            if (!state || !state->client) return JSValue(c, JS_NewBool(c, false));
            return JSValue(c, JS_NewBool(c, state->client->IsConnected()));
        }));

    magerieNS.SetProperty("ws", std::move(ws));
}

} // namespace magerie
