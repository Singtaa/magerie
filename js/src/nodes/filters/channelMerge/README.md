# Channel Merge

Combines separate R, G, B, and A channel images into a single RGBA image. No parameters.

- **Type:** `channelMerge`
- **Category:** FILTERS

## Files

- `definition.ts` - schema; GPU-only via `gpu.mergeChannels`

## Gotchas

- GPU-only: with `context.gpu` undefined it returns an `error` output, not a CPU result.
- Connected CPU-handle inputs are uploaded on demand and released after the merge, so they contribute pixels rather than being silently merged as 0.
- `in-r` / `in-g` / `in-b` / `in-a`: the red value of each input drives that channel, not its brightness. The inputs are meant to be gray, as Channel Split's are, where the two are the same; a pure green picture reads as black. To merge a color picture by brightness, make it gray first.
- An unconnected R, G or B is 0; an unconnected A is 1 (opaque).
