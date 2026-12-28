# Styles

Type system for all visual properties in Magerie. Defines how elements look, respond to events, and animate.

## Files

| File | Description |
|------|-------------|
| `types.ts` | All style type definitions (shape file), `ViewBlendMode` among them |
| `StyleSheet.ts` | `StyleSheet.create()`, `flattenStyle()`, `resolveColor()` |
| `appLayers.ts` | `APP_LAYERS`: the app's stacking order, named layers lowest first (#1044); `AppLayer` (primitives) puts a surface in one |
| `blendMode.ts` | `VIEW_BLEND_MODES` (name -> native `BlendTextures` code), `viewBlendModeCode()` for the `blendMode` style (#642) |

## Style Types

| Type | Used by |
|------|---------|
| `ViewStyle` | View, Pressable, ScrollView, FlatList |
| `TextStyle` | Text (`ElementStyle` + a padding / margin / flex-item subset, plus font properties) |
| `PathStyle` | Path (stroke, fill, path data) |
| `ImageStyle` | Image (tintColor, borderRadius) |
| `BaseStyle` | `ElementStyle` (position, size, opacity, transform) + `LayoutStyle` (padding, margin, flexbox) |
| `ElementStyle` / `LayoutStyle` | The two halves of `BaseStyle`; `PathStyle` and `ImageStyle` extend `ElementStyle` only (no flexbox) |

## Property Summary

### BaseStyle (shared by all elements)

- **Position:** `position`, `left`, `top`, `right`, `bottom`
- **Dimensions:** `width`, `height`, `minWidth`, `minHeight`, `maxWidth`, `maxHeight` (supports `number` and `"50%"`)
- **Padding:** `padding`, `paddingTop/Right/Bottom/Left`, `paddingHorizontal`, `paddingVertical`
- **Margin:** `margin`, `marginTop/Right/Bottom/Left`, `marginHorizontal`, `marginVertical`
- **Flexbox:** `flexDirection`, `justifyContent`, `alignItems`, `alignSelf`, `flexWrap`, `gap`, `flex`, `flexGrow`, `flexShrink`, `flexBasis`
- **Visual:** `opacity`
- **Transform:** `transform` (array of translateX/Y, scale/X/Y, rotate/Z, skewX/Y), `transformOrigin`

### ViewStyle (containers)

- `backgroundColor`, `backgroundGradient` (linear + radial, CSS string or object)
- `borderColor`, `borderWidth` (uniform, paint-only: never insets children), `borderStyle` ("dashed" | "dotted", non-rounded rects only), `borderScreenSpace` (the width in screen px at any zoom, painted just outside the box: world-space hairlines such as a Frame's outline, #1014), `borderRadius` + per-corner `borderTopLeftRadius` etc.
- `boxShadow` (CSS string or object: offsetX/Y, blurRadius, spreadRadius, color)
- `glow` (radius, color), `blur`, `backdropBlur`, `backdropBlurFreeze`
- `blendMode` (`ViewBlendMode`, 16 CSS modes; Metal only so far, #642), `maskTexture` (premultiplied coverage texture id, #638)
- `overflow` ("visible" | "hidden")
- `transition` (CSS string, number, "spring", or per-property config)
- `pointerEvents` ("auto" | "none" = subtree transparent unless a child sets "auto" | "box-none" = self transparent, children normal; #630)
- `hitSlop` (number, expands touch target), `zIndex` (sibling paint + hit order), `cursor` (`CursorStyle`)

### TextStyle (text elements)

- `color`, `fontSize`, `fontWeight` (100-900 scale), `fontFamily`
- `fontStyle` ("italic" | "normal"), `letterSpacing`, `lineHeight`
- `textDecorationLine` ("underline" | "line-through" | "underline line-through")
- `textTransform` ("uppercase" | "lowercase" | "capitalize")
- `numberOfLines`, `textOverflow` ("clip" | "ellipsis"), `textAlign`, `textShadow`
- `textBoxTrim` ("cap" default | "none"; wrapping prose needs "none", see `BodyText`)
- `backgroundColor` + `backgroundRadius` / `backgroundPaddingX` / `backgroundPaddingY` / `backgroundEdge` (per-line fill behind glyphs)
- Layout subset: padding, margin, flex, `alignSelf`, `minWidth`

### PathStyle (vector paths)

- `fill`, `fillRule` ("nonzero" | "evenodd")
- `stroke`, `strokeWidth`, `strokeScreenSpace` (the width in screen px at any zoom: a world-space hairline such as a Frame member's hover outline), `strokeCap`, `strokeJoin`, `strokeMiterLimit`, `strokeDasharray`, `strokeDashoffset`
- `pointerEvents`, `hitSlop`, `cursor`

### ImageStyle (images)

- `tintColor`, `luminanceAsAlpha`, `borderRadius`, `imageRendering`, margin props, `pointerEvents`, `cursor`
- `resizeMode` (`ImageResizeMode`: cover | contain | stretch | center) is an `Image` prop, not a style

## Event Types

| Type | Description |
|------|-------------|
| `PointerEvent` | Touch/mouse/pen with x, y, containerX/Y, offsetX/Y, pressure, tilt, button |
| `KeyboardEvent` | Key press/release with key, code, modifiers, repeat |
| `ScrollEvent` | Scroll with deltaX, deltaY |
| `MagnifyEvent` | Pinch-to-zoom with magnification, x, y |
| `LayoutEvent` | Layout changes with x, y, width, height |

## Other Types

| Type | Description |
|------|-------------|
| `FontWeight` | Named ("thin" to "black") or numeric (100-900) |
| `FontStyleValue` | "italic" or "normal" |
| `TextDecorationLine` | "underline", "line-through", or "underline line-through" |
| `TextTransform` | "uppercase", "lowercase", or "capitalize" |
| `BoxShadow` | CSS string or `BoxShadowObject` |
| `BackgroundGradient` | CSS string or `LinearGradientObject` / `RadialGradientObject` |
| `TransformOperation` | translateX/Y, scale/X/Y, rotate/Z, skewX/Y |
| `TransitionValue` | `TransitionShorthand` (camelCase property + optional duration/easing; `"all"` rejected at type level) `\|` number (ms) `\|` `"spring"` `\|` per-property config object |
| `SharedTransform` | GPU-direct transform binding via SharedValue IDs |
| `ColorValue` | Hex string, rgba string, or native `Color` object |
| `DimensionValue` | `number` or `"50%"` template string |
| `CursorStyle` | Pointer cursor names for `cursor` |
| `Glow` | `{ radius, color }` for the `glow` prop |
| `TransitionConfig` | Per-property transition config (duration, easing, delay) |
| `StyleProp<T>` | Accepts T, array of T, or falsy for conditional styles |

## Dependencies

Foundational module: only type imports from `../magerie` (`Color`, `Element`).
