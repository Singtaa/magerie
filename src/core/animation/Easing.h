#pragma once

#include "animation/Animation.h"
#include <cmath>

namespace magerie {

// Easing functions - take normalized time t (0-1) and return eased value (0-1)
class Easing {
public:
    static float Apply(EasingType type, float t) {
        switch (type) {
            case EasingType::Linear:
                return t;

            case EasingType::EaseIn:
                return EaseInCubic(t);

            case EasingType::EaseOut:
                return EaseOutCubic(t);

            case EasingType::EaseInOut:
                return EaseInOutCubic(t);

            case EasingType::EaseInQuad:
                return EaseInQuad(t);

            case EasingType::EaseOutQuad:
                return EaseOutQuad(t);

            case EasingType::EaseInOutQuad:
                return EaseInOutQuad(t);

            case EasingType::EaseInCubic:
                return EaseInCubic(t);

            case EasingType::EaseOutCubic:
                return EaseOutCubic(t);

            case EasingType::EaseInOutCubic:
                return EaseInOutCubic(t);
        }
        return t;
    }

private:
    // Quadratic easing
    static float EaseInQuad(float t) {
        return t * t;
    }

    static float EaseOutQuad(float t) {
        return t * (2.0f - t);
    }

    static float EaseInOutQuad(float t) {
        if (t < 0.5f) {
            return 2.0f * t * t;
        }
        return -1.0f + (4.0f - 2.0f * t) * t;
    }

    // Cubic easing
    static float EaseInCubic(float t) {
        return t * t * t;
    }

    static float EaseOutCubic(float t) {
        float f = t - 1.0f;
        return f * f * f + 1.0f;
    }

    static float EaseInOutCubic(float t) {
        if (t < 0.5f) {
            return 4.0f * t * t * t;
        }
        float f = 2.0f * t - 2.0f;
        return 0.5f * f * f * f + 1.0f;
    }
};

} // namespace magerie
