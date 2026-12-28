# Flood Fill to Random Color

Per-component random HSL colour. Consumes a FloodFill output and emits an RGBA image where each component gets a deterministic random HSL triple drawn within `bias ± range/2` for each of H, S, L. The SD-canonical "different cobble per stone" driver.

Tracking issue: #173 (Phase 2).

## Files

- `definition.ts` - schema, single-source kernel (`defineFilterKernel`, MSL + HLSL emitted), CPU fallback

## Gotchas

- `in-image`: pixels grouped by RGB key
- `hueBias` / `hueRange`: H wraps modulo 1; S and L clamp to `[0, 1]`

## How it works

GPU happy path: one `compileAndRunShader` dispatch (biases in `b0` params, ranges in the `b1` user uniforms) hashes each pixel's RGB key on the GPU. CPU fallback (tests, CPU-handle inputs) is a single scan. Per-pixel:

1. Background (`alpha == 0`)? Emit transparent black.
2. Pack input RGB into a 24-bit key.
3. First time we see this key? Mulberry32-hash `(seed, key)`, draw three values (one per H/S/L), apply bias+range, convert HSL → RGB, cache.
4. Write the cached RGB with alpha = 255.

Same "key in = component, deterministic colour out" contract as the other Flood Fill consumers.

## When to use

- **Cobblestone per-stone tint:** brown bias (hue ≈ 0.07), low hue range (0.05), moderate sat/lit ranges.
- **Per-brick brick wall variation:** red-brown bias, low hue range, low sat range (0.1), moderate lightness range (0.3).
- **Rainbow-debug component visualisation:** defaults (hueRange = 1, full spectrum): same colours as the bare FloodFill output, but tuned for visibility.

## Reference

Modelled on Substance Designer's "Flood Fill to Random Color" node.

The two paths are deterministic-per-input but not bit-identical (different RNG math representations).
