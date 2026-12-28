#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

class TextBindings {
public:
    // Register text-related utilities on the magerie namespace.
    // Adds magerie.getFontMetrics(style) returning typographic landmarks
    // (ascent, descent, capHeight, xHeight) for a given font + size.
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
