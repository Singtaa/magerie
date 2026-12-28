# Light From Height

Lights a height map from one direction. It gives a grey picture: bright where the surface faces the light, dark where it turns away, never below Ambient. This is the painted-texture way to get form from a height. Lay the result under the colour with Multiply, or run it through a Gradient Map.

- **Type:** `lightFromHeight`
- **Category:** FILTERS (family Height & Normal)
- **Depends on:** `_kernel.ts` (`defineFilterKernel`, `LUMA_HELPER`), `_edges.ts`, `_kernelFallback.ts`

## Usage

Feed it a soft height: a blurred noise, a slope-blurred cell pattern, a Distance. Angle sets where the light comes from, Elevation how high it stands, Strength how deep the shading falls, Ambient the darkest grey.

A stylized rock usually takes Angle about 250 (from the top, a touch left), Elevation 30-40 and Ambient 0.3. Multiply an Ambient Occlusion over it for the cracks.

## Gotchas

- **Angle counts like Directional Warp:** 0 is from the right, 90 from below, 270 from the top, going clockwise on the picture.
- **The slope is per pixel:** a Sobel over the luma (Rec. 601), divided by 4 so a smooth ramp gives its plain step. The same height at twice the size reads half as steep, so double Strength to match.
- **Edges:** Auto wraps when the height tiles, and then the output tiles too.
- **Alpha:** the output keeps the height's alpha and is premultiplied by it.
- **Two copies of the shading:** one kernel serves MSL and HLSL from one source (`core.ts` `LIGHT_FROM_HEIGHT_BODY`), and `lightFromHeightCPU` is its CPU twin, which the tests hold the GPU to. Change both together.

## Files

- `definition.ts`: schema and executor; `runLightFromHeightGPU` is the GPU path.
- `core.ts`: the kernel body and its CPU twin.
- `index.ts`: barrel.
