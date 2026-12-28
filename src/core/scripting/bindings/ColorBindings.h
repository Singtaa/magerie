#pragma once

#include "scripting/JSRuntime.h"
#include "Types.h"

namespace magerie {

class ColorBindings {
public:
    // Register Color utilities on the magerie namespace
    static void Register(JSRuntime& runtime, JSValue& magerieNS);

    // Extract Color from JS object
    static Color GetColor(JSContext* ctx, ::JSValue obj);

    // Create JS object from Color
    static JSValue CreateColor(JSRuntime& runtime, const Color& color);
};

} // namespace magerie
