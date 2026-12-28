# Warp

Displaces pixels by a displacement map: R drives X, G drives Y (0.5 = no displacement).

- **Type:** `warp`
- **Category:** FILTERS

## Gotchas

- No displacement input: the source passes through as an owned copy (`blendTextures` dup on GPU, `cloneHandle` on CPU).
- Otherwise GPU only (`gpu.applyWarp`); a CPU-handle source returns an error.
- For gradient-driven multi-pass warps see `directionalWarp` / `multiDirectionalWarp`.
- `in-displacement`: R = x, G = y
- `strength`: the max displacement, in source pixels
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): Auto wraps round when the input's handle says `tiles`, and the output says `tiles` whenever it wrapped, so a tiling chain stays tiling. Auto follows the source; `gpu.applyWarp`'s 4th argument samples it with a repeat sampler. The no-displacement copy keeps the source's `tiles`. Pinned by `js/tests/edges-wrap.test.tsx` (the seam test).

## Files

- `definition.ts` - schema + executor
