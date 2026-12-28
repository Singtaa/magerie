#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// Registers `magerie.skin.*`: automatic skin weights (src/core/mesh/bind/),
// plain typed arrays in and out, no mesh ids. A failed call returns null and
// leaves its reason for `lastError()`. Declarations: js/src/magerie-skin.d.ts.
class SkinBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
