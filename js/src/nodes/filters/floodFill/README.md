# Flood Fill

Connected-component labelling on a binary mask. Each connected region of foreground pixels gets a deterministic random RGB colour; background pixels emit transparent black.

Tracking issue: #173 (Filter library SD-parity roadmap), Phase 2 unlock chain.

## Files

- `definition.ts` - schema, single-source colourise kernel (`defineFilterKernel`, MSL + HLSL emitted), union-find CPU fallback
- Native: `gpu.labelComponents` (`IRenderer::LabelComponents`: `MetalRenderer+Label.mm`, `D2DRenderer+Label.cpp`)

## Gotchas

- `in-image`: Rec.601 luma
- no `edges`: wrapping would join a shape cut by the edge into one, and the Position / BBox / Gradient consumers would then need toroidal boxes. It drops the `tiles` flag

## How it works

**GPU happy path:** `gpu.labelComponents` gives every foreground pixel its region's smallest raster index + 1 (its canonical id) as a 32-bit label packed across RGBA8: a union-find on the GPU, three passes at any size and shape (each 16 x 16 block united in threadgroup memory first, then only across block borders: a 4096 map's islands 75 ms to 15 ms on an M4 Pro). A colourisation shader (the fourth pass) then hashes `(seed, canonical)` through Mulberry32 and writes the per-component RGB. Same colour out = same component.

Every region comes out whole. Until 24 Nov 2026 the labels moved one pixel a pass and stopped at 256 passes, so a region whose path inside it ran past 256 px (a comic page's background, a body, any thin winding shape) split into stripes and noise ([`flood-fill-large-regions.test.tsx`](../../../../tests/flood-fill-large-regions.test.tsx) pins one-region images to 4096 px, line art and a spiral corridor). The labels of regions that converged then are the same now, so their colours did not change.

**CPU fallback:** two-pass union-find connected-component labelling (kept for tests where `context.gpu` is undefined).

1. **Pass 1 (raster scan):** for each foreground pixel, look at already-labelled neighbours (left + above for 4-conn; plus top-left + top-right for 8-conn). Take the smallest neighbour label; union the rest into it. If no neighbours are labelled, allocate a new label.
2. **Pass 2:** resolve each label to its canonical (union-find root). Build a per-canonical-label RGB by hashing `(seed, canonicalId)` through Mulberry32. Write each pixel's colour from the cache.

## Downstream consumers

The "Flood Fill to X" family reads this node's output as "same RGB = same component" and remaps each region independently:

- **FloodFillToRandomGrayscale**: per-component random brightness. Drives per-blade tonal variation in grass, per-stone brightness in cobblestone, etc.
- **FloodFillToPosition**: per-component centroid as RG channels. The SD sun-bleach / tip-yellowing trick uses Position Y for per-blade brightness based on screen-space height.
- **FloodFillToBBoxSize**: per-component bbox size as RG channels. Used for size-based filtering / selection.
- **FloodFillToRandomColor**: per-component random RGB (independent seed / hue and saturation ranges).
- **FloodFillToGradient**: per-component linear gradient across each region's bbox.

## When to use

- **Per-blade grass variation:** Shape → Slope Blur (blade) → Scatter (many blades) → **Flood Fill** → Flood Fill to Random Grayscale → multiply with green = per-blade tonal variation.
- **Per-stone cobblestone tint:** Cells → threshold (Histogram Scan) → **Flood Fill** → Flood Fill to Random Color → multiply with stone albedo.
- **Per-tile bevel offset:** Tile Sampler → **Flood Fill** → Flood Fill to Random Grayscale → use as bevel-height offset.

## Reference

Modelled on Substance Designer's [Flood Fill](https://helpx.adobe.com/substance-3d-designer/substance-compositing-graphs/nodes-reference-for-substance-compositing-graphs/atomic-nodes.html) atomic node. The 8-connectivity default and the "same colour out = same component" contract match SD's.
