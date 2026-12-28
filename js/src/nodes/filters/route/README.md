# Route Node

The cheapest way from one spot to another across a cost picture, as a road
or a trail takes it: around hills, over a river at its narrowest, through
the gap in a wall.

- **Type:** `route`
- **Category:** FILTERS (the Height & Normal family)

## What it does

1. **Pack:** the cost's luma, sampled at the search size (Detail, the
   longer side in pixels), in 16 bits. White is dear, black is free.
2. **Search:** the cheapest route from Start to End over the 8 neighbours.
   A step costs its length times Distance Cost plus the mean cost of the two
   spots it joins, so Distance Cost is what a step costs on free ground:
   low, the route winds far around anything dear; high, it goes straighter.
   Ground at Wall At or above is never crossed (100% is no walls), and a
   diagonal step may not cut a wall's corner.
3. **Smooth:** at 0% the route comes back as the search's own corners, every
   point within 0.75 of a search pixel of the true route: steps in 8
   directions. Above it, the route is laid out as a road: straight runs
   replace its stretches and its corners are rounded (Chaikin, one to three
   times), each change kept only when it touches no wall and costs at most
   Smooth x 10% more than what it replaces, priced as the search prices a
   step. So the smoothed line keeps off whatever the search kept off. At most
   160 points then, Path's own cap. Native, in the same job as the search.
4. **Line:** the route drawn on the cost's own size as a white line on
   black, Line Width wide (a share of the longer side), soft over its last
   pixel.

An end walled off from the start gives an empty route: a black mask, not an
error, so a board keeps running while a wall is painted across.

## Ports

- `in-image` Cost (luma).
- `out-path` (path): the route's corners, start to end, as shares of the
  picture (x of the width, y of the height), with no width or height of
  their own, so the Path node's dials set them. Empty when walled off.
- `out-mask` (grey mask).

## Why the search is on the CPU

A stated exception to GPU-first, like Color Drop's map (#1392) and Flow's
drainage: a least-cost route is a frontier grown in order of cost, one spot
at a time, so a GPU relaxation needs a pass for every few turns of the route
(#1310 measured that kind of pass at 0.5 to 29 s), and a pass cap cuts a
winding route short. The exact search (`ImagingRoute`,
`src/core/imaging/ImagingRoute.cpp`, A* with an octile heuristic) runs on a
worker: the mask lands a frame or two behind a drag. Do not move it to a GPU
pass. The pack before it and the line after it are GPU passes, and the line
reads its points from a one-row texture, not a readback.

## Files

| File | Purpose |
|------|---------|
| `definition.ts` | The node, its dials, the search grid, the line's points |
| `kernels.ts` | The cost pack, the line mask |

## Dependencies

- `../../_drainage` (`inputsOnGPU`, `sharePx`), `../../_kernel`
- Native: `gpu.computeRoute` / `computeRouteAsync` / `cancelRoute`

## Tests

`js/tests/route-node.test.tsx`.
