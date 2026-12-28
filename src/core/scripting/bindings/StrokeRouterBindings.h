#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

namespace stroke {
class DabRouter;
}

// Registers `magerie.stroke.createDabRouter` (#770 P1.4): the native dab
// router (src/core/stroke/DabRouter.h) behind a JS handle, with the JS hooks
// it calls on a node's first hit. Adds itself to the shared `magerie.stroke`
// object (got or created, never replaced). Declarations:
// js/src/magerie-stroke-router.d.ts.
class StrokeRouterBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);

    // The router behind a `createDabRouter` handle, for a native caller that
    // routes its own dabs (the native coordinator). nullptr when `handle` is
    // not a router handle.
    static stroke::DabRouter* FromHandle(::JSValueConst handle);
};

} // namespace magerie
