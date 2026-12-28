#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

class StrokeCoordinatorBindings {
public:
    // magerie.stroke.Coordinator (#770 P1): a JS class wrapping the native
    // stroke::StrokeCoordinator, its onDab / onBeforeRestamp / clock JS
    // callbacks. The JS facade (js/src/brush/nativeStrokeCoordinator.ts)
    // is the only intended caller. Adds to the shared magerie.stroke object
    // (creating it when absent).
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
