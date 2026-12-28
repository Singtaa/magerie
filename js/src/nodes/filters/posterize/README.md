# Posterize

Reduces each RGB channel to a fixed number of evenly-spaced levels (`round(c * (n-1)) / (n-1)`).

- **Type:** `posterize`
- **Category:** FILTERS

## Gotchas

- `out-image`: same size as the input
- GPU path: `compileAndRunShader` with `POSTERIZE_KERNEL` (single-source `defineFilterKernel`, one of the three pilot conversions); CPU fallback for unit tests (a GPU handle without GPU context errors)

## Files

- `definition.ts` - schema + executor (shader sources inline)
