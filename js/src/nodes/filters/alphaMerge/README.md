# Alpha Merge

Combine the **RGB** from one input with the **alpha** from another, producing an RGBA image. Substance Designer parity ("Alpha Merge"). The classic use: cut a lit, opaque material out to a silhouette (an SDF Shape image, a mask) so it composites with transparency, drop shadows, and exports as a transparent PNG.

Tracking issue: #427 (Phase 2).

## Gotchas

- `in-rgb`: own alpha discarded
- `alphaChannel`: `luma` is Rec.601

## Behavior

The output is **premultiplied** by the new alpha (`rgb * a, a`). The RGB input is treated as straight / opaque, the common case (a lit opaque material). Transparent regions therefore get RGB = 0, which is what drop shadow, compositing, and `exportTexture` -> PNG expect.

The output is **RGBA16F**: the alpha is often data (a height packed in alpha for a game texture), and 8-bit premultiplied colour keeps only `alpha` levels of the colour. The exporters divide a float texture by alpha in float (`src/core/renderer/StraightAlpha.h`), so a PNG keeps the RGB input's colour at any alpha above 0; at alpha 0 it holds none (premultiplied, it is 0). Pinned by `js/tests/export-straight-alpha.test.tsx`. For a file whose alpha is data, use the Image Exporter's Alpha input instead (`nodes/io/export/README.md`): it keeps the colour at alpha 0 too.

GPU-first via `compileAndRunShader` (RGB at t1, alpha at t3); a CPU fallback covers unit tests where `context.gpu` is mocked.
