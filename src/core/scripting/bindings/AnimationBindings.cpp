#include "scripting/bindings/AnimationBindings.h"
#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/BindingServices.h"
#include <string>
#include <unordered_map>

namespace magerie {

void AnimationBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();

    // Register AnimatableProperty enum
    ::JSValue animProp = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, animProp, "Opacity", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::Opacity)));
    JS_SetPropertyStr(ctx, animProp, "TranslateX", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::TranslateX)));
    JS_SetPropertyStr(ctx, animProp, "TranslateY", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::TranslateY)));
    JS_SetPropertyStr(ctx, animProp, "ScaleX", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::ScaleX)));
    JS_SetPropertyStr(ctx, animProp, "ScaleY", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::ScaleY)));
    JS_SetPropertyStr(ctx, animProp, "Rotation", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::Rotation)));
    JS_SetPropertyStr(ctx, animProp, "SkewX", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::SkewX)));
    JS_SetPropertyStr(ctx, animProp, "SkewY", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::SkewY)));
    JS_SetPropertyStr(ctx, animProp, "BackgroundColorR", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BackgroundColorR)));
    JS_SetPropertyStr(ctx, animProp, "BackgroundColorG", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BackgroundColorG)));
    JS_SetPropertyStr(ctx, animProp, "BackgroundColorB", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BackgroundColorB)));
    JS_SetPropertyStr(ctx, animProp, "BackgroundColorA", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BackgroundColorA)));
    JS_SetPropertyStr(ctx, animProp, "BorderColorR", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BorderColorR)));
    JS_SetPropertyStr(ctx, animProp, "BorderColorG", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BorderColorG)));
    JS_SetPropertyStr(ctx, animProp, "BorderColorB", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BorderColorB)));
    JS_SetPropertyStr(ctx, animProp, "BorderColorA", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BorderColorA)));
    JS_SetPropertyStr(ctx, animProp, "CornerRadius", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::CornerRadius)));
    JS_SetPropertyStr(ctx, animProp, "BorderWidth", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BorderWidth)));
    JS_SetPropertyStr(ctx, animProp, "BlurRadius", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BlurRadius)));
    JS_SetPropertyStr(ctx, animProp, "BackdropBlurRadius", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::BackdropBlurRadius)));
    JS_SetPropertyStr(ctx, animProp, "Width", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::Width)));
    JS_SetPropertyStr(ctx, animProp, "Height", JS_NewInt32(ctx, static_cast<int>(AnimatableProperty::Height)));
    magerie.SetProperty("AnimatableProperty", JSValue(ctx, animProp));

    magerie.SetProperty("animate", runtime.NewFunction("animate",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, Animate(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("animateSpring", runtime.NewFunction("animateSpring",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, AnimateSpring(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("animateTiming", runtime.NewFunction("animateTiming",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, AnimateTiming(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("cancelAnimation", runtime.NewFunction("cancelAnimation",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, CancelAnimation(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("cancelAllAnimations", runtime.NewFunction("cancelAllAnimations",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, CancelAllAnimations(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("isAnimating", runtime.NewFunction("isAnimating",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, IsAnimating(c, JS_UNDEFINED, argc, argv));
        }));

    // SharedValue functions (new API)

    magerie.SetProperty("createSharedValue", runtime.NewFunction("createSharedValue",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, CreateSharedValue(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("destroySharedValue", runtime.NewFunction("destroySharedValue",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, DestroySharedValue(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("getSharedValue", runtime.NewFunction("getSharedValue",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, GetSharedValue(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("setSharedValue", runtime.NewFunction("setSharedValue",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, SetSharedValue(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("animateSharedValueSpring", runtime.NewFunction("animateSharedValueSpring",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, AnimateSharedValueSpring(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("animateSharedValueTiming", runtime.NewFunction("animateSharedValueTiming",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, AnimateSharedValueTiming(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("cancelSharedValueAnimation", runtime.NewFunction("cancelSharedValueAnimation",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, CancelSharedValueAnimation(c, JS_UNDEFINED, argc, argv));
        }));

    magerie.SetProperty("isSharedValueAnimating", runtime.NewFunction("isSharedValueAnimating",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, IsSharedValueAnimating(c, JS_UNDEFINED, argc, argv));
        }));
}

AnimatableProperty AnimationBindings::ParseProperty(JSContext* ctx, ::JSValue val) {
    // Accept either number (enum value) or string (property name)
    if (JS_IsNumber(val)) {
        int32_t v;
        JS_ToInt32(ctx, &v, val);
        return static_cast<AnimatableProperty>(v);
    }

    if (JS_IsString(val)) {
        const char* str = JS_ToCString(ctx, val);
        if (!str) return AnimatableProperty::Opacity;

        std::string name(str);
        JS_FreeCString(ctx, str);

        static const std::unordered_map<std::string, AnimatableProperty> propMap = {
            {"opacity", AnimatableProperty::Opacity},
            {"translateX", AnimatableProperty::TranslateX},
            {"translateY", AnimatableProperty::TranslateY},
            {"scaleX", AnimatableProperty::ScaleX},
            {"scaleY", AnimatableProperty::ScaleY},
            {"rotation", AnimatableProperty::Rotation},
            {"skewX", AnimatableProperty::SkewX},
            {"skewY", AnimatableProperty::SkewY},
            {"backgroundColorR", AnimatableProperty::BackgroundColorR},
            {"backgroundColorG", AnimatableProperty::BackgroundColorG},
            {"backgroundColorB", AnimatableProperty::BackgroundColorB},
            {"backgroundColorA", AnimatableProperty::BackgroundColorA},
            {"borderColorR", AnimatableProperty::BorderColorR},
            {"borderColorG", AnimatableProperty::BorderColorG},
            {"borderColorB", AnimatableProperty::BorderColorB},
            {"borderColorA", AnimatableProperty::BorderColorA},
            {"cornerRadius", AnimatableProperty::CornerRadius},
            {"borderWidth", AnimatableProperty::BorderWidth},
            {"blurRadius", AnimatableProperty::BlurRadius},
            {"backdropBlurRadius", AnimatableProperty::BackdropBlurRadius},
            {"width", AnimatableProperty::Width},
            {"height", AnimatableProperty::Height}
        };

        auto it = propMap.find(name);
        if (it != propMap.end()) {
            return it->second;
        }
    }

    return AnimatableProperty::Opacity;
}

SpringConfig AnimationBindings::ParseSpringConfig(JSContext* ctx, ::JSValue obj) {
    SpringConfig config = SpringConfig::Default();

    if (!JS_IsObject(obj)) return config;

    ::JSValue stiffness = JS_GetPropertyStr(ctx, obj, "stiffness");
    if (JS_IsNumber(stiffness)) {
        double v; JS_ToFloat64(ctx, &v, stiffness);
        config.stiffness = static_cast<float>(v);
    }
    JS_FreeValue(ctx, stiffness);

    ::JSValue damping = JS_GetPropertyStr(ctx, obj, "damping");
    if (JS_IsNumber(damping)) {
        double v; JS_ToFloat64(ctx, &v, damping);
        config.damping = static_cast<float>(v);
    }
    JS_FreeValue(ctx, damping);

    ::JSValue mass = JS_GetPropertyStr(ctx, obj, "mass");
    if (JS_IsNumber(mass)) {
        double v; JS_ToFloat64(ctx, &v, mass);
        config.mass = static_cast<float>(v);
    }
    JS_FreeValue(ctx, mass);

    return config;
}

TimingConfig AnimationBindings::ParseTimingConfig(JSContext* ctx, ::JSValue obj) {
    TimingConfig config = TimingConfig::Default();

    if (!JS_IsObject(obj)) return config;

    ::JSValue duration = JS_GetPropertyStr(ctx, obj, "duration");
    if (JS_IsNumber(duration)) {
        double v; JS_ToFloat64(ctx, &v, duration);
        config.duration = v;
    }
    JS_FreeValue(ctx, duration);

    ::JSValue delay = JS_GetPropertyStr(ctx, obj, "delay");
    if (JS_IsNumber(delay)) {
        double v; JS_ToFloat64(ctx, &v, delay);
        config.delay = v;
    }
    JS_FreeValue(ctx, delay);

    ::JSValue easing = JS_GetPropertyStr(ctx, obj, "easing");
    if (JS_IsNumber(easing)) {
        int32_t v; JS_ToInt32(ctx, &v, easing);
        config.easing = static_cast<EasingType>(v);
    } else if (JS_IsString(easing)) {
        const char* str = JS_ToCString(ctx, easing);
        if (str) {
            std::string name(str);
            JS_FreeCString(ctx, str);

            if (name == "linear") config.easing = EasingType::Linear;
            else if (name == "easeIn") config.easing = EasingType::EaseIn;
            else if (name == "easeOut") config.easing = EasingType::EaseOut;
            else if (name == "easeInOut") config.easing = EasingType::EaseInOut;
            else if (name == "easeInQuad") config.easing = EasingType::EaseInQuad;
            else if (name == "easeOutQuad") config.easing = EasingType::EaseOutQuad;
            else if (name == "easeInOutQuad") config.easing = EasingType::EaseInOutQuad;
            else if (name == "easeInCubic") config.easing = EasingType::EaseInCubic;
            else if (name == "easeOutCubic") config.easing = EasingType::EaseOutCubic;
            else if (name == "easeInOutCubic") config.easing = EasingType::EaseInOutCubic;
        }
    }
    JS_FreeValue(ctx, easing);

    return config;
}

// magerie.animate(element, property, toValue, config?)
// config: { type: "spring"|"timing", stiffness?, damping?, mass?, duration?, easing?, delay? }
::JSValue AnimationBindings::Animate(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimationController* controller = svc ? svc->animation : nullptr;
    if (!controller || argc < 3) {
        return JS_NewInt64(ctx, 0);
    }

    auto element = ElementBindings::GetElement(ctx, argv[0]);
    if (!element) {
        return JS_NewInt64(ctx, 0);
    }

    AnimatableProperty property = ParseProperty(ctx, argv[1]);

    double toValue;
    JS_ToFloat64(ctx, &toValue, argv[2]);

    uint64_t animId = 0;

    // Check config if provided
    if (argc > 3 && JS_IsObject(argv[3])) {
        ::JSValue typeVal = JS_GetPropertyStr(ctx, argv[3], "type");
        bool isSpring = true;

        if (JS_IsString(typeVal)) {
            const char* typeStr = JS_ToCString(ctx, typeVal);
            if (typeStr) {
                isSpring = (std::string(typeStr) != "timing");
                JS_FreeCString(ctx, typeStr);
            }
        }
        JS_FreeValue(ctx, typeVal);

        if (isSpring) {
            SpringConfig config = ParseSpringConfig(ctx, argv[3]);
            animId = controller->AnimateSpring(
                element.get(), property, static_cast<float>(toValue), config);
        } else {
            TimingConfig config = ParseTimingConfig(ctx, argv[3]);
            animId = controller->AnimateTiming(
                element.get(), property, static_cast<float>(toValue), config);
        }
    } else {
        // Default to spring
        animId = controller->AnimateSpring(
            element.get(), property, static_cast<float>(toValue));
    }

    return JS_NewInt64(ctx, static_cast<int64_t>(animId));
}

// magerie.animateSpring(element, property, toValue, springConfig?)
::JSValue AnimationBindings::AnimateSpring(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimationController* controller = svc ? svc->animation : nullptr;
    if (!controller || argc < 3) {
        return JS_NewInt64(ctx, 0);
    }

    auto element = ElementBindings::GetElement(ctx, argv[0]);
    if (!element) {
        return JS_NewInt64(ctx, 0);
    }

    AnimatableProperty property = ParseProperty(ctx, argv[1]);

    double toValue;
    JS_ToFloat64(ctx, &toValue, argv[2]);

    SpringConfig config = SpringConfig::Default();
    if (argc > 3) {
        config = ParseSpringConfig(ctx, argv[3]);
    }

    uint64_t animId = controller->AnimateSpring(
        element.get(), property, static_cast<float>(toValue), config);

    return JS_NewInt64(ctx, static_cast<int64_t>(animId));
}

// magerie.animateTiming(element, property, toValue, timingConfig?)
::JSValue AnimationBindings::AnimateTiming(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimationController* controller = svc ? svc->animation : nullptr;
    if (!controller || argc < 3) {
        return JS_NewInt64(ctx, 0);
    }

    auto element = ElementBindings::GetElement(ctx, argv[0]);
    if (!element) {
        return JS_NewInt64(ctx, 0);
    }

    AnimatableProperty property = ParseProperty(ctx, argv[1]);

    double toValue;
    JS_ToFloat64(ctx, &toValue, argv[2]);

    TimingConfig config = TimingConfig::Default();
    if (argc > 3) {
        config = ParseTimingConfig(ctx, argv[3]);
    }

    uint64_t animId = controller->AnimateTiming(
        element.get(), property, static_cast<float>(toValue), config);

    return JS_NewInt64(ctx, static_cast<int64_t>(animId));
}

// magerie.cancelAnimation(animId)
::JSValue AnimationBindings::CancelAnimation(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimationController* controller = svc ? svc->animation : nullptr;
    if (!controller || argc < 1) {
        return JS_UNDEFINED;
    }

    int64_t animId;
    JS_ToInt64(ctx, &animId, argv[0]);

    controller->Cancel(static_cast<uint64_t>(animId));

    return JS_UNDEFINED;
}

// magerie.cancelAllAnimations(element)
::JSValue AnimationBindings::CancelAllAnimations(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimationController* controller = svc ? svc->animation : nullptr;
    if (!controller || argc < 1) {
        return JS_UNDEFINED;
    }

    auto element = ElementBindings::GetElement(ctx, argv[0]);
    if (element) {
        controller->CancelAllForElement(element.get());
    }

    return JS_UNDEFINED;
}

// magerie.isAnimating(element, property?)
::JSValue AnimationBindings::IsAnimating(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimationController* controller = svc ? svc->animation : nullptr;
    if (!controller || argc < 1) {
        return JS_NewBool(ctx, false);
    }

    auto element = ElementBindings::GetElement(ctx, argv[0]);
    if (!element) {
        return JS_NewBool(ctx, false);
    }

    bool animating;
    if (argc > 1) {
        AnimatableProperty property = ParseProperty(ctx, argv[1]);
        animating = controller->IsAnimating(element.get(), property);
    } else {
        animating = controller->IsAnimating(element.get());
    }

    return JS_NewBool(ctx, animating);
}

// SharedValue Functions Implementation

// magerie.createSharedValue(initialValue: number) -> number
::JSValue AnimationBindings::CreateSharedValue(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimatedValueRegistry* registry = svc ? svc->sharedValues : nullptr;
    if (!registry) {
        return JS_NewInt64(ctx, 0);
    }

    double initialValue = 0.0;
    if (argc > 0 && JS_IsNumber(argv[0])) {
        JS_ToFloat64(ctx, &initialValue, argv[0]);
    }

    uint64_t id = registry->Create(static_cast<float>(initialValue));
    return JS_NewInt64(ctx, static_cast<int64_t>(id));
}

// magerie.destroySharedValue(id: number) -> void
::JSValue AnimationBindings::DestroySharedValue(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimatedValueRegistry* registry = svc ? svc->sharedValues : nullptr;
    if (!registry || argc < 1) {
        return JS_UNDEFINED;
    }

    int64_t id;
    JS_ToInt64(ctx, &id, argv[0]);

    registry->Destroy(static_cast<uint64_t>(id));
    return JS_UNDEFINED;
}

// magerie.getSharedValue(id: number) -> number
::JSValue AnimationBindings::GetSharedValue(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimatedValueRegistry* registry = svc ? svc->sharedValues : nullptr;
    if (!registry || argc < 1) {
        return JS_NewFloat64(ctx, 0.0);
    }

    int64_t id;
    JS_ToInt64(ctx, &id, argv[0]);

    float value = registry->GetValue(static_cast<uint64_t>(id));
    return JS_NewFloat64(ctx, value);
}

// magerie.setSharedValue(id: number, value: number) -> void
::JSValue AnimationBindings::SetSharedValue(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimatedValueRegistry* registry = svc ? svc->sharedValues : nullptr;
    if (!registry || argc < 2) {
        return JS_UNDEFINED;
    }

    int64_t id;
    JS_ToInt64(ctx, &id, argv[0]);

    double value;
    JS_ToFloat64(ctx, &value, argv[1]);

    registry->SetValue(static_cast<uint64_t>(id), static_cast<float>(value));
    // Immediate SharedValue writes don't participate in the animation tick path,
    // so nothing else would mark the frame dirty. Without this the software brush
    // cursor (and any other SharedValue-driven transform) only re-renders when
    // something else happens to dirty the scene — visibly laggy on fast pointer moves.
    if (svc) svc->MarkRenderDirty();
    return JS_UNDEFINED;
}

// magerie.animateSharedValueSpring(id: number, toValue: number, config?: SpringConfig) -> void
::JSValue AnimationBindings::AnimateSharedValueSpring(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimatedValueRegistry* registry = svc ? svc->sharedValues : nullptr;
    if (!registry || argc < 2) {
        return JS_UNDEFINED;
    }

    int64_t id;
    JS_ToInt64(ctx, &id, argv[0]);

    double toValue;
    JS_ToFloat64(ctx, &toValue, argv[1]);

    SpringConfig config = SpringConfig::Default();
    if (argc > 2) {
        config = ParseSpringConfig(ctx, argv[2]);
    }

    registry->AnimateSpring(static_cast<uint64_t>(id), static_cast<float>(toValue), config);
    return JS_UNDEFINED;
}

// magerie.animateSharedValueTiming(id: number, toValue: number, config?: TimingConfig) -> void
::JSValue AnimationBindings::AnimateSharedValueTiming(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimatedValueRegistry* registry = svc ? svc->sharedValues : nullptr;
    if (!registry || argc < 2) {
        return JS_UNDEFINED;
    }

    int64_t id;
    JS_ToInt64(ctx, &id, argv[0]);

    double toValue;
    JS_ToFloat64(ctx, &toValue, argv[1]);

    TimingConfig config = TimingConfig::Default();
    if (argc > 2) {
        config = ParseTimingConfig(ctx, argv[2]);
    }

    registry->AnimateTiming(static_cast<uint64_t>(id), static_cast<float>(toValue), config);
    return JS_UNDEFINED;
}

// magerie.cancelSharedValueAnimation(id: number) -> void
::JSValue AnimationBindings::CancelSharedValueAnimation(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimatedValueRegistry* registry = svc ? svc->sharedValues : nullptr;
    if (!registry || argc < 1) {
        return JS_UNDEFINED;
    }

    int64_t id;
    JS_ToInt64(ctx, &id, argv[0]);

    registry->CancelAnimation(static_cast<uint64_t>(id));
    return JS_UNDEFINED;
}

// magerie.isSharedValueAnimating(id: number) -> boolean
::JSValue AnimationBindings::IsSharedValueAnimating(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    AnimatedValueRegistry* registry = svc ? svc->sharedValues : nullptr;
    if (!registry || argc < 1) {
        return JS_NewBool(ctx, false);
    }

    int64_t id;
    JS_ToInt64(ctx, &id, argv[0]);

    bool animating = registry->IsAnimating(static_cast<uint64_t>(id));
    return JS_NewBool(ctx, animating);
}

} // namespace magerie
