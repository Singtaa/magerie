# Transform Node

Applies geometric transformations to an image.

- **Type:** `transform`
- **Category:** FILTERS

## Gotchas

- `capabilities.transformGizmo` maps `translateX`/`translateY`/`scale`/`rotation` to the on-board gizmo.
- GPU path `gpu.applyTransform`; the CPU fallback (unit tests) is an inverse-mapped transform mirroring the Metal kernel.

## Files

- `definition.ts` - schema + executor (GPU work is the native `gpu.applyTransform` kernel)
