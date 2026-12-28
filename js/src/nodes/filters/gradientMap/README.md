# Gradient Map

Remaps image luminance to a user-defined color gradient.

## Gotchas

- `alphaFromInput` (#436 fu): stops a `Bevel -> Gradient Map` chain flooding the canvas with the position-0 color; no Alpha Merge back to the silhouette needed before compositing

- A stop's alpha reaches the output (#1212): the stops interpolate premultiplied, as the Gradient node does, and the result is scaled by the input's alpha. paramsVersion 2 writes a v1 stop with an alpha opaque, which is what v1 drew, so old boards keep their pixels (`js/tests/gradient-map-alpha-1212.test.tsx`).

- `luma` (Luma): `gradient` is the ramp as painted. `stops` moves each stop to its colour's own luma before the ramp is built: luma is linear in RGB, so between two stops the output's luma is the input's exactly (the textures study's "palette by luma"; outside the first and last stop it is the end colour's). `keep` runs `GRADIENT_KEEP_LUMA_KERNEL` after the ramp: `setLuma` puts the input's luma back on the ramp's colour, the hue and saturation as near as that luma allows, with Alpha From Input in the same pass (`js/tests/gradient-map-luma.test.tsx`).

## Implementation

- GPU only: `gpu.applyGradientMap` (the template for a native kernel), then an optional alpha-keying pass (`GRADIENT_ALPHA_KERNEL`, single-source `defineFilterKernel`, the original input rides in slot t3) via `compileAndRunShader` when `alphaFromInput` is not `off`.
- `flattenGradientStops()` packs the stops into the flat `[pos, r, g, b]` array and the per-stop alphas the binding takes; the script API (`magerie.ops.gradientMap`) shares it through `runGradientMapGPU`.

## Files

- `definition.ts` - schema, `GRADIENT_ALPHA_KERNEL`, `flattenGradientStops`, executor
