# Auto Levels

Auto-normalizes the input's value range to the full 0..1 output. The convenience for "this noise / mix collapsed into a narrow band, stretch it back to full range."

Tracking issue: #173 (Phase 3); GPU happy path #507.

## Files

- `definition.ts` - schema, histogram-driven GPU path, CPU fallback

## Gotchas

- `out-image`: alpha preserved
- `mode`: `luminance` uses Rec.601 luma

## How it works

**8-bit GPU inputs.** min/max are the first/last non-zero bin of the 256-bin histogram (the #508 kernel's counting), the 8-bit min/max. `gpu.computeHistogramRange` (#1305, both platforms) counts the bins and writes them as the 2x1 stats texture the remap shader reads, all on the GPU: nothing crosses to JS, so a drag never waits on a readback (the wait was most of a drag's frame on a composed Windows window). Its bytes are the ones the readback path built. Without the op (a mock, a failure) the node reads the bins back with `gpu.computeHistogram` and uploads the same 2x1 texture; per-channel mode then runs three histograms (channels 1/2/3). A float input takes the exact min/max reduction instead (`exactStats`).

- The histogram kernel unpremultiplies and skips fully transparent pixels, so a transparent region no longer drags the min to 0. Opaque inputs are byte-identical to the old per-pixel reduction.
- Float inputs use RGBA32F intermediates to reduce the exact minimum and maximum.

The CPU fallback scans for extrema and then remaps. Flat luminance becomes mid-gray. In `perChannel` mode, a constant channel maps to zero because the numerator is zero.

## When to use

- After a heavy blur or composite that compressed the working range.
- Before `histogramScan` to make threshold positions more predictable.
- Quick contrast-normalisation on noise outputs that drifted off [0, 1].

For custom black / white point / gamma, use `levels` directly.
