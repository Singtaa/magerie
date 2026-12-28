#pragma once

#include "animation/AnimatedValue.h"
#include <memory>
#include <unordered_map>
#include <vector>
#include <functional>

namespace magerie {

/**
 * AnimatedValueRegistry - Manages all SharedValues and their animations.
 *
 * This singleton-like class is responsible for:
 * - Creating and destroying AnimatedValue instances
 * - Ticking all active animations each frame
 * - Notifying JS when values change (for useAnimatedStyle)
 *
 * The registry is owned by App and ticked alongside AnimationController.
 */
class AnimatedValueRegistry {
public:
    using StyleUpdateCallback = std::function<void()>;

    AnimatedValueRegistry() = default;
    ~AnimatedValueRegistry() = default;

    // Non-copyable
    AnimatedValueRegistry(const AnimatedValueRegistry&) = delete;
    AnimatedValueRegistry& operator=(const AnimatedValueRegistry&) = delete;

    // Create a new AnimatedValue and return its ID
    uint64_t Create(float initialValue = 0.0f);

    // Destroy an AnimatedValue by ID
    void Destroy(uint64_t id);

    // Get an AnimatedValue by ID (returns nullptr if not found)
    AnimatedValue* Get(uint64_t id);

    // Get value directly (returns 0 if not found)
    float GetValue(uint64_t id) const;

    // Set value immediately
    void SetValue(uint64_t id, float value);

    // Animate to value with spring
    void AnimateSpring(uint64_t id, float toValue, const SpringConfig& config = SpringConfig::Default());

    // Animate to value with timing
    void AnimateTiming(uint64_t id, float toValue, const TimingConfig& config = TimingConfig::Default());

    // Cancel animation for a value
    void CancelAnimation(uint64_t id);

    // Check if a value is currently animating
    bool IsAnimating(uint64_t id) const;

    // Advance all animations by deltaTime (seconds). True when any animation
    // ticked, the step that ends one included: the values moved, so the frame
    // must draw. HasActiveAnimations says whether any are left.
    bool Tick(double deltaTime);

    // Check if there are any active animations
    bool HasActiveAnimations() const;

    // Get count of active values
    size_t GetValueCount() const { return _values.size(); }

    // Register a callback to be called when any value changes (for useAnimatedStyle)
    // Returns a handle for unregistering
    uint64_t RegisterStyleUpdateCallback(StyleUpdateCallback callback);
    void UnregisterStyleUpdateCallback(uint64_t handle);

    // Clear all values (for cleanup)
    void Clear();

private:
    std::unordered_map<uint64_t, std::unique_ptr<AnimatedValue>> _values;
    std::vector<uint64_t> _animatingIds; // IDs of currently animating values

    // Style update callbacks
    std::unordered_map<uint64_t, StyleUpdateCallback> _styleCallbacks;
    uint64_t _nextCallbackHandle = 1;
    bool _valuesChangedThisFrame = false;

    void OnValueChanged();
    void NotifyStyleCallbacks();
};

} // namespace magerie
