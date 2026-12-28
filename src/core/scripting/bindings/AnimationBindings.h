#pragma once

#include "scripting/JSRuntime.h"
#include "animation/AnimationController.h"
#include "animation/AnimatedValueRegistry.h"

namespace magerie {

class App;

/**
 * AnimationBindings - JavaScript bindings for animation APIs.
 *
 * Provides two animation systems:
 *
 * 1. Element-bound animations (legacy API):
 *    - magerie.animateSpring(element, property, toValue, config)
 *    - magerie.animateTiming(element, property, toValue, config)
 *    - Animations target specific element properties directly
 *
 * 2. SharedValue animations (new API):
 *    - magerie.createSharedValue(initialValue) -> id
 *    - magerie.getSharedValue(id) -> value
 *    - magerie.setSharedValue(id, value)
 *    - magerie.animateSharedValue(id, toValue, config)
 *    - Values exist independently and can drive multiple properties via useAnimatedStyle
 */
class AnimationBindings {
public:
    // Register animation functions on the magerie namespace
    static void Register(JSRuntime& runtime, JSValue& magerie);

private:

    // Element-bound animation functions (legacy API)

    static ::JSValue Animate(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);
    static ::JSValue AnimateSpring(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);
    static ::JSValue AnimateTiming(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);
    static ::JSValue CancelAnimation(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);
    static ::JSValue CancelAllAnimations(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);
    static ::JSValue IsAnimating(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // SharedValue animation functions (new API)

    // Create a new SharedValue and return its ID
    // magerie.createSharedValue(initialValue: number) -> number
    static ::JSValue CreateSharedValue(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // Destroy a SharedValue by ID
    // magerie.destroySharedValue(id: number) -> void
    static ::JSValue DestroySharedValue(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // Get the current value of a SharedValue
    // magerie.getSharedValue(id: number) -> number
    static ::JSValue GetSharedValue(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // Set a SharedValue immediately (cancels any animation)
    // magerie.setSharedValue(id: number, value: number) -> void
    static ::JSValue SetSharedValue(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // Animate a SharedValue to a target with spring physics
    // magerie.animateSharedValueSpring(id: number, toValue: number, config?: SpringConfig) -> void
    static ::JSValue AnimateSharedValueSpring(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // Animate a SharedValue to a target with timing/easing
    // magerie.animateSharedValueTiming(id: number, toValue: number, config?: TimingConfig) -> void
    static ::JSValue AnimateSharedValueTiming(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // Cancel any animation on a SharedValue
    // magerie.cancelSharedValueAnimation(id: number) -> void
    static ::JSValue CancelSharedValueAnimation(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // Check if a SharedValue is currently animating
    // magerie.isSharedValueAnimating(id: number) -> boolean
    static ::JSValue IsSharedValueAnimating(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv);

    // Helpers

    // Helper to parse animation property from string or number
    static AnimatableProperty ParseProperty(JSContext* ctx, ::JSValue val);

    // Helper to parse spring config from JS object
    static SpringConfig ParseSpringConfig(JSContext* ctx, ::JSValue obj);

    // Helper to parse timing config from JS object
    static TimingConfig ParseTimingConfig(JSContext* ctx, ::JSValue obj);
};

} // namespace magerie
