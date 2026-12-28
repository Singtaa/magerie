# src/core/imaging/

CPU image-processing helpers for the on-device (local-model) AI ops - the per-pixel
pre/post stages that are too slow in QuickJS (10-50x interpreter tax on
numeric loops). Pure portable C++, no platform or GPU dependencies; compiled
into CORE_SOURCES on every platform.

Motivation (#355): once Big-LaMa ran at ~66 ms on DirectML, the inpaint op's
JS pre/post (mask dilation, crop resample + NCHW pack, feather composite)
was ~4 s of a ~4.3 s fill. These three functions bring the whole fill to
interactive latency on both platforms.

`ImagingIsoContour` (#1309) is the Circular Splatter's contour walk: marching
squares plus segment linking over a 512x512 iso field, about 53 ms in QuickJS
on every drag value of a wired frame shape. It has no JS twin: the native walk
is the only one.

`ImagingBottleneckMap` (#1392) is Color Drop's bottleneck map: per pixel, the
least threshold that reaches it from the seed, exact, by a bucket queue in
place (extra memory n / 8 bytes plus 256 KB). It is on the CPU on purpose, a
stated exception to GPU-first: every GPU relaxation measured on #1310 took
seconds on a maze, and the old kernel was wrong past its pass cap. Bound as
`magerie.gpu.computeBottleneckMap{,Async}` and `cancelBottleneckMap`
(`scripting/bindings/GPUFillBindings.cpp`).

`ImagingZoomNearest` makes each pixel a block: `picture.sheet`'s zoomed crop
(`js/src/mcp/pictureSheet.ts`), where the GPU's resize is bilinear.

`MeasurePicture` (`PictureMeasure.h`) is a script's picture
checks: `stats`, `picture.compare` and `picture.edges` over straight RGBA8,
inside a mask picture, a box or a channel rule (`r > 1.25*g`, a small parser
that refuses what it does not know), named regions, and bands of rows or
columns. The run_script host (`js/src/mcp/runScript.ts`) reads the pictures and
calls it, so no pixel goes into the script and a check of picture files needs no
GPU. The edge measures are a game's judge's `hfedge.py` (scipy.ndimage),
boundary for boundary, pinned number for number by
`js/tests/script-picture-checks.test.tsx`.

`ImagingDrainage` is the Fill Hollows and Flow nodes' drainage: a priority
flood (a bucket queue on the 16-bit height, first in first out within a
level) from the outlets (the sea, the border, or the lowest spot) fills every
hollow to its spill point, and the water through each spot is summed in the
reverse of the flood's order. In place on RGBA8 (R and G the height in, the
filled height out; B the rain in, the log of the water out), about 11 bytes a
pixel extra. On the CPU for the reason Color Drop's map is: a GPU relaxation
needs a pass per turn of the longest path. Bound as
`magerie.gpu.computeDrainage{,Async}` and `cancelDrainage`
(`scripting/bindings/GPUDrainageBindings.cpp`).

`ImagingRoute` is the Route node's search: the least-cost route between two
spots of a 16-bit cost, A* over the 8 neighbours with an octile heuristic,
simplified to its corners, or with `smooth` straightened and rounded where
that costs at most smooth x 10% more and touches no wall. On the CPU on purpose for the same reason as the
drainage (the why is in `ImagingRoute.cpp`). JS calls it through
`magerie.gpu.computeRoute{,Async}` and `cancelRoute`
(`scripting/bindings/GPURouteBindings.cpp`), which answer the points as an
ArrayBuffer of floats.

`IccProfile.h` reads an ICC profile's tags (`IsSRGBProfile`,
`IsDisplayP3Profile`), shared by the Windows import decode (#790) and the
straight file decode (`core/renderer/StraightDecode.h`, design v2), and builds
the one profile Magerie writes (`BuildDisplayP3Profile`, for
`core/renderer/StraightEncode.h`).

- **Shape file:** `ImagingOps.h` (`ImagingDilateMask`, `ImagingLamaPack`, `ImagingInpaintComposite`, `ImagingIsoContour`, `ImagingBottleneckMap`, `ImagingZoomNearest`, `ImagingDrainage`, `ImagingRoute`); implementation `ImagingOps.cpp`, `ImagingBottleneck.cpp`, `ImagingDrainage.cpp`, `ImagingRoute.cpp`.
  `PictureMeasure.h` (`MeasurePicture`); implementation `PictureMeasure.cpp`.
- **Binding:** `src/core/scripting/bindings/ImagingBindings.cpp` registers
  `magerie.imaging.{dilateMask, lamaPack, inpaintComposite, isoContour, measurePicture, zoomNearest}` (synchronous -
  each is a few ms at 512x512), and `decodeFileStraightRGBA8` /
  `encodeStraightRGBA8` from `core/renderer/StraightDecode.h` / `StraightEncode.h`.
- **JS twins:** the original loops remain in
  `js/src/inference/ops/inpaint.ts` as the fallback for contexts without the
  binding, and as the parity reference -
  `js/tests/imaging-native-parity.test.tsx` pins native == JS (+-1/channel).
  `isoContour` has no twin; `js/tests/splatter-contour-parity.test.tsx` pins
  its contour (on the 0.5 crossing, closed, the longest loop). Any semantic
  change to an inpaint op must land in BOTH implementations.
