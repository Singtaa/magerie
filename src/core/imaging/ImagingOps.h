#pragma once

#include <atomic>
#include <cstdint>
#include <vector>

// CPU image-processing helpers for the on-device AI ops (#360/#355). These
// are the per-pixel pre/post stages of the inpaint op, moved native because
// QuickJS runs numeric loops 10-50x slower: with the model at ~66 ms on
// DirectML, the JS loops were ~4 s of a ~4.3 s fill. Pure portable C++ - no
// platform or GPU dependencies; both platforms use this same code. The JS
// twins remain in js/src/inference/ops/inpaint.ts as the fallback + the
// parity reference (js/tests/imaging-native-parity.test.tsx pins
// equivalence).
//
// All functions are synchronous and fast (few ms at 512^2); the binding
// (ImagingBindings) calls them on the JS thread.

namespace magerie {

/** Separable max-filter dilation of a binary (>=128 = set) mask by `r` px
 *  each side, edge-clamped. Output bytes are 0/255. */
std::vector<uint8_t> ImagingDilateMask(const uint8_t* mask, int w, int h, int r);

struct LamaPackResult {
    std::vector<float> image;  // [3*S*S], NCHW, [0,1]
    std::vector<float> mask;   // [S*S], 0/1 (1 = hole)
};

/** Resample the crop window [x0,y0)-(x1,y1) of an RGBA image to SxS and pack
 *  the Big-LaMa inputs: bilinear RGB scaled to [0,1] + nearest-sampled hole
 *  flag from the (already dilated) fill mask. Mirrors the JS sampleCrop
 *  semantics exactly (full-image normalized u/v, edge clamps). */
LamaPackResult ImagingLamaPack(const uint8_t* rgba, int w, int h,
                               const uint8_t* fill,
                               int x0, int y0, int x1, int y1, int s);

/** Composite the model prediction back into a copy of the RGBA image:
 *  feathered blend weight from the dilated fill (interior 1, box-blur ramp
 *  r=4 outward), bilinear crop->source resample of pred [3*S*S], alpha
 *  forced opaque where filled. `lamaRange` true = pred in [0,1] (LaMa),
 *  false = [-1,1] (MI-GAN). Returns the full new RGBA buffer. */
std::vector<uint8_t> ImagingInpaintComposite(const uint8_t* rgba, int w, int h,
                                             const uint8_t* fill,
                                             int x0, int y0, int x1, int y1,
                                             const float* pred, int s,
                                             bool lamaRange);

/** The longest closed 0.5 contour of channel 0 of a w*h RGBA field (#1309),
 *  as interleaved x, y in field pixels: marching squares, then each segment
 *  linked once, endpoints merged at 0.25 px, in doubles. The Circular
 *  Splatter's Iso-line mode (extractContour in
 *  js/src/nodes/generators/splatterCircular/core.ts) walks a 512x512 field;
 *  its JS walk took about 53 ms in QuickJS and is gone (#1309). */
std::vector<double> ImagingIsoContour(const uint8_t* rgba, int w, int h);

/** Color Drop's bottleneck map (#1392), in place and exact: per pixel, the
 *  least threshold that reaches it from the seed through 4-connected pixels,
 *  where a pixel costs its colour distance to the seed's (RGBA Euclidean / 2,
 *  in [0, 1], quantised to 16 bits). `px` is width*height packed RGBA8 (or
 *  BGRA8: the distance does not care) and comes back as the map, R the low
 *  byte and G the high byte of the value, B 0, A 255. A minimax fill with a
 *  65536-bucket queue: O(n), about 0.1 s at 2048 and 0.4 s at 4096 on one
 *  thread, whatever the image. Extra memory n / 8 bytes plus 256 KB. Any
 *  thread. False when `cancel` was set first (px is then neither). On the CPU
 *  on purpose; why is in ImagingBottleneck.cpp. */
bool ImagingBottleneckMap(uint8_t* px, int width, int height, int seedX, int seedY,
                          const std::atomic<bool>* cancel);

/** A w*h RGBA8 picture `factor` times bigger, each pixel a factor x factor
 *  block (nearest): a contact sheet's zoomed crop keeps its pixels' edges,
 *  where the GPU's resize is bilinear. The bytes are copied as they are
 *  (premultiplied or straight alike). Empty for a size or factor out of
 *  range (factor 1-16, the result at most 16384 a side). */
std::vector<uint8_t> ImagingZoomNearest(const uint8_t* rgba, int w, int h, int factor);

/** Where water leaves a height for Fill Hollows and Flow: every spot at or
 *  below `seaLevel` (16 bits), and the picture's border when `edgesDrain`.
 *  With neither, the lowest spot. */
struct DrainageOptions {
    uint16_t seaLevel = 0;
    bool edgesDrain = true;
};

/** Fill Hollows and Flow's drainage, exact, on the CPU on purpose (the why is
 *  in ImagingDrainage.cpp). `px` is width*height RGBA8: R and G the height in
 *  16 bits (high byte first), B the rain on the spot (255 is one spot's
 *  worth), A unused. It comes back as R and G the height with every hollow
 *  filled to where it spills, B how much water drains through each spot,
 *  rain included, as log(1 + water) / log(1 + width * height), and A 255. A priority flood on a 65536-bucket queue, then one
 *  pass back: O(n) on any terrain, on one thread. Extra memory about 11
 *  bytes a pixel while it runs. Any thread. False when `cancel` was set
 *  first (px is then neither). */
bool ImagingDrainage(uint8_t* px, int width, int height, const DrainageOptions& options,
                     const std::atomic<bool>* cancel);

struct RouteOptions {
    int startX = 0, startY = 0, endX = 0, endY = 0;
    /** A step's cost on free ground (the cost picture adds 0..1 to it). */
    float base = 0.05f;
    /** A spot whose 16-bit cost is at least this is a wall; above 65535, none. */
    int32_t block = 65536;
    /** 0 keeps the search's own corners (8 directions, simplified within
     *  0.75 px); up to 1, the route is straightened and its corners rounded
     *  wherever that costs at most smooth x 10% more and crosses no wall. */
    float smooth = 0.f;
};

/** Route's least-cost path, exact, on the CPU on purpose (the why is in
 *  ImagingRoute.cpp). `px` is width*height RGBA8, R and G the cost in 16 bits
 *  (high byte first). `points` gets the route from start to end as x, y
 *  pairs in pixels (smoothed by `smooth`, 160 points at most then); empty when walls cut
 *  the end off. A* on one thread; extra memory about 6 bytes a pixel plus
 *  the open list. Any thread. False when `cancel` was set first. */
bool ImagingRoute(const uint8_t* px, int width, int height, const RouteOptions& options,
                  std::vector<float>& points, const std::atomic<bool>* cancel);

} // namespace magerie
