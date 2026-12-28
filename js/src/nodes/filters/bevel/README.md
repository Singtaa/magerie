# Bevel

Beveled (pillowed) height map from a binary mask. Each foreground region's edges ramp linearly from 0 (at the edge) up to 1 over `distance` pixels of inset; deeper interior is a flat plateau at 1.

The SD primitive for pillowed tile faces, rivet heads, brick pillow shape, pebbles.

Tracking issue: #173 (Phase 2); input modes, profiles, normal output #430.

## Files

- `definition.ts` - schema, mask-mode (JFA) and distance-mode GPU paths, CPU chamfer fallback
- Shared helpers: [`nodes/_jfaDistance.ts`](../../_jfaDistance.ts), [`nodes/_gaussianBlur.ts`](../../_gaussianBlur.ts) (the `smoothing` pass)

## Gotchas

- `in-image`: Rec.601 luma; `luma >= threshold` is foreground
- `in-distance`: signed distance in pixels, positive inside
- `out-image`: grayscale 16F, background = 0
- `out-normal`: tangent-space 16F, packed like NormalMap; wire into `Material.normal` for a lit bevel with no Sobel
- `normalIntensity`: at 1 the bevel is as tall as it is wide, so a Linear face is 45 degrees and a Rounded one a quarter-round at any `distance` (#1214). paramsVersion 2: v1 rose 1 px however wide, and a v1 node opens with its intensity divided by its distance, so its pixels hold
- `threshold`: mask mode only
- `profile`: rounded is `h = sqrt(1 - (1-t)^2)`, chisel is smoothstep; `out-normal` scales the analytic gradient by `f'(t)` with direction from the smooth field, so no apex pinwheel (the Curves + NormalMap failure mode); both input modes; `linear` byte-identical to pre-profile output
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): the driving input (the distance when wired) decides Auto; JFA, both remaps and the Gaussian passes wrap, and both outputs tile. Pinned by `js/tests/edges-wrap.test.tsx`

## Two input modes (#430)

- **Mask (`in-image`)**: the general path. An AA mask goes through a sub-pixel (AEDT) Jump-Flooding distance transform. The `out-normal` is derived analytically from the JFA seed geometry (never Sobels the height), with a fixed internal ~5px regularization that smooths the Voronoi-cell direction sawtooth.
- **Distance (`in-distance`)**: the gold path. When an exact analytic distance field is connected (SDF Shape's `out-distance`), the raster JFA is skipped entirely: height = `clamp(d / distance)` and the normal is central differences of the smooth field, so it is seed-noise-free by construction. This is the cleanest route for SDF-sourced chains.

## How it works

**GPU happy path:** shares the JFA helper from [`nodes/_jfaDistance.ts`](../../_jfaDistance.ts) with the `distance` node ("inside" mode) and reuses `JFA_DISTANCE_REMAP_KERNEL` with `distance` as the normaliser. Foreground pixels carry their Euclidean distance to the nearest background pixel; output is `clamp(d / distance, 0, 1)`.

**CPU fallback:** same two-pass chamfer DT structure as `distance`. Kept for tests where `context.gpu` is undefined.

For a smoother curve (e.g., sigmoidal bevel), follow with a `levels` or `curves` node. For a non-uniform bevel (varying inset around the perimeter), modulate the result with a noise map before the height stage.

Fused into one node (rather than `distance → levels`) to save the intermediate texture upload + readback the two-node chain would incur on the CPU fallback path.

## When to use

- **Brick pillow shape:** brick mask → `bevel(distance=15)` → use as height for NormalMap. Gives the brick face a soft pillow without authoring an SDF.
- **Rivet heads:** disc-stamped mask → `bevel(distance=8)` → height for normal generation.
- **Tile plateau:** tile mask → `bevel(distance=12)` → either height directly or multiplied with the colour pass.

## Reference

The distance field is an anti-aliased sub-pixel-seed (AEDT) transform (#430) so curved edges don't fin - the HEIGHT is clean by construction, no smoothing required.

The `smoothing` param (a Gaussian on the 16F height, default 0, #430) is purely artistic: the soft-pillow look. It is NOT a banding workaround - low-passing the height to hide fins rounds off the profile, which is overkill. If a lit result still shows fins at smoothing 0, the fix belongs at the consumer (NormalMap's derivative smoothing), not here. For a custom curve, lean on `levels` / `curves` downstream.
