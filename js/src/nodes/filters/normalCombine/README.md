# Normal Combine

Blends a base normal map with a detail normal map using the whiteout blend (Barré-Brisebois & Hill, "Blending in Detail", 2012). The result preserves the base surface's macro orientation while applying the detail's micro perturbation; the output is correctly normalised in tangent space.

The PBR-recipe workhorse: brick wall base normal + crack detail normal, cobblestone base + lichen detail, tile base + crack detail. Every multi-detail PBR recipe needs this.

Tracking issue: #173 (Phase 3).

## Gotchas

- `out-image`: alpha = base's alpha
- `weight`: lerps the detail toward flat normal `(0.5, 0.5, 1.0)` before the combine, so intermediate values fade the detail smoothly

## How it works

Per pixel, both inputs decoded from `[0, 1]` storage to `[-1, +1]` signed tangent-space normal:

```
t = base * (2, 2, 2) + (-1, -1, 0)
u = detail * (-2, -2, 2) + (1, 1, -1)
r = normalize(t * dot(t, u) - u * t.z)
out = r * 0.5 + 0.5
```

This formulation matches the SD "Whiteout" blend mode. It's correct (output is unit-length in tangent space) and cheap (one normalize, no trig).

## When to use

- **Brick wall + cracks:** `normalMap(brick_heightfield)` → in-a, `normalMap(crack_pattern)` → in-b.
- **Cobblestone + lichen:** `normalMap(stone_height)` → in-a, `normalMap(lichen_noise)` → in-b.
- **Multi-pass detail:** stack two `normalCombine` nodes to layer three normals.

## Reference

[Barré-Brisebois & Hill, "Blending in Detail" (2012)](https://blog.selfshadow.com/publications/blending-in-detail/). Matches Substance Designer's "Normal Combine" / "Normal Blend" node when set to whiteout mode.

GPU only (`compileAndRunShader`); a CPU-handle input returns an error.

## Files

- `definition.ts` - schema + executor (shader sources inline)
