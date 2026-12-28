# Solid Color Node

Generates a uniform solid color fill.

- **Type:** `solidColor`
- **Category:** GENERATORS

## Gotchas

- `color`: hex, alpha supported
- `out-image` tiles (it is uniform), so blending it into a tiling graph keeps Edges Auto wrapping

## Implementation

- GPU path reuses `gpu.createGradientTexture` with a single color; CPU fallback fills a buffer
- Files: `definition.ts`, `index.ts`
