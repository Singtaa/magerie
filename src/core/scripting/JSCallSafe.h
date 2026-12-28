#pragma once

// Reentrancy-safe wrapper for JS_Call. ALWAYS use this instead of raw
// JS_Call when invoking a *stored* JS callback (member of a CallbackData
// struct, captured in a lambda, etc.).
//
// The hazard: JS code invoked synchronously through JS_Call can replace
// the callback we just dispatched (e.g., a `setX` from inside an `onX`).
// When the new value is assigned, the old CallbackData destructor frees
// the JSValue we are mid-execution on, and JS_Call returns to freed memory.
// SafeJSCall keeps the callback alive across the call (a dup before, a free
// after), so the destructor's free is harmless.
//
// A throw (#1096): SafeJSCall takes the exception and logs it, "[js] <what>
// threw: <message>" and its stack, so no call leaves one pending. A pending
// exception is a root outside the heap (in #1092 one kept a whole runtime
// alive past its reload), and the next unrelated binding would find it.
// The result is still JS_EXCEPTION, as a flag; a caller that needs the
// failure itself passes `failure`. SafeJSCallPropagating leaves the exception
// pending instead, only for a binding that returns JS_EXCEPTION straight to
// its own JS caller, so that caller sees the callback's error; each such call
// says on the line above it who receives the throw (scripts/check-js-boundary.mjs).
//
// Single source of truth: do not redeclare or redefine in binding files.

extern "C" {
#include "quickjs.h"
}

#include <cstdint>
#include <string>

namespace magerie {

// What a callback threw.
struct JSCallFailure {
    std::string message;   // the exception as a string ("TypeError: x is not a function")
    std::string stack;     // its stack, "" when it has none
};

// `what` names the callback in the log line ("onClick", "http onComplete"):
// a short string, never null.
::JSValue SafeJSCall(JSContext* ctx, ::JSValue callback, ::JSValue thisVal, int argc, ::JSValue* argv,
                     const char* what, JSCallFailure* failure = nullptr);

::JSValue SafeJSCallPropagating(JSContext* ctx, ::JSValue callback, ::JSValue thisVal, int argc,
                                ::JSValue* argv);

// Tests (#1096): throws SafeJSCall took since the process started, and the
// last one's name and message.
struct JSCallThrows {
    uint64_t count = 0;
    std::string lastWhat;
    std::string lastMessage;
};
JSCallThrows JSCallThrowsForTests();

} // namespace magerie
