# UI Engine Capabilities

**Check here first before assuming a feature is missing.** This is the authoritative inventory of what the rendering engine supports today.

## Visual Properties (ViewStyle)

| Feature | Status | Usage |
|---------|--------|-------|
| Background color | Done | `backgroundColor: "#1a1a2e"` |
| Background gradient | Done | `backgroundGradient: "linear-gradient(135deg, #667eea, #764ba2)"` or object format. Linear + radial. |
| Box shadow | Done | `boxShadow: "0 4px 8px rgba(0,0,0,0.3)"` or `{ offsetX, offsetY, blurRadius, spreadRadius, color }`. Single shadow only (no comma-separated multi-shadow). |
| Glow | Done | `glow: { radius: 8, color: "#ff0000" }` |
| Border | Done | `borderWidth`, `borderColor`, `borderRadius` + per-corner: `borderTopLeftRadius`, `borderTopRightRadius`, `borderBottomRightRadius`, `borderBottomLeftRadius`. `borderStyle: "solid" \| "dashed" \| "dotted"` (dashed/dotted on non-rounded rects only). `borderScreenSpace: true`: `borderWidth` is screen px at any zoom and the border paints just outside the box, read natively from the world transform each frame (no React render on a pinch); the outline of world-space content (a Frame's outline, member selection boxes). |
| Opacity | Done | `opacity: 0.5`: group compositing: parent with `opacity < 1` and children renders subtree to offscreen texture, preventing overlap artifacts |
| Blur | Done | `blur: 10`: Gaussian blur on element and all children. Triggers compositing layer. Animatable. |
| Backdrop blur | Done | `backdropBlur: 10`: Gaussian blur on backdrop behind element (frosted glass). Triggers compositing layer. Animatable. Clips to border-radius (uniform only: uses max radius for per-corner). D2D: CLSID_D2D1GaussianBlur, with frozen-backdrop cache. |
| Backdrop blur freeze | Done | `backdropBlurFreeze: true`: Captures the blurred backdrop once and caches it. Subsequent frames reuse the cached texture (no MSAA resolve, blit, or blur). Use for static overlays where the background doesn't change. Must be used with `backdropBlur`. |
| Blend mode | Done | `blendMode: "multiply"` - composites the View and its subtree against the backdrop with the sixteen CSS / canvas modes, via the same kernel as `gpu.blendTextures` (Metal + D2D). Triggers compositing layer. The backdrop is whatever is painted underneath when the element draws, NOT CSS stacking-context rules. |
| Layer mask | Done | `maskTexture: "tex_12"` - a premultiplied-coverage texture id (`rgb = a = coverage`) scales the alpha of the element and its subtree. Build it with `buildMaskCoverage` (`js/src/vector`). |
| Overflow clipping | Done | `overflow: "hidden"` (only `"visible"` and `"hidden"`: no `"scroll"`) |
| Transforms | Done | `transform: [{ translateX: 10 }, { scale: 1.5 }, { rotate: "45deg" }]` + `transformOrigin` |
| CSS transitions | Done | `transition: "opacity 200ms ease-out"`: supports timing and spring. |
| Hit slop | Done | `hitSlop: 10`: expands touch target beyond visual bounds |
| Pointer events | Done | `pointerEvents: "none"` in `style`: the element itself is not a hit target; children with `"auto"` still are. `"box-none"` = element transparent, children hit-test normally |
| z-index | Done | `zIndex: 5` on `View`: sibling stacking for paint and hit-testing; ties keep document order; layout unaffected; not animatable |
| Viewport culling | Done | `<View viewportCull={margin}>` skips off-screen children; `<View inheritViewportCull>` on a zero-size wrapper keeps per-child culling inside it (node-graph slot wrappers) |
| OS Text size exemption | Done | App chrome follows the OS text size (Mac content size category, Windows Accessibility Text size). `<View osTextScaleExempt>` keeps every Text and TextInput below it at its authored size, including ones mounted later; the board's `node-graph-world` sets it. Measure such text with `magerie.measureText(s, { ..., osTextScale: false })` / `getFontMetrics` |
| Border layout | Gotcha | `borderWidth` is paint-only: it never insets children (no element feeds it into Yoga's border edges; the band paints over the content edge). Give bordered containers >= 2px padding on any side content can touch |

## Typography (TextStyle)

| Feature | Status | Usage |
|---------|--------|-------|
| Font family | Done | `fontFamily: "SF Pro"` + custom font registration via `ITextEngine::RegisterFont` |
| Font size | Done | `fontSize: 14`: auto-scaled by OS accessibility factor |
| Font weight (100-900) | Done | `fontWeight: "semibold"` or `fontWeight: 600`. Full Thin→Black scale. |
| Text color | Done | `color: "#ffffff"` |
| Line limit + truncation | Done | `numberOfLines: 1`, `textOverflow: "ellipsis"` |
| Rich text (color segments) | Done | Nest `<Text>` children for per-range colors. Uses `TextSegment` system. |
| Selectable text | Done | `<Text selectable>` enables click-drag selection + Cmd+C copy |
| Font style (italic) | Done | `fontStyle: "italic"` or `fontStyle: "normal"`. CoreText: symbolic traits. DirectWrite: `DWRITE_FONT_STYLE_ITALIC`. |
| Letter spacing | Done | `letterSpacing: 2`: pixel offset between characters. CoreText: `kCTKernAttributeName`. DirectWrite: `SetCharacterSpacing()`. |
| Line height | Done | `lineHeight: 24`: explicit line height in pixels (0 = auto). CoreText: `CTParagraphStyle` min/max. DirectWrite: `SetLineSpacing()`. |
| Text decoration | Done | `textDecorationLine: "underline"` / `"line-through"` / `"underline line-through"`. Bitmask in C++. |
| Text transform | Done | `textTransform: "uppercase"` / `"lowercase"` / `"capitalize"`. JS-only transform applied in reconciler. |
| Rich text (weight/size/style per span) | Done | `TextSegment` supports per-span `fontWeight`, `fontSize`, `fontStyle` overrides via `has*` flags, and (native only, the spreadsheet grid's rich cells) `textDecoration` (underline, line-through in the span's colour) via `hasTextDecoration`. |
| Text box trim | Done | `textBoxTrim: "cap"`: trims bounding box to cap height (baseline to cap line). Fixes visual centering of text alongside icons in flex rows. Descent overflows visually. |
| Text alignment | Partial | `textAlign: "left" \| "center" \| "right"` on `<Text>` (single- and multi-line; selection + hit-testing are alignment-aware) and single-line `<TextInput>` (falls back to left-aligned scroll when the text overflows). Only meaningful when the box has a width to align inside. Multiline `<TextInput>` stays left-aligned per line. |
| Per-segment background fill | Done | `<Text segments={[{..., backgroundColor: "..."}]}>`, or nested `<Text style={{ backgroundColor }}>`, or `<Text style={{ backgroundColor }}>` standalone. Painted as a rect behind the glyphs (one rect per visual line when text wraps). For inline highlights: hover pills, search matches, mention chips, error squiggles. NOT a block background; for that, wrap in a `View`. |
| Per-segment bg radius + padding | Done | `backgroundRadius: 4` (rounded corners), `backgroundPaddingX: 3` / `backgroundPaddingY: 2` (inflate the bg around the glyph extent for a "pill" feel). Paint-only: no layout impact. Uses `FillRoundedRect` when radius > 0. |
| Segment hit-rect query | Done | `magerie.findElementByTestId(id).getSegmentRects(segIdx)` returns one rect per line the segment occupies, in element-local coords (with `capTrim` and `bgPaddingX/Y` baked in, so the rect matches the visible pill). Use to size an overlay (e.g. a `Pressable` hit target) precisely on top of a styled run. |
| Text layout callback | Done | `<Text onLayout={({x, y, width, height}) => ...}>` fires on mount and whenever the layout rect changes: same semantics as `View`'s `onLayout`. Pair with `getSegmentRects` to drive overlays once Yoga has run. |

## Path/SVG (PathStyle)

| Feature | Status | Usage |
|---------|--------|-------|
| Path fill | Done | `fill: "#ff0000"`, `fillRule: "evenodd"` |
| Path stroke | Done | `stroke: "#fff"`, `strokeWidth: 2`, `strokeCap: "round"`, `strokeJoin: "round"` |
| SVG path commands | Done | M, L, H, V, Q, C, S, T, A, Z + lowercase relative variants |
| Path tessellation | Done | GPU-accelerated triangle tessellation for both fill and stroke |
| Path hit testing | Done | Point-in-path with customizable tolerance |

## Icons

| Feature | Status | Usage |
|---------|--------|-------|
| Icon component | Done | `<Icon name="folder" size={16} color="#e8a838" />` |
| Dynamic registration | Done | `registerIcon(name, svgSource)` / `registerIcons(map)` from JS |
| Icon bundles | Done | `registerAppIcons()`, `registerUiIcons()`: pre-built sets from `components/Icon` |
| Color override | Done | `color` prop replaces `currentColor` in SVG |
| Size control | Done | `size` prop scales icon |
| SVG `<path>` parsing | Done | Parses `<path d="...">` from SVG strings |
| SVG shape primitives | Done | `<circle>`, `<rect>`, `<ellipse>`, `<line>`, `<polyline>`, `<polygon>`, `<g>` groups with inheritance |
| SVG transforms | Done | `transform` on any element: `translate`, `scale`, `rotate`, `matrix`, `skewX`, `skewY`, compound |
| SVG `fill-rule` | Done | `fill-rule="evenodd"` parsed from attributes and inline `style` |
| SVG `display`/`visibility` | Done | `display="none"` and `visibility="hidden"` elements are skipped |
| Accessibility label | Done | `accessibilityLabel` prop stored for future screen reader integration |

## Images

| Feature | Status | Usage |
|---------|--------|-------|
| Image display | Done | `<Image source="path/to/file.png" />` (file path) |
| Resize modes | Done | `resizeMode: "cover" \| "contain" \| "stretch" \| "center"` |
| Tint color | Done | `tintColor: "#ff0000"`: multiplied with image |
| Border radius | Done | `borderRadius: 8` on images |
| GPU textures | Done | `<Image textureId={id} />` for GPU-generated content |
| Noise generation | Done | `noise` prop for procedural noise textures |
| Gradient generation | Done | `gradient` prop with type/angle/colors for GPU gradient textures. Multi-stop: pass `stops` as a flat `[pos, r, g, b, a]` array (up to 16) instead of `startColor`/`endColor`. |

## Input & Events

| Feature | Status | Usage |
|---------|--------|-------|
| Pointer events | Done | `onPointerDown/Up/Move`, `onPointerEnter/Leave`, `onPress` |
| Keyboard events | Done | `onKeyDown/Up` with key, code, modifiers, repeat |
| Scroll events | Done | `onScroll` with deltaX/deltaY |
| Magnify (pinch zoom) | Done | `onMagnify` with magnification delta |
| Layout events | Done | `onLayout` with x, y, width, height |
| Pointer capture | Done | `e.currentTarget.setPointerCapture()` (no argument) / `releasePointerCapture()` / `hasPointerCapture()` |
| Stylus pressure/tilt | Done | `pressure`, `tiltX`, `tiltY`, `twist` on pointer events |
| File drop | Done | `magerie.registerFileDrop((files, x, y) => ...)`: one app-wide callback for files dragged from the OS, owned by NodeGraph (not an element prop) |
| Clipboard | Done | Copy/paste support via native APIs |
| Cursor control | Done | `style={{ cursor: "pointer" }}` on any element (View, Text, Path, Image) |

## Animation

| Feature | Status | Usage |
|---------|--------|-------|
| CSS transitions | Done | `transition: "opacity 200ms ease-out"` |
| Spring animations | Done | `withSpring(target, config)` |
| Timing animations | Done | `withTiming(target, config)` |
| Shared values | Done | `useSharedValue` + `useAnimatedStyle` (Reanimated-style) |
| Color interpolation | Done | `interpolateColor(value, inputRange, colorRange)` |
| SharedTransform | Done | GPU-direct transform binding, bypasses React for smooth pan/zoom |

## Layout (Yoga Flexbox)

| Feature | Status | Usage |
|---------|--------|-------|
| Flex direction | Done | `flexDirection: "row" \| "column"` |
| Justify/align | Done | `justifyContent`, `alignItems` (all standard values) |
| Flex grow/shrink/basis | Done | `flex`, `flexGrow`, `flexShrink`, `flexBasis` |
| Gap | Done | `gap: 8` between flex children |
| Padding/margin | Done | All sides + horizontal/vertical shorthands |
| Min/max dimensions | Done | `minWidth`, `maxWidth`, `minHeight`, `maxHeight` |
| Position | Done | `position: "absolute" \| "relative" \| "fixed"` |
| Percentage values | Done | `width: "50%"`, `left: "25%"` |

## Components

Engine-level inventory only. Props and the full shared-component catalog (Popover, Select, Switch, Divider, SectionLabel, GlassPill, surface shells) live in [ui-components.md](ui-components.md).

| Component | Status | Notes |
|-----------|--------|-------|
| View | Done | Box element with full styling |
| Text | Done | Platform-native text rendering; cap-trim by default. `BodyText` = `Text` with `textBoxTrim: "none"` for wrapping copy |
| TextInput | Done | Editable text with selection, focus |
| ScrollView | Done | JavaScript wrapper that translates content on scroll. `scrollEnabled` controls its handler. Use a native `View` with `contentSize` and `scrollEnabled` for `setScrollOffset()`. |
| FlatList | Done | Virtualized list for large datasets |
| Image | Done | File, texture, noise, gradient sources |
| Path | Done | SVG-style vector paths with fill + stroke |
| Svg | Done | Pass XML in `source`. Supports path, circle, rect, ellipse, line, polygon and polyline. Group styles do not cascade. |
| Icon | Done | GPU-accelerated icon rendering from SVG |
| Pressable | Done | Press states (hover, pressed) |
| Tooltip | Done | `<Tooltip id="registry-key">` or inline `title`/`description`; needs `TooltipProvider` (lives in `js/src/tooltip`) |
| ContextMenu | Done | Right-click context menus with Provider pattern; chip rows and one level of submenu |
| Button | Done | Themed button component |
| Slider | Done | Horizontal slider; range mode (`[min, max]` value), optional +/- buttons and thumb |
| VerticalSlider | Done | Vertical slider variant |
| HSVColorPicker | Done | SV square + hue strip |
| ReorderableList | Done | Drag-to-reorder list |
| ConfirmDialog | Done | Modal confirmation dialog |
| Checkerboard | Done | Transparency background pattern |
| ErrorBoundary | Done | Last-line-of-defense React render-error fallback |
| ShortcutHint | Done | Keyboard shortcut hint badge |
| Keycap | Done | The one key / count pill (lint rule `magerie/no-hand-built-pill`) |
| MarkdownRenderer | Done | Inline markdown: headings, emphasis, lists, blockquotes, links, inline and fenced code (no syntax highlighting) |
| StyledTextEdit | Done | Multi-line code editor with pluggable tokenization, line numbers, cursor, selection |

## magerie-react API basics

The JS API follows React Native conventions (`import { View, Text, Pressable, StyleSheet } from "magerie-react"`). Use `Pressable` for press states; `View.onPress` is deprecated.

```tsx
const styles = StyleSheet.create({ container: { flex: 1, backgroundColor: "#1a1a2e", padding: 20 } })
<View style={[styles.container, isActive && styles.active]} />      // array syntax for conditional styles
backgroundColor: "#ff000080"                                          // hex with alpha
transition: "opacity 200ms ease-out"                                  // camelCase property names; "all" is a type error
transition: "backgroundColor 150ms ease-out, borderColor 150ms ease-out"
```

**Text segments.** Nested `<Text>` children are extracted into styled segments at the React layer; the native `TextElement` receives one flat string (layout, selection, hit testing span all segments) plus per-segment style data. The explicit `segments` prop bypasses children:

```tsx
<Text selectable style={{ fontSize: 13 }}>
    <Text style={{ color: "#ff6b6b", backgroundColor: "rgba(255,107,107,0.22)", backgroundRadius: 4, backgroundPaddingX: 3 }}>{"alice: "}</Text>
    <Text>{"hello world"}</Text>
</Text>

<Text segments={[
    { text: "alice: ", r: 1, g: 0.42, b: 0.42, a: 1, fontWeight: 700, backgroundColor: "rgba(255,107,107,0.22)", backgroundRadius: 4, backgroundPaddingX: 3 },
    { text: "hello world", r: 1, g: 1, b: 1, a: 1 },
]} style={{ fontSize: 13 }} />
```

Segment hit rects: once Yoga has run (`onLayout` fired), `magerie.findElementByTestId(id).getSegmentRects(segIdx)` returns one rect per visual line the segment occupies, element-local; place an absolute `Pressable` on each to make a styled run clickable without a duplicate text node.

Text props: `style` (TextStyle), `segments` (TextSegment[]), `selectable`, `numberOfLines` (0 = unlimited), `onLayout`, `testID`, `children`.

**Animation** (Reanimated-style): `useSharedValue(initial)`, `useAnimatedStyle(fn)`, `withSpring(target, config?)`, `withTiming(target, config?)`, `interpolate(value, input, output)`, `interpolateColor(value, input, colors)`.

```tsx
const progress = useSharedValue(0)
const animatedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [0.5, 1]),
    transform: [{ scale: interpolate(progress.value, [0, 1], [0.8, 1]) }],
}))
<Pressable style={animatedStyle} onPress={() => { progress.value = withSpring(1) }} />
```

For pan/zoom of large content use `SharedTransform` (GPU-direct, bypasses React) instead of animated transforms.

**Icons.** `registerIcons({ "chevron-right": '<svg viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg>' })` at app startup, then `<Icon name="chevron-right" size={16} color="#e8a838" />`.

## NOT Yet Supported

These features do **not** exist in the engine:

- **SVG `<text>`, `<use>`, `<defs>`, `<clipPath>`**: only shape/path/group elements supported
- **Automatic tab navigation / focus traversal** - no built-in focus order or Tab-to-next-field. (Programmatic focus IS available: `magerie.setFocusByTestId(id)` / `magerie.getFocusedTestId()`. Transient overlays should use the `useOverlayFocus` hook to self-focus on open and restore focus on close.)
- **Accessibility / screen reader**: not implemented
