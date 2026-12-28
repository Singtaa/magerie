# Invert

Inverts image colors to a negative, on all RGB channels or a single one.

- **Type:** `invert`
- **Category:** FILTERS

## Gotchas

- Has a **native executor twin** (`ExecuteInvert` in `src/core/pipeline/ExecutorRegistry.cpp`); a new param must be read there too or it is a dead control on the board.
- GPU path `gpu.applyInvert`; the CPU loop only serves unit tests (a GPU handle without GPU context returns an error).
- `out-image`: alpha untouched
- `channels`: reaches the kernel as an int via `INVERT_CHANNEL_MAP` (rgb=0, r=1, g=2, b=3)

## Files

- `definition.ts` - schema, `INVERT_CHANNEL_MAP`, executor
