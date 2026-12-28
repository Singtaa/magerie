# Match Histogram

Gives a picture another picture's values: each value goes to the one found at the same share of the reference's pixels (its quantile), so the two end up with the same spread of dark and light. With no reference wired, the picture's 10%, 50% and 90% points (stats()'s p10, p50 and p90) go to the Low, Mid and High targets (levels to quantiles).

- **Type:** `matchHistogram`
- **Category:** FILTERS (family adjustments)
- **Depends on:** `gpu.computeHistogramMatch` (IRenderer::ComputeHistogramMatch, Metal and D3D11), `_kernel.ts` (`defineFilterKernel`)

## Usage

Wire the picture to Image and the picture whose values it should take to Reference: a measured target, a photo of the material, last week's finished texture. Luma keeps the picture's own colours (the luma is set as the Luminosity blend sets it); Each channel matches R, G and B apart, so the colour cast follows too. Amount mixes back toward the picture.

## Gotchas

- GPU only: a CPU input is an error.
- The table (256x1 RGBA16F, texel i = what i / 255 becomes) is built from the two histograms on the GPU, no readback, so a drag never waits on it (#1305's rule). `core.ts`'s `buildMatchTable` is its JS twin, which the tests hold the native table to.
- Transparent pixels are skipped in both histograms and left as they are.
- A picture matched to itself is unchanged (each bin sits at its own midpoint quantile).
- With no reference, past the 10% and 90% points the values go on at that side's slope (the picture's own spread there, in value), so the darkest and brightest tenth keep their detail instead of being squeezed toward Low and High.
- With no reference, a level whose share of the pixels holds the 10%, 50% or 90% point goes to Low, Mid or High itself, not to its share's middle: a posterized picture's median plane lands on Mid.
- Per pixel against a whole-picture table: a tiling input stays tiling (`keepsTiles`).

## Files

- `definition.ts`: schema + executor
- `core.ts`: the kernel source and the table's JS twin
- `index.ts`: barrel
