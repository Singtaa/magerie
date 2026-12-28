# Run-off Node

Stains where water runs, from a height map (#1400). The design, the rule and
the board trials behind the dials are
docs/design/run-off.md.

- **Type:** `runOff`
- **Category:** FILTERS (the Height & Normal family)

## What it does

1. **Sources:** a lip is where the height falls away going down, past
   Threshold, measured over 0.4% of the picture. Water leaves a lip at its low
   points, or at Seed's places on a level lip (Gather: how much it is placed;
   0 an even sheet). Start adds sources wherever its picture is light.
2. **Run:** a texel's streak is the strongest source above it, faded to 5% at
   Length, widened by Spread. Found by doubling: log2(Length) passes, each a
   few reads.
3. **Pools:** a dense band under each lip, Pool Size deep, darker under a
   deeper overhang. Grime in the deepest cuts is Ambient Occlusion's work.

A streak or a pool starts below its lip, never on it.

## Ports

- `in-image` Height (luma, light is high); `in-start` Start, optional.
- `out-stains` (streaks and pools), `out-pools`: grey, white is stained,
  opaque.

## Files

| File | Purpose |
|------|---------|
| `kernels.ts` | The three single-source kernels: sources, one doubling pass, finish |
| `definition.ts` | The node, its dials, `runRunOffGPU` (the passes) |
| `types.ts` | `RunOffMaps`, what `runRunOffGPU` returns |

## Dependencies

- `../../_kernel` (`defineFilterKernel`, `LUMA_HELPER`), `../../_edges`
  (Clamp or Wrap)
- `../../../node-types` (`RunOffParams`)

## Gotchas

- GPU only: no GPU is an error on every output; a CPU height is uploaded.
- Intermediates are RGBA16F (r streak water, g pool water, b the lip itself,
  a the shelter the pool started from); the outputs are RGBA8.
- On Clamp a read past the picture is dry (0), so the top edge starts nothing
  unless Start says so; on Wrap it wraps.
- Every length is a share of the picture (Length, Pool Size, the lip, the
  gather reach, Seed's cells), so a height reads the same at 512 and 2048.
- Tests: `js/tests/run-off.test.tsx`; bench: `js/tests/bench/height-filters.bench.tsx`.
