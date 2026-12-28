# Non-Uniform Blur

Per-pixel variable-radius blur. The blur radius at each output pixel is driven by the red channel of a grayscale map input: `radius_px = mapValue * maxRadius * intensity`.

The SD building block for variable-softness effects: rock strata softening, brick / tile pillow (centre crisp, edges soft), dune crest blur, forest floor pre-smoothing (the "Engman trick").

Tracking issue: #173 (Phase 3).

## Gotchas

- `in-map`: R channel only; 0 = no blur, 1 = max blur
- `maxRadius` / `intensity`: the product caps at 32 px in-shader (`(2*32+1)^2 = 4225` samples per pixel at max)
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): the source decides Auto; the box and the radius map read round the edge in the wrap variant. Pinned by `js/tests/edges-wrap.test.tsx`

## How it works

Single compute kernel (`NON_UNIFORM_BLUR_KERNEL`, single-source `defineFilterKernel`) via `compileAndRunShader`. For each output pixel:

1. Sample the radius map → `mapValue` in `[0, 1]`.
2. Compute `r = mapValue * maxRadius * intensity`, clamped to `[0, 32]`.
3. If `r = 0` (`ceil(r) = 0`): pass through the source unchanged.
4. Otherwise: box-blur the source over a `(2*ceil(r)+1)` square, equal-weight average (so any `0 < r <= 1` is already a 3x3 box).

Box blur (uniform weights) rather than Gaussian: visually similar at typical bevel use, and a per-pixel-radius Gaussian would need per-pixel weight recompute that adds cost without obvious gain.

## GPU only

This node returns an error if the inputs aren't GPU-backed. The brute-force CPU version is `O(W*H*R^2)`: at 1024 canvas + radius 20 that's 1.7 billion reads, prohibitive. GPU parallelism makes it tractable in milliseconds. If you hit this error, ensure the upstream node produced a GPU texture (most generators / filters do; CPU-only fallbacks may need an explicit `uploadCPUHandleToGPU` step).

## When to use

- **Rock strata softening:** noise → Threshold → mask. Use mask as the radius map to blur the source noise only where the mask is bright (creates soft flats between sharp ridges).
- **Brick / tile pillow:** brick stamp → Distance (inside) → use as radius map on a noise → "pillowed noise" effect where centres are crisp and edges blur out.
- **Dune crest blur:** anisotropic noise → Edge Detect → invert → use as radius map → keeps ridge crests sharp, blurs the dune flanks.
- **Forest floor Engman trick:** depth-from-edge → use as radius map on a flat texture → softer toward boundaries.

## Reference

Modelled on Substance Designer's "Non Uniform Blur" node.


## Files

- `definition.ts` - schema + executor; the radius map rides in `compileAndRunShader`'s `additionalTextureIds` slot
