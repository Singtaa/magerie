# Material Preview

A material bundle lit in flat 2D, shown in the node and wired on as an image. The Substance Designer "2D view" feel: paint or wire a material, see it lit at the same resolution as the source, aim the light with shift+alt+drag or the gear's light panel, and wire the image into the rest of the graph (drop shadow, blend, export).

Material Light, the bake step (#431), was folded into it (`formerTypes`, `js/src/document/formerNodeTypes.ts`): a board saved with one opens as a Material Preview with the same params, ports and picture.

Tracking issue: #146 (Material SD-parity foundation, shipped as a 2D story).

## What it does

| Surface | Behaviour |
|---------|-----------|
| Input | `material` bundle (albedo required; normal, roughness, metallic, AO, emissive, opacity used when present); `in-param-lightAngle` and `in-param-lightElevation` take a number (Material Light's `in-angle` / `in-elevation`, kept as `formerIds`). |
| Output | `out-image` ("Preview"): the lit image, the albedo's size. The body shows it through `useNodeOutputTexture`. |
| Light | `lightAngle` (0-360) and `lightElevation` (0-90) in degrees, `lightStrength` (0-2), `ambient` (0-1), `resetLight` (button). All hidden from the param rows: the light panel (`node-graph/MaterialLightPanel.tsx`) draws them, and shift+alt+drag on the body aims the light. `MaterialPreviewParams` in `node-types/types/paramsMisc.ts`. |
| Edges | `edges` (hidden): Auto wraps when every sized map tiles (`materialTiles`, `mixTiles` in `_edges.ts`) and the output says `tiles`. |

## Versions

`paramsVersion` 2. Version 1 stored the light in radians under the same names and had no wrap: `migrateParams` converts the two angles to degrees and sets `edges: "clamp"`, so an old board draws as it did. A folded Material Light arrives at version 2 (the fold stamps the current version), so its degrees are never converted twice. Pinned by `former-node-types.test.tsx` (a board saved before v2, one saved after, and a Material Light).

## Rendering

One compute shader (`MATERIAL_LIT_KERNEL` in `material/litPreview.ts`, a single-source `defineFilterKernel` body emitted as MSL on macOS and HLSL on Windows) samples the bundle's channels directly from gid UVs and applies Blinn-Phong metallic shading (#427) with a single directional light. No mesh, no camera, no perspective. Degrees are converted to radians at the helper edge. Output resolution matches the upstream albedo's intrinsic dimensions; resizing the node only scales the on-canvas display.

When the upstream material has no normal connected, the surface is treated as flat-up in tangent space (0, 0, 1). The light still affects overall brightness (via elevation) but there's no shape relief.

## What this node is not

2D, flat-lit, no mesh. There is no 3D viewport node here.

## Size

360x360 new, 192x192 at the least: the smallest a Material Light could be (minimal), so a folded one keeps its saved size.

## Files

- `definition.ts`: the node, the v1 migration, the `materialLight` former type; GPU-only, a CPU-only bundle gives an error output
- `index.ts`: registers + re-exports
- Custom body: `js/src/node-graph/MaterialPreviewNode.tsx` (drag gesture + light panel)
- Script API: `magerie.ops.materialLight` runs this node (`scriptapi/textureSpecs.ts`)

## Related

- `js/src/nodes/material/` (the Material bundle and MaterialBlend).
