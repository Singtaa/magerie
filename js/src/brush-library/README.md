# Brush Library

Preset collection state and conversion utilities for the brush system. Brush authoring lives in the Brush node: this module owns the preset shape, default presets, the library reducer, and the converters between `BrushPreset`, `BrushNodeParams`, and `BrushSettings`.

## Key Files

| File | Purpose |
|------|---------|
| `useBrushLibrary.ts` | `useBrushLibrary(options)` reducer hook for preset CRUD + the converters: `brushDefinitionToSettings`, `presetToBrushSettings`, `brushNodeParamsToBrushSettings`, `brushNodeToPreset`, `brushNodesPresetKey` (memo key over brush nodes), `hydrateBrushNodeFromConnections` |
| `types.ts` | Shape file: `BrushPreset` (library envelope + `BrushDefinition`), `BrushLibraryAction`, `BrushLibraryState`, the resolved library and slot brushes, `useBrushLibrary`'s options and result; re-exports `BrushDefinition` / blend + rendering modes from `../brush` |
| `resolveLibraryBrush.ts` | `resolveLibraryBrush(...)`: resolve an Omni-Library `assetRef` to a registry brush node + its shape texture path. Pure seam shared by Action Bar brush-slot recall and the brush-chip thumbnail (#259). `resolveSlotBrush(ref, snapshot, texturePath)`: the brush a library slot holds, its own snapshot first (#273), else the live library |
| `defaults.ts` | Built-in brush presets (a preset's `shapeAssetPath` must also be added to `MAGERIE_BUNDLED_SHAPES` in `CMakeLists.txt` + both release-script `$DefaultShapes` keep-lists, or it does not ship - `scripts/check-bundled-assets.mjs` enforces this; see `../brush-simple/README.md`) |
| `dedupe.ts` | `dedupePresetsByNodeId`: drop library-side rows (`mal:` / `userLib:` prefixed) whose bare node id is already live in the graph, so the picker does not show the same brush twice |
| `malPresets.ts` | `getMalBrushPresets(registry)` / `malBrushNodeToPreset`: MAL brush nodes as picker rows (id `mal:<nodeId>`, category Library, built-in); `dedupeMalAgainstGraph` drops the ones whose node is already in the open graph. Moved from mal/ (#926 A3): MAL is one of the picker's sources |

## Dependencies

- `../brush` - `BrushSettings`, `BrushDefinition`, blend/rotation/scatter modes
- `../document` - `BrushNodeParams` for preset ↔ node conversion
- `../library` - registry resolution for `resolveLibraryBrush`
