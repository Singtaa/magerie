# Scatter

Stamps copies of an input image across the output. Inspired by Substance Designer's Tile Sampler.

- **Type:** `scatter`
- **Inputs:** Stamp, Mask (which copies stay, or where they land), Angle (how each turns)
- **Category:** GENERATORS

## Gotchas

- `out-image`: alpha-over composite, latest stamp on top
- `softnessMin` / `softnessMax`: added 2026-09; the stamp is sampled from its mip chain at a fractional LOD per instance; softness draws from its own RNG stream, so enabling it never moves existing placements; 0..0 is byte-identical to the pre-softness kernel
- Count: the slider goes to 4096 (`SCATTER_MAX_COUNT`, Grid's 64 x 64); typed, up to 65536 (`SCATTER_COUNT_ENTRY_MAX`, `entryMax`), a forest on a 2048 map. The kernel has no cap (#1146): each 16 x 16 tile culls the whole list, reading one box a copy that a pass before it (`scatterBounds` / `csScatterBounds`) made once, the mask's keep test included, and compacting the hits in order from a bit per copy. 4096 copies at 4096 with a Thin mask: 14 ms on an M4 Pro (213 ms when every tile read the mask and rebuilt every box, a 256-step loop on one thread a chunk)
- The copies are built natively: the GPU path hands `gpu.applyScatter` the layout recipe (`scatterLayoutRecipe`: defaults applied, counts rounded and capped) and `ScatterLayout.cpp` builds the 16-float list, byte for byte `computeScatterPlacements` + `flattenScatterInstances` (same Mulberry32 streams, doubles in the JS order, no fused multiply-add). The JS loop cost about 14 us a copy in QuickJS (4096 copies, 60 ms a run); now 12 ms. The CPU path and Splatter Circular still use the JS list
- Boards saved before Edges and Mask (8 Nov 2026) have neither: Auto with no mask clamps, the old pixels

## Edges and Mask

- **`edges`** (the shared `EDGES_PARAM`): Wrap draws each copy at its nearest periodic image (`d -= size * floor(d / size + 0.5)` per axis), so a copy that runs off one edge comes back in at the other and the output tiles; Clamp cuts it. Auto wraps when the Mask tiles. A wrapping run marks all three outputs `tiles`.
- **`in-mask`**: a copy is kept where the mask's luma (Rec. 709) at the copy's centre, wrapped into the canvas and scaled to the mask's size, is greater than the copy's `keepRand`. White keeps all, black none, grey thins them. `keepRand` = `scatterKeepRand(seed, idx)`, Mulberry32 seeded by `(seed * 0x5BD1) XOR ((idx + 1) * 0x9E3779B1)`, first draw: its own stream, so a mask never moves a placement.

## Mask Use: Thin or Place

- **`maskMode`** ("Mask Use", in the folded Output group), Random layout only: `thin` (default, and what a board saved before it reads) is the keep test above, so a copy on dark ground is removed and grey thins them. `place` lands every copy where the Mask is light, so the whole Count fills the mask: a forest mask gets its trees, not the share of them that fell on it.
- **`spacing`** ("Spacing", in the folded Output group beside Mask Use), Random layout, Mask Use Thin: the least distance between two copies' centres, a share of the longer side, measured across the edges when the copies wrap. Each copy tries its own place first, so only a crowded copy moves; then up to 29 more spots from its own random stream (`kScatterSpacingTries`, the rest keep their draws); a copy with no room is dropped, so a big Spacing gives fewer than Count. A grid of cells at least the spacing wide keeps each test to the 3 x 3 around it. Both twins (core.ts `spacingField`, ScatterLayout.cpp `SpacingField`) work in doubles in the same order, so they keep the same copies. 0 (the default, and what a board saved before it reads) is the layout without it, byte for byte. Place moves copies after the layout, so it ignores Spacing.
- Place, per copy: up to 64 tries (`SCATTER_PLACE_TRIES`, `kScatterPlaceTries`) from its own lowbias32 hash stream of (seed, copy index). Each try picks a canvas pixel from the top 16 bits and a spot in it from the low 16, reads the mask texel under that pixel, and takes the spot when the mask's luma beats the try's own random: Rec. 709 as integers, `(54 r + 183 g + 19 b) * 257 >> 8` against the top 16 bits. So density follows the mask's grey, black gets none, and a copy that misses all 64 tries is dropped (opacity 0: on a mask 5% white, about 4%). The keep test is off.
- Integer picks throughout, so Metal, D3D11 and the CPU twin (`scatterPlaceCentre`) put each copy on the same spot. A mask change moves only the copies whose tries it changes.
- Native: a pass before the angle pass and the composite (Metal `scatterPlace`, D3D11 `csScatterPlace`) rewrites each copy's centre in the call's own instance list; the composite's `hasMask` is 2 (no keep test). `gpu.applyScatter` turns it on from the recipe's `place` with a `maskId`.
- With Grid layout Place is Thin: a grid's spots are fixed.

## Angle (#1396)

- **`in-angle`** with **`rotationMode`** ("Rotation"): `random` (default, and what both other modes do with no Angle wired), `map` ("From Map": the map's luma at the copy's centre x `mapTurn` degrees, black upright, clockwise) or `along` ("Along Map": the angle of the map's contour through the centre, the stamp's up axis on the line; the gradient is a central difference over half the copy's size either side, at least a map texel, and a flat map, under 1/1024 a texel, adds nothing).
- The map is read where the Mask is: the centre wrapped into the canvas, scaled to the map; its offsets wrap when Edges wraps.
- With a map, Rotation Range spreads either side of the map's angle, `(rand - 0.5) x Range` (`rotationCentred` in `computeScatterPlacements`), the same draw, so a map never moves a copy.
- Native: `gpu.applyScatter`'s trailing `{ angleId, angleMode, angleTurn }` runs a small pass before the composite (Metal `scatterResolveAngle`, D3D11 `csScatterResolveAngle`) that rewrites each copy's rotation in the call's own instance list; the composite kernel and its cull are unchanged. The CPU twin is `scatterMapAngle`. Design: docs/design/scatter-angle.md.

## Atlas

- **`atlasCols` x `atlasRows`** ("Atlas Columns", "Atlas Rows", 1..16, `SCATTER_ATLAS_MAX`): the Stamp is a sheet of equal cells, and each copy draws one at random, so a sheet of leaves or pebbles scatters in one node with no Crop per cell. 1 x 1 is the whole stamp, the old pixels.
- A copy's cell is `floor(r * cells)`, `r` Mulberry32 seeded by `(seed * 0x7A3D) XOR ((idx + 1) * 0x9E3779B1)`, first draw: its own stream, so cutting the stamp never moves a copy. Cells count row by row from the top left; an uneven split leaves the right and bottom remainder out (a cell is `floor(stamp / cols)` wide).
- The cell is the stamp's size everywhere: the scale (100% = one cell), the cull, the Angle's "along" span and the softness's mip range. A soft copy's mip read is held half a coarser-level texel inside its cell, so the blur never reads the neighbour.
- Native: float 14 of each instance is its cell; `gpu.applyScatter`'s trailing `{ cols, rows }` names the grid, and the host passes one cell's size to the kernels as the stamp size (Metal `applyScatter`, D3D11 `csApplyScatter`). The CPU path reads the same cell.

## Layouts

| Layout | Behaviour |
|--------|-----------|
| `random` (default) | `count` stamps at uniformly random positions. Legacy behaviour preserved. |
| `grid` | `gridX * gridY` stamps on a centred grid covering the canvas, with per-cell offset = `(rand - 0.5) * 2 * positionJitter * (cellSize / 2)`. The SD-canonical Tile Sampler layout, recipe-critical for brick wall, cobblestone, tiles, rivets, three-layer grass scatter. |

## ID map contract

The `ID` output assigns each instance a deterministic RGB via Mulberry32 seeded by `(seed * 0xF3A1) XOR ((instanceIndex + 1) * 0x9E3779B1)`. Same hash family as FloodFill, so:

- Same `seed` + same scatter parameters = same ID colours.
- Latest-stamp-on-top wins where instances overlap (matches the visual composite order).
- ID pixels are written only where the underlying stamp's alpha is at least 0.5 (per-instance opacity is ignored for the ID map, so a translucent stamp still claims a clean ID region).
- ID map background is transparent black, matching the FloodFill background contract.

This lets `scatter.out-id -> FloodFillToRandomGrayscale` work directly: no Flood Fill labelling step needed when you control the source (Scatter knows the instances; FloodFill has to recover them).

## When to use which output

- **`out-image`**: the visual result. Feed downstream filters or use as the final composite.
- **`out-id`**: the variation driver. Feed into a Flood Fill consumer to drive per-blade / per-stone / per-tile variation.
- **`out-random`**: one grey per copy, 0..1, the ID's red byte (`ID.r / 255`) on the ID's coverage, transparent elsewhere. Per-stone tone or lift straight off the node, and unlike a Flood Fill consumer it follows a copy round a wrapped edge.

For arbitrary mask inputs (where instances aren't tracked), use a separate `FloodFill` node on the visual output to recover the per-component IDs.

## Determinism

Uses Mulberry32 for both placement and ID hashing, both keyed off `seed`. Output is bit-stable across re-executes with the same parameters.

## Files

- `definition.ts`: params, ports (`in-image`, `in-mask`, `out-image`, `out-id`, `out-random`), GPU execute via `gpu.applyScatter` (no instance cap: the kernel culls per 16 x 16 tile, #1146; Random by `splitChannels` + `mergeChannels` on the ID), CPU fallback for mocked-gpu tests with wrap and mask. `runScatterGPU` is the GPU path itself (placements, kernel, Random), shared with `magerie.generators.scatter` so the script draws what the node draws (#1155, #1191)
- `types.ts`: `ScatterPlacement`, `ScatterPlacementParams`
- `core.ts`: `instanceColor` (the ID-colour contract shared with Splatter Circular and Particles; the RNG is `mulberry32` from `utils`), `scatterLayoutRecipe`, `computeScatterPlacements`, `scatterKeepRand`, `flattenScatterInstances` (a `Float32Array`, `SCATTER_INSTANCE_FLOATS` = 16 per instance: keepRand at 13), `scatterPlaceCentre` (Place's CPU twin)
- Native: `src/core/renderer/ScatterLayout.{h,cpp}` (the layout), `ScatterOptions.h` (`ScatterPlace`), the kernels in `MetalRenderer+Scatter.mm` and `D2DRenderer+Scatter.cpp`
- Tests: `scatter-place.test.tsx` (native layout = JS list, Count, Place), `scatter-wrap-mask.test.tsx`, `scatter-instance-cap.test.tsx`
