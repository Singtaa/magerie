#include "animation/AnimatedValueRegistry.h"
#include <algorithm>

namespace magerie {

uint64_t AnimatedValueRegistry::Create(float initialValue) {
    auto value = std::make_unique<AnimatedValue>(initialValue);
    uint64_t id = value->GetId();

    // Add change listener to track when values change
    value->AddChangeListener([this](float) {
        OnValueChanged();
    });

    _values[id] = std::move(value);
    return id;
}

void AnimatedValueRegistry::Destroy(uint64_t id) {
    // Remove from animating list if present
    _animatingIds.erase(
        std::remove(_animatingIds.begin(), _animatingIds.end(), id),
        _animatingIds.end()
    );

    _values.erase(id);
}

AnimatedValue* AnimatedValueRegistry::Get(uint64_t id) {
    auto it = _values.find(id);
    return it != _values.end() ? it->second.get() : nullptr;
}

float AnimatedValueRegistry::GetValue(uint64_t id) const {
    auto it = _values.find(id);
    return it != _values.end() ? it->second->GetValue() : 0.0f;
}

void AnimatedValueRegistry::SetValue(uint64_t id, float value) {
    auto* animValue = Get(id);
    if (animValue) {
        animValue->SetValue(value);
    }
}

void AnimatedValueRegistry::AnimateSpring(uint64_t id, float toValue, const SpringConfig& config) {
    auto* animValue = Get(id);
    if (!animValue) return;

    // Add to animating list if not already there
    if (std::find(_animatingIds.begin(), _animatingIds.end(), id) == _animatingIds.end()) {
        _animatingIds.push_back(id);
    }

    animValue->AnimateToSpring(toValue, config);
}

void AnimatedValueRegistry::AnimateTiming(uint64_t id, float toValue, const TimingConfig& config) {
    auto* animValue = Get(id);
    if (!animValue) return;

    // Add to animating list if not already there
    if (std::find(_animatingIds.begin(), _animatingIds.end(), id) == _animatingIds.end()) {
        _animatingIds.push_back(id);
    }

    animValue->AnimateToTiming(toValue, config);
}

void AnimatedValueRegistry::CancelAnimation(uint64_t id) {
    auto* animValue = Get(id);
    if (animValue) {
        animValue->CancelAnimation();
    }

    // Remove from animating list
    _animatingIds.erase(
        std::remove(_animatingIds.begin(), _animatingIds.end(), id),
        _animatingIds.end()
    );
}

bool AnimatedValueRegistry::IsAnimating(uint64_t id) const {
    auto it = _values.find(id);
    return it != _values.end() && it->second->IsAnimating();
}

bool AnimatedValueRegistry::Tick(double deltaTime) {
    if (_animatingIds.empty()) return false;

    _valuesChangedThisFrame = false;
    std::vector<uint64_t> completedIds;

    for (uint64_t id : _animatingIds) {
        auto* animValue = Get(id);
        if (!animValue) {
            completedIds.push_back(id);
            continue;
        }

        bool stillAnimating = animValue->Tick(deltaTime);
        if (!stillAnimating) {
            completedIds.push_back(id);
        }
    }

    // Remove completed animations from the list
    for (uint64_t id : completedIds) {
        _animatingIds.erase(
            std::remove(_animatingIds.begin(), _animatingIds.end(), id),
            _animatingIds.end()
        );
    }

    // Notify style callbacks if any values changed
    if (_valuesChangedThisFrame) {
        NotifyStyleCallbacks();
    }

    // Every animation that ticked moved its value, the one that just ended
    // included: its last step lands on the target (#1116: reporting only the
    // animations left let that step draw nothing).
    return true;
}

bool AnimatedValueRegistry::HasActiveAnimations() const {
    return !_animatingIds.empty();
}

uint64_t AnimatedValueRegistry::RegisterStyleUpdateCallback(StyleUpdateCallback callback) {
    uint64_t handle = _nextCallbackHandle++;
    _styleCallbacks[handle] = std::move(callback);
    return handle;
}

void AnimatedValueRegistry::UnregisterStyleUpdateCallback(uint64_t handle) {
    _styleCallbacks.erase(handle);
}

void AnimatedValueRegistry::Clear() {
    _animatingIds.clear();
    _values.clear();
    // Don't clear callbacks - they might still be needed
}

void AnimatedValueRegistry::OnValueChanged() {
    _valuesChangedThisFrame = true;
}

void AnimatedValueRegistry::NotifyStyleCallbacks() {
    // Call all registered style update callbacks
    for (const auto& [handle, callback] : _styleCallbacks) {
        callback();
    }
}

} // namespace magerie
