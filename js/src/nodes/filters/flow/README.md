# Flow Node

How much water drains through each spot of a height, and rivers where enough
of it gathers. Real drainage: every drop runs downhill to the sea or the
picture's edge, crossing a filled hollow (a lake) to where it spills.

- **Type:** `flow`
- **Category:** FILTERS (the Height & Normal family)

## What it does

1. **Drainage:** each spot gets its rain (1 everywhere, or the Rain input's
   luma) and passes it, with everything that drained into it, to the spot its
   water flows to. Hollows fill first (see Fill Hollows), so no water is
   stuck in a pit.
2. **Flow:** the water through each spot on a log scale, 0 dry, 1 the water
   of the whole picture. Valleys light up as branching lines.
3. **Rivers:** a mask where the water passes River Start (a share of the
   picture's area). A river widens with its water, from a hairline where it
   starts to River Width where it drains a quarter of the picture (a share of
   the longer side), so the dials mean the same at any size. Under a lake
   there is no river: Fill Hollows' Depth draws the lake.

## Ports

- `in-image` Height (luma, light is high); `in-rain` Rain, optional.
- `out-flow` (grey), `out-rivers` (grey mask, soft over its last pixel).

## Why the drainage is on the CPU

A stated exception to GPU-first, like Color Drop's map (#1392): the water
through a spot is the sum over everything upstream of it, along paths that
wind across the whole picture, so a GPU relaxation needs a pass per few
turns of the longest river (#1310 measured that kind of pass at 0.5 to 29 s),
and a pass cap cuts rivers short. The exact flood (`ImagingDrainage`,
`src/core/imaging/ImagingDrainage.cpp`) is O(n) on any terrain and runs on a
worker: the outputs land a frame or two behind a drag. Do not move it to a
GPU pass. Everything around it is GPU work: the pack pass, the Flow decode,
and Rivers as a weighted jump flood (log2 of the width in passes of nine
reads, not a search over the widest river's square).

## Files

| File | Purpose |
|------|---------|
| `definition.ts` | The node, its dials, `riversFromDrainage` (the river passes) |
| `kernels.ts` | Flow grey, river seeds, one jump, the mask |

## Dependencies

- `../../_drainage` (the pack pass, `runDrainage`, the share helpers),
  `../../_kernel`
- Native: `gpu.computeDrainage` / `computeDrainageAsync`

## Tests

`js/tests/drainage-nodes.test.tsx`.
