# Blend Node

Combines two images using various blend modes with adjustable opacity.

- **Type:** `blend`
- **Category:** BLEND

## Gotchas

- `in-a` / `in-b`: with only one connected, returns an owned copy of it, not a pass-through (see the use-after-free notes in `definition.ts`)
- `in-mask` (Mask): a picture whose brightness (luma; a transparent pixel weighs 0) sets the opacity per pixel, times the Opacity dial: `lerp(A, blend(A, B), luma * opacity)` in one pass (`gpu.blendTexturesMasked`, maskMode 2), at A and B's precision, so a float height chain stays float. It fits to A's size with B. Native twin: `ExecuteBlend` in `src/core/pipeline/ExecutorRegistry.cpp`

## Files

- `definition.ts`: ports, params, GPU (`gpu.blendTextures`, `gpu.blendTexturesMasked` with a Mask) + CPU execute
