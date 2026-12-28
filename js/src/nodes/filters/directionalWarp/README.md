# Directional Warp

Displaces source pixels along a single global angle, with per-pixel magnitude driven by a grayscale intensity map. The Substance Designer primitive for anisotropic moves: wood grain stretched along a direction, sand ripples bent around dune crests, marble vein flow, windswept snow streaks, painted-metal water stains.

Tracking issue: #173 (Filter library SD-parity roadmap).

## Files

- `definition.ts` - schema, single-source kernel (`defineFilterKernel`, MSL + HLSL emitted), execute

## Gotchas

- `out-image`: at the source's resolution
- `angle`: wraps via cos/sin, no clamp
- `intensity`: the slider spans -200..200 px; a typed value may go past either end (`allowUnbounded`)
- `bothWays`: off by default, so boards saved before it are unchanged (a missing key reads as off)
- `edges` (Auto / Clamp / Wrap, `_edges.ts`): the source decides Auto; Wrap pulls from the other side, and the intensity map is read the same way. Pinned by `js/tests/edges-wrap.test.tsx`

## How it works

For each output pixel, the shader samples the intensity map's red channel at the same UV, computes a displacement vector in UV space as `(cos(angle), sin(angle)) * intensity * intensityMap.r * texel`, and samples the source at `uv + displacement`. Bright regions of the intensity map pull source content "from ahead" along the direction; black regions don't move at all.

**Both ways** re-centres the map: mid-grey is still, white moves a full intensity along the angle and black a full intensity against it (`(map.r - 0.5) * 2`). One way, a noise map moves every pixel the same direction, so at high intensity the whole layer slides; both ways, it ripples in place. An 8-bit mid-grey is 127 or 128, neither exactly 0.5, so the still centre is one level wide and the rest is rescaled to keep black and white at a full intensity.

The Eulerian sampling (sample-the-intensity-at-output-uv) is a small approximation that produces visually correct directional warp on smooth intensity maps. On sharp / discontinuous intensity maps the approximation produces some bleeding, but visually the result still reads as directional displacement.

## Relationship to other warp filters

| Filter | Direction | Magnitude | Use case |
|--------|-----------|-----------|----------|
| Warp | per-pixel from R/G channels of displacement map | per-pixel from same map | general 2D displacement (curling, organic distortion) |
| Directional Warp | single global angle | per-pixel from intensity map's red channel | anisotropic moves with one direction (grain, ripples, veins) |
| Slope Blur | derived per-pixel from a slope map's gradient | derived per-pixel from same gradient | edge-aware blur along the slope flow (weathering, erosion) |

The three filters form a family; each is the right answer in a different displacement-control regime. Directional Warp is what most "stretch this noise along a direction" SD tutorials reach for first.

## When to use

- **Wood grain.** Feed an Anisotropic Noise as source and a Directional Noise as intensity. Stacked with another Directional Warp at the same angle gives natural-feeling grain bends.
- **Sand ripples** (SD recipe 7's signature step). Anisotropic Noise as source, **the base dune heightmap itself** as the intensity input, angle perpendicular to dune direction. Ripples curve concentrically around dune crests.
- **Marble veins.** Edge Detect on a Voronoi or Distance source, then double Directional Warp at different angles with different intensity inputs for natural branching.
- **Rock strata.** Tiled Gradient Linear as the intensity map at low angle gives horizontal layering carved into the rock height.
- **Snow streaks.** Anisotropic Noise as source, blurred base as intensity, angle along wind direction; combined with Slope Blur for the canonical windswept look.

## What this filter is not

A general 2D displacement (use the **Warp** node for that). A direction-dependent blur (use **Slope Blur**, which derives the direction from a slope map's gradient). A multi-pass warp (use multiple Directional Warps in series at different angles).

GPU only (no CPU fallback): a CPU input handle or missing `context.gpu` returns an `error` output.

## Reference

Algorithm and parameter semantics modelled on Substance Designer's [Directional Warp](https://helpx.adobe.com/substance-3d-designer/substance-compositing-graphs/nodes-reference-for-substance-compositing-graphs/atomic-nodes/directional-warp.html) atomic node. SD's docs describe it as "Warps an input in a user-set direction, multiplied by a user-set Intensity map," which is the contract this filter implements.

Contract differences worth knowing:

- **Intensity range.** SD's intensity is in its internal unit (roughly tied to graph working resolution); Magerie exposes intensity in source pixels (slider -200..200, typed values beyond). Pixels are more intuitive across mixed-resolution graphs.
- **Angle convention.** Both use degrees with 0 = +X. SD's positive angle is counter-clockwise mathematically (`+Y screen-down` means angle 270 in screen coords); Magerie's angle direct-uses `(cos, sin)` which gives 90° = +Y (image down). If a rebuild of an SD recipe shows mirrored streaks, flip the angle sign.
