# Channel Mix

Weighted blend of input channels into each output channel via a 3x3 matrix. Cross-processing looks, custom grayscale formulas, sepia.

- **Type:** `channelMix`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, presets table, GPU shader, CPU fallback for tests

## Gotchas

- `out-image`: alpha passes through
- `preset`: a non-custom preset overrides the matrix sliders
