# Multi-Directional Warp

Stacked `directionalWarp` passes at evenly spaced angles. Each pass displaces the previous result by the intensity map along a different direction. Used for marble vein bifurcation (two passes at 0° and 90° give organic Y-shaped branching), ice crack refinement (more passes for finer networks), forest-floor multi-pass weathering.

Tracking issue: #173 (Phase 3).

## Gotchas

- `in-map`: R channel only; scales each pass's displacement
- `count`: clamped to 12 (`MAX_COUNT_HARD_CAP`) in JS and in-shader

## How it works

Single compute kernel (`MULTI_DIRECTIONAL_WARP_KERNEL`, single-source `defineFilterKernel`; the map rides in slot t3) iterates `count` passes inside the shader. Per output pixel:

1. Initialise the walked-uv at the pixel centre.
2. For each pass `i in [0, count)`:
   - `angle = angleOffset + (i / count) * 2π`
   - `mapValue = map.sample(walkedUv).r`
   - `walkedUv += (cos(angle), sin(angle)) * intensity * mapValue * texel`
3. Sample the source at the final walked-uv; write to output.

Sequential angles let the warp build coherent multi-axis structure that a single `directionalWarp` cannot produce. Each pass re-samples the intensity map at the current walked position so the path curves through varying displacement amounts (similar to `slopeBlur`'s iterative walk).

## When to use

- **Marble veins**: `count = 2, angleOffset = 0` → veins along X then Y → organic Y-shape branching.
- **Ice cracks**: `count = 4–6, intensity = 6–12` → fine crack refinement / forking from a Cells F2-F1 seed.
- **Weathered ground**: `count = 6+, intensity = 4–6` → diffuse multi-directional erosion pattern.

For a single-direction warp, use `directionalWarp` directly.

## Reference

Modelled on Substance Designer's "Multi Directional Warp" / "Vector Warp" idiom.

GPU only (variable-iteration shader, no CPU fallback); a CPU-handle input returns an error.

## Files

- `definition.ts` - schema + executor (shader sources inline)
