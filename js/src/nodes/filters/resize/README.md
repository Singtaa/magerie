# Resize

Resamples an image to a different resolution. Modes: explicit pixels or percentage of source.

- **Type:** `resize`
- **Category:** FILTERS

## Gotchas

- GPU path: `gpu.resizeTexture` for `bilinear`; it has no filter argument, so `nearest` runs `NEAREST_RESIZE_KERNEL` (single-source `defineFilterKernel`) via `compileAndRunShader` instead (round-to-nearest source pixel, clamped). A no-op size dups the texture via `blendTextures`.
- CPU fallback for unit tests only.
- The output dimensions are set by this node, so downstream cache keys differ from the input's.
- `height`: with `lockAspect` on, derived from the source aspect
- a tiling input stays tiling (the whole image scales); a bilinear resize of one runs `BILINEAR_RESIZE_KERNEL` on the repeat sampler instead of `gpu.resizeTexture`, which clamps at the edge

## Files

- `definition.ts` - schema + executor (shader sources inline)
