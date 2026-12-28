# Smooth Node

Applies exponential smoothing to create gradual value transitions.

- **Type:** `smooth`
- **Category:** GENERATORS

## Gotchas

- `out-result`: a stateful EMA (stores the previous output between frames); `capabilities.timeDependent` re-dirties it every playback tick so it keeps converging on a static input
- `in-signal`: smoothed whole in one pure forward pass (`smoothChannel`) and out on `out-signal`, so scrub direction cannot change it (the number EMA can); while a signal is wired, `out-result` falls back to `value`, so a signal-only wiring does not drag the integrator along ([docs/signal-design.md](../../../../../docs/signal-design.md))

## Files

- `definition.ts`, `index.ts`
