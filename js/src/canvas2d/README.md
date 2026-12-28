# Canvas2D ctx wrapper + helpers

**Tier:** execution, a domain engine with no UI (`ENGINES` in `scripts/check-module-dag.mjs`, docs/architecture.md). Its UI lives in node-graph.

Pure JS utilities that translate browser Canvas2D semantics into operations
Magerie's renderer can emit. A recipe drawn into Renderer2D's JavaScript mode
(`out.draw((ctx, time) => ...)`) runs against one of two implementations of the
same surface. Lives separately from the SVG path module (`components/Path.tsx`)
and the native path types (`src/core/path/PathTypes.h`) because Canvas2D has its
own conventions (Y-down coords, clockwise default angle direction, distinct
`arcTo` semantics) that do not map 1:1 to either.

## Two rendering paths

The same recipe runs against either path; both implement the shared
`Canvas2DContext` interface (see Shape file below).

- **Per-primitive lowering (`context.ts`, `CanvasRenderingContext2D`)** is the
  macOS default. Each ctx call lowers to the closest GPU primitive:
  createBlankTexture + blitTexture for axis-aligned rects, the GPU mask pipeline
  (flattenPath / strokePath then rasterize then compositeMaskedFill) for
  arbitrary path fill/stroke/clip, `renderTextToTexture` for text. It supports
  pixel readback (`getImageData`) and features the recorder cannot, so it is
  also the fallback on both platforms when the recorder bails.
  A solid or gradient fill composites over its own rect only (#452, #794):
  the rasteriser's window gives a rect-sized mask,
  `blendTexturesMaskedRegion` blends it in place, and the bytes are the
  whole-canvas path's (`js/tests/canvas2d-rect-composite.test.tsx`). A
  gradient for a rect is generated with the rect's canvas origin, so it holds
  the canvas gradient's pixels there. Under a clip, the clip's pixels over
  the rect are copied out and applied with a same-size `applyMask`. A
  clipped fillRect is one `blitTextureAffineClipped`: the kernel scales each
  pixel by the clip and blends in float, rounding once (#1078,
  `js/tests/canvas2d-clipped-fillrect.test.tsx`); where that cannot run it
  stages, masks and blends its rect with `blitTexture`. The
  clip itself stays canvas-sized, one per `clip()`. A gradient keeps its own geometry
  (#125): `createGradientTexture` takes its points, two circles or conic
  centre in user space plus the transform at fill time, and paints nothing
  where the spec does (`js/tests/canvas2d-gradient-geometry.test.tsx`).
- **Display-list recorder (`recorder.ts`, `CanvasRenderingContext2DRecorder`)**
  is the Windows default. The recipe records a compact opcode list (user-space
  coords; pixelRatio applied natively as the base transform) that native
  `DrawCanvas2D` replays in a single pass. Faster than per-primitive lowering,
  but a feature the backend cannot render (a rich blend mode) sets
  `needsFallback()`, and Renderer2D re-runs the recipe through the lowering path.

`nodes/generators/renderer2d/definition.ts` picks the path and owns the fallback.

## Live capability table

context.ts's header comment is the single source of truth for where Canvas2D
members differ from the browser (stubbed with a one-time warning, or
approximated). Read it there rather than duplicating the list here (a duplicate
drifts). The recorder mirrors the same semantics for everything it records;
members it cannot forward are listed under Shape file below.

## Shape file + drift pin (#401)

- `types.ts` homes the public type surface (`DrawableSource`, `CanvasGradient`,
  `CanvasPattern`, `ImageData`, `FillOrStrokeStyle`, `Canvas2DContextOptions`,
  `Canvas2DTextAlign`, `Canvas2DTextBaseline`, `TextMetricsWidth`)
  plus the `Canvas2DContext` interface both paths `implements`.
- `Canvas2DContext` is the RECIPE-facing surface BOTH paths support: state
  props, path building, fill/stroke/clip, rects, drawImage, gradients, text,
  transforms (including getTransform), and isPointInPath / isPointInStroke. A
  recipe typed against it gets a compile error when it reaches for a member only
  one path supports, so cross-platform drift is caught by the tsc gate, not at
  60fps on Windows.
- Deliberately OFF the interface (on the concrete class only): pixel readback +
  texture ids (`getImageData` / `putImageData` / `getTextureId`, meaningless in a
  deferred recorder), and members the recorder cannot forward without a native
  opcode change: `direction`, the `shadow*` props, and `imageSmoothing*`. Those
  honor on the lowering context; keeping them off the interface keeps it
  truthful. `textAlign` / `textBaseline` ARE on the interface (#425): the
  FILL_TEXT wire opcode stays left/alphabetic-anchored, and the recorder
  resolves the anchor at record time with the same shared measurement +
  metrics helpers the lowering context anchors with, so aligned text lands
  identically on both paths.
- `canvas2d-recorder.test.tsx` is the drift pin: typed
  `const c: Canvas2DContext = new CanvasRenderingContext2D(...)` assignments fail
  the tsc gate if either class stops implementing the interface, plus runtime
  parity tests for the three members the recorder gained in #401 (getTransform
  mirror, isPointInPath, isPointInStroke, all producing identical results to the
  lowering context).

## Contents

- `context.ts` - `CanvasRenderingContext2D`: per-primitive GPU lowering with
  state + transform stacks, path recording, fill/stroke/clip dispatch,
  drawImage, pixel access, gradient factories. The user-code entry point on the
  lowering path.
- `recorder.ts` - `CanvasRenderingContext2DRecorder`: the display-list recorder
  replayed by native DrawCanvas2D.
- `commandList.ts` - the opcode buffer the recorder fills + its decoder.
- `types.ts` - the shape file (public types + the `Canvas2DContext` interface).
- `arcTo.ts` - translates `arcTo(x1, y1, x2, y2, r)` into a line-to + arc pair.
- `gradients.ts` - Canvas-style gradient factories over native gradient textures, and `gradientStopsToRamp`, which turns a CanvasGradient's stops into the native ramp (sorted, clamped, at most 16).
- `colorParser.ts` - CSS color string to `ColorRGBA` floats (hex, rgb/rgba,
  hsl/hsla, named colors, "transparent").
- `transform.ts` - 2D affine matrix ops (DOMMatrix-flavour): multiply,
  translate, rotate, scale, transform, setTransform, transformPoint, invert.
- `pathFlatten.ts` - path commands to vertices; also `collapsePathToSingleRect`,
  the axis-aligned-rect hit-test helper shared by both paths.
- `strokeFlatten.ts` / `rasterize.ts` - stroke outlines + mask rasterization for
  the fill/stroke mask pipeline.
- `font.ts` / `textRaster.ts` - font-shorthand parsing + the text raster LRU.

## Text + roundRect (#422 P2)

- `fillText` renders on the per-primitive lowering: the line is rasterized WHITE
  via `gpu.renderTextToTexture` (CoreText / DirectWrite, premultiplied,
  transparent bg) and composited as an alpha mask through `compositeMaskedFill`,
  so gradient fills, `clip()`, `globalAlpha`, blend modes, and CTM rotation all
  apply. Rasters live in a module-level LRU (`textRaster.ts`) because Renderer2D
  builds a fresh ctx every frame.
- `measureText` returns the exact engine width on both paths (they share
  `measureTextLine`); `ctx.font` parsing (style / weight / size / family subset)
  is shared via `font.ts`. The lowering context also reports the
  `actualBoundingBox*` fields; those are Mac-only and stay off `Canvas2DContext`.
- `roundRect(x, y, w, h, radii)` decomposes to moveTo / lineTo / arcTo on both
  paths (spec radii normalization included).

## Used by

- `nodes/generators/renderer2d` - Renderer2D's JavaScript execution mode
  instantiates one of the two contexts per frame and runs the recipe with
  `ctx` / `time` / `width` / `height` in scope.
- Test suites that verify pixel parity with browser canvas behavior (#114) and
  recorder/context parity (#401).
