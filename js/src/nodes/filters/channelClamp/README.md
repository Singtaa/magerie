# Channel Clamp

Clamps each RGBA channel independently to a min/max range. Cleans up out-of-range data, constrains channel ranges before export, or makes hard cutoffs on one channel.

- **Type:** `channelClamp`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, `compileAndRunShader` GPU path, 0..255 CPU fallback (tests only)

## Gotchas

- The CPU fallback result is uploaded via `uploadCPUHandleToGPU`; returning a bare CPU handle would pin every downstream node to CPU.
