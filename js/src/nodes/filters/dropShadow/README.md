# Drop Shadow Node

Adds a colored, blurred shadow behind the image.

- **Type:** `dropShadow`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, two single-source `defineFilterKernel` kernels (MSL + HLSL emitted) around the native blur

## Algorithm (#507: 3 dispatches, 2 intermediates)

1. Pass A (`SHADOW_ALPHA_KERNEL`): offset + alpha extract + opacity in one kernel. Bilinear alpha sample at `gid - offset`, out-of-bounds = 0.
2. `gpu.applyBlur`: the native separable blur on that alpha map (skipped at blur 0).
3. Pass B (`SHADOW_COMPOSITE_KERNEL`): tint the blurred alpha with the shadow color (premultiplied) and composite the original over it, or emit shadow only.

Offset runs before the blur (translation commutes with blur) so pass B's params have room for the color + shadowOnly flag. Replaced the old 7-op chain with ~7 full-res intermediates per param change.

GPU-only node. No CPU fallback.
