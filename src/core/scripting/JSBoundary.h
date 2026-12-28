#pragma once

#include "quickjs.h"

// The JS -> C++ boundary (#829). QuickJS is C: an unguarded C++ exception
// thrown under a binding unwinds straight through its interpreter frames to
// whatever catches it next (the frame loop's catch, or nothing). The JS call
// never returns, nothing in JS sees an error, and QuickJS never runs its own
// frame exit, so the runtime is left pointing at a stack that is gone (#826
// hung a test run that way).
//
// Every native function JS can call is created here, or through
// JSRuntime::NewFunction, whose trampoline uses the same guard. A throw
// becomes a JS exception at the call site:
//
//   std::bad_alloc            InternalError: out of memory
//   any other std::exception  InternalError: <name>: <what()>
//   anything else             InternalError: <name>: native exception
//
// plus one stderr line, so a throw stays visible when JS swallows it.
// scripts/check-js-boundary.mjs fails on a raw JS_NewCFunction* anywhere else.
//
// Main thread only, like everything else that touches a JSContext.

namespace magerie {

// JS_NewCFunction / JS_NewCFunction2, guarded. `cproto` is JS_CFUNC_generic,
// JS_CFUNC_constructor or JS_CFUNC_constructor_or_func; `name` names the
// function in JS and in the error message.
::JSValue NewGuardedCFunction(JSContext* ctx, JSCFunction* fn, const char* name, int length,
                              JSCFunctionEnum cproto = JS_CFUNC_generic);

// JS_NewCFunctionData, guarded. The function is called with magic 0.
::JSValue NewGuardedCFunctionData(JSContext* ctx, JSCFunctionData* fn, const char* name, int length,
                                  int dataLen, ::JSValueConst* data);

// Call inside a catch block: turns the exception in flight into a pending JS
// exception, logs it, and returns JS_EXCEPTION.
::JSValue ThrowFromNative(JSContext* ctx, const char* name) noexcept;

}  // namespace magerie
