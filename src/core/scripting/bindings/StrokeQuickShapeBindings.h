#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

class StrokeQuickShapeBindings {
public:
    // magerie.stroke.replayQuickShape (#770 P1): QuickShape's replay, native.
    // Adds to the shared magerie.stroke object (creating it when absent).
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
