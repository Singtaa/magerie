# Levels Node

Adjusts input/output black and white points with gamma correction.

- **Type:** `levels`
- **Category:** FILTERS
- Search alias: "histogram range" (#509: kept distinct for SD muscle memory; the two cross-alias each other)

## Gotchas

- `capabilities.inputHistogram` + `histogramHandles: { black: "inputBlack", gamma: "gamma", white: "inputWhite" }` (#508): the node body renders the input luma histogram with draggable handles that write the mapped params.
- Has a **native executor twin** (`ExecuteLevels` in `src/core/pipeline/ExecutorRegistry.cpp`); a new param must be read there too.
- GPU path `gpu.applyLevels`; CPU loop only for unit tests.

## Files

- `definition.ts` - schema + executor (GPU work is the native `gpu.applyLevels` kernel)
