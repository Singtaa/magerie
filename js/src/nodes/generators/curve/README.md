# Curve Node (#466 K1)

Keyframes as a graph citizen: holds `{ t, v }` points, samples them at the
driving clock, outputs the number. Wire `out-value` into a param-driving
input port (#465 K0, `animatable: true` params) to keyframe that param.

## Gotchas

- `out-signal`: the same points baked across the editor window at 60 Hz as a `SignalChannel` ([docs/signal-design.md](../../../../../docs/signal-design.md)); a free, deterministic signal source with no audio file and no native call, which the signal tests lean on

## Behavior

- Linear interpolation between points, HOLD before the first / after the
  last (the exact L1 evaluator, shared with `volumeAtTime` via
  `pipeline-core/envelope`).
- Samples `context.time` (the ClipClock inside filter child graphs); a wired
  `in-time` number overrides the clock.
- Time-driven (`capabilities.timeDependent`): playback ticks and scrubs
  re-sample via the evict-self pattern (`invalidateTimeNodes`).
- Undo of point edits is a plain `paramChange` on this node.

## Files

- `definition.ts`: params, `capabilities.timeDependent`, execute
