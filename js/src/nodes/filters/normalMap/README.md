# Normal Map Node

Converts a height map (grayscale image) to a tangent-space normal map using the Sobel operator.

## Dependencies

- `../../imageHandles`: GPU/CPU image handle factories
- `../../../pipeline`: ExecutionContext, PortOutput types
- `../../../node-types`: NormalMapParams type
- `../../_gaussianBlur`: `applyGaussianBlur` (GPU) / `gaussianBlurCPU` pre-smooth
- `../../_kernel`: `defineFilterKernel` (single-source `NORMAL_MAP_KERNEL`, MSL + HLSL emitted)
- `../../_luma`: luma prelude (`LUMA_PRELUDE_HLSL`) for the kernel; `../../colorUtils` `computeLuminance` on the CPU path
- `../../shaderOutputFormat`: `ShaderOutputFormat.MatchInput` output format

## Usage

Connect any grayscale image (or color image: luminance is extracted) to the Height input. The node produces an RGB normal map where:

- **Red** = X component (left/right slope)
- **Green** = Y component (up/down slope, OpenGL convention by default)
- **Blue** = Z component (surface facing direction)

### Why the derivative is regularized (`smoothRadius`, #430)

A raw 3x3 Sobel is a differentiator, and differentiators amplify high-frequency noise. Even a height that looks clean at the byte level carries sub-quantum ripple (~0.2 of an 8-bit level from iso-crossing bias and 16F rounding). The Sobel turns that into normal ripple, and a specular exponent turns THAT into visible radial fins: the classic "last-bit noise amplified by a derivative" class. The fix is a **Gaussian-regularized derivative**: pre-smooth the height with a small Gaussian so the derivative reflects the real surface, not the last-bit noise. Default 4px (on out of the box, since it only shows under specular); `smoothRadius: 0` reproduces the pre-#430 raw Sobel byte-for-byte for callers that want maximally sharp normals. This is the right place for the fix: smoothing the height upstream (Bevel `smoothing`) to hide fins rounds off the profile, which is overkill.

### GPU Path

Optional separable Gaussian pre-smooth (`_gaussianBlur.ts`, format-preserving so a 16F height stays 16F), then the Sobel kernel `NORMAL_MAP_KERNEL` via `compileAndRunShader` with `ShaderOutputFormat.MatchInput` (#429: a 16F height's normal stays 16F, an 8-bit one stays 8-bit). Cached by source hash: only compiles once.

### CPU Fallback

Full Sobel in JavaScript for CPU-handle inputs (unit tests) and, with a console warning, via readback when the GPU shader fails; same Gaussian pre-smooth (`gaussianBlurCPU`) so the contract matches the GPU path. Operates on pixel data directly.

## Gotchas

- `edges` (Auto / Clamp / Wrap, `_edges.ts`): Auto wraps round when the input's handle says `tiles`, and the output says `tiles` whenever it wrapped, so a tiling chain stays tiling. The pre-smooth wraps with it (`applyGaussianBlur(..., wrap)`), and the Sobel runs `NORMAL_MAP_KERNEL.forPlatform(wrap)`. Pinned by `js/tests/edges-wrap.test.tsx` (the seam test).

## Files

- `definition.ts` - schema, `NORMAL_MAP_KERNEL`, `executeCPU`, executor
