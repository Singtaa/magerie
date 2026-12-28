#include "animation/AnimationController.h"
#include <algorithm>

namespace magerie {

bool AnimationController::Tick(double deltaTime) {
    if (_animations.empty()) return false;

    // Tick all animations and collect completed ones
    std::vector<uint64_t> completedIds;

    for (auto& anim : _animations) {
        bool complete = anim->Tick(deltaTime);
        anim->Apply();

        if (complete) {
            completedIds.push_back(anim->GetId());
        }
    }

    // Remove completed animations
    for (uint64_t id : completedIds) {
        RemoveAnimation(id);
    }

    return !_animations.empty();
}

uint64_t AnimationController::AnimateSpring(Element* target, AnimatableProperty property,
                                            float toValue, const SpringConfig& config,
                                            std::function<void()> onComplete) {
    // Cancel any existing animation on this property
    CancelAllForProperty(target, property);

    auto anim = std::make_unique<SpringAnimation>(target, property, toValue, config);
    if (onComplete) {
        anim->SetOnComplete(std::move(onComplete));
    }

    uint64_t id = anim->GetId();
    UpdateElementIndex(anim.get());
    _animations.push_back(std::move(anim));

    return id;
}

uint64_t AnimationController::AnimateTiming(Element* target, AnimatableProperty property,
                                            float toValue, const TimingConfig& config,
                                            std::function<void()> onComplete) {
    // Cancel any existing animation on this property
    CancelAllForProperty(target, property);

    auto anim = std::make_unique<TimingAnimation>(target, property, toValue, config);
    if (onComplete) {
        anim->SetOnComplete(std::move(onComplete));
    }

    uint64_t id = anim->GetId();
    UpdateElementIndex(anim.get());
    _animations.push_back(std::move(anim));

    return id;
}

uint64_t AnimationController::Animate(Element* target, AnimatableProperty property,
                                      float toValue, const AnimationConfig& config) {
    if (config.type == AnimationType::Spring) {
        return AnimateSpring(target, property, toValue, config.spring, config.onComplete);
    } else {
        return AnimateTiming(target, property, toValue, config.timing, config.onComplete);
    }
}

void AnimationController::Cancel(uint64_t animationId) {
    RemoveAnimation(animationId);
}

void AnimationController::CancelAllForElement(Element* element) {
    auto it = _elementAnimations.find(element);
    if (it == _elementAnimations.end()) return;

    // Copy IDs since we're modifying the collection
    std::vector<uint64_t> ids = it->second;
    for (uint64_t id : ids) {
        RemoveAnimation(id);
    }
}

void AnimationController::CancelAllForProperty(Element* element, AnimatableProperty property) {
    auto it = _elementAnimations.find(element);
    if (it == _elementAnimations.end()) return;

    std::vector<uint64_t> toRemove;
    for (uint64_t id : it->second) {
        // Find the animation with this ID
        for (auto& anim : _animations) {
            if (anim->GetId() == id && anim->GetProperty() == property) {
                toRemove.push_back(id);
                break;
            }
        }
    }

    for (uint64_t id : toRemove) {
        RemoveAnimation(id);
    }
}

void AnimationController::CancelAll() {
    _animations.clear();
    _elementAnimations.clear();
}

bool AnimationController::IsAnimating(Element* element) const {
    auto it = _elementAnimations.find(element);
    return it != _elementAnimations.end() && !it->second.empty();
}

bool AnimationController::IsAnimating(Element* element, AnimatableProperty property) const {
    auto it = _elementAnimations.find(element);
    if (it == _elementAnimations.end()) return false;

    for (uint64_t id : it->second) {
        for (const auto& anim : _animations) {
            if (anim->GetId() == id && anim->GetProperty() == property) {
                return true;
            }
        }
    }
    return false;
}

bool AnimationController::TargetValue(const Element* element, AnimatableProperty property, float& out) const {
    auto it = _elementAnimations.find(const_cast<Element*>(element));
    if (it == _elementAnimations.end()) return false;
    for (uint64_t id : it->second) {
        for (const auto& anim : _animations) {
            if (anim->GetId() == id && anim->GetProperty() == property) {
                out = anim->GetTargetValue();
                return true;
            }
        }
    }
    return false;
}

void AnimationController::OnElementDestroyed(Element* element) {
    CancelAllForElement(element);
}

void AnimationController::RemoveAnimation(uint64_t id) {
    auto it = std::find_if(_animations.begin(), _animations.end(),
        [id](const auto& anim) { return anim->GetId() == id; });

    if (it != _animations.end()) {
        Element* element = (*it)->GetTarget();
        RemoveFromElementIndex(element, id);
        _animations.erase(it);
    }
}

void AnimationController::UpdateElementIndex(Animation* anim) {
    Element* element = anim->GetTarget();
    if (element) {
        _elementAnimations[element].push_back(anim->GetId());
    }
}

void AnimationController::RemoveFromElementIndex(Element* element, uint64_t id) {
    auto it = _elementAnimations.find(element);
    if (it == _elementAnimations.end()) return;

    auto& ids = it->second;
    ids.erase(std::remove(ids.begin(), ids.end(), id), ids.end());

    if (ids.empty()) {
        _elementAnimations.erase(it);
    }
}

} // namespace magerie
