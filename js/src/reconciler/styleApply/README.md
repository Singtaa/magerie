# styleApply/

Per-element-type style appliers. Each file takes a style object from React JSX and translates it to native `magerie.*` API calls on the underlying element. Called from `reconciler/hostConfig.ts` during commit.

## Why split by element type

`View`, `Text`, `Path`, `Image`, `Icon`, `Grid`, and `Terminal` share some style props (position, dimensions, opacity, transform) but diverge in the rest: `Text` has font properties, `Path` has stroke/fill, `Image` has tint and resize modes. Keeping one applier per element type lets each file stay focused, avoids giant `if element.type === ...` switches, and lines up with the style type hierarchy in `js/src/styles/types.ts` (`ViewStyle`, `TextStyle`, `PathStyle`, `ImageStyle`).

## Files

| File | Exports | Applies to |
|------|---------|-----------|
| `view.ts` | `applyViewStyle` | `BoxElement`: background, border, shadow, blur, layout, transitions |
| `text.ts` | `applyTextStyle` | `TextElement`: font, color, alignment, line-height, text-specific props |
| `path.ts` | `applyPathStyle` | `PathElement`: stroke, fill, pointer events, hit-slop |
| `image.ts` | `applyImageStyle` | `ImageElement`: tint, luminance-as-alpha, border radius, image rendering (`resizeMode` is a prop, set in `hostConfig.ts`) |
| `icon.ts` | `applyIconStyle` | `IconElement`: layout, opacity, transform, pointer events (color and size are props, set in `hostConfig.ts`) |
| `grid.ts` | `applyGridStyle` | `GridElement` (InfiniteGrid): layout, opacity, transform |
| `terminal.ts` | `applyTerminalStyle` | `TerminalElement` (Terminal node): layout, opacity, transform |
| `shared.ts` | `parseDimension`, `parseBoxShadowString`, `parseGradientString` (+ `parseLinearGradientString` / `parseRadialGradientString`, `splitTopLevelArgs`, `cssAngleToEngineAngle`), `applyEdgeProperty`, `applyPositioning`, `applyFlexItemProps`, `applyTransform`, `resetTransform`, `IDENTITY_TRANSFORM`, `previousStyles` (+ per-type `previousPathStyles`, `previousTextStyles`, `previousImageStyles`, `previousIconStyles`, `previousGridStyles`) | Shared helpers used by multiple appliers |

## Transitions

`view.ts` is the only applier that delegates to `../transitions/` (animatable props live on `ViewStyle`). The pattern is `animateOrSet` / `animateColorOrSet` / `animateTransformOrSet` (signatures in the transitions README): if a transition is configured for the prop, the transition system drives the change over time; otherwise it sets the value immediately. See `reconciler/transitions/README.md`.

## Previous-style cache

`shared.ts` exports one `WeakMap<Element, Style>` per element type (`previousStyles` for View, `previousPathStyles`, `previousTextStyles`, ...) that lets appliers diff current vs previous values and skip native calls for unchanged props. This is the main hot-path optimization during re-renders.

## Adding a new prop

A new style prop takes these steps:

1. Add to the correct style interface in `js/src/styles/types.ts` (`ViewStyle` / `TextStyle` / etc.)
2. Handle in `reconciler/hostConfig.ts` `applyProps()`
3. Map to native `magerie.*` call in the relevant file here
4. If enum-based, add a resolver in `reconciler/enumResolvers.ts`
5. If animatable, register in `reconciler/transitions/`
