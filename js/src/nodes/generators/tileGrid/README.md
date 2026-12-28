# Tile Grid

Bricks, tiles, slabs or planks: a columns x rows grid of faces with joints,
a bevel, rounded corners and per-cell variation, seamless by construction.
One general generator for every block pattern (running bond, stack bond,
stepped bonds, cobbles, planks), in place of the 20-odd nodes a block grid
took before (docs/design/texture-recipes.md, "A block grid").

- **Type:** `tileGrid`
- **Category:** GENERATORS
- **Outputs:** Height (`out-image`, the face profile: 0 in the joint, 1 on
  the face), Random (`out-random`, one grey per cell in [0, 1), alpha 1
  everywhere: a cell has no "outside", unlike Scatter's Random, which is 0
  with alpha 0 between copies), UV (`out-uv`, each face's own 0..1
  coordinates in red and green, clamped to the face's edge in the joint)
- **Dependencies:** `_kernel.ts` (one source, both dialects), `_edges.ts`
  (every output says it tiles), `shaderOutputFormat.ts` (Bit Depth)

## Usage

Height into Normal Map, AO or a Gradient Map; Random into a Gradient Map for
a tone per piece, or into Levels and Multiply with Height for a lift per
piece; UV for a gradient or decal across each face. The exact maths, for
a port: `docs/design/texture-node-spec.md`, "Tile Grid".

## Gotchas

- Every random is an integer hash (lowbias32) of seed, salt, row and column
  mod Columns, so Metal, D3D11, the JS twin and OJPlay agree bit for bit on
  which value a cell gets; only the float geometry (the bevel, the edges)
  sits in the usual +-1 tier.
- Three dispatches of one kernel, the output picked by a uniform; the
  pipeline is compiled once.
- Bit Depth 32-bit float writes RGBA32F on all three outputs (the
  height-precision convention); the CPU fallback is 8-bit only.

## Files

- `definition.ts`: params, ports, execute (GPU, then the JS twin)
- `types.ts`: `TileGridOutput`
- `core.ts`: `TILE_GRID_KERNEL`, the dispatch packing, `tileGridPixel` (the
  kernel in JS) and `renderTileGridRGBA8`
