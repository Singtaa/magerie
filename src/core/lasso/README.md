# lasso/

World-space lasso selection rasterizer. Pure CPU geometry, no GPU or platform dependencies.

- **Shape file:** `LassoMask.h`: `LassoOpType` (Replace / Union / Subtract / Intersect), `LassoOp` (polygon in parallel `polygonX`/`polygonY` arrays), `LassoBbox`, `LassoPolyline`, `LassoClipPolygon`; class `LassoMask` with two static entry points.
- **`LassoMask.cpp`**: `Rasterize(ops, originX, originY, pxPerUnit, w, h, clipPolygons)`: ordered ops → 8-bit alpha mask, even-odd fill, 2x supersampled AA, output ANDed with the union of clip polygons (so pixels outside any Image node never become "selected"). A run of pixels that passes no crossing is filled at once, byte-identical to the per-pixel walk (`SetRunFillForTests(false)` is that walk, the reference in `js/tests/mask-rasterize-upload.test.tsx`, #1077); a lone replace op writes straight into the mask. `RasterizeAndTrace(ops, bbox, pxPerUnit, ...)`: same, plus Marching Squares boundary tracing into closed polylines (mask coordinates, 1px world-unit margin) for the marching ants.
- **Consumers:** `core/canvas/LassoState` (per-canvas cached masks, `magerie.lasso.state.maskForCanvas`) and `scripting/bindings/LassoBindings.cpp` (`magerie.lasso.rasterizeAndTrace`, `rasterizeOpsToMask`, and the `magerie.lasso.state.*` surface over `LassoState`).

Pixel mapping: mask pixel `(x, y)` covers world point `(originX + (x + 0.5) / pxPerUnit, originY + (y + 0.5) / pxPerUnit)`. Polygons with fewer than 3 vertices are ignored.
