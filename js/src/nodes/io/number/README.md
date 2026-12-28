# Number Node

Outputs a numeric value in one of four modes: Scalar, Vec2, Vec3, or Vec4.

## Gotcha

Inputs carry `alignWithParams`: when an input is wired, the node's controls mirror the flowing value read-only instead of showing stale params (the "crop Size -> Number Vec2 shows 0,0" bug).

- `in-value` / `in-vec2` / `in-vec3` / `in-vec4`: when connected, the upstream value overrides the node's own params
- `exported: true`: acts as a subgraph I/O port; flows in from the parent when the input is disconnected + output connected, out to the parent when the input is connected + output disconnected

## Range (soft limits)

Under More (scalar mode): **Range** with **Min** and **Max**. On, with Max above Min, Value's row is a slider over Min..Max (a log track when the range spans three decades or more, `curveForRange` in `number-drag`), through the definition's `shownParam`; off, Value drags at its step (0.01 a point) as before. A typed value may pass Min and Max. The stored params and the output are the same either way. Agents making a knob a person will drag set `range: true, min, max` (`magerie://docs/graph-actions`).

## Files

- `definition.ts`: node definition + executor
