#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

class IconBindings {
public:
    // Register icon operations on the magerie namespace
    // Creates magerie.icons.* methods
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
