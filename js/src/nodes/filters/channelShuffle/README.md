# Channel Shuffle

Remaps input RGBA channels to output channels. Each output can source any input channel or a constant 0 / 1. Swap R and B, extract alpha as grayscale, strip alpha, engine-format conversions.

- **Type:** `channelShuffle`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, GPU shader, CPU fallback for tests
