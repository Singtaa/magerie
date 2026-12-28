# Channel Math

Per-channel arithmetic between two images.

- **Type:** `channelMath`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, GPU shader (B bound at additional slot 3), CPU fallback for tests

## Gotchas

- A CPU-handle input on the GPU path is uploaded on demand and the temp released after dispatch (#507); it never forces a readback of the GPU input.
- `channels`: unselected channels pass A through
