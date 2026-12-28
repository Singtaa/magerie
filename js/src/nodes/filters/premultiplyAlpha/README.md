# Premultiply Alpha

Converts between straight and premultiplied alpha. Fixes dark fringing when a straight-alpha image is composited by a premultiplied consumer (or vice versa).

- **Type:** `premultiplyAlpha`
- **Category:** FILTERS

## Gotchas

- `out-image`: alpha unchanged
- `mode`: `premultiply` = rgb *= a; `unpremultiply` = rgb /= a, a = 0 stays 0

## Implementation

- GPU-first via `compileAndRunShader` with `PREMUL_ALPHA_KERNEL` (single-source `defineFilterKernel`, one of the three pilot conversions).
- CPU loop retained for unit tests; a failed GPU shader falls back to readback + CPU with a console warning.

## Files

- `definition.ts` - schema, `PREMUL_ALPHA_KERNEL`, executor
