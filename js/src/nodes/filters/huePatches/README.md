# Hue Patches

Lays soft patches of two tints across a picture without moving its light and dark. A painted surface lets its hue drift: grey rock picks up violet in one place and teal in another, and grass runs from yellow-green to blue-green. A single flat hue reads as plastic.

- **Type:** `huePatches`
- **Category:** FILTERS (family Adjustments)
- **Depends on:** `_kernel.ts` (`defineFilterKernel`), `_paintNoise.ts` (the tiling noise), `_edges.ts` (`markTiles`), `_kernelFallback.ts`, `utils` (`hexToRgb`)

## Usage

Put it after the colour is set (a Gradient Map onto the palette), before the light goes on. Pick two tints close to the palette's own hues, one cooler and one warmer. Amount around 35% reads as a drift, and Scale around 4 gives a few broad patches on a 512 px tile.

## Gotchas

- **The value stays:** each tint goes in as a Color blend (W3C: the tint's hue and saturation at the picture's own luminosity, 0.3 / 0.59 / 0.11), so a value-matched picture keeps its numbers. A grey tint desaturates.
- **Where each tint shows:** Tint A where the noise is low, Tint B where it is high, and neither through the middle third, so some of the picture stays as it was.
- **Tiling:** the noise tiles over the picture (a whole number of cells across and down), so a tiling input stays tiling (`keepsTiles`). Scale rounds to whole cells, and down the picture it is scaled by the picture's shape.
- **Alpha:** works on the straight colour and keeps the input's alpha.
- **Two copies of the tinting:** one kernel serves MSL and HLSL from one source (`core.ts` `HUE_PATCHES_BODY`, `_paintNoise.ts` `PAINT_NOISE_PRELUDE`), and `huePatchesCPU` is its CPU twin, which the tests hold the GPU to. Change both together.

## Files

- `definition.ts`: schema and executor; `runHuePatchesGPU` is the GPU path.
- `core.ts`: the Color blend, the kernel body and its CPU twin.
- `index.ts`: barrel.
