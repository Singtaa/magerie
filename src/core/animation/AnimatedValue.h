#pragma once

#include "animation/Animation.h"
#include <cstdint>
#include <functional>
#include <memory>
#include <vector>

namespace magerie {

/**
 * AnimatedValue - A standalone animated number that exists independently of any element.
 *
 * This is the native backing for the JS SharedValue API. Unlike element-bound animations,
 * AnimatedValue can:
 * - Exist independently and drive multiple properties/elements
 * - Be used with interpolation to map to different output ranges
 * - Be composed with other AnimatedValues via derived values
 *
 * The value can be set immediately or animated using spring/timing animations.
 * Listeners are notified whenever the value changes (whether immediate or animated).
 */
class AnimatedValue {
public:
    using ChangeListener = std::function<void(float newValue)>;
    using CompleteListener = std::function<void()>;

    explicit AnimatedValue(float initialValue = 0.0f);
    ~AnimatedValue();

    // Non-copyable, movable
    AnimatedValue(const AnimatedValue&) = delete;
    AnimatedValue& operator=(const AnimatedValue&) = delete;
    AnimatedValue(AnimatedValue&&) noexcept;
    AnimatedValue& operator=(AnimatedValue&&) noexcept;

    // Get current value
    float GetValue() const { return _currentValue; }

    // Set value immediately (cancels any running animation)
    void SetValue(float value);

    // Animate to target value with spring physics
    void AnimateToSpring(float toValue, const SpringConfig& config = SpringConfig::Default(),
                         CompleteListener onComplete = nullptr);

    // Animate to target value with timing/easing
    void AnimateToTiming(float toValue, const TimingConfig& config = TimingConfig::Default(),
                         CompleteListener onComplete = nullptr);

    // Cancel any running animation, keeping current value
    void CancelAnimation();

    // Check if currently animating
    bool IsAnimating() const { return _isAnimating; }

    // Get target value (current value if not animating)
    float GetTargetValue() const { return _isAnimating ? _targetValue : _currentValue; }

    // Advance animation by deltaTime (seconds). Returns true if still animating.
    bool Tick(double deltaTime);

    // Unique identifier for this AnimatedValue
    uint64_t GetId() const { return _id; }

    // Listeners - called whenever value changes
    void AddChangeListener(ChangeListener listener);
    void RemoveAllChangeListeners();

private:
    float _currentValue;
    float _targetValue;
    float _velocity = 0.0f;
    uint64_t _id;
    bool _isAnimating = false;

    // Animation state
    enum class AnimationType { None, Spring, Timing };
    AnimationType _animationType = AnimationType::None;
    SpringConfig _springConfig;
    TimingConfig _timingConfig;
    double _elapsedTime = 0.0;
    float _startValue = 0.0f;
    CompleteListener _onComplete;

    // Listeners
    std::vector<ChangeListener> _changeListeners;

    void NotifyListeners();
    bool TickSpring(double deltaTime);
    bool TickTiming(double deltaTime);

    static uint64_t _nextId;
};

} // namespace magerie
