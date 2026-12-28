# Threshold

Converts an image to black and white around a brightness cut point, optionally with a soft edge.

- **Type:** `threshold`
- **Category:** FILTERS
- Search alias: "histogram scan" (#509: kept as a distinct node for SD muscle memory; the two cross-alias each other)

## Gotchas

- `capabilities.inputHistogram` + `histogramHandles: { black: "threshold" }` (#508): the node body shows the input luma histogram and the draggable black handle IS the threshold.
- Has a **native executor twin** (`ExecuteThreshold` in `src/core/pipeline/ExecutorRegistry.cpp`); read new params there too.
- GPU path `gpu.applyThreshold`; CPU loop only for unit tests (a GPU handle without GPU context errors).
- `in-image`: read as Rec.601 luma
- `smooth`: a smoothstep band around the cut instead of a hard step

## Files

- `definition.ts` - schema + executor
