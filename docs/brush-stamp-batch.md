# Brush stamp batch: the fused kernel (#767 finding 11)

The shared spec for `IRenderer::BrushStampBatch` and `BrushStampTexturedBatch`
on Metal (`MetalRenderer.mm`) and D3D11 (`D2DRenderer.cpp`). Both platforms
implement this text; neither is the reference for the other.

## Why

A live stroke's dabs are queued per pointer sample and stamped once per frame
in one batch (`usePainting`'s frame tick, `Canvas::EndDabBatch`). Before this
change the batch was a loop of one dispatch per dab: one constant upload, one
dispatch over the dab's square, a texture barrier between dabs. Nothing caps
the dabs a frame stamps, and spacing is a fraction of the diameter, so a small
brush moving fast over a large canvas stamps hundreds of dabs a frame.

Measured on Windows (RTX 3080, 59 Hz; #767 comment 8082): Airbrush size 10 on
4096², a 1 kHz mouse, 290-513 dabs a frame, about 40-60 µs of GPU per dab:
frames of 21-43 ms in the bench and up to 147 ms in the app. The CPU side of
the batch is 0.13-0.5 ms; the cost is per dispatch, not per pixel. Size 200
(30-37 dabs a frame) does not drop frames.

## What a batch means (unchanged)

A batch is an ordered list of dabs `d[0..n-1]` against one target texture.
The result MUST be byte-identical to stamping them one at a time, in order,
with the single-dab kernel (`brushStamp` / `brushStampTextured`): every pixel
sees dab 0's composite, then dab 1's over that result, and so on.

Only dabs that read and write their own pixel are batched. Whether a stroke's
dabs may batch is a property the brush mode DECLARES (below); dabs of a mode
that reads its neighbours (Smudge, Clone, Heal, and the wet path, whose dabs
read pixels the previous dab just wrote around them) are never queued into a
batch and keep stamping one dispatch per dab.

## The fused batch

One dispatch per batch:

1. **Region.** The union of the dabs' regions, a RECT, not a square, clamped to
   the target. Each dab's region is computed exactly as the single-dab path
   computes its dispatch origin and extent today.
2. **Binning (CPU).** The region is dispatched in 16x16 threadgroups
   (`kFusedDabTile`) and cut into square BINS (`FusedBinTile`, both in
   `src/core/canvas/DabTileBins.h`, shared by the two renderers). The bin
   edge is the smallest power of two from 16 to 256 at which the batch's
   largest dab region spans at most four bins: a dab adds one entry per bin
   it touches, so a fixed 16 px bin grew the binning cost with the dab's area
   (a size-200 dab touched ~700 bins, ~3.6 ms a frame on Windows, slower than
   the per-dab path). Any bin size gives the same bytes; the scaled one keeps
   a dab at ~25 entries at any size.
   For each bin, the indices of the dabs whose region intersects the bin, in
   batch order. Uploaded as two buffers: per-tile `(offset, count)` and the
   flat index list. The per-dab inputs go up once as a compact array (x, y,
   radius, opacity, buildup, plus rotation for textured dabs); the batch-wide
   inputs ride in the single-dab params block, followed by the region size,
   the bins across and the bin edge.
3. **Per pixel (GPU).** A thread reads the target pixel once, then for each dab
   index of its bin, in order: runs the single-dab kernel's math for that dab
   (one per-pixel function, `stampRoundPixel` / `stampTexturedPixel`, that the
   single-dab kernel calls too, so the two cannot drift)
   against the running value (`existing`), skipping the dab exactly where the
   single-dab kernel returns early (outside the canvas, `dist > radius` for
   round dabs, the textured kernel's own footprint test, and the D3D11
   kernels' "nothing to deposit" test), and **rounds the result through the
   target** before the next dab reads it.
4. **Rounding between dabs is exactly the store's.** This is what makes it
   byte-identical: the per-dab path rounds at every store, so after each dab
   that touched the pixel the next dab must read exactly what that store
   would have left. Two ways, picked per device:
   - **In registers** (the fast path), where a probe proved the emulation
     exact. The texture round trip per covering dab was the fused kernel's
     cost. Each fused kernel is built once per rounding mode (Metal: a
     function constant; D3D11: a literal `#define MAGERIE_FUSED_ROUND_MODE n`
     prefix per compile, with the fused entry points existing only under it,
     so a compile without a mode fails instead of quietly becoming the
     fence), so a register pipeline carries no fence code at
     all; with the fence merely present behind a runtime branch the register
     path lost to per-dab at size 100. GPU stamp medians, 2026-10-10, M4 Pro
     on battery, Airbrush, fence / register / per-dab (ms): 30: 5.85 / 3.3 /
     5.7; 50: 6.2 / 4.85 / 6.1; 70: 6.75 / 5.9 / 6.45; 100: 7.15 / 6.6 / 6.9;
     200: 10.05 / 9.85 / 12.8 (frames over 16.7 ms at 200: 2-3 of 90 vs 9-12
     per-dab).
     Metal does not specify how a float texture store rounds, and the M4
     Pro's RGBA16F store rounds TOWARD ZERO, not to nearest even:
     `float4(half4(px))` disagreed by one 8-bit step on 23 parity cases.
     So at init, once per device, `ProbeStoreRounding` stores known values
     into an RGBA16F and an RGBA32F texture (ties with even and odd
     neighbours, either side of a tie, the same negated, half subnormals with
     a tie, the smallest normal, the largest finite half, overflow, signed
     zeros, inf, NaN) and compares the readback with the shader's own
     emulations (`magerieRoundAsStore`). An all-toward-zero or
     all-nearest-even match turns register rounding on for 16F; 32F rounds
     nothing when its store returned every value unchanged. The result is
     logged at startup (`GPU float stores (...)`) and exposed as
     `gpu.storeRoundingProbe()`. The probe values, the classifier and the log
     line are shared (`src/core/renderer/StoreRoundingProbe.h`); each renderer
     owns its dispatch and readback. D3D11 probes at the end of
     `CreateDeviceResources`, so a device-lost recreate re-probes, with typed
     RGBA16F / RGBA32F UAV stores and a 2 s event-query deadline on the
     readback. HLSL promises nothing about how `f32tof16` rounds either, so
     the HLSL emulations use exact integer and power-of-two arithmetic only.
     The RTX 3080's typed RGBA16F UAV store also rounds TOWARD ZERO (32F
     exact; driver 591.86, 2026-10-10). GPU stamp medians there, 2026-10-10,
     at the card's 166 W cap, Airbrush on 4096², four runs of 90 frames,
     register / fence / per-dab (ms): 30: 1.5-1.85 / 2.0-2.25 / 4.15-4.4;
     50: 1.95-2.05 / 2.05-2.15 / 3.7-3.8; 70: 2.85-3.05 / 2.7-2.95 /
     3.9-4.0; 100: 3.65-3.95 / 3.6-3.95 / 4.75-4.8; 200: 6.4-6.6 /
     6.1-6.7 / 7.35-8.0. On the 3080 the fence costs next to nothing from
     size 70 up, so the register path wins only where the dabs are many and
     small (30-50); both fused paths beat per-dab at every size. Stamps over a 6.9 ms (144 Hz) budget at size 200: 40-42 of 90
     frames register, 25-40 fence, 61-78 per-dab; over 8.3 ms: 5-6, 2-7,
     11-34; none over 16.7 ms on any path. At device start the probe costs
     one 27 ms compile on the render thread; the per-mode fused kernels warm
     in the background with the rest (53 kernels in 2.76 s).
   - **Through the target** (the fence) everywhere else: a probe that failed,
     timed out, matched both modes or neither. After each dab that touched
     the pixel the thread writes the value and reads it back (Metal:
     `write`, `fence()`, `read`; D3D11: a thread reads back its own UAV
     write), so whatever the store does, the next dab reads it.
   - 8-bit target: NOT fused (one dispatch per dab). The round-trip would be
     exact there too, but no live stroke stamps into an 8-bit target (only
     `Canvas::RenderDabs`: brush previews and headless fixture painting), so
     there is nothing to win yet. Both platforms pick the path from the
     target's format.
   - A batch of one dab also keeps the single-dab dispatch.
5. **Per-dab inputs.** Everything the single-dab kernel reads per dab comes
   from the dab's entry: position, radius, opacity, buildup, rotation (textured)
   and the per-dab hash seeds (`hash01(.., params.x, params.y)`). Batch-level
   inputs (colour, hardness, grain, mask, rendering mode, roundness, flip) are
   shared, as in the per-dab path today.
6. **Per-dab constants, once per group (textured).** What the textured math
   derives from the dab alone (`cos`/`sin` of the rotation, the shape mip
   level, the AA and sub-texel steps) is `texDabK`, and the per-pixel body is
   `stampTexturedPixelK`; the single-dab `stampTexturedPixel` is the two in a
   row, so both kernels still run one body. A 16x16 group lies inside one bin
   (the bin edge is a power of two from 16), so the fused kernel stages the
   bin's dabs and their constants in threadgroup memory, 256 at a time, and
   every pixel reads them from there instead of recomputing them per pixel x
   dab. At size 200 the stamp is arithmetic-bound per covering evaluation
   (~60 ps each on the M4 Pro, bandwidth ~6% of peak), and the dab-list loads
   themselves cost nothing measurable; the hoist is the arithmetic.

One thread owns one pixel for the whole batch, so pixels need no barrier; the
two threadgroup barriers per staged chunk only guard the shared dab list.

## Proof obligations

- **Byte equality.** `kernel-parity.test.tsx` `assertBatchMatchesSingle`: a
  batched stroke equals the same dabs stamped one at a time, tolerance 0, on
  both platforms. Cases cover overlapping dabs (many on one pixel), every
  rendering mode (Glaze 0-3, Blending 4-5), Normal / Erase / stroke-layer
  blend, grain (multiply and height), buildup, the selection mask, dabs off
  the canvas edges, sub-pixel dabs (filtered as today), the textured variant
  with rotation, roundness and flip, and a bin of more than 256 textured dabs
  (two staging chunks). Because both kernels take their per-dab constants from
  `texDabK`, equality cannot see a mistake there; a recorded single-dab fixture
  with real rotations on a lopsided shape (`brush/stamp-textured-rotated`,
  recorded from the kernel before `texDabK`, which the hoisted kernel matches
  byte for byte on the Mac) does; it runs at the cross-platform +-1. The live stroke buffer (16F) is the
  fused target; `renderDabs` (8-bit) keeps the per-dab path and its fixtures.
  Both fused rounding paths are judged on every machine: the register path
  as the probe chose it, and the fence through `gpu._forceFusedRoundFenceForTests`.
- **The probe.** `store-rounding-probe.test.tsx`: each shader emulation equals
  an independent JS reference (quantum arithmetic, not bit masks), the class
  the probe reports is exactly what its own readback supports, and the probe
  values separate the modes.
- **Cross-platform.** The single-dab fixtures keep their recorded baselines; the
  batch inherits them through equality.
- **Mode property.** Every `BlendMode` declares whether its dabs read their
  neighbours, and the build fails if one does not (`Canvas.cpp`,
  `kModeReadsNeighbours` + `static_assert`).
- **Cost.** `js/tests/bench/paint-frame-cost.bench.tsx`: Airbrush size 10 at
  176 px/frame, 16 events a frame, on 4096². Windows before: 21/23/27 ms,
  90/90 frames over 16.7 ms. The fix is done when that case drops no frames.
  Mac (M-series, battery), one run each, median/p90/max and frames over
  16.7 ms: Airbrush size 10 at 176 px 13/14/17, 1/90 before, 10/12/14, 0/90
  after; size 200 at 176 px 15/20/23, 19/90 before, 13/17/19, 13/90 after
  (size 200 is dab AREA, which fusing does not shrink).

## Not in scope

The commit at stroke end was a full-canvas composite plus snapshot (the GPU
stayed busy 140-152 ms after each stroke on Windows, before #767's kernel
work). It now writes the stroke's padded bounds and refreshes the composite
there (review 2026-10-11 finding A; `./bench.sh --filter paint-commit`
measures both paths). The full-canvas copies at BeginStroke remain (finding B).
