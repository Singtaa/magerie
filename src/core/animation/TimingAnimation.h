#pragma once

#include "animation/Animation.h"

namespace magerie {

class TimingAnimation : public Animation {
public:
    TimingAnimation(Element* target, AnimatableProperty property, float toValue,
                   const TimingConfig& config = TimingConfig::Default());

    bool Tick(double deltaTime) override;
    void RetargetTo(float newValue) override;

    // Timing configuration
    void SetConfig(const TimingConfig& config) { _config = config; }
    const TimingConfig& GetConfig() const { return _config; }

private:
    TimingConfig _config;
    float _startValue;
    double _elapsed = 0.0;      // Elapsed time in seconds
    bool _started = false;
};

} // namespace magerie
