#pragma once

#include "Types.h"

namespace magerie {

// LayoutEvent

struct LayoutEvent {
    float x = 0.0f;       // x position relative to parent
    float y = 0.0f;       // y position relative to parent
    float width = 0.0f;   // element width
    float height = 0.0f;  // element height

    LayoutEvent() = default;
    LayoutEvent(float x, float y, float w, float h) : x(x), y(y), width(w), height(h) {}
    LayoutEvent(const Rect& rect) : x(rect.x), y(rect.y), width(rect.width), height(rect.height) {}
};

} // namespace magerie
