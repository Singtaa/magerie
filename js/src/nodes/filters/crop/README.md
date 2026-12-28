# Crop

Crops an image to a rectangular sub-region given as normalized edges.

- **Type:** `crop`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, `gpu.applyCrop` GPU path, CPU fallback

## Gotchas

- `right <= left` or `bottom <= top` returns an `error` output.
- The CPU fallback needs a CPU input handle; a GPU handle without a GPU path is an error, not a readback.
- `out-size`: cropped width/height in pixels (#506)
