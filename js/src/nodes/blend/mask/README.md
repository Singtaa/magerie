# Mask Node

Uses a grayscale mask to modulate the alpha channel of an image.

- **Type:** `mask`
- **Category:** BLEND

## Gotchas

- `in-mask`: its luminance drives the output alpha

## Files

- `definition.ts`: ports, `invert` param, GPU (`gpu.applyMask`) + CPU execute
