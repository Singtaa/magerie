# Slope Blur

Edge-aware directional blur driven by a slope (height) map. The Substance Designer primitive that turns flat noise into natural-weathering looks: at each pixel, the slope map's local Sobel gradient picks a direction, the source image gets sampled along that direction for `samples` steps, and the samples combine per `mode` (mean / max / min).

Tracking issue: #146.

## Gotchas

- `in-slope`: red channel only; pair with Noise or any grayscale generator
- `out-image`: at the source's resolution
- `intensity`: in source pixels; 0 disables
- `samples`: clamped to [1, 64] in the shader
- `mode`: `blur` = soft streak (the SD default); `max` brightens (molten / lava); `min` darkens (soot / wear)
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): Auto wraps round when the input's handle says `tiles`, and the output says `tiles` whenever it wrapped, so a tiling chain stays tiling. Auto follows the source (`in-image`); the kernel's wrap variant samples both the source and the slope round the edge. Pinned by `js/tests/edges-wrap.test.tsx` (the seam test).

## How it works

Mirrors Substance Designer's canonical algorithm: **iterative directional warp**. For each output pixel, the shader walks a path through the slope map's gradient field, sampling the source image at each step:

1. Start at the output pixel's UV.
2. For each of `samples` steps:
   - Sample the source image at the current walked UV; accumulate per mode.
   - Compute the slope map's local Sobel gradient (3x3 kernel on the red channel) at the walked UV; normalise to a unit direction.
   - Advance the walked UV by `intensity / (samples - 1)` source pixels in that direction.
3. For `mode = blur`, divide the accumulator by `samples` to get the arithmetic mean.

The re-sampling of the slope gradient at each step (rather than once at the starting UV) is what gives the path its curve through the slope's gradient field; for a noisy or anisotropic slope map this is how SD's output gets its characteristic "flow" look rather than straight-line streaks. For very smooth slope maps the difference collapses, but the per-step cost is small enough that the iterative form is unconditionally worth it.

Flat regions of the slope map (gradient near zero at the walked UV) hold position for that step; subsequent samples re-read the same pixel, which `blur` mode harmlessly averages back to itself and `max` / `min` collapse to the identity. No special-case branching needed.

Output is sized to the source's intrinsic dimensions; the slope map is sampled at whatever resolution it arrives at (bilinear).

## Reference

Algorithm and parameter semantics modelled on Substance Designer's [Slope Blur](https://helpx.adobe.com/substance-3d-designer/substance-compositing-graphs/nodes-reference-for-substance-compositing-graphs/node-library/filters/blurs/slope-blur.html) node. SD's docs describe the implementation as "based on Directional Warp internally," applied iteratively; that's the model this node replicates.

A few differences worth knowing about:

- **Intensity range.** SD exposes 0.0-16.0 in its own internal unit (roughly tied to the graph's working resolution). Magerie exposes intensity in source pixels (0-100), since pixels are more intuitive across mixed-resolution graphs.
- **Samples cap.** SD caps at 32; this node caps at 64 because the sample loop is cheap on both backends (`SLOPE_BLUR_KERNEL` is single-source `defineFilterKernel`; its `LOOP` macro keeps FXC from unrolling the cap) and grass-blade detail can want more.
- **No grayscale variant.** SD ships separate `slopeBlur` (RGBA) and `slopeBlurGrayscale` nodes. This one handles both: the shader is RGBA, and grayscale-in-RGB images flow through unchanged.

## When to use

- Dirt / weathered surfaces: blur an FBM noise (the slope) over a brown gradient (the source) → directional streaks that read as worn detail.
- Grass / fur direction: a Voronoi noise as slope, a flat green source, max mode → bright streaks along cell gradients.
- Erosion patterns: any height map as slope, a layered noise as source, min mode → dark channels carved along the gradient.

## What this filter is not

This is the canonical "Slope Blur." It walks in the positive gradient direction only; "downhill" output is reachable via `max` + a brighter slope or by inverting the slope map before passing it in. A bidirectional or anisotropic variant (separate direction + perpendicular weights) could be a future variant if grass-blade authoring needs more control; it would be a sibling node, not a param sprawl on this one.

GPU only (no CPU fallback; a CPU-handle input returns an error), like the rest of the SD-parity filter library. If a non-GPU consumer shows up the CPU path is straightforward: same Sobel + step loop in plain JS.

## Files

- `definition.ts` - schema + executor (shader sources inline)
