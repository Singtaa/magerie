# Material domain

Nodes that produce, transform, or consume **material bundles**: the `material` port type carrying eight PBR channels (albedo, normal, roughness, metallic, height, AO, emissive, opacity) as a single unit. A Material needs an Albedo or a glow: with only a glow (an Emissive map or colour), its albedo is one white pixel.

Tracking issue: #146.

## Current nodes

| Node | Inputs | Outputs | Purpose |
|------|--------|---------|---------|
| **Material** (`material`, category FILTERS) | `albedo: image`, plus optional `normal`, `roughness`, `metallic`, `height`, `ao`, `emissive`, `opacity` (all `image`; the scalar ones read the R channel) | `material` | Bundles channels into a single material output. Roughness / metallic / AO / opacity fall back to scalar sliders (0.5 / 0 / 1 / 1) baked into 1×1 textures when unconnected (#427, #586). Height has no scalar fallback: a flat one does nothing. The **Emissive** colour (#1483) tints a wired Emissive map (white or None: the map as it is) and is the whole glow without one (None: no glow); the bundle's `emissive` holds the result, so every reader takes one texture. |
| **Material Blend** (`materialBlend`, category BLEND, `materialBlend/`) | `A: material`, `B: material`, `Mask: image` (optional) | `material` | Mix two materials channel-by-channel with one blend mode + opacity; normals always combine via RNM. |
| **Material Preview** (`materialPreview`, category FILTERS) | `material`, `Angle: number` (optional), `Elevation: number` (optional) | `image` | Renders the lit material to an image you see and wire on (angle/elevation in degrees, strength, ambient, Reset). Material Light was folded into it. See `../materialPreview/`. |

## Gotchas

**Every consumer must pass the full channel set.** `renderLitPreview`'s trailing
`extras` argument carries AO / emissive / opacity; omitting it silently
substitutes neutral 1×1 defaults rather than erroring, which is how #586 shipped
four channels that were invisible in Material Preview and the old Material Light for a
week. Tests that call `renderLitPreview` directly cannot catch this: pin it at
the node executor.

**Material Blend follows the mix size rule map by map** (`../_mixSize.ts`,
#875): A's map sets the size and B's is stretched to it. The Material node bakes
unconnected sliders into 1×1 scalars, and a 1x1 is a constant, not a size, so a
slider on A takes B's map at full size. Two real maps of different sizes take
A's.

## Per-channel blend semantics in Material Blend

One blend mode + opacity drives **albedo** (uses the same 22 modes as the image `blend` node). **Normals** always combine via **Reoriented Normal Mapping** (Christopher Oat, 2017) regardless of the chosen blend mode: naively interpolating tangent-space normals produces denormalized vectors and visibly wrong lighting; RNM is the math-correct combiner for two surface-detail layers.

When only one side has a normal map, the missing side is treated as flat-up (0, 0, 1). RNM has the convenient property that `RNM(N, flat) = N` and `RNM(flat, N) = N`, so single-sided normals propagate cleanly through.

**Mask input** is the **red channel** of the connected image (the SD convention for grayscale masks rendered with R=G=B). With a mask connected, the per-pixel blend factor becomes `opacity * mask.r`.

**Resolution policy:** per channel, the reference size is the LARGER of A's and B's real textures (ties go to A); the other operand is `gpu.resizeTexture`d to match and an unconnected side becomes a flat 1x1 default (`blendGrayChannel` in `materialBlend/definition.ts`).

## Port type: `material`

- Family: `material` (isolated; no coercion to `image` or numeric families).
- Pink/magenta visual (`#f472b6`, `graph-model/constants.ts`): distinct from green/blue/purple/orange/cyan.
- Carries channels as GPU or CPU image handles with independent refcounts (see `passThroughGPUHandle` in `js/src/nodes/imageHandles.ts`).

Material and Material Blend nodes show the same in-body thumbnail preview as image-producing generator/filter/blend nodes. Each `execute()` bakes a default-lit Blinn-Phong metallic preview (top-left sunlight, mid elevation; #427) using the shared `litPreview.ts` helper, and ships it as the bundle's optional `preview` channel. The pipeline routes that texture into `nodeOutputTextures`, so the standard `NodePreview` component renders the lit surface: matching what Material Preview displays with its default lighting. CPU-only inputs or shader failures fall back to the raw albedo so the preview always shows something useful.

For a larger, user-adjustable lit preview (drag light direction), wire the bundle into the Material Preview node.

See `js/src/nodes/materialPreview/` for the consumer side (interactive flat 2D lit preview) and `js/src/nodes/material/litPreview.ts` for the shared shader + render helper.

## Files

- `index.ts`: registers `materialNode` + `materialBlendNode`
- `definition.ts`: Material node: 8 image inputs (`in-albedo` .. `in-opacity`), `out-material`; scalar fallback sliders `roughness` / `metallic` / `ao` / `opacity` baked into 1x1 textures; the `emissive` colour goes through `emissive.ts`
- `emissive.ts`: `bakeEmissive`, the one texture of the light given off (the map, the colour, or their product through `EMISSIVE_TINT_KERNEL`), for the Material node and the script API's `materialLight`
- `litPreview.ts`: `renderLitPreview` + `LitPreviewExtras` / `LitPreviewResult`, `MATERIAL_LIT_KERNEL` (single-source; `renderLitPreview` picks `MATERIAL_LIT_KERNEL.forPlatform(extras.wrap)`, the wrap variant when the material tiles), `DEFAULT_LIGHT_ANGLE` / `DEFAULT_LIGHT_ELEVATION` (radians), `LIGHT_STRENGTH`, `AMBIENT`, `LIT_PREVIEW_FALLBACK_RESOLUTION`
- `materialBlend/`: Material Blend node (own README)
