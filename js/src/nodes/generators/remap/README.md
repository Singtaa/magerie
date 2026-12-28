# Remap Node

Remaps a numeric value from one range to another.

- **Type:** `remap`
- **Category:** GENERATORS

## Gotchas

- `in-signal`: the same scalar math mapped over every sample (`remapChannel`), out on `out-signal` alongside the unchanged number path; Remap is the canonical 0..1-driver-to-param-range adapter, so it takes the driver's own type ([docs/signal-design.md](../../../../../docs/signal-design.md))

## Files

- `definition.ts`, `index.ts`
