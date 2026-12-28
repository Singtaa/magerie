#include "animation/AnimatedValue.h"
#include "animation/Easing.h"
#include <cmath>
#include <algorithm>

namespace magerie {

uint64_t AnimatedValue::_nextId = 1;

AnimatedValue::AnimatedValue(float initialValue)
    : _currentValue(initialValue)
    , _targetValue(initialValue)
    , _id(_nextId++) {
}

AnimatedValue::~AnimatedValue() = default;

AnimatedValue::AnimatedValue(AnimatedValue&& other) noexcept
    : _currentValue(other._currentValue)
    , _targetValue(other._targetValue)
    , _velocity(other._velocity)
    , _id(other._id)
    , _isAnimating(other._isAnimating)
    , _animationType(other._animationType)
    , _springConfig(other._springConfig)
    , _timingConfig(other._timingConfig)
    , _elapsedTime(other._elapsedTime)
    , _startValue(other._startValue)
    , _onComplete(std::move(other._onComplete))
    , _changeListeners(std::move(other._changeListeners)) {
    other._isAnimating = false;
}

AnimatedValue& AnimatedValue::operator=(AnimatedValue&& other) noexcept {
    if (this != &other) {
        _currentValue = other._currentValue;
        _targetValue = other._targetValue;
        _velocity = other._velocity;
        _id = other._id;
        _isAnimating = other._isAnimating;
        _animationType = other._animationType;
        _springConfig = other._springConfig;
        _timingConfig = other._timingConfig;
        _elapsedTime = other._elapsedTime;
        _startValue = other._startValue;
        _onComplete = std::move(other._onComplete);
        _changeListeners = std::move(other._changeListeners);
        other._isAnimating = false;
    }
    return *this;
}

void AnimatedValue::SetValue(float value) {
    CancelAnimation();
    if (_currentValue != value) {
        _currentValue = value;
        _targetValue = value;
        NotifyListeners();
    }
}

void AnimatedValue::AnimateToSpring(float toValue, const SpringConfig& config,
                                     CompleteListener onComplete) {
    // If already at target and not moving, no need to animate
    if (!_isAnimating && _currentValue == toValue) {
        if (onComplete) onComplete();
        return;
    }

    _targetValue = toValue;
    _springConfig = config;
    _animationType = AnimationType::Spring;
    _isAnimating = true;
    _onComplete = std::move(onComplete);
    // Keep current velocity for smooth retargeting
}

void AnimatedValue::AnimateToTiming(float toValue, const TimingConfig& config,
                                     CompleteListener onComplete) {
    // If already at target, no need to animate
    if (_currentValue == toValue) {
        if (onComplete) onComplete();
        return;
    }

    _targetValue = toValue;
    _timingConfig = config;
    _animationType = AnimationType::Timing;
    _isAnimating = true;
    _elapsedTime = -config.delay; // Negative to account for delay
    _startValue = _currentValue;
    _onComplete = std::move(onComplete);
    _velocity = 0.0f;
}

void AnimatedValue::CancelAnimation() {
    _isAnimating = false;
    _animationType = AnimationType::None;
    _velocity = 0.0f;
    _onComplete = nullptr;
}

bool AnimatedValue::Tick(double deltaTime) {
    if (!_isAnimating) return false;

    bool stillAnimating = false;
    float oldValue = _currentValue;

    switch (_animationType) {
        case AnimationType::Spring:
            stillAnimating = TickSpring(deltaTime);
            break;
        case AnimationType::Timing:
            stillAnimating = TickTiming(deltaTime);
            break;
        default:
            break;
    }

    // Notify listeners if value changed
    if (_currentValue != oldValue) {
        NotifyListeners();
    }

    // Handle completion
    if (!stillAnimating) {
        _isAnimating = false;
        _animationType = AnimationType::None;
        if (_onComplete) {
            auto callback = std::move(_onComplete);
            _onComplete = nullptr;
            callback();
        }
    }

    return stillAnimating;
}

bool AnimatedValue::TickSpring(double deltaTime) {
    // Spring physics simulation
    // F = -k * x - c * v (Hooke's law with damping)
    float displacement = _currentValue - _targetValue;

    float springForce = -_springConfig.stiffness * displacement;
    float dampingForce = -_springConfig.damping * _velocity;
    float acceleration = (springForce + dampingForce) / _springConfig.mass;

    // Semi-implicit Euler integration
    _velocity += acceleration * static_cast<float>(deltaTime);
    _currentValue += _velocity * static_cast<float>(deltaTime);

    // Check if settled
    bool velocityAtRest = std::abs(_velocity) < _springConfig.restVelocity;
    bool displacementAtRest = std::abs(_currentValue - _targetValue) < _springConfig.restDisplacement;

    if (velocityAtRest && displacementAtRest) {
        _currentValue = _targetValue;
        _velocity = 0.0f;
        return false; // Animation complete
    }

    return true; // Still animating
}

bool AnimatedValue::TickTiming(double deltaTime) {
    _elapsedTime += deltaTime * 1000.0; // Convert to milliseconds

    // Still in delay period
    if (_elapsedTime < 0) {
        return true;
    }

    double progress = _elapsedTime / _timingConfig.duration;

    if (progress >= 1.0) {
        _currentValue = _targetValue;
        return false; // Animation complete
    }

    // Apply easing
    float easedProgress = Easing::Apply(_timingConfig.easing, static_cast<float>(progress));

    // Interpolate value
    _currentValue = _startValue + (_targetValue - _startValue) * easedProgress;

    return true; // Still animating
}

void AnimatedValue::AddChangeListener(ChangeListener listener) {
    if (listener) {
        _changeListeners.push_back(std::move(listener));
    }
}

void AnimatedValue::RemoveAllChangeListeners() {
    _changeListeners.clear();
}

void AnimatedValue::NotifyListeners() {
    for (const auto& listener : _changeListeners) {
        listener(_currentValue);
    }
}

} // namespace magerie
