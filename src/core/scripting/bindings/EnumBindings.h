#pragma once

#include "scripting/JSRuntime.h"
#include "Types.h"
#include "path/PathTypes.h"
#include "input/PointerEvent.h"

namespace magerie {

class EnumBindings {
public:
    // Register all enum constants on the magerie namespace
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
