#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// What a gesture or a glance at the screen would find (#922 H6, H7): where a
// press on an element lands, what is drawn at a point, whether an element puts
// pixels on screen. Test-only surface (TestOnlyBindings.h).
class ScreenProbeBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
