# Checkerboard

Renders a classic transparency grid pattern (like Photoshop/GIMP) to indicate transparent areas behind images or other content.

## Usage

```tsx
import { Checkerboard } from "../components"

// Basic usage - fills its container
<View style={{ width: 200, height: 200, position: "relative" }}>
    <Checkerboard style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
    <Image ... />
</View>
```

## Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `cellSize` | `number` | `8` | Size of each checker cell in points |
| `lightColor` | `string` | `CHECKER_LIGHT` (`#ffffff`) | Color of lighter cells |
| `darkColor` | `string` | `CHECKER_DARK` (`#cccccc`) | Color of darker cells |
| `style` | `ViewStyle` | - | Container style (typically absolute fill) |
| `testID` | `string` | - | Test identifier |

## Colors

Defaults are the Photoshop-standard checker, theme-independent. Exported alongside the component:
- `CHECKER_LIGHT` / `CHECKER_DARK` - `#ffffff` / `#cccccc`
- `CHECKER_LIGHT_RGBA` / `CHECKER_DARK_RGBA` - same colors as normalized RGBA (0-1) for GPU checkerboard generation

Override with `lightColor` and `darkColor` props when needed.

## Implementation

Uses `onLayout` to measure its container, then generates a grid of absolutely-positioned `View` elements. The grid is memoized and only recomputed when dimensions, cell size, or colors change.
