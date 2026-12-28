# Blend Nodes

Nodes for combining and compositing images together.

- **Category:** `BLEND`

## Nodes

| Node | Type | Description |
|------|------|-------------|
| [Blend](./blend/) | `blend` | Combines two images using a single blend mode (22 modes) + opacity |
| [Mask](./mask/) | `mask` | Modulates an image's alpha channel using a grayscale mask |
| [MultiBlend](./multiBlend/) | `multiBlend` | Blends 2-8 layers with per-layer mode + opacity; Composite (`composite`) was folded into it and loads as one |

## Files

- `index.ts`: registers the three nodes; re-exports `BLEND_MODE_MAP`, `blendChannel`, `BlendMode`
- `blendUtils.ts`: `BLEND_MODE_MAP` (mode name to native enum) + CPU `blendChannel` used by Blend and MultiBlend

## Common Pattern

All blend nodes accept image inputs and produce a single image output. They support both GPU-accelerated and CPU fallback paths. When only one input is connected, they return an owned copy of it (an identity `gpu.blendTextures`, or `cloneHandle` on CPU), never the upstream texture: cache eviction would release it under the downstream node (use-after-free).
