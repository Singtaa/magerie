# Flood Fill to Random Grayscale

Per-component random brightness. Consumes a FloodFill output (RGB unique per component) and emits a grayscale image where each component gets a deterministic random brightness in `[bias - range/2, bias + range/2]`.

The SD-canonical per-instance brightness driver: feeds tonal variation across blade / stone / tile / rivet workflows.

Tracking issue: #173 (Phase 2 unlock chain).

## Files

- `definition.ts` - schema, native binding call, CPU fallback
- Native kernel: `ApplyFloodFillRandomGrayscale` (MetalRenderer.mm + D3D11 HLSL, #443, byte-exact cross-platform)

## Gotchas

- `in-image`: pixels grouped by RGB key
- `out-image`: grayscale

## How it works

Production runs `gpu.applyFloodFillRandomGrayscale(textureId, bias, range, seed)`. The CPU fallback (tests, CPU-handle inputs) is a single scan; the two paths are visually equivalent, deterministic, but not bit-identical. Per-pixel:

1. Background (`alpha == 0`)? Emit transparent black.
2. Build a 24-bit colour key = `(R << 16) | (G << 8) | B`.
3. First time we see this key? Hash `(seed, key)` through Mulberry32, sample uniformly from `[bias - range/2, bias + range/2]`, clamp to `[0, 1]`, cache.
4. Write `(v, v, v, 255)` to the output.

Because FloodFill emits a unique RGB per component, "same key = same component", so the cache automatically gives one brightness per component without an explicit ID encoding.

## Stacking with FloodFill

```
Source mask → FloodFill → FloodFillToRandomGrayscale → Multiply (over flat green) = per-blade tonal variation
```

Same seed + same FloodFill output = same per-component brightnesses across re-executes. Change the FloodFillToRandomGrayscale `seed` to roll a new variation without re-running FloodFill (the bottom of the FloodFill output changes only if its own `threshold` / `seed` / `connectivity` changes).

## Reference

Modelled on Substance Designer's "Flood Fill to Random Grayscale" node. Parameter names + behaviour mirror SD's.

GPU path via the native `gpu.applyFloodFillRandomGrayscale` binding (Metal + HLSL, #443) with a CPU loop only for CPU-handle inputs.
