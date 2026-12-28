# Sample Signal Node

The bridge from a `signal` back to a `number`: samples the channel at the
driving clock and emits a scalar, which then drives any animatable param
through the existing `in-param-*` seam (#465 K0).

Design record: [docs/signal-design.md](../../../../../docs/signal-design.md).

## Why it exists rather than a coercion

Collapsing a channel to a scalar needs a sampling TIME. The only seam a
coercion could live in is the native param merge (`MergeParamDrivingInputs`,
`src/core/pipeline/PipelineDrivenParams.cpp`), which parses numbers and has no clock - so it
would have to invent a time and would silently disagree with the consumer's.
Here the time is explicit and wireable, and a signal dropped straight onto an
`in-param-*` port is refused at connection time instead.

It is also what makes "a signal drives any param in the product" true on day
one, rather than one node type at a time: **zero native change**.

## Behavior

- Samples at a wired `in-time` when present, otherwise `context.time` (the
  ClipClock inside filter child graphs). Same rule as the Animation Curve node.
- `capabilities.timeDependent`: time is not in the cache key, so playback ticks
  and scrubs evict this node's own entries (`invalidateTimeNodes`) for it to
  re-sample.
- Mirrors its value into `currentOutput` instance state for the read-only
  driven-param displays, like Time and Animation Curve.

## Files

- `definition.ts`: params, clock resolution, `sampleChannel`
