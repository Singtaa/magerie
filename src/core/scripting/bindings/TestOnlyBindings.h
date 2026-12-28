#pragma once

// The test-only binding surface: fault injectors, clock and state seams, and
// probes named `*ForTests`. They exist under --test (and --dev-ui, which a
// release build refuses: TestConfig::Parse), never in a shipped app, where a
// JavaScript node could otherwise reach them through globalThis.magerie.
//
// Every test-only binding registers through SetTestOnlyProperty, suffixed or
// not (injectClick, readPixel, ...); scripts/check-js-boundary.mjs fails a
// direct SetProperty of a `*ForTests` name, and the golden path proves a run
// without --test / --dev-ui has none of them (#922 M1). JS sees the surface as
// `magerie.testSurface`.

#include "runtime/TestConfig.h"
#include "scripting/JSValue.h"
#include <utility>

namespace magerie {

/** True when the test-only surface exists in this process. */
inline bool TestOnlyBindingsEnabled() {
    return g_testConfig.testMode || g_testConfig.devUI;
}

/** obj[name] = value, only when TestOnlyBindingsEnabled(); otherwise the
 *  value is released unused. */
inline void SetTestOnlyProperty(JSValue& obj, const std::string& name, JSValue value) {
    if (TestOnlyBindingsEnabled()) obj.SetProperty(name, std::move(value));
}

/** JS_SetPropertyStr for a test-only name (a class prototype's method):
 *  takes ownership of `value` either way, as JS_SetPropertyStr does. */
inline void SetTestOnlyPropertyStr(JSContext* ctx, ::JSValue obj, const char* name, ::JSValue value) {
    if (TestOnlyBindingsEnabled()) JS_SetPropertyStr(ctx, obj, name, value);
    else JS_FreeValue(ctx, value);
}

} // namespace magerie
