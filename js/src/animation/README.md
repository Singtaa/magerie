# Animation

Two animation paradigms for different use cases.

## 1. State-Driven Animations (`useAnimation`)

Returns style objects with CSS-like transitions configured. React reconciliation drives updates.

Best for: hover effects, state changes, UI feedback.

```tsx
import { useAnimation } from "../animation"

const style = useAnimation({ opacity: isActive ? 1 : 0.5 }, { type: "spring" })
return <View style={[styles.box, style]} />
```

### Hooks

| Hook | Description |
|------|-------------|
| `useAnimation` | Declarative reactive animation with spring or timing config |
| `useSpringAnimation` | Shorthand for spring-based `useAnimation` |
| `useTimingAnimation` | Shorthand for timing-based `useAnimation` |

## 2. SharedValue Animations (`useSharedValue`)

Values animate at native frame rate, bypassing React reconciliation for smooth 60fps.

Best for: gestures, pan/zoom, performance-critical animations.

```tsx
import { useSharedValue, withSpring, useAnimatedStyle } from "../animation"

const scale = useSharedValue(1)
const onPressIn = () => { scale.value = withSpring(0.95) }
const animStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }))
```

### Hooks

| Hook | Description |
|------|-------------|
| `useSharedValue` | Create an animated value that exists independently |
| `withSpring` | Assign with spring physics |
| `withTiming` | Assign with duration-based timing |
| `useAnimatedStyle` | Derive styles from SharedValues |
| `interpolate` | Map numeric ranges |
| `interpolateColor` | Map numeric ranges to colors |

## Spring Presets

| Preset | Feel | Stiffness / Damping / Mass |
|--------|------|----------------------------|
| `default` | Balanced, minimal overshoot | 180 / 12 / 1 |
| `bouncy` | Playful, energetic | 300 / 10 / 1 |
| `stiff` | Quick, snappy | 400 / 30 / 1 |
| `gentle` | Slow, relaxed | 120 / 14 / 1 |
| `wobbly` | Lots of bounce | 180 / 8 / 1 |
| `molasses` | Very slow, heavy | 80 / 20 / 2 |

## Files

| File | Description |
|------|-------------|
| `types.ts` | Shape file: `SpringPreset`, `AnimatableValues`, `UseAnimationConfig`, `SharedValue`, `AnimatedAssignment`, `UseAnimatedStyleConfig`; re-exports native `SpringConfig` / `TimingConfig` |
| `springs.ts` | Spring preset definitions (`springs` map + `defaultSpring` .. `molassesSpring`) |
| `useAnimation.ts` | State-driven animation hook |
| `useAnimatedStyle.ts` | SharedValue-based animated styles |
| `sharedValue.ts` | SharedValue implementation |
