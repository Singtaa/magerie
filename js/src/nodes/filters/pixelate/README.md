# Pixelate

Mosaic / pixel-art effect. Samples the bilinear-filtered input at each block center and writes that color across the whole block.

- **Type:** `pixelate`
- **Category:** FILTERS

## Gotchas

- `out-image`: same size as the input
- `blockSize`: in source pixels
- GPU path: `compileAndRunShader` with `PIXELATE_KERNEL` (single-source `defineFilterKernel`); CPU fallback (unit tests) follows the same block-center sampling

## Files

- `definition.ts` - schema + executor (shader sources inline)
