# Channel Merge

Combines separate R, G, B, and A channel images into a single RGBA image. No parameters.

- **Type:** `channelMerge`
- **Category:** FILTERS

## Files

- `definition.ts` - schema; GPU-only via `gpu.mergeChannels`

## Gotchas

- GPU-only: with `context.gpu` undefined it returns an `error` output, not a CPU result.
- Connected CPU-handle inputs are uploaded on demand and released after the merge, so they contribute pixels rather than being silently merged as 0.
- `in-r` / `in-g` / `in-b` / `in-a`: the luma of each drives that channel; unconnected ports read as 0
