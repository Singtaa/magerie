# Ambient Occlusion Node

Generates ambient occlusion from a height map using horizon-based tracing. Simulates how much ambient light reaches each point on the surface.

- **Type:** `ambientOcclusion`
- **Category:** FILTERS

## Files

- `definition.ts` - node schema, single-source GPU kernel (`AO_KERNEL`, MSL + HLSL via `defineFilterKernel`) and `executeCPU` fallback

## Dependencies

- `../../imageHandles` - GPU/CPU image handle factories
- `../../_kernel` - `defineFilterKernel` + the shared `LUMA_HELPER` prelude
- `../../colorUtils` - `computeLuminance` for the CPU path
- `../../../node-types` - `AmbientOcclusionParams`

## Gotchas

- `in-image`: height read as luma
- `out-image`: grayscale, white = fully lit, black = fully occluded
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): the wrap variant traces round the edge (every read is a `SAMPLE_INPUT`), so a crease across a tiling height darkens both sides; the CPU twin reads through `edgeIndex`. Pinned by `js/tests/edges-wrap.test.tsx`

## Algorithm

Traces N evenly-spaced directions from each pixel across the height field. For each direction, finds the maximum horizon angle (the steepest neighbor). The fraction of the hemisphere blocked by these horizons determines occlusion.

## Performance

GPU-first via `compileAndRunShader`. The CPU path is the unit-test fallback (`context.gpu` undefined) and is much slower for large images or high sample counts.
