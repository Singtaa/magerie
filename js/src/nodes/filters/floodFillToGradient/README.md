# Flood Fill to Gradient

Per-component linear gradient with random orientation. Consumes a FloodFill output and emits a grayscale image where each component carries a linear gradient (0 at one edge of the component, 1 at the other), with the angle randomised per component.

Tracking issue: #173 (Phase 2).

## Files

- `definition.ts` - schema, the GPU call, the CPU path (tests without a GPU)
- Shared: [`nodes/_floodFillRegions.ts`](../../_floodFillRegions.ts); the kernels: `MetalRenderer+KeyRegions.mm`, `D2DRenderer+KeyRegions.cpp`

## Gotchas

- `in-image`: alpha = 0 is background
- `out-image`: background pixels emit transparent black

## How it works

1. **Aggregate:** per RGB key, the `{minX, maxX, minY, maxY}` bounding box.
2. **Per-key derive:** hash `(seed, key)` through Mulberry32 to pick a random angle θ. Project the four bbox corners onto the unit direction `(cos θ, sin θ)`; the gradient runs from `min` to `max` of those projections.
3. **Write:** each foreground pixel projects `(x, y)` onto `(cos θ, sin θ)` and writes `(proj - gradMin) / gradSpan` as grey.

On the GPU (#1306) all of it is one native op, `gpu.applyKeyRegions` (shared runner: [`nodes/_floodFillRegions.ts`](../../_floodFillRegions.ts)): the regions' stats gather in a GPU hash table and each pixel is written from its region's, with nothing read back and up to 49,152 regions. The hash is the JS's bit for bit (mulberry32 over the same seed term, the key product rounded as a double would be); the angle, span and ramp are float, within one level of the CPU path's doubles. The board's passes take the answer a frame later (the node parks until the GPU says the regions fit); an export waits for it in place. Past 49,152 regions the node shows "Too many shapes" instead of a wrong picture. The CPU path in `definition.ts` runs only in tests without a GPU.

Single-pixel components get value 0 (`gradSpan` floors at 1 to avoid divide-by-zero). The output is a true linear ramp across the bbox; it follows the bbox extent rather than the actual component shape, so a circular component will read as a clean gradient line across its bbox (not radially).

## When to use

- **Per-blade tip-to-base shading** (grass): drive blade vertical shading. Often combined with a fixed-angle override after-the-fact (use FloodFillToPosition for the standard sun-bleach trick if you want global Y-uniform gradient direction).
- **Per-stone weather streak** (cobblestone, brick): per-stone gradient as a moisture / patina map, then multiply against a noise-based weathering.
- **Per-tile micro-shading** (ceramic): inject gentle per-tile gradient before the GradientMap albedo pass.

For a global gradient that doesn't randomise per component, use a `gradient` generator node directly. For position-driven values (centroid in screen space), use `FloodFillToPosition`.

## Reference

Modelled on Substance Designer's "Flood Fill to Gradient" node.
