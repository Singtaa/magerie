# Flood Fill to BBox Size

Per-component bounding-box size. Consumes a FloodFill output and emits an image where each component's pixels carry that component's bounding-box dimensions: **R = bbox width (0..1 normalized to image width), G = bbox height (0..1 normalized to image height)**. B = 0, A = 255.

The SD "vary by size" driver. Used for size-based filtering (mask off too-small or too-large components) and for any "scale per instance" workflow.

Tracking issue: #173 (Phase 2 unlock chain).

## Files

- `definition.ts` - schema, the GPU call, the CPU path (tests without a GPU)
- Shared: [`nodes/_floodFillRegions.ts`](../../_floodFillRegions.ts); the kernels: `MetalRenderer+KeyRegions.mm`, `D2DRenderer+KeyRegions.cpp`

## Gotchas

- `in-image`: alpha = 0 is background
- `out-image`: background pixels emit transparent black

## How it works

1. **Aggregate:** per RGB key, `{minX, maxX, minY, maxY}`.
2. **Per key:** width = `(maxX - minX + 1) / imageWidth`, height = `(maxY - minY + 1) / imageHeight`, as bytes.
3. **Write:** each foreground pixel gets its key's bytes.

On the GPU (#1306) all of it is one native op, `gpu.applyKeyRegions` (shared runner: [`nodes/_floodFillRegions.ts`](../../_floodFillRegions.ts)): the regions' stats gather in a GPU hash table and each pixel is written from its region's, with nothing read back and up to 49,152 regions. The bytes round exactly, half up, in integer arithmetic. The board's passes take the answer a frame later (the node parks until the GPU says the regions fit); an export waits for it in place. Past 49,152 regions the node shows "Too many shapes" instead of a wrong picture. The CPU path in `definition.ts` runs only in tests without a GPU.

The `+ 1` accounts for inclusive bbox edges (a single-pixel component has bbox width = 1 pixel = `1 / imageWidth`).

## When to use

- **Mask off too-small components:** `FloodFill → FloodFillToBBoxSize → Channel Math (max(R, G) < 0.05 ? 0 : 1)` cuts speckle noise from a noisy mask.
- **Per-instance scale**: `FloodFillToBBoxSize → R channel → Levels → drive UV scale of a height field.`

## Reference

Modelled on Substance Designer's "Flood Fill to BBox Size" node.
