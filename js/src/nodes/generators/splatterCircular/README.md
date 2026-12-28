# Splatter Circular

Stamp an input image **N times around a circle** - the Substance Designer "Splatter Circular" workhorse for frame ornamentation (rivets, gems, filigree repeats, rope borders), plus the improvements SD can't do. Tracking issue: #432.

## Gotchas

- `tangentialJitter`: separate from radial jitter, which is what breaks the mechanical look (SD only jitters radius)
- `distribution`: `golden-angle` is non-periodic and arc-friendly
- `dropProbability` / `seed`: seeded, so the dropped stamps are a stable subset; all jitter is deterministic across resolutions (relative-unit placement)
- `stampAlpha`: `auto` luma keying makes a white-on-black mask composite its shape, not the black background as an occluding quad; a solid-colored stamp on an opaque background has no alpha variation, so `auto` falls back to luma and dims it by its own luminance. The `auto` verdict (no alpha below 252: luma) is decided on the GPU (#1309): `computeHistogramRange(stamp, 2)` writes the lowest alpha present into a 2x1 texture and `AUTO_STAMP_ALPHA_KERNEL` reads it per pixel, so a drag of the stamp's chain never waits on a histogram readback. The CPU verdict (`computeHistogram` channel 4, kept per stamp texture in `lumaVerdicts`) remains for a context without the range op; `js/tests/splatter-alpha-verdict.test.tsx` pins the two byte for byte
- `blendMode`: `max` is the correct combine for height stamps in the bevel workflow (connects overlapping beads)

## Iso-line mode (#432 P2) - the differentiator

Connect an analytic distance field (`SDF Shape.out-distance`) to `in-distance` and the node places along the shape's **`d = isoOffset` contour** instead of a circle - hexagon frames, heart lockets, capsule banners, any SDF silhouette. Spacing is **arc-length-uniform** (walk the contour, not uniform-in-angle, so beads don't bunch at corners); stamps orient to the contour tangent; all the jitters / distribution / drop / seed apply along the contour. SD's node only does circles; ours decorates any shape, with the circle as the degenerate case (unconnected input).

Implementation: the distance field is remapped so `0.5` = the iso contour (a normalized band survives the 16F->8bit readback that the raw signed-px value can't), downsampled and read back, and marching squares extracts the contour. The node keeps that contour per distance texture and Iso Offset (#1309), so only a new distance field or a new Iso Offset reads back; a drag of the stamp's chain or of this node's own placement params resamples the kept contour to `count` points along its arc length. This handles **any silhouette, including non-convex ones** (crescents, crosses, notched frames), not just star-convex shapes. Recipe: `SDF Shape -> [out-distance -> Splatter Circular.in-distance] + [out-image stamp] -> Bevel -> Material -> Alpha Merge` for a lit ornament ring around any frame.

## Recipe: rivet / rope border around a frame

```
SDF circle (small disc) ─► Splatter Circular (count 24, follow-tangent, blend max,
                            radius = the frame's) ─► Bevel ─► Material (metallic gold)
                            ─► Material Preview ─► Alpha Merge (silhouette) ─► composite
```

`max` blend connects overlapping rivet domes into a continuous beaded rope; the same mask drives roughness variation. Feed Start (`in-param-startAngle`) from a Time node for a rotating ornament ring in the video domain.

## Implementation

JS generates the N transforms (cheap trig + RNG - no per-pixel JS) and feeds the native `gpu.applyScatter` instance compositor (the Count slider stops at 256; the kernel has no cap), extended in #432 with a `blendMode` for over / max / add. A CPU fallback mirrors the kernel for mocked-gpu unit tests.

Groups `Placement` / `Jitter` / `Stamps` / `Output` ship collapsed; `count`, `radius`, `startAngle` (aligned `in-*` ports) and `phaseOffset` (animatable, so it mints a param port) must stay top-level; `stampScale` sits there too.

**Shipped:** circle + iso-line placement; **multi-stamp** (up to 4 inputs, per-instance cycle/random selection - one applyScatter per stamp, composited); **Aspect Jitter** (per-instance area-preserving squash) + **Tint Jitter** (per-instance hue) via the 16-float applyScatter instance struct; **center offset** (circle mode); non-convex iso-line contours via marching-squares. Max blend unions coverage (no dark seam). Full parity on both platforms: the Metal and D2D applyScatter kernels both honor the 16-float instance struct (per-axis scale + tint) and `blendMode` over / max / add.

## Files

- `definition.ts` - ports, params, GPU execute (per-stamp `gpu.applyScatter`, merged with `gpu.blendTextures`), CPU fallback
- `core.ts` - pure placement math: `computeSplatterPlacements`, `computeIsoLinePlacements` (= `extractContour` marching squares, then `placeAlongContour`, which the node calls on its kept contour), `aspectTint`, `flattenSplatterInstances`, `SPLATTER_BLEND_INDEX`
