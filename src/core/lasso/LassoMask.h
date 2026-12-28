#pragma once

#include <vector>
#include <cstdint>

namespace magerie {

// Public types

enum class LassoOpType : uint8_t {
    Replace = 0,
    Union = 1,
    Subtract = 2,
    Intersect = 3,
    /** Symmetric difference: |dst - src| per pixel. Feeding a compound
     *  path's contours as replace + xor... rasterizes its EVEN-ODD fill
     *  exactly (parity across contours), the fill rule the canvas2d shim
     *  and the vector bake could not express with union/subtract (#620). */
    Xor = 4,
};

/** A single selection op — polygon vertices stored in parallel float arrays
 *  (the binding fills these directly from the JS side). */
struct LassoOp {
    LassoOpType type;
    std::vector<float> polygonX;
    std::vector<float> polygonY;
};

/** World-space bounding box covering all op polygons. */
struct LassoBbox {
    float minX, minY, maxX, maxY;
};

/** A traced boundary polyline in MASK coordinates. Caller converts to world
 *  via `worldX = originX + maskX / pxPerUnit`. Implicitly closed (the last
 *  vertex connects back to the first). */
struct LassoPolyline {
    std::vector<float> x;
    std::vector<float> y;
};

/** A polygon that constrains ("clips") the output mask. The output is
 *  ANDed with the rasterized union of all clip polygons. Empty polygons
 *  (< 3 vertices) are ignored. */
struct LassoClipPolygon {
    std::vector<float> x;
    std::vector<float> y;
};

// Algorithm entry point

class LassoMask {
public:
    /**
     * Rasterize an ordered ops list into an 8-bit alpha mask of the given
     * dimensions. Caller supplies the world-space origin + pxPerUnit so
     * the mask can be sized for any target (lasso ants bbox + 1px margin,
     * an Image node's painted canvas, etc.). Polygon fill is even-odd,
     * 2× supersampled for AA edges.
     *
     * Mapping: maskPixel(x, y) covers world point
     *   (originX + (x + 0.5) / pxPerUnit, originY + (y + 0.5) / pxPerUnit).
     *
     * If `clipPolygons` is non-empty, the rasterized union of those
     * polygons is computed in a parallel pass and the output mask is
     * ANDed with it (per-pixel min). Used by lasso resolution to clip
     * the selection against the union of Image-node canvas extents so
     * pixels outside any node never become "selected".
     *
     * `winX`/`winY` return only a window of that mask: the w x h pixels
     * from mask pixel (winX, winY), byte-identical to the same rect of the
     * whole mask (#452: a Canvas 2D fill rasterises its own bounds only).
     */
    /** Test-only: false walks every pixel, the reference the interior run
     *  fill matches byte for byte (#1077). */
    static void SetRunFillForTests(bool on);

    static std::vector<uint8_t> Rasterize(
        const std::vector<LassoOp>& ops,
        float originX, float originY,
        float pxPerUnit,
        int w, int h,
        const std::vector<LassoClipPolygon>& clipPolygons = {},
        int winX = 0, int winY = 0
    );

    /**
     * Rasterize the ops list (with a 1px world-unit margin around `bbox`)
     * and trace the boundary into closed polylines via Marching Squares
     * with linear interpolation.
     *
     * Returns polylines in MASK coordinates with origin
     *   (bbox.minX - 1/pxPerUnit, bbox.minY - 1/pxPerUnit).
     * Callers must mirror that origin shift when converting to world.
     *
     * `clipPolygons` semantics match `Rasterize`.
     */
    static std::vector<LassoPolyline> RasterizeAndTrace(
        const std::vector<LassoOp>& ops,
        const LassoBbox& bbox,
        float pxPerUnit,
        const std::vector<LassoClipPolygon>& clipPolygons = {}
    );
};

} // namespace magerie
