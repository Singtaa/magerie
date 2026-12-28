# Transitions

CSS-like transition parsing and animation execution for the React reconciler. When style properties change, this module determines whether to animate or set directly based on the element's `style.transition`.

## Files

| File | Purpose |
|------|---------|
| `transitions.ts` | Parsing, constants, and animation helpers |

## Supported Formats

`transition` is a `ViewStyle` prop (`style={{ transition: ... }}`), not a JSX attribute.

```tsx
// String (CSS-like)
transition: "opacity 200ms ease-out"
transition: "backgroundColor 300ms, borderColor 300ms"

// Number (applies to all animatable props)
transition: 200

// Spring
transition: "spring"

// Object (per-property)
transition: { opacity: 200, transform: { duration: 300, easing: "easeOut" } }
```

## Animatable Properties

- **Style:** `opacity`, `backgroundColor`, `borderColor`, `borderRadius`, `borderWidth`, `blur`, `backdropBlur`, `width`, `height` (layout props animate only for plain numbers; `auto`/percent set directly)
- **Transform:** `translateX`, `translateY`, `scale`, `scaleX`, `scaleY`, `rotate`, `rotateZ`, `skewX`, `skewY`

## Gotchas

- `transition: "all"` is a TypeScript error and warns once per element at runtime (`warnedTransitionAllElements`); name the property you want. Reason: [docs/architecture.md](../../../../docs/architecture.md#css-transition-all-causes-zoom-stutter).
- `ANIMATABLE_STYLE_PROPS` (exported) is what an `"all"`, number or `"spring"` transition expands to.

## Key Functions

| Function | Purpose |
|----------|---------|
| `parseTransition(value)` | Parse any transition format into per-property configs |
| `parseTransitionString(value)` | String form only (used by `parseTransition`) |
| `animateOrSet(element, prop, new, old, config)` | Animate a numeric property or set directly |
| `animateColorOrSet(element, type, new, old, config)` | Animate RGBA components individually |
| `animateTransformOrSet(element, new, old, origin, config)` | Animate transform sub-properties |

## Dependencies

- `../../magerie` -- Native Element and BoxElement types
- `../../styles` -- TransitionValue, TransitionConfig, TransformOperation
- `../enumResolvers` -- Angle and transform origin parsing
