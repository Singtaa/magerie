# Paint Planes

Cuts a grey value into a few flat planes with crisp borders. Hand-painted textures keep their forms as broad, flat-toned planes, and a hard border between two planes still reads from far away, where a soft gradient turns to mush. This node is that step: blur the value a little, cut it into Levels planes, and keep each border sharp but not jagged.

- **Type:** `paintPlanes`
- **Category:** FILTERS (family Adjustments)
- **Depends on:** `_kernel.ts` (`defineFilterKernel`, `LUMA_HELPER`), `_gaussianBlur.ts`, `_edges.ts`, `_kernelFallback.ts`; the GPU's `computeHistogramRange`

## Usage

Feed it the grey value of a rock or cliff, from a gen picture or a graph, before the colour goes on (a Gradient Map onto the palette). Levels around 6 reads as painted rock. Smooth (pixels) softens the value first, so the planes follow the big forms and not the grain. Soften (pixels) sets how wide each border is.

## Gotchas

- **The planes span the value's own range:** the range is the first and last non-empty 8-bit bin of the blurred value's straight Rec.601 luma (`computeHistogramRange`, on the GPU, no readback). The value is stretched over it before the cut and the planes are put back into it, so a narrow grey still gets all its planes, and the output's darkest and lightest match the input's. A few stray bright pixels widen the range: Smooth calms them.
- **Borders:** each border is a smoothstep about Soften pixels wide, measured from the value's own slope there, so a steep and a gentle ramp both step cleanly.
- **The blur is 32-bit float** (`ShaderOutputFormat.RGBA32F`, released after the cut; the output keeps the input's format). A narrow border amplifies its input, most where the value is nearly flat: an 8-bit blur's rounding, which Metal and D3D do a step apart, came out several steps off on Windows, and half floats flipped a plane here and there. Float32 error cannot move a byte. The cost is transient memory: 16 bytes a pixel per pass texture.
- **Colour in, grey out:** a colour input is read by its luma.
- **Edges:** Auto wraps when the value tiles (the blur and the slope both wrap), and then the output tiles too.
- **Alpha:** the output keeps the input's alpha, premultiplied.
- **Two copies of the cut:** one kernel serves MSL and HLSL from one source (`core.ts` `PAINT_PLANES_BODY`), and `paintPlanesCPU` is its CPU twin (with `gaussianBlurCPUFloat` and `lumaRange`, the CPU forms of the blur and the range), which the tests hold the GPU to. Change both together.

## Files

- `definition.ts`: schema and executor; `runPaintPlanesGPU` is the GPU path (blur, range, cut).
- `core.ts`: the kernel body and its CPU twin.
- `index.ts`: barrel.
