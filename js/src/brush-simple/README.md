# Brush Simple Mode

Category + macro model for the Brush node's Simple view. Users pick a
physical category (Pencil / Ink / Marker / Charcoal / Paint / Watercolor /
Airbrush / Spray) and tune a few physically-named macro sliders instead of
~40 technical params; the Advanced toggle reveals the full param view.

## Model

- **The technical params stay the document model.** Macros are a lens: a
  category pick or macro move writes ordinary `BrushDefinition` params
  through the graph's normal param-commit path, so undo, instance sync,
  `.mage` serialization, and the live preview all work unchanged.
- **A macro owns a stable param set.** `apply(t)` must return the same keys
  for every `t`, and no two macros in a category may own the same param.
  Moving a macro overwrites only its owned params, so Advanced edits to
  unrelated params survive.
- **A category recipe is a complete `BrushDefinition`** (spread from
  `createDefaultBrushDefinition()`), so switching categories fully resets
  the technical surface.
- **A fresh node is a Pencil.** `getDefaultParams` applies the first
  category through `categoryParams` (the same record a chip click commits),
  so a new node opens with Pencil selected and its macros up, and the brush
  it paints with before any click is the chip it shows. The "Pick a style"
  hint only appears for a category this build doesn't know.
- Node-side persistence lives on `BrushNodeParams`: `uiMode`
  (`"simple" | "advanced"`; absent = advanced for pre-simple docs),
  `simpleCategory`, `simpleMacros`. All three are persistence-only params
  (they never change rendered pixels by themselves).

## Key Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: `BrushCategoryDef`, `BrushMacroDef`, `BrushUiMode`, `BrushParamEntry` |
| `categories.ts` | Built-in categories (Charcoal/Ink/Paint seed from the library presets; the rest are authored against the bundled shape assets) |
| `apply.ts` | Category/macro → `onParamsChange` entry lists (`categoryParams`, `categoryApplyEntries`, `macroApplyEntries`) + `macroPreviewParams` interim preview merge + `isMacroCustomized` (Advanced edits drifted a macro's owned params) |

`getBrushCategory(id)` resolves a persisted `simpleCategory` (undefined for a
category this build doesn't know). `BrushNodeParams` lives in
`js/src/node-types/types/paramsBrush.ts`.

Add a bundled shape to `MAGERIE_BUNDLED_SHAPES` in `CMakeLists.txt` and
`$script:PayloadDefaultShapes` in `scripts/windows-payload.ps1`. For a grain,
use `MAGERIE_BUNDLED_GRAINS` and `$script:PayloadGrains` in those files.
`scripts/check-bundled-assets.mjs` checks both CMake lists and the Windows
shape list. Check the Windows grain list separately. See #555.

Recipe curves are validated by `js/tests/brush-simple-recipes.test.tsx`:
every category x macro extreme must render a non-blank auto-preview, and the
test writes `build/brush-simple-contact-sheet.png` (the harness CWD) (rows = categories,
cols = baseline + each macro at 0/1) for human curve review. Tune curves
against that sheet, not blind.

## Consumers

- `js/src/node-graph/brush/BrushNodeSimple.tsx`: the Simple view UI
- `js/src/node-graph/brush/useBrushSimpleMode.ts`: category / macro commit wiring (one history entry per gesture)
- `js/src/nodes/io/brush/definition.ts`: `getDefaultParams` seeds a fresh node as the first category (`categoryParams`)
- `js/src/node-graph/nodeFactory.ts`: spawn-height calc for simple-mode nodes

## Dependencies

- `../node-types`: `BrushDefinition`, `createDefaultBrushDefinition`. Nothing else: brush-simple is a domain engine in the execution tier, beside the Brush node that starts from its first category (#926 A3); the layers gate keeps it free of React and UI.
