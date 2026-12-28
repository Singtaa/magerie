# Icon

Icon component and SVG icon registry. Icons are registered as SVG strings at startup and rendered via a native `magerie-icon` element that handles GPU-accelerated path rendering.

## Files

| File | Purpose |
|------|---------|
| `Icon.tsx` | React component that renders a registered icon by name |
| `registry.ts` | Registration and query API wrapping native `magerie.icons.*` |
| `types.ts` | Shape file: `IconProps`, `IconViewBox` |
| `bundles/` | Pre-built icon sets (`registerAppIcons`, `registerUiIcons`), see [`bundles/README.md`](bundles/README.md) |

## Usage

```tsx
import { Icon, registerIcons } from "../components/Icon"

// Register at app startup
registerIcons({
    "chevron-right": '<svg viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg>',
    "folder": '<svg viewBox="0 0 24 24">...</svg>',
})

// Use in components
<Icon name="folder" size={16} color="#e8a838" />
<Icon name="folder" size={16} color="#e8a838" accessibilityLabel="Folder" />
```

## Supported SVG Elements

The parser handles real-world icon SVGs (Lucide, Material Design, Heroicons, etc.):

| Element | Conversion |
|---------|-----------|
| `<path d="...">` | Direct path parsing |
| `<circle cx cy r>` | `PathData.AddCircle()` |
| `<ellipse cx cy rx ry>` | `PathData.AddEllipse()` |
| `<rect x y width height rx?>` | `PathData.AddRect()` / `AddRoundRect()` |
| `<line x1 y1 x2 y2>` | `MoveTo` + `LineTo` (near-zero lines with round caps → filled circle) |
| `<polyline points>` | `MoveTo` + `LineTo` chain |
| `<polygon points>` | `MoveTo` + `LineTo` chain + `Close` |
| `<g>` | Group with attribute inheritance + recursive child parsing |

### Attribute Support

- `fill`, `stroke`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`: from XML attributes or `style="..."`
- `fill-rule`: `evenodd` and `nonzero` (from attributes or style)
- `currentColor`: replaced by the `color` prop at render time
- `transform`: `translate`, `scale`, `rotate(angle, cx, cy)`, `matrix`, `skewX`, `skewY`, compound
- `display="none"`, `visibility="hidden"`: element is skipped
- Named colors: all 147 SVG/CSS Color Level 3 names plus `transparent`

### Not Supported

- `<text>`, `<use>`, `<defs>`, `<clipPath>`, `<symbol>`, `<mask>`
- `opacity`, `fill-opacity`, `stroke-opacity` attributes
- Per-corner rx/ry on `<rect>` (collapsed to uniform radius)
- CSS `class` / `id` selectors

## Registry API

| Function | Description |
|----------|-------------|
| `registerIcon(name, svg)` | Register a single icon |
| `registerIcons(map)` | Register multiple icons at once |
| `hasIcon(name)` | Check if an icon is registered |
| `listIcons()` | Get all registered icon names |
| `getIconViewBox(name)` | Get viewBox dimensions |
| `getIconPathCount(name)` | Get number of parsed paths (for testing) |

## Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `name` | `string` | required | Registered icon name |
| `size` | `number` | `24` | Width and height in points |
| `color` | `ColorValue` | white | Replaces `currentColor` in SVG |
| `shadow` | `{ offsetX, offsetY, color }` | - | Drop shadow rendered behind the icon |
| `accessibilityLabel` | `string` | - | Stored only; no screen-reader support exists in the engine |
| `style` | `ViewStyle` | - | Layout properties (margin, position, flex, opacity, transform) |
| `testID` | `string` | - | Test identifier |

## Dependencies

- `../../styles`: ViewStyle, ColorValue for props
- Native `magerie.icons.*` bindings for registration and rendering
- C++ `IconRegistry` (`src/core/icon/`) for SVG parsing and caching
