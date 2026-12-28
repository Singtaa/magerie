#pragma once

#include "scripting/JSRuntime.h"
#include <cstdint>

namespace magerie {

// Per-runtime state for canvas bindings, owned by the JSRuntime
// (BindingStates.cpp).
// The native Canvas objects themselves live in `CanvasRegistry`; this
// state owns only the JS-side prototype shared by every handle.
struct CanvasBindingState {
    static constexpr const char* kName = "CanvasBindingState";
    JSContext* ctx = nullptr;
    ::JSValue canvasProto = JS_UNDEFINED;
    ~CanvasBindingState();
};

class CanvasBindings {
public:
    // Register the `magerie.canvas` namespace on the magerie object.
    static void Register(JSRuntime& runtime, JSValue& magerie);
    // The timelapse capture test hooks on magerie.canvas
    // (CanvasTimelapseTestBindings.cpp).
    static void RegisterTimelapseTestHooks(JSRuntime& runtime, JSValue& canvasNS);
    // A projected stroke's handle methods: setStrokeLayer,
    // strokeLayerTextureId, flushHeldPixel (CanvasProjectedStrokeBindings.cpp).
    static void RegisterProjectedStroke(JSContext* ctx, ::JSValue proto);
};

} // namespace magerie
