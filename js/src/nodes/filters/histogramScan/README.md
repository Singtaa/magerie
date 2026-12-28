# Histogram Scan

Isolates a brightness band as a mask. The Substance Designer primitive for "extract this brightness range," used to gate damage layers, build stone-vs-grout masks, isolate cracks, drive chip placement, and almost every other masked-effect step.

Tracking issue: #173 (Filter library SD-parity roadmap).

## Gotchas

- `out-image`: grayscale mask

## How it works

For each pixel: convert RGB to Rec.601 luma, then apply `smoothstep(position - half, position + half, luma)` where `half = max((1 - contrast) * 0.5, 1e-5)`. With `contrast = 1` the smoothstep collapses to a hard threshold. With `contrast = 0` it becomes a full-range S-curve (essentially a soft contrast bump centred at `position`).

## Relationship to other filters

| Filter | Output | Use case |
|--------|--------|----------|
| **Levels** | Re-mapped image with adjustable black/white points + gamma | General tonal correction |
| **Histogram Scan** (this) | Mask extracted around a brightness band | "Isolate this band as a mask" |
| **Histogram Range** | Re-mapped image with the band stretched to full 0..1 | "Stretch this band to normalize" |
| **Threshold** | Hard 0/1 binary on a single cut-off | Simple binarization |

## When to use

- **Mask creation**: extract "the dark parts" (position 0.2) or "the bright parts" (position 0.8) of a noise or height map as a mask for subsequent blending.
- **Crack isolation**: Edge Detect → Histogram Scan (position 0.7, contrast 0.95) to keep only the strong edges as a binary crack mask.
- **Chip / damage placement**: Grunge → Histogram Scan with high contrast → multiply against a chip pattern so damage only appears in "believable" regions.
- **Soft-mask tuning**: lower `contrast` to feather the edges of the mask for gradual blending.

## Reference

Modelled on Substance Designer's [Histogram Scan](https://helpx.adobe.com/substance-3d-designer/substance-compositing-graphs/nodes-reference-for-substance-compositing-graphs/atomic-nodes.html) atomic node. SD's parameters use the same names (`position`, `contrast`) with the same 0..1 ranges.

The colour-aware sibling (SD's "Histogram Scan Color," per-channel) is not implemented; convert to grayscale first via the Luminance filter if needed.

GPU only: a CPU-handle input returns an error (no CPU path). One `compileAndRunShader` kernel, `HISTOGRAM_SCAN_KERNEL` (single-source `defineFilterKernel`, MSL + HLSL emitted; luma from `LUMA_PRELUDE_HLSL` in `../../_luma`).

`capabilities.inputHistogram` (#508) draws the input luma histogram behind the params (no handles). Search alias "threshold" (#509: kept distinct from Threshold for SD muscle memory; the two cross-alias).

## Files

- `definition.ts` - schema + executor (shader sources inline)
