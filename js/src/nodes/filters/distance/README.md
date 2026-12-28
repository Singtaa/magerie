# Distance

Distance-from-nearest-edge transform on a binary mask. Each pixel is assigned its distance to the nearest pixel of the opposite type (foreground vs background, decided by a luma threshold). Foundational for `bevel`, tile plateaus, panel borders, rivet positioning.

Tracking issue: #173 (Phase 2).

## Files

- `definition.ts` - schema, JFA GPU path, chamfer CPU fallback
- Shared: [`nodes/_jfaDistance.ts`](../../_jfaDistance.ts) (`runJFASeedTransform`, `JFA_DISTANCE_REMAP_KERNEL`, one body for both dialects)

## Gotchas

- `in-image`: Rec.601 luma
- `mode`: the other side is 0 (BG under `inside`, FG under `outside`)
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): the JFA wrap variant reads round the edge and measures the short way round the torus, so a tiling mask gives a tiling field; the CPU twin is the shared `chamferDistanceCPU`. Pinned by `js/tests/edges-wrap.test.tsx`

## How it works

**GPU happy path:** Jump Flooding Algorithm (Rong & Tan 2006) via the shared helper at [`nodes/_jfaDistance.ts`](../../_jfaDistance.ts). A seed pass marks "opposite-type" pixels with their own coords (sub-pixel AEDT iso-crossings on boundary pixels, #430); `log2(maxDim) + 1` step passes ping-pong RGBA32F textures, each pixel sampling 9 neighbours at offset ±step and keeping the closest seed coord. A final remap pass computes Euclidean distance from each pixel to its seed and writes `clamp(d / maxDistance, 0, 1)` as grayscale (RGBA16F). JFA+1 (the extra pass at step=1) gets sub-pixel accuracy.

**CPU fallback:** two-pass chamfer distance transform (Borgefors, 1986):

1. **Seed:** flag the "opposite-type" pixels as distance 0; everything else starts at `+Inf`.
2. **Forward pass** (top-left → bottom-right): each pixel takes `min(self, left + 1, top + 1, topLeft + √2, topRight + √2)`.
3. **Backward pass** (bottom-right → top-left): each pixel takes `min(self, right + 1, bottom + 1, bottomRight + √2, bottomLeft + √2)`.

Chamfer accuracy ≈ 2% relative error vs true Euclidean. JFA is sub-pixel exact for typical inputs, so the two paths are not bit-identical but both satisfy the "monotonic distance from seeds" contract.

Output normalises to `distance / maxDistance`, clamped `[0, 1]`, written as grayscale with alpha 255.

## When to use

- **Bevel (use the `bevel` node directly)**: bevel is `Distance(inside) → Levels(/distance, clamp)`. The `bevel` node wraps both steps.
- **Tile plateaus:** mask → `Distance(inside, maxDistance=20)` → multiply with stone colour for soft-edged tile faces.
- **Panel borders:** mask → `Distance(inside, maxDistance=5)` → invert → use as a thin outline mask.
- **Rivet positioning:** mask of valid rivet zones → `Distance(outside)` → reject pixels too close to existing rivets when scattering.

## Reference

Modelled on Substance Designer's "Distance" atomic node.
