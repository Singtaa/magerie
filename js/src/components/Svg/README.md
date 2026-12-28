# Svg

SVG parsing and rendering component. Parses SVG strings into path data and renders them using native Path elements. Supports `currentColor` theming and viewBox scaling.

## Files

| File | Purpose |
|------|---------|
| `Svg.tsx` | React component that renders parsed SVG content |
| `parser.ts` | Regex-based SVG parser with LRU cache (500 entries) |
| `types.ts` | Shape file: `ParsedSvg`, `SvgPathData`, `SvgViewBox` |
| `index.ts` | Public exports (`Svg`, `parseSvg`, `parseSvgCached`, types) |

## Supported SVG Elements

`<path>`, `<circle>`, `<rect>`, `<ellipse>`, `<line>`, `<polygon>`, `<polyline>`

All elements are converted to path data (`d` strings) for rendering via native Path components.

Not supported: `<text>`, `<use>`, `<defs>`, `<clipPath>`, gradients.

## Usage

```tsx
import { Svg } from "../components/Svg"

<Svg
    source='<svg viewBox="0 0 24 24"><path d="M12 2L2 12h3v8h6v-6h2v6h6v-8h3z"/></svg>'
    width={24}
    height={24}
    color="#ff6b6b"  // Replaces "currentColor" in SVG
/>
```

## Parser Features

- Inherits fill/stroke/strokeWidth from SVG root element to child elements
- Handles `currentColor` replacement for icon theming
- Caches parsed results keyed on `source + currentColor`
- Parses inline `style` attributes and direct attributes

## Dependencies

- `../../primitives` -- `View` container for layout and transform
- `../Path` -- Native path rendering element
