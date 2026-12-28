#pragma once

#include "animation/Animation.h"
#include "animation/SpringAnimation.h"
#include "animation/TimingAnimation.h"
#include <memory>
#include <vector>
#include <unordered_map>
#include <functional>

namespace magerie {

class Element;

class AnimationController {
public:
    AnimationController() = default;
    ~AnimationController() = default;

    // Non-copyable
    AnimationController(const AnimationController&) = delete;
    AnimationController& operator=(const AnimationController&) = delete;

    // Advance all animations by deltaTime (in seconds)
    // Returns true if any animations are still active
    bool Tick(double deltaTime);

    // Create a spring animation
    uint64_t AnimateSpring(Element* target, AnimatableProperty property, float toValue,
                          const SpringConfig& config = SpringConfig::Default(),
                          std::function<void()> onComplete = nullptr);

    // Create a timing-based animation
    uint64_t AnimateTiming(Element* target, AnimatableProperty property, float toValue,
                          const TimingConfig& config = TimingConfig::Default(),
                          std::function<void()> onComplete = nullptr);

    // Generic animate with config
    uint64_t Animate(Element* target, AnimatableProperty property, float toValue,
                    const AnimationConfig& config);

    // Cancel animations
    void Cancel(uint64_t animationId);
    void CancelAllForElement(Element* element);
    void CancelAllForProperty(Element* element, AnimatableProperty property);
    void CancelAll();

    // Query state
    bool IsAnimating(Element* element) const;
    bool IsAnimating(Element* element, AnimatableProperty property) const;
    // Where an animation of the property is headed: false when none runs. The
    // contrast audit judges a fade where it lands (#922 H8).
    bool TargetValue(const Element* element, AnimatableProperty property, float& out) const;
    bool HasActiveAnimations() const { return !_animations.empty(); }
    size_t GetActiveAnimationCount() const { return _animations.size(); }

    // Called when an element is about to be destroyed
    void OnElementDestroyed(Element* element);

private:
    std::vector<std::unique_ptr<Animation>> _animations;

    // Index for quick lookup by element
    std::unordered_map<Element*, std::vector<uint64_t>> _elementAnimations;

    void RemoveAnimation(uint64_t id);
    void UpdateElementIndex(Animation* anim);
    void RemoveFromElementIndex(Element* element, uint64_t id);
};

} // namespace magerie
