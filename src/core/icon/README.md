# Icon Registry

Singleton SVG icon parser and cache. Registers SVG strings (or files), parses them on first access into `IconData` (vector of `IconPath` with `PathData` + style attributes), and caches the result.

## Files

| File | Purpose |
|------|---------|
| `IconTypes.h` | Shape file: `IconPath`, `IconData` structs |
| `IconRegistry.h` | Public API + `SvgInheritedAttrs` for cascading SVG attributes |
| `IconRegistry.cpp` | SVG parsing, transform handling, element conversion |

## Architecture

```
SVG string → ParseSvg()
  → extract viewBox from <svg> element
  → extract root fill/stroke/linecap/linejoin defaults
  → ParseChildElements() scans for known tags in document order:
      path, circle, ellipse, rect, line, polyline, polygon, g
  → For <g>: merge attributes, recurse into children (max depth 32)
  → For shapes: convert to PathData using AddCircle/AddRect/etc.
  → Apply transform attribute (Mat3) to path coordinates
  → Build IconPath with merged fill/stroke/fillRule attributes
→ IconData { viewBox, vector<IconPath> } cached by name
```

## SVG Parsing Approach

Uses string search (not a full XML parser) matching the lightweight needs of icon SVGs. Attributes are extracted via `ExtractAttribute()` with a preceding-character check to avoid substring false matches (e.g., `cx=` vs `x=`).

## Supported SVG Subset

### Elements

| Element | Attributes | PathData conversion |
|---------|-----------|-------------------|
| `<path>` | `d` | `PathParser::Parse(d)`: full SVG path `d` attribute |
| `<circle>` | `cx`, `cy`, `r` | `AddCircle(cx, cy, r)` |
| `<ellipse>` | `cx`, `cy`, `rx`, `ry` | `AddEllipse(cx, cy, rx, ry)` |
| `<rect>` | `x`, `y`, `width`, `height`, `rx`, `ry` | `AddRect()` or `AddRoundRect()` (uses `max(rx, ry)` as uniform radius) |
| `<line>` | `x1`, `y1`, `x2`, `y2` | `MoveTo` + `LineTo`. Near-zero-length lines with round linecap render as filled circles (dot pattern) |
| `<polyline>` | `points` | `MoveTo` + `LineTo` chain (open path) |
| `<polygon>` | `points` | `MoveTo` + `LineTo` + `Close` (closed path) |
| `<g>` | All styling + `transform` | Recursive grouping with attribute inheritance (max depth 32) |
| `<svg>` | `viewBox`, `width`, `height` | Root element: sets coordinate system |

### Styling Attributes

All styling attributes can be set as XML attributes or via inline `style="..."` (CSS properties). The `style` attribute takes precedence.

| Attribute | Values | Notes |
|-----------|--------|-------|
| `fill` | Color value | Default: black. Set to `"none"` for no fill |
| `stroke` | Color value | Default: transparent (no stroke) |
| `stroke-width` | Number | Default: 0 |
| `stroke-linecap` | `butt`, `round`, `square` | Default: butt |
| `stroke-linejoin` | `miter`, `round`, `bevel` | Default: miter |
| `fill-rule` | `nonzero`, `evenodd` | Default: nonzero |
| `display` | `none` | Hides element and all children |
| `visibility` | `hidden` | Hides element and all children |

Attributes **inherit** through `<g>` groups: a `fill` on a `<g>` applies to all children unless overridden.

### Transform Functions

The `transform` attribute supports all standard SVG transform functions. Multiple transforms can be chained (space-separated) and are applied left-to-right.

| Function | Syntax | Notes |
|----------|--------|-------|
| `translate` | `translate(tx)` or `translate(tx, ty)` | `ty` defaults to 0 |
| `scale` | `scale(s)` or `scale(sx, sy)` | Uniform if one argument |
| `rotate` | `rotate(deg)` or `rotate(deg, cx, cy)` | Optional pivot point |
| `matrix` | `matrix(a, b, c, d, e, f)` | Full 2D affine matrix |
| `skewX` | `skewX(deg)` | Horizontal skew |
| `skewY` | `skewY(deg)` | Vertical skew |

Transforms on `<g>` elements compound with child transforms.

### Color Formats

| Format | Example | Notes |
|--------|---------|-------|
| `#rgb` | `#F00` | 3-digit hex (expanded to 6-digit) |
| `#rrggbb` | `#FF0000` | 6-digit hex |
| `#rrggbbaa` | `#FF000080` | 8-digit hex with alpha |
| `rgb(r, g, b)` | `rgb(255, 0, 0)` | Values 0-255 |
| `rgba(r, g, b, a)` | `rgba(255, 0, 0, 0.5)` | Alpha 0.0-1.0 |
| `rgb(r%, g%, b%)` | `rgb(100%, 0%, 0%)` | Percentage values |
| `currentColor` | `fill="currentColor"` | Replaced at render time with the icon's color prop |
| Named colors | `fill="cornflowerblue"` | All 147 SVG/CSS named colors (case-insensitive) |
| `none` | `fill="none"` | Transparent / no paint |

### NOT Supported

These SVG features are **not parsed** and will be silently ignored:

- **Opacity:** `opacity`, `fill-opacity`, `stroke-opacity`
- **Dashes:** `stroke-dasharray`, `stroke-dashoffset`
- **Reuse:** `<defs>`, `<use>`, `<symbol>`, `<clipPath>`, `<mask>`
- **Text:** `<text>`, `<tspan>`
- **Paint servers:** `<linearGradient>`, `<radialGradient>`, `<pattern>`
- **Effects:** `<filter>`, `feGaussianBlur`, etc.
- **CSS:** `class` attribute, `<style>` blocks (only inline `style="..."` works)
- **Markers:** `<marker>`, `marker-start`, `marker-mid`, `marker-end`
- **Foreign:** `<foreignObject>`, `<image>`, `<switch>`

## Best Practices for Icon Authoring

1. **Use `<path>` elements**: Most reliable. Export from your vector editor with "Convert to outlines."
2. **Set a tight `viewBox`**: e.g., `viewBox="0 0 24 24"`. This is the coordinate space; the icon scales to fit.
3. **Use `currentColor`** for themeable icons: `fill="currentColor"` adapts to the icon's runtime color prop. Hardcode colors only for multicolor icons.
4. **Flatten transforms** before export when possible: the parser handles transforms correctly, but flattened paths are simpler to debug.
5. **Avoid `<defs>`/`<use>`**: Inline all shapes. The parser does not resolve references.
6. **Avoid gradients and filters**: Use flat fills and strokes only.
7. **Keep it simple**: The parser is designed for icons, not complex illustrations. Simpler SVGs parse faster and render better.
8. **Test with `currentColor`**: If your icon mixes `fill="none"` with `stroke="currentColor"`, verify both parts look correct at different sizes.

## Public API

```cpp
IconRegistry& IconRegistry::Instance();          // Singleton
void Register(name, svgSource);                   // Register SVG string
bool Has(name) const;                             // Check existence
shared_ptr<const IconData> Get(name);              // Parse-on-demand + cache (thread-safe)
vector<string> GetNames() const;                  // List all names
void Clear();                                     // Reset (testing)
```

## Dependencies

- `path/PathData.h`: Path representation with AddCircle, AddRect, etc.
- `path/PathParser.h`: SVG `d` attribute parser
- `path/PathTypes.h`: StrokeCap, StrokeJoin, FillRule enums
- `Types.h` (`src/core/Types.h`): Mat3, Color, Point

## Consumers

- `elements/IconElement`: Tessellates IconData paths for GPU rendering
- `scripting/bindings/IconBindings.cpp`: `magerie.icons.*` (`register`, `has`, `list`, `getViewBox`, `getPathCount`)
