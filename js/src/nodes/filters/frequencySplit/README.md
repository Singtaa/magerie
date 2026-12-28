# Frequency Split

Splits a picture into its broad light (a blur at Radius) and its detail (the picture minus the blur), and puts them back with each scaled: Base flattens or deepens the large shading, Detail the brush and grain marks. Outputs the recombined picture and both halves; the Detail output alone is a high pass (mid-grey where there is no detail).

- **Type:** `frequencySplit`
- **Category:** FILTERS (family adjustments)
- **Depends on:** `gpu.applyBlur` (the Blur node's blur), `gpu.resizeTexture` (the mean), `_kernel.ts` (`defineFilterKernel`, `SET_LUMA_HELPER`), `_edges.ts`

## Usage

A texture made from a photo or a generated picture carries its lighting: Base 0% flattens it to the picture's average so the texture reads the same under any light, and Detail above 100% brings the painted marks forward. Luma splits the light and dark and keeps each pixel's colour; Each channel splits R, G and B apart. Edges Auto follows a tiling input.

    picture  mean + (blur - mean) * Base + (picture - blur) * Detail
    detail   0.5 + (picture - blur) * Detail

## Gotchas

- GPU only: a CPU input is an error on all three outputs.
- No readback: the mean Base pivots on is a box resize of the blur to 16x16 then 1x1 (the resize averages at most 16 taps an axis), read in the kernel.
- Base is the Blur node's output at the same radius, so a graph that already blurs can compare the two.
- Base 100% and Detail 100% give the picture back.
- Transparent pixels are left as they are.

## Files

- `definition.ts`: schema + executor
- `core.ts`: the kernel source and its CPU twin (`frequencySplitPixel`)
- `index.ts`: barrel
