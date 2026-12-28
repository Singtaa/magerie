# Color Space Compose

Combines grayscale channel images from HSL, HSV, LAB, or OKLCH back into an RGBA image. Counterpart to Color Space Decompose.

- **Type:** `colorSpaceCompose`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, one single-source GPU kernel (`COLOR_SPACE_COMPOSE_KERNEL`, space picked by a param; MSL + HLSL via `defineFilterKernel`), CPU conversions

## Gotchas

- GPU path: a missing channel input is substituted with a blank texture (`createBlankTexture`) and CPU-handle inputs are uploaded on demand; temps are released after dispatch.
- CPU fallback (tests, partial inputs) is lenient about missing channels.
