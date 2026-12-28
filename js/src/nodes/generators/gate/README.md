# Gate Node

Threshold with hysteresis, attack, release and hold. Signal in, signal out in
0..1. The node that turns "how loud is the narrator" into "is the narrator
speaking", which is the shape a clip's opacity wants.

Design record: [docs/signal-design.md](../../../../../docs/signal-design.md).

## Gotchas

- `auto`: derives both threshold and hysteresis from the input (`autoGateThreshold`)

## Behavior

- Output is a **ramp, not a switch**: the consumer is usually an opacity, and a
  hard switch reads as a glitch.
- One pure forward pass (`gateChannel` in `js/src/signal/`), no instance state,
  so the same time always reads the same value however the user scrubbed into
  it.
- Defaults are tuned for speech.

## Files

- `definition.ts`: params + a call into `autoGateThreshold` / `gateChannel`
