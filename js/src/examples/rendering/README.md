# examples/rendering

Visual features. Each file is a standalone demo app: `./run.sh <name>` (auto-found by basename).

## Files

- `animation-demo.tsx` - CSS-like transitions: spring / timing hover, press and expand
- `blur-demo.tsx` - `blur` and `backdropBlur` (frosted glass)
- `codeeditor-line-position.tsx` - Diagnostic: first-line vertical position in a multiline `TextInput`
- `compositing.tsx` - Per-primitive opacity vs group opacity (compositing layer)
- `fantasy-buttons.tsx` - Off-theme ornate game-UI renderer stress test (#576)
- `glyph-alignment.tsx` - Diagnostic: per-glyph vertical alignment within a string
- `icon-debug.tsx` - Diagnostic: filled vs stroked icon rendering variables
- `marching-ants.tsx` - Lasso marching-ants outlines over varied backgrounds
- `node-bevel.tsx` - Inset `boxShadow` for node top-glow / bevel
- `noise-demo.tsx` - GPU procedural noise algorithms
- `paths.tsx` - `Path`: lines, quadratic and cubic beziers
- `rounded-clip-aa.tsx` - `overflow: "hidden"` + `borderRadius` clip anti-aliasing at several radii / scales
- `shared-value-demo.tsx` - `useSharedValue`, `withSpring`, `withTiming`, `interpolate`
- `svg-primitives.tsx` - Native SVG primitives through `registerIcons` / `Icon`
- `text-and-clipping.tsx` - Text caching, wrapping and overflow clipping
- `text-centering.tsx` - Diagnostic: text vertical centering against a center hairline
- `transforms.tsx` - View transforms showcase
- `typography.tsx` - Typography showcase: font styles, weights, sizes

Keep this list and the table in [`../README.md`](../README.md) updated when adding a demo here.
