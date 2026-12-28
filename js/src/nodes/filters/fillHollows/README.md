# Fill Hollows Node

A height with every hollow filled to where its water would spill out, and
how deep the water stands: the lakes of a terrain.

- **Type:** `fillHollows`
- **Category:** FILTERS (the Height & Normal family)

## What it does

Water poured on the height runs downhill until it leaves: at the sea (every
spot at or below Sea Level) or off the picture's border (Edges Drain). A
hollow with no way out fills until it brims over its lowest rim. **Filled**
is the height with those hollows full; **Depth** is Filled minus the height,
so it is black on dry land and lights up in lakes, white at Depth Range.

With no sea and Edges Drain off, the lowest spot is where the water leaves,
so the picture is one closed basin.

## Ports

- `in-image` Height (luma, light is high).
- `out-filled` (grey, 16-bit float), `out-depth` (grey, 16-bit float).

## Why the flood is on the CPU

A stated exception to GPU-first, like Color Drop's map (#1392): which rim a
hollow fills to depends on a path that can wind across the whole picture, so
a GPU relaxation needs a pass for every few turns of the longest one (#1310
measured that kind of pass at 0.5 to 29 s at 2048 and 4096), and a pass cap
leaves hollows half filled. The exact priority flood (`ImagingDrainage`,
`src/core/imaging/ImagingDrainage.cpp`) is O(n) on any terrain and runs on
a worker, so a drag on an upstream dial never waits for it: the outputs land
a frame or two behind. Do not move it to a GPU pass. The pack before it and
the decode after it are GPU passes.

## Files

| File | Purpose |
|------|---------|
| `definition.ts` | The node, its dials, the decode kernel |

## Dependencies

- `../../_drainage` (the pack pass and `runDrainage`), `../../_kernel`
- Native: `gpu.computeDrainage` / `computeDrainageAsync`
  (`src/core/scripting/bindings/GPUDrainageBindings.cpp`)

## Tests

`js/tests/drainage-nodes.test.tsx`.
