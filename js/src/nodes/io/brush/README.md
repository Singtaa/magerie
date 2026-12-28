# Brush Node

Configurable brush preset node containing all painting parameters.

- **Type:** `brush`
- **Category:** INPUT

## Purpose

Represents a brush configuration as a node in the graph. The brush's display name lives on `node.label` (the title pill), not in params: the title is the single source of truth for MAL listings, the Omni Asset tab, and the PaintToolbar.

## Gotchas

- `in-shape`: its alpha defines the dab footprint
- `in-grain`: optional; the paper-feel texture
- `outputs`: none; Brush is a state node consumed by the painting system

## Parameter groups

- **(no group)**: pressure response: `sizeMin`, `sizeMax`, `opacityMin`, `opacityMax`, `flow`
- **Shape**: `rotation`, `rotationFollowStroke`, `rotationScatter`, `rotationRandomized`, `count`, `countJitter`, `roundness`, `flipX`, `flipY`
- **Stroke**: `spacing`, `spacingJitter`, `jitterLateral`, `jitterLinear`, `fallOff`
- **Taper**: `taperStartLength`, `taperEndLength`, `taperSize`, `taperOpacity`, `taperPressure`, `taperTip`
- **Rendering**: `renderingMode` (Light/Uniform/Intense/Heavy Glaze, Uniform/Intense Blending), `wetEdges` (the dried-wash outline: distance-based rim, renders live over the dab window), `burntEdges`, `burntEdgesBlendMode`, `wetBlur` (burn + wash blur apply at lift only; see docs/archive/design/wet-mix-design.md)
- **Wet Mix**: `pull`, `dilution`, `charge`, `wetMixBlur`, `wetMixBlurJitter`, `wetnessJitter`, `grade`. Magerie's own model (docs/archive/design/wet-mix-design.md): Pull drags paint per pixel on a live copy of the layer, Charge is paint LOADED (1 = never runs dry), a dry brush keeps pulling. Pull or Blur above zero takes the native wet path (`BrushStampWet`).
- **Grain**: `grainMode` (moving / texturized), `grainDepth`, `grainScale`
- **Pen**: `tiltAngle`, `tiltSize`, `tiltOpacity`, `tiltGradation`, `tiltRoundness`, `rotationFollowTilt`

Some `BrushDefinition` fields are intentionally undeclared in the schema (baked asset refs, hidden tuning fields, the optional `pressureCurve`); see the note at the top of `definition.ts`'s `parameters` block. The node UI is hand-coded sections in `js/src/node-graph/brush/BrushNode.tsx`, not generated from this schema.

## Simple mode

The node body has two UI modes (`params.uiMode`, persisted; see `js/src/brush-simple`):

- **Simple** (default for fresh nodes): category chips (Pencil / Ink / Marker / Charcoal / Paint / Watercolor / Airbrush / Spray) + physically-named macro sliders. A category pick applies a complete recipe; each macro writes only the technical params it owns, through the multi-key commit path (one history entry per gesture). Recipe liveness + a reviewable contact sheet: `js/tests/brush-simple-recipes.test.tsx`.
- **Advanced**: the full param sections (pre-v17 documents migrate to this so tuned brushes keep the view they were authored in). Section headers carry a lead icon, a collapsed-state value summary, and a modified dot (`js/src/node-graph/brush/brushSectionStatus.ts`); a plain header click is an accordion (one section open at a time), shift-click toggles additively. Simple-mode macros whose owned params were edited here show a "customized" dot until the macro is moved again.

Node-only bookkeeping params: `uiMode`, `simpleCategory`, `simpleMacros`: all in `PERSISTENCE_ONLY_BRUSH_PARAMS`, all stripped by `brushNodeToPreset` (like the preview cache fields).

`definition.ts` is the source of truth for defaults and ranges (schema defaults mirror `createDefaultBrushDefinition()`; `getDefaultParams()` returns the Pencil Simple-mode recipe, `BRUSH_CATEGORIES[0]`). `paramsVersion: 18` with migrations covering the v1 to v2 collapse of dynamic flags into min/max sliders, the v8 BrushDefinition unification (#248), the subsequent Shape / Taper / Grain / Pen additions, the v17 Simple-mode split (fresh = simple, migrated = advanced), and the v18 Wet Mix redo (Attack dropped, Charge re-semanticized; `getMigrationDefaults()` returns the neutral params so older nodes are not re-tuned to the Pencil preset).

## Dependencies

- `js/src/node-types`: `BrushNodeParams` type
- `js/src/brush`: `BrushDefinition`, `createDefaultBrushDefinition`
- `js/src/brush-simple`: `BRUSH_CATEGORIES`, `categoryParams` (fresh-node recipe)
- `js/src/nodes/types.ts`: `NodeDefinition` interface

## Files

- `definition.ts`: schema, defaults, `paramsVersion` + migrations (source of truth for ranges)
