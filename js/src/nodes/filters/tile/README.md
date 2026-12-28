# Tile

Repeats an image across the output with a per-axis repeat count, phase offset and optional mirroring.

- **Type:** `tile`
- **Category:** FILTERS

## Gotchas

- GPU only (`gpu.applyTile`); a CPU-handle input returns an error.
- `out-image`: at the source resolution
- `offsetX` / `offsetY`: direction matches Transform; `paramsVersion` 2 (#718): v1 moved it the other way, `migrateParams` negates saved offsets and `migrateWiredParams` puts a labelled Math node (`-x`) on a wired one
- `out-image` tiles (`tileOutputTiles`): its edge joins the last copy to the first as every copy joins the next; except Mirror on an odd count of a non-tiling input

## Files

- `definition.ts` - schema + executor
