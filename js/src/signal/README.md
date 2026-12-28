# signal/

Signal channels: the payload of the `signal` port type, plus the pure array
math every signal node is a wrapper over.

Design record and the reasoning behind the shape: [docs/signal-design.md](../../../docs/signal-design.md).

## Purpose

A `SignalChannel` is a baked, uniformly sampled function of time as pure JSON:
`{ hz, start, duration, values }`. It rides `valueJson` through the pipeline
exactly like the `video` and `imageArray` descriptors, so it hashes, caches,
serializes and undoes for free.

It is a **value, not a stream**. That is what makes scrub, cache and export
agree: every consumer can ask the same channel for the same `t` whatever clock
it is on, including a bake stepping the clip clock rather than the graph clock.

## Dependencies

None. This is a leaf module by construction: `types.ts` and `ops.ts` import
nothing outside this directory. Keep it that way - the node executors, the
Video Timeline's binding lowering and the tests all reach in here, and any
outward import would make a cycle out of one of them.

## Files

| File | What |
|---|---|
| `types.ts` | Shape file: `SignalChannel`, `AudioLevelMode`, `GateOptions` |
| `ops.ts` | Sampling, resampling, overlay, shaping (smooth / remap / gate), collinear pruning |

## Usage

```ts
import { makeChannel, sampleChannel, gateChannel } from "../signal"

const level = makeChannel(envelopeSamples, 30)          // 30 Hz, starting at 0
const gated = gateChannel(level, {
    threshold: 0.15, hysteresis: 0.05,
    attackMs: 30, releaseMs: 250, holdMs: 200,
})
const v = sampleChannel(gated, 4.25)                    // linear, holds outside
```

## Conventions

- **Interpolation is linear between samples and HOLD outside the span.** The
  same rule `sampleEnvelope` (curves) and `transformAtTime` (clip transform
  keys) already use. There is one interpolation story in the product; do not
  add a second here.
- **Every op is pure.** No instance state, no clock reads. `smoothChannel` is
  the one to watch: the Smooth node's *scalar* path is a stateful EMA and is
  nondeterministic under scrub, and the signal path deliberately is not.
- **An unusable channel (`hz <= 0` or no samples) is a first-class value**, not
  an error. `EMPTY_CHANNEL` flows through every op and `sampleChannel` returns
  the caller's fallback, so a node whose async source has not landed yet emits
  something harmless rather than throwing.
