#include "animation/SpringAnimation.h"
#include <cmath>

namespace magerie {

SpringAnimation::SpringAnimation(Element* target, AnimatableProperty property,
                                 float toValue, const SpringConfig& config)
    : Animation(target, property, toValue)
    , _config(config) {
}

bool SpringAnimation::Tick(double deltaTime) {
    if (_complete) return true;

    // Spring physics simulation
    // F = -k * x - c * v (Hooke's law with damping)
    // where x = displacement from target, k = stiffness, c = damping

    float displacement = _currentValue - _targetValue;

    // Calculate spring force
    float springForce = -_config.stiffness * displacement;
    float dampingForce = -_config.damping * _velocity;
    float acceleration = (springForce + dampingForce) / _config.mass;

    // Update velocity and position using semi-implicit Euler integration
    _velocity += acceleration * static_cast<float>(deltaTime);
    _currentValue += _velocity * static_cast<float>(deltaTime);

    // Check if animation has settled
    bool velocityAtRest = std::abs(_velocity) < _config.restVelocity;
    bool displacementAtRest = std::abs(_currentValue - _targetValue) < _config.restDisplacement;

    if (velocityAtRest && displacementAtRest) {
        _currentValue = _targetValue;
        _velocity = 0.0f;
        _complete = true;

        if (_onComplete) {
            _onComplete();
        }
    }

    return _complete;
}

void SpringAnimation::RetargetTo(float newValue) {
    // Keep current position and velocity, just change target
    // This creates smooth retargeting behavior
    _targetValue = newValue;
    _complete = false;
}

} // namespace magerie
