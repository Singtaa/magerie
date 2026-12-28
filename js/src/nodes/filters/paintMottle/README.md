# Paint Mottle

Breaks up a clean picture with painted dabs of light and dark at two sizes, then smears it a little along a slow flow. A procedural surface that is too clean and all one scale reads as computed. A few flat-toned dabs and a dry-brush drag make it read as painted.

- **Type:** `paintMottle`
- **Category:** FILTERS
- **Depends on:** `_kernel.ts` (`defineFilterKernel`), `_paintNoise.ts` (the tiling noise), `_edges.ts`, `_kernelFallback.ts`

## Usage

Put it on the grey value before the colour goes on, or on the coloured picture near the end. Amount around 30% suits grass and soil. Rock usually wants less or none, because dabs on rock read as pits. Scale and Fine Scale set the two dab sizes (around 7 and 22 on a 512 px tile). Levels sets how flat each dab is, and Smear sets how far the dry brush drags in pixels.

## Gotchas

- **Dabs, not noise:** each layer is a tiling noise cut into Levels flat tones with a soft edge. The fine layer goes over the big one with Overlay at 60%, and the result goes over the picture's straight colour with Overlay at Amount, so mid-grey dabs leave the picture as it was.
- **The smear:** nine bilinear samples over Smear pixels along the gradient of a broad noise (about 4 cells across), each weighted by its alpha. The output keeps the input's alpha, so a card's silhouette stays sharp.
- **Tiling:** the noises tile over the picture (whole cells across and down). Edges sets how the smear reads past the edge: Auto wraps when the input tiles, and then the output tiles too.
- **Two copies of the mottle:** one kernel serves MSL and HLSL from one source (`core.ts` `PAINT_MOTTLE_BODY`, `_paintNoise.ts` `PAINT_NOISE_PRELUDE`), and `paintMottleCPU` is its CPU twin, which the tests hold the GPU to. Change both together.

## Files

- `definition.ts`: schema and executor; `runPaintMottleGPU` is the GPU path.
- `core.ts`: the dabs, the kernel body and its CPU twin.
- `index.ts`: barrel.
