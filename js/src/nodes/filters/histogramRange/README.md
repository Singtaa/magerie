# Histogram Range

Linearly remaps a narrow input window to the full 0..1 output. The Substance Designer normalisation primitive: "stretch this brightness band to use the full output." Typically used after a blur or noise mix to recover dynamic range.

Tracking issue: #173 (Filter library SD-parity roadmap).

## How it works

For each pixel: convert RGB to Rec.601 luma, compute `t = clamp((luma - (position - range/2)) / range, 0, 1)`, write `(t, t, t, 1)` to the output. Algebraically equivalent to setting `inputBlack = position - range/2` and `inputWhite = position + range/2` on the Levels filter, but exposes the SD-canonical "band centre + width" parameterisation that artists actually think in.

## Relationship to Histogram Scan

Same parameter idiom (`position` + a width-like control), opposite output:

| Filter | Output |
|--------|--------|
| **Histogram Scan** | Mask: smoothstep around `position` with width controlled by `contrast`. Pixels near `position` go to 1; far ones go to 0. |
| **Histogram Range** | Linear remap: window `[position - range/2, position + range/2]` stretched to fill 0..1. |

Pick Scan when you want a mask; pick Range when you want a normalised image.

## When to use

- **Normalising a noise**: after a heavily blurred or composited noise, the working range collapses to e.g. `0.4..0.6`. HistogramRange with `position = 0.5, range = 0.2` restores full contrast.
- **Stone-body normalisation**: Clouds 2 → HistogramRange (position 0.5, range 0.2) lands the stone body cleanly between 0..1 before further processing.
- **Crack thinning**: Cells → Edge Detect → HistogramRange (position 0.85, range 0.3) keeps only the strong edges and remaps them to full range; pairs well with a follow-up Slope Blur.

## Reference

Modelled on Substance Designer's [Histogram Range](https://helpx.adobe.com/substance-3d-designer/substance-compositing-graphs/nodes-reference-for-substance-compositing-graphs/atomic-nodes.html) atomic node. Parameter names and behaviour mirror SD's.

GPU only: a CPU-handle input returns an error (no CPU path). One `compileAndRunShader` kernel, `HISTOGRAM_RANGE_KERNEL` (single-source `defineFilterKernel`, MSL + HLSL emitted; luma from `LUMA_PRELUDE_HLSL` in `../../_luma`).

`capabilities.inputHistogram` (#508) draws the input luma histogram behind the params (no handles: position/range are centre + width, not black/white edges). Search alias "levels" (#509: kept distinct from Levels for SD muscle memory; the two cross-alias).

## Files

- `definition.ts` - schema + executor (shader sources inline)
