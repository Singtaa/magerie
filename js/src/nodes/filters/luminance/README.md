# Luminance

Converts an image to grayscale; utility for turning colour images into masks or height inputs.

- **Type:** `luminance`
- **Category:** FILTERS

## Gotchas

- `out-image`: gray written to RGB, alpha preserved

## Implementation

- GPU-first via `compileAndRunShader` with `LUMINANCE_KERNEL` (single-source `defineFilterKernel`; `.forPlatform()` picks the emitted MSL or HLSL). `method` reaches the kernel as an int (`LUMINANCE_METHOD_INDEX`).
- CPU loop retained for unit tests (mocked `context.gpu`); a failed GPU shader falls back to readback + CPU with a console warning.

## Files

- `definition.ts` - schema, `LUMINANCE_KERNEL`, CPU `computeLuminance`, executor
