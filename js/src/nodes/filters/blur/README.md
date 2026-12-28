# Blur Node

Applies Gaussian blur to soften an image.

- **Type:** `blur`
- **Category:** FILTERS

## Files

- `definition.ts` defines the schema and calls `gpu.applyBlur`. Tests without a GPU use a two-dimensional box blur.

## Gotchas

- `quality`: retired in #569; the key stays valid for saved documents and script-API validation
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): Auto wraps round when the input's handle says `tiles`, and the output says `tiles` whenever it wrapped, so a tiling chain stays tiling. Production runs the native `ExecuteBlur` (`ResolveWrap` in `ExecutorRegistry.cpp`), which reads `edges` and writes `tiles` into the sidecar; `gpu.applyBlur`'s 4th argument wraps. Pinned by `js/tests/edges-wrap.test.tsx` (the seam test).
