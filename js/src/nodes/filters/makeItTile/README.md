# Make It Tile

Makes any picture repeat without a seam: an image-gen painting, a photo, a scan. Near each edge it shows the picture's copy shifted half a size, which joins round the wrap; the middle is left as it was.

- **Type:** `makeItTile`
- **Category:** FILTERS
- **Depends on:** `_kernel.ts` (`defineFilterKernel`), `_edges.ts` (`markTiles`)

## Usage

Put it straight after the picture, before any blur, warp or value match that should see the tiled result (they then wrap round its edges). Width sets how much of the picture near the edges changes; Softness X and Softness Y set each blend apart, so horizontal strata can fade sideways (bands at one height line up) and switch top to bottom along a band boundary; Raggedness bends the blend lines so the eye finds no straight one.

## Gotchas

- `out-image` always tiles (`markTiles`), at the input's size and format.
- One kernel, MSL and HLSL from one source (`core.ts`: `MAKE_IT_TILE_PRELUDE`, `MAKE_IT_TILE_BODY`); `makeItTileCPU` is its CPU twin, which the tests hold the GPU to. Change both together.
- The blend lines' wander is an integer hash, so Mac and Windows draw the same lines.
- A copy shifted half a size has its own seam in the middle, where the mask is 0: Width stops short of the middle by at least the blend.

## Files

- `definition.ts`: schema + executor
- `core.ts`: the kernel source and its CPU twin
- `index.ts`: barrel
