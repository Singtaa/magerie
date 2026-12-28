#include "animation/Animation.h"
#include "elements/Element.h"
#include "elements/BoxElement.h"
#include <algorithm>
#include <cmath>

namespace magerie {

uint64_t Animation::_nextId = 1;

Animation::Animation(Element* target, AnimatableProperty property, float toValue)
    : _target(target)
    , _property(property)
    , _targetValue(toValue)
    , _id(_nextId++) {
    _currentValue = GetPropertyValue();
}

void Animation::Apply() {
    SetPropertyValue(_currentValue);
}

void Animation::RetargetTo(float newValue) {
    _targetValue = newValue;
    _complete = false;
}

float Animation::GetPropertyValue() const {
    if (!_target) return 0.0f;

    switch (_property) {
        case AnimatableProperty::Opacity:
            return _target->GetOpacity();

        case AnimatableProperty::TranslateX:
            return _target->GetTransform().translateX;

        case AnimatableProperty::TranslateY:
            return _target->GetTransform().translateY;

        case AnimatableProperty::ScaleX:
            return _target->GetTransform().scaleX;

        case AnimatableProperty::ScaleY:
            return _target->GetTransform().scaleY;

        case AnimatableProperty::Rotation:
            return _target->GetTransform().rotation;

        case AnimatableProperty::SkewX:
            return _target->GetTransform().skewX;

        case AnimatableProperty::SkewY:
            return _target->GetTransform().skewY;

        case AnimatableProperty::Width:
            return _target->GetWidth();

        case AnimatableProperty::Height:
            return _target->GetHeight();

        case AnimatableProperty::BackgroundColorR:
        case AnimatableProperty::BackgroundColorG:
        case AnimatableProperty::BackgroundColorB:
        case AnimatableProperty::BackgroundColorA:
        case AnimatableProperty::BorderColorR:
        case AnimatableProperty::BorderColorG:
        case AnimatableProperty::BorderColorB:
        case AnimatableProperty::BorderColorA:
        case AnimatableProperty::CornerRadius:
        case AnimatableProperty::BorderWidth:
        case AnimatableProperty::BlurRadius:
        case AnimatableProperty::BackdropBlurRadius:
            if (auto* box = dynamic_cast<BoxElement*>(_target)) {
                switch (_property) {
                    case AnimatableProperty::BackgroundColorR:
                        return box->GetBackgroundColor().r;
                    case AnimatableProperty::BackgroundColorG:
                        return box->GetBackgroundColor().g;
                    case AnimatableProperty::BackgroundColorB:
                        return box->GetBackgroundColor().b;
                    case AnimatableProperty::BackgroundColorA:
                        return box->GetBackgroundColor().a;
                    case AnimatableProperty::BorderColorR:
                        return box->GetBorderColor().r;
                    case AnimatableProperty::BorderColorG:
                        return box->GetBorderColor().g;
                    case AnimatableProperty::BorderColorB:
                        return box->GetBorderColor().b;
                    case AnimatableProperty::BorderColorA:
                        return box->GetBorderColor().a;
                    case AnimatableProperty::CornerRadius:
                        return box->GetCornerRadius();
                    case AnimatableProperty::BorderWidth:
                        return box->GetBorderWidth();
                    case AnimatableProperty::BlurRadius:
                        return box->GetBlurRadius();
                    case AnimatableProperty::BackdropBlurRadius:
                        return box->GetBackdropBlurRadius();
                    default:
                        break;
                }
            }
            return 0.0f;
    }

    return 0.0f;
}

void Animation::SetPropertyValue(float value) {
    if (!_target) return;

    switch (_property) {
        case AnimatableProperty::Opacity:
            _target->SetOpacity(value);
            break;

        case AnimatableProperty::Width:
            // Yoga silently drops NaN (StyleLength conversion) and accepts
            // negatives without clamping. NaN can leak in when the start
            // value comes from an unlaid-out node (YGNodeLayoutGetWidth is
            // NaN pre-first-layout); negatives can leak from spring
            // overshoot. Both produce silent wrong-rendering, so guard here.
            if (!std::isnan(value)) {
                _target->SetWidth(std::max(0.0f, value));
            }
            break;

        case AnimatableProperty::Height:
            if (!std::isnan(value)) {
                _target->SetHeight(std::max(0.0f, value));
            }
            break;

        case AnimatableProperty::TranslateX: {
            Transform2D t = _target->GetTransform();
            t.translateX = value;
            _target->SetTransform(t);
            break;
        }

        case AnimatableProperty::TranslateY: {
            Transform2D t = _target->GetTransform();
            t.translateY = value;
            _target->SetTransform(t);
            break;
        }

        case AnimatableProperty::ScaleX: {
            Transform2D t = _target->GetTransform();
            t.scaleX = value;
            _target->SetTransform(t);
            break;
        }

        case AnimatableProperty::ScaleY: {
            Transform2D t = _target->GetTransform();
            t.scaleY = value;
            _target->SetTransform(t);
            break;
        }

        case AnimatableProperty::Rotation: {
            Transform2D t = _target->GetTransform();
            t.rotation = value;
            _target->SetTransform(t);
            break;
        }

        case AnimatableProperty::SkewX: {
            Transform2D t = _target->GetTransform();
            t.skewX = value;
            _target->SetTransform(t);
            break;
        }

        case AnimatableProperty::SkewY: {
            Transform2D t = _target->GetTransform();
            t.skewY = value;
            _target->SetTransform(t);
            break;
        }

        case AnimatableProperty::BackgroundColorR:
        case AnimatableProperty::BackgroundColorG:
        case AnimatableProperty::BackgroundColorB:
        case AnimatableProperty::BackgroundColorA:
        case AnimatableProperty::BorderColorR:
        case AnimatableProperty::BorderColorG:
        case AnimatableProperty::BorderColorB:
        case AnimatableProperty::BorderColorA:
        case AnimatableProperty::CornerRadius:
        case AnimatableProperty::BorderWidth:
        case AnimatableProperty::BlurRadius:
        case AnimatableProperty::BackdropBlurRadius:
            if (auto* box = dynamic_cast<BoxElement*>(_target)) {
                switch (_property) {
                    case AnimatableProperty::BackgroundColorR: {
                        Color c = box->GetBackgroundColor();
                        c.r = value;
                        box->SetBackgroundColor(c);
                        break;
                    }
                    case AnimatableProperty::BackgroundColorG: {
                        Color c = box->GetBackgroundColor();
                        c.g = value;
                        box->SetBackgroundColor(c);
                        break;
                    }
                    case AnimatableProperty::BackgroundColorB: {
                        Color c = box->GetBackgroundColor();
                        c.b = value;
                        box->SetBackgroundColor(c);
                        break;
                    }
                    case AnimatableProperty::BackgroundColorA: {
                        Color c = box->GetBackgroundColor();
                        c.a = value;
                        box->SetBackgroundColor(c);
                        break;
                    }
                    case AnimatableProperty::BorderColorR: {
                        Color c = box->GetBorderColor();
                        c.r = value;
                        box->SetBorderColor(c);
                        break;
                    }
                    case AnimatableProperty::BorderColorG: {
                        Color c = box->GetBorderColor();
                        c.g = value;
                        box->SetBorderColor(c);
                        break;
                    }
                    case AnimatableProperty::BorderColorB: {
                        Color c = box->GetBorderColor();
                        c.b = value;
                        box->SetBorderColor(c);
                        break;
                    }
                    case AnimatableProperty::BorderColorA: {
                        Color c = box->GetBorderColor();
                        c.a = value;
                        box->SetBorderColor(c);
                        break;
                    }
                    case AnimatableProperty::CornerRadius:
                        box->SetCornerRadius(value);
                        break;
                    case AnimatableProperty::BorderWidth:
                        box->SetBorderWidth(value);
                        break;
                    case AnimatableProperty::BlurRadius:
                        box->SetBlurRadius(value);
                        break;
                    case AnimatableProperty::BackdropBlurRadius:
                        box->SetBackdropBlurRadius(value);
                        break;
                    default:
                        break;
                }
            }
            break;
    }
}

} // namespace magerie
