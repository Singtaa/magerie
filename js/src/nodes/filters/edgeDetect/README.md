# Edge Detect Node

Detects edges in an image using configurable operators: Sobel, Prewitt, or Laplacian.

- **Type:** `edgeDetect`
- **Category:** FILTERS

## Gotchas

- `edges` (Auto / Clamp / Wrap, `_edges.ts`, the image edge, not the detected ones): the 3x3 reads round the edge on a tiling input; the CPU twin through `edgeIndex`. Pinned by `js/tests/edges-wrap.test.tsx`

## Files

- `definition.ts` - schema, single-source kernel (`defineFilterKernel`, MSL + HLSL emitted), CPU fallback

## Dependencies

- `../../imageHandles` - GPU/CPU image handle factories
- `../../_kernel` (`LUMA_HELPER` shader prelude), `../../colorUtils` (`computeLuminance`, CPU) - Rec.601 luma
- `../../../node-types` - EdgeDetectParams type

## Usage

Connect any image to `in-image`. `out-image` (Edges) is a grayscale edge map, or the edges overlaid on the original.

### Methods

- **Sobel**: Weighted 3x3 gradient (best for general use)
- **Prewitt**: Unweighted 3x3 gradient (simpler, slightly different response)
- **Laplacian**: Second-order derivative (detects all edges, more noise-sensitive)
