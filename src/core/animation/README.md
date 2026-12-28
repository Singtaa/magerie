# Animation System

Native animation system for Magerie. Interpolation runs in C++ for performance.

## Overview

Magerie provides two animation paradigms:

1. **Element-bound animations** - Animations target specific element properties
2. **SharedValue animations** - Values exist independently and can drive multiple properties

## Files

Shape file: `Animation.h` (`AnimatableProperty`, `SpringConfig`, `TimingConfig`, `AnimationConfig`, `EasingType`). JS binding: `src/core/scripting/bindings/AnimationBindings.cpp`.

### Core Animation Classes
- **Animation.h/cpp** - Base animation class and types (AnimatableProperty, AnimationConfig)
- **Easing.h** - Easing functions (linear, ease-in, ease-out, cubic, etc.)
- **SpringAnimation.h/cpp** - Physics-based spring animations
- **TimingAnimation.h/cpp** - Duration-based animations with easing
- **AnimationController.h/cpp** - Manages element-bound animations

### SharedValue System (Reanimated-style)
- **AnimatedValue.h/cpp** - Standalone animated number that exists independently of elements
- **AnimatedValueRegistry.h/cpp** - Manages all SharedValues and their animations

## Element-bound Animations (Legacy API)

### From C++

```cpp
// Get animation controller from App
AnimationController* controller = app->GetAnimationController();

// Spring animation (natural feel)
controller->AnimateSpring(element, AnimatableProperty::Opacity, 1.0f,
    SpringConfig::Default());

// Timing animation (precise duration)
controller->AnimateTiming(element, AnimatableProperty::ScaleX, 1.5f,
    TimingConfig{300.0, EasingType::EaseOut});
```

### From JavaScript

```tsx
// Using useAnimation hook
const animStyle = useAnimation({
    opacity: isActive ? 1 : 0.6,
    scale: isActive ? 1.1 : 1,
}, { type: 'spring', preset: 'bouncy' })

return <View style={[styles.box, animStyle]} />
```

## SharedValue Animations (New API)

SharedValues are animated numbers that exist independently of any element.
They follow the React Native Reanimated pattern.

### From JavaScript

```tsx
import { useSharedValue, useAnimatedStyle, withSpring, interpolate } from "magerie-react"

function AnimatedCard() {
    // Create a SharedValue
    const scale = useSharedValue(1)

    // Create animated style driven by the SharedValue
    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ scale: scale.value }],
        opacity: interpolate(scale.value, [0.9, 1], [0.5, 1]),
    }), { dependencies: [scale] })

    return (
        <Pressable
            onPressIn={() => { scale.value = withSpring(0.95) }}
            onPressOut={() => { scale.value = withSpring(1) }}
        >
            <View style={[styles.card, animatedStyle]} />
        </Pressable>
    )
}
```

### Key Concepts

- **useSharedValue(initialValue)** - Creates a persistent animated value
- **withSpring(toValue, config?)** - Animate with spring physics
- **withTiming(toValue, config?)** - Animate with duration and easing
- **useAnimatedStyle(styleFn, config?)** - Create styles driven by SharedValues
- **interpolate(value, inputRange, outputRange)** - Map value to different range
- **interpolateColor(value, inputRange, colors)** - Map value to a colour

### Native Implementation

```cpp
// AnimatedValue stores the value and handles animation
AnimatedValue value(0.0f);
value.AnimateToSpring(1.0f, SpringConfig::Default());

// AnimatedValueRegistry manages all SharedValues
AnimatedValueRegistry* registry = app->GetSharedValueRegistry();
uint64_t id = registry->Create(0.0f);
registry->AnimateSpring(id, 1.0f, SpringConfig::Bouncy());
```

## Animatable Properties

- `Opacity` - 0.0 to 1.0
- `TranslateX`, `TranslateY` - translation in pixels
- `ScaleX`, `ScaleY` - scale factors
- `Rotation` - rotation in radians
- `SkewX`, `SkewY` - skew in radians
- `BackgroundColorR/G/B/A` - color components (0.0-1.0)
- `BorderColorR/G/B/A` - border color components (0.0-1.0)
- `CornerRadius`, `BorderWidth` - box styling
- `BlurRadius`, `BackdropBlurRadius` - `blur` / `backdropBlur` radii
- `Width`, `Height` - Yoga layout size (numeric values only; relayouts next tick)

## Spring Presets

- `SpringConfig::Default()` - balanced spring (stiffness: 300, damping: 20)
- `SpringConfig::Bouncy()` - more oscillation (stiffness: 300, damping: 10)
- `SpringConfig::Stiff()` - quick, minimal overshoot (stiffness: 500, damping: 30)
- `SpringConfig::Gentle()` - slow, smooth (stiffness: 150, damping: 15)

## Integration

Both animation systems are ticked by App each frame:

1. `App::Update()` calculates delta time
2. `AnimationController::Tick(deltaTime)` advances element-bound animations
3. `AnimatedValueRegistry::Tick(deltaTime)` advances SharedValue animations
4. A true return marks the frame dirty. `AnimatedValueRegistry::Tick` is true whenever any animation ticked, the step that ends one included (it lands the value on its target, and a SharedValue has no element setter to mark it; #1116). `AnimationController::Tick` is true while animations remain; its last step marks through the element setters `Apply` calls.

### The host clock (#676)

Step 1 is REAL elapsed time, which is wrong for a host running a virtual clock.
The demo recorder advances its own clock by 1/fps per frame while spending
40-70ms of wall on that frame, and renders each frame several times (the #669
settle pump), so a 100ms transition advanced by a different amount in every
take and two takes of one shot were not identical.

`App::SetAnimationClockMs(ms)` installs a host clock: steps 2 and 3 then use
the difference between successive pushes instead of `deltaTime` (so extra
updates inside one frame advance nothing), and `magerie.advanceTime` stops
ticking them so a frame is not counted twice. `App::ClearAnimationClock()`
hands them back to the wall clock, which is what production always runs on.
Exposed to JS as the test-only `magerie.setAnimationClockMs(ms | null)` and
pinned by `js/tests/animation-take-clock.test.tsx`.

## When to Use Which API

| Use Case | Recommended API |
|----------|----------------|
| Simple hover/press states | CSS-like `transition` property |
| State-driven animations | `useAnimation` hook |
| Imperative control | `useAnimatedRef` |
| Gesture-driven animations | `useSharedValue` + `useAnimatedStyle` |
| One value → multiple properties | `useSharedValue` + `interpolate` |
| Complex orchestrated motion | `useSharedValue` + chained `withSpring`/`withTiming` (no `withSequence` helper exists) |
