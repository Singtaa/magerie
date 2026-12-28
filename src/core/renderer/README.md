# Renderer

Abstract rendering interfaces and scene traversal.

## Files

### `IRenderer.h`
Abstract interface for 2D rendering operations.

### `BlurPlan.h`
`PlanBlur(w, h, sigma)`: how `ApplyBlur` runs a large radius on both backends. Past sigma 12 (radius 36) it boxes the picture down by a power of two, blurs the small float copy and brings it back with a cubic B-spline, the small sigma cut by what the box and the spline add. Under one 8-bit level from the full-size blur (`js/tests/blur-reduced-size.test.tsx`). `PlanBlurTile(sigma, radius, wrap)`: the tiled separable pass's parameters (`BlurTileParams`, the same bytes on Metal and D3D11), weights normalised once on the CPU. That pass (64 x 2 groups, each staging a 256-cell strip and the kernel's reach in threadgroup memory, each thread writing 4 neighbours) runs the full-size blur up to kernel radius 64 and the reduced path's small blur. On Metal its second pass runs in place (`blurTiledInPlace`), so no picture is kept between the passes: a fresh 4096 x 4096 float picture cost as much as both passes.

### `IRendererHistogram.h`
IRenderer's histogram ops, split out by feature (IRenderer.h's size cap); IRenderer derives from it, so callers and backends see no change. `ComputeHistogram` (256 bins, read back now), `BeginHistogram` / `PollHistogram` / `CancelHistogram` (the same on a later frame, #1308), `ComputeHistogramRange` (Auto Levels' 2x1 stats texture, #1305) and `ComputeHistogramMatch` (Match Histogram's 256x1 RGBA16F table), the last two with no readback. Also `ReadbackState`, which `IRenderer::ReadbackState` names.

**Drawing Methods**:
- `FillRect()` / `FillRoundedRect()` (uniform radius or `CornerRadii`) - Solid rectangles
- `StrokeRect()` / `StrokeRoundedRect()` - Outlines
- `FillRoundedRectShadow()` / `FillRoundedRectGlow()` - `boxShadow` / `glow` style props
- `FillRoundedRectLinearGradient()` / `FillRoundedRectRadialGradient()` - `backgroundGradient`
- `FillCheckerRect()` - A two-colour checker with no texture, the Image `transparencyChecker` (#1274): Metal draws it in the gradient batch (`gradientFragmentShader` type 2), D2D with a 2x2 wrapped tile brush (the `+Checker` files)
- `DrawTexturedQuad()` - Textured quad (text glyph runs, images)
- `DrawTriangles()` / `DrawTrianglesWithAlpha()` - Tessellated paths (flush the SDF/gradient batch first)

**Texture / GPU compute surface** (the `magerie.gpu.*` backing; every op has a Metal and a D3D11 compute twin, byte-exact via `js/tests/kernel-parity.test.tsx`):
- Load/decode: `LoadImageFromFile()`, `LoadImageFromData()`, `DecodeImage*()`, `DecodeAnimatedImageFrames()`, `UploadTexture()`, `CreateTextureFromRGBABytes()`, `CreateBlankTexture()` / `CreateBlankTextureF16()`
- Readback/export: `ReadTextureData()`, `ExportTextureToFile()`, `ReadPixel()`, `CaptureScreenshot()`
  - Async readback (#766): `BeginReadback()` queues a copy behind the GPU work already submitted and returns a ticket; `PollReadback()` never blocks and hands back a view whose staging memory any thread may read until its `owner` drops; `WaitReadback()` is for flush boundaries; `CancelReadback()` abandons one. A ticket of 0 means "read synchronously instead" (no support, or a non-8-bit format). `ReadTextureData()` waits for EVERY queued GPU job, so it does not belong on the frame path. Metal: a blit into a pooled shared `MTLBuffer` plus a completed handler. D3D11: a copy into a pooled staging texture plus an event query, mapped once the query signals; the view reads the mapped rows in place, and its last owner unmaps them under the D2D lock on whatever thread drops it (#1141).
  - `ApplyKeyRegions()` (#1306): the Flood Fill to Position / BBox Size / Gradient op, region stats in a GPU hash table and each pixel written from its region's, plus a 1x1 verdict (overflow past 49,152 regions). `TextureRegistry::ApplyKeyRegions` reads the verdict in place or queues it like a downsample.
  - `RequestDownsample()` (#1307): Color Palette's downsample, with the same resize as `ResizeAndReadTexture` and its copy queued through `BeginReadback`. `TickReadbacks()` (App::Update, the one queue with `ReadbackThen()`, #1392) delivers it; a float source reads synchronously. `PaletteFromPixels()` is the k-means half, safe on any thread.
  - `StraightAlpha.h`: straight 8-bit RGBA from a float texture's premultiplied readback, divided by alpha in float and rounded once. Both exporters (`MetalRenderer+Export.mm`, `D2DRenderer::ExportTextureToFile`) use it for a float texture going to PNG, TIFF or WebP, so a height packed in alpha keeps its colour at low alpha; an 8-bit texture keeps their 8-bit path. `ExportTextureToFile(..., straight)` (the Image Exporter's Alpha pack) skips the division: `Straight8FromStraightFloat` only quantizes, and an 8-bit straight texture is written as its bytes, so the colour survives alpha 0.
  - `ReadbackStagingPool.h` is the staging pool both renderers draw from, one policy: a request takes the smallest idle item of its format that covers it, up to 4x its bytes (the view keeps the request's size and the item's pitch, so readers see the same bytes); a returned item goes in last and the least recently returned leave first past 64 MB idle. Before #1141 a return past 64 MB was refused, so a 4096^2 Base left idle could keep every later patch out. `timelapseCaptureStats` carries its counts; `setReadbackStagingLegacy` runs the old policy for the A/B (`timelapse-stroke-cost.bench.tsx`), and `drainReadbackStaging` empties every pool so each twin starts as a fresh process does (the pool is process-wide: what an earlier file left idle changes what either policy does).
- Generators: `GenerateNoiseTexture()`, `GenerateGradientTexture()`, `GenerateCheckerboardTexture()` (`gpu.createCheckerboardTexture`), `GenerateSDFShapeTexture()`, `RenderVectorPathsToTexture()`, `DrawCanvas2D()`
  - `StoreRoundingProbe.h` is the platform-free half of the float-store rounding probe (#767): the probe values, the exact half decode, the classifier and the startup log line, shared by the Metal and D3D11 renderers. Each renderer dispatches the probe and reads it back; the fused dab stamp then rounds between dabs in registers only where the probe matched the store cleanly (`GetStoreRoundingProbe`, `docs/brush-stamp-batch.md`).
  - `ScatterOptions.h`: `ApplyScatter`'s option structs, the Angle map (`ScatterAngleMap`, #1396), the stamp atlas (`ScatterAtlas`: cols x rows cells, each copy's cell in its float 14) and the Mask as where copies land (`ScatterPlace`: a pass before the angle pass moves each copy to where the mask is light, up to `kScatterPlaceTries` tries).
  - `ScatterLayout.{h,cpp}`: Scatter's copies built natively from the node's layout recipe (`BuildScatterInstances`), byte for byte the JS `computeScatterPlacements` + `flattenScatterInstances`; built with `-ffp-contract=off`.
  - `CropRect.h`: Crop's fractions to pixels, the one rule both `ApplyCrop`s and the JS fallback use: each value floors, but one within 0.01 px under a whole pixel counts as that pixel, so an edge given as a fraction of the size never loses a row to float error (#1222).
  - `GradientRamp.h` is the CPU twin of the `generateGradient` kernel (#639 A2): a header-only evaluator both rasters use to paint a `VectorRasterPath`'s gradient fill / stroke, because neither CoreGraphics nor D2D can sample a compute texture without a readback. Reaching for `CGGradient` / `ID2D1LinearGradientBrush` instead would be three implementations of one ramp, each drifting from the board in its own direction.
- Mesh view: `RenderMeshView()` draws a `MeshDrawList` (`core/MeshView.h`, a foundation header: triangles and overlay lines, built by `core/mesh`) with its own depth target into a standalone texture: the Mesh node's preview. `MeshView.h` is the spec both backends implement (shading formula, butt-ended lines with round joins, the 2x box filter). Metal: `MetalRenderer+Mesh.mm`; D3D11: `D2DRenderer+Mesh.cpp`, the same algorithm and uniforms as a VS+PS set on the immediate context under D2D's lock. The default returns nullptr (a backend without the pass: the Mesh node shows its placeholder card).
- Compositing: `BlendTextures*()`, `CompositeLayers()`, `BlitTexture()` / `BlitTextureMasked()` / `BlitTextureAffine()`
- Filters: the `Apply*` family (blur, sharpen, color adjust, levels, mask, invert, threshold, crop, tile, channel split/merge, gradient map, flood-fill random grayscale, scatter, particles, HSL, warp). Color Drop's bottleneck map is not here: it is a CPU fill in `core/imaging` (#1392)
- Brush kernels: `BrushStamp*()` (single + batched, textured), `BrushSmudge()`, `BrushStampWet()`, `BrushClone()`, `BrushHeal()`
- `BeginComputeBatch()` / `CommitComputeBatch()` - group compute dispatches per frame

**Frame Management**:
- `BeginFrame()` - Start a new frame, clear buffers
- `EndFrame()` - Submit frame for presentation
- `Resize()` - Handle viewport size changes

**Transform Stack**:
- `PushTransform(Transform2D, elementRect)` / `PopTransform()` - Affine transform with element-local pivot
- `PushClip()` / `PopClip()` - Clipping rectangles
- `IsRectOutsideDrawArea(localRect)` - True only when a rect, after the current transform, lies wholly outside the current target and rectangular clip (#679). Lets an element skip draws that cannot reach a pixel; `TextElement` uses it so offscreen Text never packs glyphs into the atlas. Conservative by contract: the default never culls. Metal and D2D (#685) both implement it; D2D tracks its axis-aligned clips in device pixels (D2D has no queryable clip) and never culls inside a blend layer, whose content bitmap is its own pixel space.

**Opacity / Compositing**:
- `PushOpacity()` / `PopOpacity()` - Inherited opacity multiplier
- `PushRoundedClip()` / `PopRoundedClip()` - Rounded-rect clip for `overflow: hidden` + `borderRadius`
- `PushCompositingLayer(opacity, bounds, ...)` / `PopCompositingLayer()` - Group opacity via offscreen render target. Renders subtree to a temporary texture at full opacity, then composites the texture back at the specified opacity. Prevents overlap artifacts when parent has `opacity < 1` with overlapping children. Metal: MSAA offscreen texture pool with state save/restore. D2D: native `PushLayer` with opacity parameter.

Also carries the debug surface (`SetDebugMode()`, `SetFPS()`, `SetFrameTiming()`, `GetRenderStats()`) and the frozen-backdrop cache hooks (`InvalidateFrozenBackdrop()`, backing `backdropBlurFreeze`).

**Implementations**: `MetalRenderer` (macOS), `D2DRenderer` (Windows)

#### Splitting a renderer op out (#190)

Both renderers were one file each, and every new kernel grew it. An op moves
out the same way on both platforms, under the same name:

| | Mac | Windows |
|---|---|---|
| The op | `MetalRenderer+<Op>.mm` | `D2DRenderer+<Op>.cpp` |
| Shared internals | `MetalRendererInternal.h` | `D2DRendererInternal.h` |

- **The op's file holds everything that is only that op's:** its kernel source,
  its params mirror (file-local), and the renderer members that run it (the
  `IRenderer` override and any Windows `TryCompute*` helper). The members stay
  members, defined out of line, so nothing about the class changes.
- **The kernel source is a named constant the main file can reach.** Mac: the
  op's MSL is `extern const char* const k<Op>KernelMSL` in the internal header,
  and `CompileComputePipelines` appends it to the unified library after the
  prelude (`magerieDither8`). Windows: the HLSL constant is declared `extern` in
  the internal header so `StartComputeShaderPrewarm` keeps its row.
- **What several ops share goes in the internal header, not a copy:** the
  compute batch (`CurrentComputeBatch()`) on Mac; `MAGERIE_DITHER_HLSL`,
  `d2d::AllocBitmap` and `d2d::UploadRGBA` on Windows. Move a helper there
  when a split op needs it.
- **Add the file to `CMakeLists.txt`** (Mac: both the source list and the ARC
  list). The Windows gates (`check-win-decl-order`, `check-win-renderer`)
  read every `D2DRenderer+*.cpp`; the size ratchet
  (`scripts/native-size-caps.json`) lowers the main file's cap with
  `--update`.
- First split: `+Gradient` (`GenerateGradientTexture`). Its CPU twin stays in
  `GradientRamp.h`.
- `+Retained` (#1116): `CaptureRetainedLayer` / `DrawRetainedLayer`, a
  retained layer's picture. Metal resolves (or, at 1x, copies) the frame's own
  target into one single-sample texture the size of the target, so there is
  no second multisampled target; D2D copies the back buffer's pixels under
  the box. Drawn back nearest-sampled on the same device pixels; a picture no
  frame drew for 120 frames, or whose element went away, is released.

### `ITextEngine.h`
Abstract interface for text measurement and rendering.

**Methods**:
- `Measure()` / `GetFontMetrics()` / `GetLineInfo()` - Layout queries (cap-mass-centered geometry)
- `Draw()` - Render text to the screen; `DrawMonospaceCells()` - grid-exact cells for `TerminalElement`
- `HitTest()` / `GetOffsetForIndex()` - Caret + selection support for TextInput
- `RenderToTexture()` - Text into a GPU texture (canvas2d text, the script-to-video bake)
- `RegisterFont()` / `GetAvailableSystemFonts()` / `SetContentScale()` - Font registry + DPI
- `GetGlyphAtlasStats()` / `DebugConfigureGlyphAtlas()` - Glyph atlas diagnostics

**Implementations**: `CoreTextEngine` (Apple platforms), `DirectWriteEngine` (Windows)

### `SceneRenderer.h` / `SceneRenderer.cpp`
Orchestrates rendering of the element tree.

**Responsibilities**:
- Holds references to IRenderer and ITextEngine (`SceneRenderer(renderer, textEngine)`)
- `Render(root)` calls BeginFrame/EndFrame and starts the recursive element `Render()`
- Times the three phases (BeginFrame, the walk, EndFrame) for the render profile below
- Always keeps the last walk's time (`LastWalkUs()`: the elements' draw alone, no drawable wait, commit or readback), read by tests as `magerie.getFrameTiming().walkUs`

### `RenderProfile.h`
A frame render's breakdown by element kind (#1116), on with `MAGERIE_RENDER_PROFILE=1` (read once; header-only). Each element kind's `Render` opens a `renderprofile::Scope`, which adds its SELF time (minus the scopes nested in it) to its kind, so the kinds add up to the walk. `App::Render` prints one `[RENDER-PROFILE]` line per frame it prints a `[RENDER-SPIKE]` line for (every frame when `MAGERIE_UPDATE_SPIKE_US` is unset): the phases, `kind=count/self ms` per kind, and the batch flushes by type from `GetRenderStats()` (a textured flush binds one texture, so `textured=` is the texture binds). Off, a scope costs a load and a branch; on, it reads the clock twice per element, so time a fix with the profile off. `scripts/bench-app.mjs --board <file> --render-profile` records the line for each committed param change.

### `TextureRegistry.h` / `TextureRegistry.cpp`
Reference-counted GPU texture handles keyed by string id (`RegisterTexture(texture, w, h)` takes ownership). The lifetime authority for every pipeline / canvas / video texture: `ImageElement`s, the pipeline output cache, and video sessions bind by id and retain/release through it.

GPU ops reach the renderer through two entries: `MakeTexture(inputIds, op)` for a new texture and `WriteTexture(destId, inputIds, op)` for one written in place. The registry resolves the ids (`Optional(id)` resolves an empty or unknown one to null), and `op` calls the `IRenderer` method with the handles and sizes. A new op adds no method here (#922 M31). Allocating, copying, clearing and blitting ids stay methods.

`ReadStraightRGBA8(id, width, height, maxSide, out)` (`TextureRegistryStraight.cpp`) reads a texture as straight 8-bit RGBA, the bytes the exporters write into a PNG: a float texture divided by alpha in float (`StraightAlpha.h`), an 8-bit one as `(c * 255 + a / 2) / a`, alpha 0 as 0, 0, 0, 0. With a size it scales down on the GPU first, premultiplied: `ResizeTexture`'s box filter, after halving an axis while it is more than 16 times the target (the kernel's 16 taps an axis). One synchronous read; `gpu.readStraightRGBA8` is its entry.

`RequestHistogram(owner, key, textureId, channel)` gives `ComputeHistogram`'s bins on a later frame (#1308; no wait for the GPU on D3D11, while Metal's `BeginHistogram` keeps the wait on purpose: without it macOS clocks the GPU down and a drag loses frames, measured beside it): `IRenderer::BeginHistogram` queues the pass, and `TickHistograms` (once per `App::Update`; `App::WantsFrameReason` says "histogram" while one is pending) polls it and hands each owner's sink (`SetHistogramSink`) everything of its that landed that frame in one call, so a caller pays one crossing and one redraw per frame, not one per result. One request per owner and key: a new one supersedes the last, which never lands, and a result for a texture released before it landed is dropped. At most one pass per key is in flight: a request made while it runs waits unencoded (a pass already done, as Metal's always is, is superseded at once), only the newest waiting one is encoded when it lands, and the landed result is then dropped as not the latest (a drag asks faster than the GPU answers, and on the Mac the superseded passes cost frames). `ReleaseHistogramOwner` drops an owner's requests and sink. The pipeline handle's `requestHistogram` is its JS entry, the engine's own (`engine.histograms`), not `gpu.*`, which a JavaScript node's code reaches.

### `StraightDecode.h`
`DecodeFileStraightRGBA8` (design v2), a script's `pixels({ file })`: a picture file's pixels as the file stores them, straight RGBA8, no colour conversion, the profile named instead (`srgb`, `display-p3`, `other`, read by `core/imaging/IccProfile.h`). The platform decode is `IRenderer::DecodeStoredImage` (ImageIO + vImage on the Mac, WIC on Windows), refusing past `maxSide` from the header before a pixel is decoded; `FinishStraightDecode` (portable) rounds 16 bits to 8 as `(v * 255 + 32767) / 65535`, applies the EXIF orientation and turns each failure into words. Bound as `magerie.imaging.decodeFileStraightRGBA8` (`ImagingBindings.cpp`); pinned by `js/tests/script-file-pixels.test.tsx`.

### `StraightEncode.h`
`EncodeStraightRGBA8` (design v2), the inverse of `StraightDecode.h`: straight RGBA8 into a file's bytes, every sample as given (board.addPicture, add_picture, exportImage of pixels). PNG (`EncodeStraightRGBAToPng`), TIFF (one uncompressed strip, unassociated alpha) and lossless WebP (libwebp, exact) are written here, the same bytes on both platforms; JPEG goes through the platform encoder, opaque pictures only, its ICC segment replaced. `colorSpace` "display-p3" embeds `core/imaging/IccProfile.h`'s `BuildDisplayP3Profile()`. Bound as `magerie.imaging.encodeStraightRGBA8`; pinned by `js/tests/script-straight-encode.test.tsx`.

### `PngEncoder.h`
Free functions `EncodeRGBAToPng()`, `EncodeStraightRGBAToPng()` (straight samples written as given, an iCCP chunk when given a profile: `StraightEncode.h`, design v2) and `EncodeRGBAToJpeg()` (JPEG drops alpha; used for compact MCP previews). PNG is one encoder in core, `PngEncoder.cpp`, so both platforms write the same bytes: RGB when opaque, straight alpha otherwise, an adaptive filter per row, libdeflate (vendored in `libdeflate/`, MIT, its `COPYING` beside it; the decompress half too, for `core/mesh`'s `.mmesh`) at level 3, and an sRGB chunk. JPEG is per platform: `platform/apple/shared/AppleJpegEncoder.mm` (AppKit) and `platform/windows/WindowsJpegEncoder.cpp` (WIC).

### `ColorPaletteExtract.h` / `ColorPaletteExtract.cpp`
`extractColorPalette`: k-means in OKLCH from a deterministic start, maximin weighted by colour population, so the same image always gives the same palette on every platform (#908) (native port of `js/src/nodes/filters/colorPalette/kmeans.ts`; `PaletteSortMode` orders the result), reached through `TextureRegistry` by the color-palette node.

## Coordinate System

- Origin: Top-left corner of window
- Units: Pixels (accounting for display scale factor)
- All rects use absolute screen coordinates
