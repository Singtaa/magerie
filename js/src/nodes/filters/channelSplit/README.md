# Channel Split

Splits an image into its R, G, B, and A channels as four separate grayscale outputs. No parameters.

- **Type:** `channelSplit`
- **Category:** FILTERS

## Files

- `definition.ts` - schema; GPU-only via `gpu.splitChannels`

## Gotchas

- GPU-only: a CPU input handle or missing `context.gpu` yields `error` outputs on all four ports.
