# Curvature Node

Extracts surface curvature from a height map using an extended Laplacian operator. Identifies convex ridges (peaks) and concave valleys (crevices).

- **Type:** `curvature`
- **Category:** FILTERS

## Gotchas

- `edges` (Auto / Clamp / Wrap, `_edges.ts`): the 3x3 reads round the edge on a tiling height; the CPU twin through `edgeIndex`. Pinned by `js/tests/edges-wrap.test.tsx`

## Files

- `definition.ts` - schema, single-source GPU kernel (`defineFilterKernel` + `LUMA_HELPER` prelude, MSL + HLSL emitted), CPU fallback (`colorUtils.computeLuminance`)

## Dependencies

- `../../imageHandles` - GPU/CPU image handle factories
- `../../_kernel` - `defineFilterKernel`, `LUMA_HELPER`
- `../../colorUtils` - `computeLuminance` for the CPU path
- `../../../pipeline` - ExecutionContext, PortOutput types
- `../../../node-types` - CurvatureParams type

## Usage

Connect a height map to `in-image` (Height). `out-image` is a curvature map for material texturing workflows (e.g., adding wear to edges, dirt in crevices).

### Modes

- **Both**: Gray = neutral, bright = convex (peaks), dark = concave (valleys)
- **Convex**: Only shows peaks and ridges (bright on black)
- **Concave**: Only shows valleys and crevices (bright on black)

### Sign Convention

Uses height-map Laplacian sign: negative Laplacian = local maximum = convex surface, positive Laplacian = local minimum = concave surface.
