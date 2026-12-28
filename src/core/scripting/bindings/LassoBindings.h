#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

class LassoBindings {
public:
    /** Register `magerie.lasso.*` operations. Currently exposes:
     *    - `magerie.lasso.rasterizeAndTrace(ops, bbox, pxPerUnit)`
     *      Rasterizes an ops list, traces its boundary, returns a list of
     *      closed polylines in MASK coordinates (caller converts to world). */
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
