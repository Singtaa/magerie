# Flood Fill to Position

Per-component centroid position. Consumes a FloodFill output and emits an image where each component's pixels carry that component's centroid: **R = centroid X (0..1 across image width), G = centroid Y (0..1 across image height)**. B = 0, A = 255.

The SD-canonical "vary by position" driver. Most-cited use: the grass sun-bleach / tip-yellowing trick: use Position Y to drive per-blade brightness, so blades read brighter / yellower based on their screen-space height.

Tracking issue: #173 (Phase 2 unlock chain).

## Files

- `definition.ts` - schema, the GPU call, the CPU path (tests without a GPU)
- Shared: [`nodes/_floodFillRegions.ts`](../../_floodFillRegions.ts); the kernels: `MetalRenderer+KeyRegions.mm`, `D2DRenderer+KeyRegions.cpp`

## Gotchas

- `in-image`: pixels grouped by RGB key; alpha 0 = background
- `out-image`: RG = centroid; B = 0, A = 1 for foreground; background emits transparent black
- `parameters`: none by design; a per-component offset / remap composes better downstream (Levels / Channel Math)

## How it works

1. **Aggregate:** per RGB key (alpha 0 is background), `{sumX, sumY, count}`.
2. **Per key:** `centroidX = sumX / count / (w - 1)` and `centroidY = sumY / count / (h - 1)`, as bytes.
3. **Write:** each foreground pixel gets its key's bytes.

On the GPU (#1306) all of it is one native op, `gpu.applyKeyRegions` (shared runner: [`nodes/_floodFillRegions.ts`](../../_floodFillRegions.ts)): the regions' stats gather in a GPU hash table and each pixel is written from its region's, with nothing read back and up to 49,152 regions. The bytes round exactly, half up, in integer arithmetic (the old JS doubles rounded about one .5 tie in six down). The board's passes take the answer a frame later (the node parks until the GPU says the regions fit); an export waits for it in place. Past 49,152 regions the node shows "Too many shapes" instead of a wrong picture. The CPU path in `definition.ts` runs only in tests without a GPU.

Centroid coordinates are normalized to `[0, 1]` based on image extent. A 256×256 input gives sub-pixel-resolution centroids in the typical case (one component spanning many pixels), so the 8-bit output is plenty.

## Stacking

```
Mask → FloodFill → FloodFillToPosition → Channel Split (G) → Levels (push toward 1) → multiply with yellow = per-blade tip-yellowing
Mask → FloodFill → FloodFillToPosition → Channel Split (R) → ... = horizontal-position-based weathering, etc.
```

## Reference

Modelled on Substance Designer's "Flood Fill to Position" node. SD also packs centroid into RG; B / A behaviour matches.
