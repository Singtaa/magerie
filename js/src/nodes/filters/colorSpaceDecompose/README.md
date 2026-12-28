# Color Space Decompose

Splits an image into the channels of a selected color space (HSL, HSV, LAB, or OKLCH), each as a grayscale image. Alpha passes through unchanged. Counterpart to Color Space Compose.

- **Type:** `colorSpaceDecompose`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, single-source GPU kernel (`COLOR_SPACE_DECOMPOSE_KERNEL`, MSL + HLSL via `defineFilterKernel`), CPU conversions

## Gotchas

- GPU path is four sequential `compileAndRunShader` dispatches keyed on a per-channel param (one output texture per call).
