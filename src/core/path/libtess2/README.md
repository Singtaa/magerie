# libtess2 (vendored)

Polygon tessellator used by `PathTessellator::TessellateFill` to resolve
SVG fill-rules (non-zero and even-odd) and produce a clean triangle list
for arbitrary multi-subpath paths — including self-intersecting input.

## Provenance

- Upstream: <https://github.com/memononen/libtess2>
- Commit: `8dbd648` (latest on `master` as of vendoring)
- License: SGI Free Software License B 2.0 (see `LICENSE.txt`) — permissive,
  commercial-compatible, no attribution in binaries required.
- Author: Mikko Mononen (2009 refactor of Eric Veach's 1994 GLU tess).

## Why it's here

The previous `TessellateFill` implementation was a homegrown ear-clipper
that:

1. Ignored the `FillRule` parameter entirely — every subpath was
   triangulated as a solid polygon, so Font Awesome icons with cut-outs
   (Eraser tip, etc.) rendered as solid blobs.
2. Forced every polygon to CCW winding before triangulation, destroying
   the subpath-winding information that non-zero fill rule relies on to
   detect holes.
3. Couldn't handle self-intersecting contours at all.

libtess2 is the public-domain evolution of GLU tess and natively supports
both winding rules, self-intersections, and emitting the resolved outer
boundary via `TESS_BOUNDARY_CONTOURS` — which the fringe-AA loop in
`PathTessellator` uses to keep the existing anti-aliasing approach
unchanged.

## Updating

1. `git clone --depth 1 https://github.com/memononen/libtess2 /tmp/libtess2-src`
2. Replace `Source/` and `Include/` here with the upstream copies.
3. Update the commit hash in this README.
4. Rebuild with `./test.sh` and verify `icon-debug` example.
