# Path

Turns a line over a picture (a road, a river, a trail) into a field the nodes after it read. Each pixel gets four numbers, so carving a road bed, painting its colour and clearing trees off it are each one simple node after this one (Channel Split, then a Levels, a Blend, a Scatter mask).

- **Type:** `path`
- **Category:** FILTERS (family Height & Normal)
- **Depends on:** `_kernel.ts` (`defineFilterKernel`, `LUMA_HELPER`), `_waiting.ts`, `shaderOutputFormat.ts`, the `path` port type (`PathPoint`, `pipeline/types.ts`)

## Usage

Wire a line to **Path** (a Route gives one) and the ground to **Height**.

**Field** carries:

| Channel | What | Unit |
|---|---|---|
| R | distance to the line's centre | share of the longer side |
| G | distance past the line's edge, 0 on the line | share of the longer side |
| B | the line's height there, graded | the height's own 0..1 |
| A | the line's width there | share of the longer side |

Dials:

- **Width:** the width of a point that gives none.
- **Max Slope:** the most the line's height may change over the picture's longer side.
- **Grade:** where the line goes when the ground is steeper than that:
  - Cut digs through rises and never lifts the line over the ground (a river).
  - Fill bridges dips.
  - Both goes halfway, as a road does.

A point's own height is a target like the ground's, graded all the same. With nothing on Height the ground is 0, and the field is at the document's size.

## How it works

Two GPU passes (`kernel.ts`), and a third for the board's preview, nothing read back:

1. **The profile:** one thread per point, writing an N x 1 picture of graded heights.
   - The target at each point is its own height, or the ground averaged along the arc halfway to each neighbour.
   - A forward and a backward pass give the highest profile at or under the targets that keeps to the slope (Cut). The same with max gives the lowest at or over them (Fill).
   - Both is their average, which keeps the slope too.
2. **The field:** one thread per pixel. The nearest stretch of the line, nearest by its edge (so a wide stretch wins over a narrow one beside it), gives the four channels. Width and height are interpolated along the stretch.

## Gotchas

- **Lengths are shares, never pixels:** point places are shares of each side; widths and the field's distances are shares of the longer side. A picture at Half holds the same field.
- **Up to 160 points** (one uniform slot each, under Metal's 4 KB). A longer line is thinned evenly, both ends kept. A Route's line is simplified well under this.
- **Alpha is the width,** a few percent, so the Field itself shows nearly clear. The board shows a preview instead (the output's `preview`): the distance as opaque grey, black on the line, at most 256 px a side. Read the channels through Channel Split.
- **Always 32-bit float:** distances need it.
- **Only Height sets the size** (`sizeInputs`): the line has no picture.
- **GPU only:** with no GPU the node says so.

## Files

- `definition.ts`: the schema, the uniforms (shares to pixels), the executor.
- `kernel.ts`: the profile and field passes, and the board preview's.
- `index.ts`: barrel.
