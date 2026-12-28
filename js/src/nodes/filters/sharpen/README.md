# Sharpen Node

Enhances edge detail using unsharp mask sharpening.

- **Type:** `sharpen`
- **Category:** FILTERS

## Gotchas

- Has a **native executor twin** (`ExecuteSharpen` in `src/core/pipeline/ExecutorRegistry.cpp`); read new params there too.
- GPU path `gpu.applySharpen`; CPU fallback (unit tests) is an unsharp mask over a separable box blur.
- `radius`: max 16 = the shader's 33x33 window cap; was capped at 5 while the kernel was a fixed 3x3 (#571)
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): production runs the native `ExecuteSharpen` (`ResolveWrap`), and `gpu.applySharpen`'s 4th argument wraps the low-pass (Metal and D2D). Pinned by `js/tests/edges-wrap.test.tsx`

## Files

- `definition.ts` - schema + executor (GPU work is the native `gpu.applySharpen` kernel)
