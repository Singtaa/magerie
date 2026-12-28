# Image Node Layers System

Per-image-node layer stack, inspired by Procreate's layers.

## Overview

Each Image node can have up to 32 layers. Layers are composited bottom-to-top
into a single output texture. When an upstream connection is present, layers
are bypassed and the upstream feeds through directly.

## Data Model

- `Layer` (canonical in `node-types/types/index.ts`): id, name, visible, opacity, blendMode, locked, alphaLock, clippingMask, optional `filterNodeId` (a subgraph applied to the layer's content; `isValidFilterSubgraph` = exactly 1 image output, at most 1 image input)
- Layers are stored in `ImageParams.layers` (bottom-to-top order)
- `ImageParams.activeLayerId` tracks which layer receives paint strokes
- `undefined` layers = legacy single-layer behavior (backwards compatible)

## GPU Texture Mapping

Each layer's pixel data is stored in pipeline instance state:
- Key: `paintCanvasTextureId:{layerId}`
- Value: GPU texture ID of the layer, owned by the node's native paint canvas (`NativeStrokeSession`)

## Compositing

`composeLayers()` (whole stack) and `composeLayerRange()` (a sub-range, used by merge-down and the paint pipeline's below/above split) walk the stack bottom-to-top and return a single owned texture (caller manages lifecycle). Clipping mask layers use the alpha of the layer directly below in the FULL stack as a mask.

Dispatch strategy (#199 step 4):
1. Single emitting layer at opacity 1, non-clip: retain its texture, no GPU dispatch.
2. Otherwise: one-shot `gpu.compositeLayers` kernel, any layer count (its 16-layer cap is hidden by chunked dispatch, #199 step 7).
3. If the primitive returns empty (mock GPU, unimplemented platform, a clip-mask group spanning a batch boundary): per-pass `blendTextures` / `blendTexturesMasked` loop.

## Guide layers

A layer with `guide: true` (the 3D editor's UV Layout) shows where the node is painted, from the paint canvas's own composite, and is left out of the output as if hidden: the executor hands `composeLayers` a copy with every guide hidden, so a Material and Export glb never see it. `addPicture` with `guide: true` puts it on top, locked, keeps the active layer, and redraws an existing guide of that name in place. Merge Down refuses a guide (`"guide"`). Where the board shows the pipeline output instead (a layer filter, an upstream wire, an instance), the guide does not show there either.

## Merge Down

The merged layer is the pair composited by `composeLayerRange` (filters baked in), stored Normal at full opacity, so it keeps the picture only where one layer can: the pair sits on nothing visible, or both layers are Normal. `mergeDownBlocker(layers, idx)` says why a merge would change the picture (or null); the Layers menu disables Merge Down with that reason and the action refuses it.

## Blend Modes

`LayerBlendMode` is the canonical `BlendMode` and `LAYER_BLEND_MODE_MAP` re-exports `BLEND_MODE_MAP` from `nodes/blend` (normal, multiply, screen, overlay, add, subtract, softLight, hardLight, colorDodge, colorBurn, darken, lighten, difference, exclusion, hue, saturation, color, luminosity, vividLight, linearLight, pinLight, linearBurn). Add a mode there, not here.

## Dependencies

- `CompositingGPU`: a `Pick` of `magerie.gpu` (createBlankTexture, blendTextures, blendTexturesMasked, blendTexturesRegion, release/retain/hasTexture, getTextureSize, compositeLayers), so tests can mock it

## Files

| File | Purpose |
|------|---------|
| `types.ts` | `Layer` re-export, `LayerBlendMode`, `LAYER_BLEND_MODE_MAP`, `LayerAction` union, `CompositingGPU`, `MergeDownBlocker` |
| `filter.ts` | `isValidFilterSubgraph()`: whether a subgraph can be a layer filter |
| `compositing.ts` | `composeLayers()` / `composeLayerRange()` |
| `mergeDown.ts` | `mergeDownBlocker()`: when Merge Down would change the picture |
| `defaults.ts` | `createDefaultLayer()`, `generateLayerId()`, `setLayerIdSource()` (take seam, #673), `MAX_LAYERS`, `initializeLayers()` |
