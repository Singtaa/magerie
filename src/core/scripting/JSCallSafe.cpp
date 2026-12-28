#include "scripting/JSCallSafe.h"
#include <cstdio>
#include <mutex>

namespace magerie {

namespace {

std::mutex g_throwsMutex;
JSCallThrows g_throws;   // guarded by g_throwsMutex

std::string ToStdString(JSContext* ctx, ::JSValueConst v) {
    const char* s = JS_ToCString(ctx, v);
    if (!s) {
        // Converting can throw too (a toString that throws): never leave that pending.
        JS_FreeValue(ctx, JS_GetException(ctx));
        return "?";
    }
    std::string out = s;
    JS_FreeCString(ctx, s);
    return out;
}

// Takes the pending exception and logs it under `what`.
void TakeAndLog(JSContext* ctx, const char* what, JSCallFailure* failure) {
    ::JSValue ex = JS_GetException(ctx);
    JSCallFailure f;
    f.message = ToStdString(ctx, ex);
    if (JS_IsObject(ex)) {
        ::JSValue stack = JS_GetPropertyStr(ctx, ex, "stack");
        if (JS_IsException(stack)) JS_FreeValue(ctx, JS_GetException(ctx));
        else if (JS_IsString(stack)) f.stack = ToStdString(ctx, stack);
        JS_FreeValue(ctx, stack);
    }
    JS_FreeValue(ctx, ex);
    const char* name = what ? what : "callback";
    fprintf(stderr, "[js] %s threw: %s\n%s", name, f.message.c_str(), f.stack.c_str());
    if (!f.stack.empty() && f.stack.back() != '\n') fputc('\n', stderr);
    {
        std::lock_guard<std::mutex> lock(g_throwsMutex);
        g_throws.count++;
        g_throws.lastWhat = name;
        g_throws.lastMessage = f.message;
    }
    if (failure) *failure = std::move(f);
}

} // namespace

::JSValue SafeJSCall(JSContext* ctx, ::JSValue callback, ::JSValue thisVal, int argc, ::JSValue* argv,
                     const char* what, JSCallFailure* failure) {
    ::JSValue result = SafeJSCallPropagating(ctx, callback, thisVal, argc, argv);
    if (JS_IsException(result)) TakeAndLog(ctx, what, failure);
    return result;
}

::JSValue SafeJSCallPropagating(JSContext* ctx, ::JSValue callback, ::JSValue thisVal, int argc,
                                ::JSValue* argv) {
    ::JSValue dup = JS_DupValue(ctx, callback);
    ::JSValue result = JS_Call(ctx, dup, thisVal, argc, argv);
    JS_FreeValue(ctx, dup);
    return result;
}

JSCallThrows JSCallThrowsForTests() {
    std::lock_guard<std::mutex> lock(g_throwsMutex);
    return g_throws;
}

} // namespace magerie
