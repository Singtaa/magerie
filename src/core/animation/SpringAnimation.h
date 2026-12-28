#pragma once

#include "animation/Animation.h"

namespace magerie {

class SpringAnimation : public Animation {
public:
    SpringAnimation(Element* target, AnimatableProperty property, float toValue,
                   const SpringConfig& config = SpringConfig::Default());

    bool Tick(double deltaTime) override;
    void RetargetTo(float newValue) override;

    // Spring configuration
    void SetConfig(const SpringConfig& config) { _config = config; }
    const SpringConfig& GetConfig() const { return _config; }

private:
    SpringConfig _config;
    float _velocity = 0.0f;
};

} // namespace magerie
