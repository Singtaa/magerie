#include "animation/TimingAnimation.h"
#include "animation/Easing.h"
#include <algorithm>

namespace magerie {

TimingAnimation::TimingAnimation(Element* target, AnimatableProperty property,
                                 float toValue, const TimingConfig& config)
    : Animation(target, property, toValue)
    , _config(config)
    , _startValue(_currentValue) {
}

bool TimingAnimation::Tick(double deltaTime) {
    if (_complete) return true;

    // Handle delay
    double delaySeconds = _config.delay / 1000.0;
    if (!_started) {
        _elapsed += deltaTime;
        if (_elapsed < delaySeconds) {
            return false;
        }
        _elapsed -= delaySeconds;
        _started = true;
        _startValue = _currentValue;
    } else {
        _elapsed += deltaTime;
    }

    // Calculate progress (0 to 1)
    double durationSeconds = _config.duration / 1000.0;
    float progress = static_cast<float>(std::min(_elapsed / durationSeconds, 1.0));

    // Apply easing
    float easedProgress = Easing::Apply(_config.easing, progress);

    // Interpolate
    _currentValue = _startValue + (_targetValue - _startValue) * easedProgress;

    // Check if complete
    if (progress >= 1.0f) {
        _currentValue = _targetValue;
        _complete = true;

        if (_onComplete) {
            _onComplete();
        }
    }

    return _complete;
}

void TimingAnimation::RetargetTo(float newValue) {
    // Start fresh animation from current position to new target
    _startValue = _currentValue;
    _targetValue = newValue;
    _elapsed = 0.0;
    _started = true;  // Skip delay on retarget
    _complete = false;
}

} // namespace magerie
