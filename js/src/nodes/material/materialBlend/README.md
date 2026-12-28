# Material Blend

Mixes two material bundles channel-by-channel with one blend mode + opacity, optionally masked.

- **Type:** `materialBlend`
- **Category:** BLEND
- **Ports:** `in-a` (material), `in-b` (material), `in-mask` (image, optional; red channel), `out-material`
- **Params:** `mode` (select, the 22 image-blend modes, default `normal`), `opacity` (slider 0-1, default 1)

## Behaviour

- Albedo and the scalar channels blend with `gpu.blendTextures` using `BLEND_MODE_MAP` from `../../blend`; with a mask connected the per-pixel factor is `opacity * mask.r` (a full-opacity pre-pass is lerped by the mask via `compileAndRunShader`).
- Normals always combine via Reoriented Normal Mapping (RNM) regardless of `mode`; a missing side is flat-up `(0, 0, 1)`, so single-sided normals pass through unchanged.
- Resolution: per channel the LARGER of A / B is the reference; the other side is resized, and an unconnected side becomes a flat 1x1 default (`blendGrayChannel`). Needed because Material bakes unconnected sliders into 1x1 scalars and `blendTextures` sizes to its first operand.
- Bakes a default-lit thumbnail via `renderLitPreview` (pass the full `LitPreviewExtras`, see `../README.md` Gotchas).
- The mask-lerp and RNM passes are single-source kernels (`ALBEDO_MASK_LERP_KERNEL`, `NORMAL_RNM_KERNEL`, `defineFilterKernel`), dispatched via `.forPlatform()`.

## Files

- `definition.ts`: node definition, `blendGrayChannel`, `ALBEDO_MASK_LERP_KERNEL` / `NORMAL_RNM_KERNEL`, `rebundleHandle`, execute

Semantics in detail: [`../README.md`](../README.md).
