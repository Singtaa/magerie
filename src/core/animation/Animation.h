#pragma once

#include "Types.h"
#include <cstdint>
#include <functional>

namespace magerie {

class Element;

// Properties that can be animated
enum class AnimatableProperty {
    Opacity,
    TranslateX,
    TranslateY,
    ScaleX,
    ScaleY,
    Rotation,
    SkewX,
    SkewY,
    BackgroundColorR,
    BackgroundColorG,
    BackgroundColorB,
    BackgroundColorA,
    BorderColorR,
    BorderColorG,
    BorderColorB,
    BorderColorA,
    CornerRadius,
    BorderWidth,
    BlurRadius,
    BackdropBlurRadius,
    // Layout (Yoga) — interpolation drives SetWidth/SetHeight per frame; the
    // existing App::Update loop relayouts on the next tick. Number values only;
    // auto/percent style widths fall through to the direct setter unchanged.
    Width,
    Height
};

// Animation type
enum class AnimationType {
    Spring,
    Timing
};

// Easing function type
enum class EasingType {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    EaseInQuad,
    EaseOutQuad,
    EaseInOutQuad,
    EaseInCubic,
    EaseOutCubic,
    EaseInOutCubic
};

// Configuration for spring animations
struct SpringConfig {
    float stiffness = 300.0f;   // Spring stiffness (k)
    float damping = 20.0f;      // Damping coefficient
    float mass = 1.0f;          // Mass
    float restVelocity = 0.01f; // Velocity threshold for rest
    float restDisplacement = 0.01f; // Displacement threshold for rest

    static SpringConfig Default() { return SpringConfig{}; }
    static SpringConfig Bouncy() { return SpringConfig{300.0f, 10.0f, 1.0f}; }
    static SpringConfig Stiff() { return SpringConfig{500.0f, 30.0f, 1.0f}; }
    static SpringConfig Gentle() { return SpringConfig{150.0f, 15.0f, 1.0f}; }
};

// Configuration for timing-based animations
struct TimingConfig {
    double duration = 300.0;    // Duration in milliseconds
    EasingType easing = EasingType::EaseOut;
    double delay = 0.0;         // Delay before start in milliseconds

    static TimingConfig Default() { return TimingConfig{}; }
};

// Combined animation configuration
struct AnimationConfig {
    AnimationType type = AnimationType::Spring;
    SpringConfig spring;
    TimingConfig timing;
    std::function<void()> onComplete;

    static AnimationConfig Spring(SpringConfig cfg = SpringConfig::Default()) {
        AnimationConfig config;
        config.type = AnimationType::Spring;
        config.spring = cfg;
        return config;
    }

    static AnimationConfig Timing(double duration, EasingType easing = EasingType::EaseOut) {
        AnimationConfig config;
        config.type = AnimationType::Timing;
        config.timing.duration = duration;
        config.timing.easing = easing;
        return config;
    }
};

// Base animation class
class Animation {
public:
    Animation(Element* target, AnimatableProperty property, float toValue);
    virtual ~Animation() = default;

    // Non-copyable
    Animation(const Animation&) = delete;
    Animation& operator=(const Animation&) = delete;

    // Advance animation by deltaTime (in seconds)
    // Returns true when animation is complete
    virtual bool Tick(double deltaTime) = 0;

    // Apply the current value to the target element
    void Apply();

    // Getters
    Element* GetTarget() const { return _target; }
    AnimatableProperty GetProperty() const { return _property; }
    float GetCurrentValue() const { return _currentValue; }
    float GetTargetValue() const { return _targetValue; }
    uint64_t GetId() const { return _id; }
    bool IsComplete() const { return _complete; }

    // Retarget animation to new value (for interruption handling)
    virtual void RetargetTo(float newValue);

    // Callback
    void SetOnComplete(std::function<void()> callback) { _onComplete = std::move(callback); }

protected:
    Element* _target;
    AnimatableProperty _property;
    float _currentValue;
    float _targetValue;
    uint64_t _id;
    bool _complete = false;
    std::function<void()> _onComplete;

    static uint64_t _nextId;

    // Get current property value from element
    float GetPropertyValue() const;
    // Set property value on element
    void SetPropertyValue(float value);
};

} // namespace magerie
