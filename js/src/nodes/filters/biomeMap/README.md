# Biome Map

Colours a picture by two greys at once: Height picks the column of a chart, Wetness the row. Gradient Map is the one-grey case; this is its 2D twin, the Whittaker biome chart of map generators (dry lowland desert, wet lowland marsh, same height).

- **Type:** `biomeMap`
- **Inputs:** Height, Wetness (optional), Chart (optional picture)
- **Category:** FILTERS

## The chart

A picture stretched over the unit square: height 0 at the left edge, 1 at the right; wetness 0 (dry) at the bottom, 1 (wet) at the top. Each pixel's colour is the chart at `(height, 1 - wetness)` in picture terms.

- **No Chart wired:** the three gradient rows, Dry, Damp and Wet, are built into a 256 x 3 picture (`buildBiomeChart`, wet row on top) and uploaded for the run. The defaults fit the map generator's height (sea under 0.02, coast at 0.03): water, sand, lowland, hills, rock, snow, and only the land between the coast and the rock changes with wetness.
- **Chart wired:** any picture, any size, replaces the rows. Paint a 5 x 3 grid of swatches and each swatch is a biome.
- **No Wetness wired:** wetness 0, so the Dry row alone: a Gradient Map.
- Height and Wetness are read as straight luma (0.299, 0.587, 0.114), clamped to 0..1. Wetness of another size is read where each pixel falls (linear).

## Borders

- `blend`: the chart is read with a linear filter, so neighbouring biomes shade into each other, across height and across the rows.
- `sharp`: the chart texel the point falls in, `floor(at * size)`, so each cell is one flat colour. For the rows, each stop's colour holds up to the next stop, and wetness splits into three equal bands.

## Output

Height's size, premultiplied, clear where the height is clear. Per pixel, so tiling inputs keep tiling. No seed and no size of its own: it follows its inputs, the working-size switch included.

## Implementation

- GPU: one `defineFilterKernel` pass (`BIOME_MAP_KERNEL`): t3 wetness (the height again when none is wired, `params.y` says which), t4 the chart, `params.x` the borders.
- CPU twin `renderBiomeMapCPU` (`core.ts`) for unit tests and CPU inputs; `js/tests/biome-map.test.tsx` holds the kernel to it within one level.

## Files

- `definition.ts` - schema, kernel, executor, `runBiomeMapGPU`
- `core.ts` - default rows, chart builder, CPU twin
