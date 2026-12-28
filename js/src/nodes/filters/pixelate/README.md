# Pixelate

Mosaic / pixel-art effect. Samples the bilinear-filtered input at each block center and writes that color across the whole block.

- **Type:** `pixelate`
- **Category:** FILTERS

## Gotchas

- `out-image`: same size as the input
- `blockSize`: in source pixels
- The GPU kernel samples the block center. The CPU fallback for tests averages each block.

## Files

- `definition.ts` - schema + executor (shader sources inline)
