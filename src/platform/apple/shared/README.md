# Shared Apple Platform Code

AppKit-independent Apple code: the Metal renderer, the CoreText engine, and
the `Apple*` implementations of the `src/core` platform interfaces.

## Files

### `MetalRenderer.h` / `MetalRenderer.mm`
`IRenderer` implementation using Metal. The algorithmic reference for every
renderer op; `platform/windows/D2DRenderer.cpp` ports from it and must stay
byte-exact (`js/tests/kernel-parity.test.tsx`).

Ops split out of it (#190) live one per `MetalRenderer+<Op>.mm`, sharing
`MetalRendererInternal.h` (the shape: `core/renderer/README.md`, "Splitting a
renderer op out"). `MetalRenderer+Gradient.mm`: the `generateGradient` kernel
and `GenerateGradientTexture`. `MetalRenderer+ImageProbe.mm`: `ProbeImageSize`,
an image file's size from its header with no decode (#1084: a drop sizes its
node). `MetalRenderer+StoredImage.mm`: `DecodeStoredImage`, a picture file's
pixels as stored (ImageIO + vImage in the file's own colour space, straight,
8 or 16 bits) for `core/renderer/StraightDecode.cpp` (design v2). `MetalRenderer+FloatUpload.mm`: `CreateTextureFromRGBAFloats`, an RGBA32F
texture from floats in memory (the mesh's bake data). `MetalRenderer+Export.mm`: `ExportTextureToFile` (PNG, JPEG, TIFF, WebP,
EXR); a float texture goes to PNG, TIFF and WebP divided by alpha in float
(`core/renderer/StraightAlpha.h`); a straight texture (the Image Exporter's Alpha
pack, `straight` true) is written as it is. `MetalRenderer+Scatter.mm`: the `applyScatter`
kernel (the per-tile cull of #1146 and wrap), `scatterBounds` (each copy's cull box and keep-mask
test, once a copy before the composite) and `ApplyScatter`.
`MetalRenderer+Blur.mm`: `ApplyBlur` through the `blurTiled` kernel (the separable Gaussian staged per
64 x 2 group, 4 outputs a thread) into the output, then `blurTiledInPlace` on it (each group walks
whole lines, so no picture between the passes; tier 2 read-write formats), and past sigma 12
`ApplyBlurReduced` with the `blurDownsample` / `blurUpsample` kernels, its small blur in place too
(`core/renderer/BlurPlan.h`).
`MetalRenderer+Histogram.mm`: the `computeHistogram256` kernel and `ComputeHistogram`,
which reads the 256 bins back (#508), `BeginHistogram` / `PollHistogram`, the same pass
delivered through the registry on a later frame (#1308; Begin still waits on the Mac, measured beside it), and `histogramRangeBins` + `histogramRangeStats` with
`ComputeHistogramRange`, Auto Levels' stats texture with no wait (#1305).
`MetalRenderer+Label.mm`: `LabelComponents`, Flood Fill's region labels, a union-find
with atomic-min hooking in three dispatches at any size and shape, with no wait: each 16x16
block united in threadgroup memory first, then only across block borders.
`MetalRenderer+KeyRegions.mm`: `ApplyKeyRegions`, the three Flood Fill to ... nodes' op (#1306):
a 65,536-slot hash table of region stats, four dispatches in one encoder, with no wait.
`MetalRenderer+Offscreen.mm`: a renderer made with no view (the headless app)
draws into a texture it owns, the drawable's format and size. Also a frame copied
on the GPU with no wait: into an encoder's buffer (`CaptureNextFrame`), or a part of
it for a worker to read (`ReadNextFrame`, `magerie.window.pictureRegionLater`).
`MetalRenderer+Checker.mm`: `FillCheckerRect`, an Image's transparency checker
as one quad in the gradient batch with no texture (#1274), and
`GenerateCheckerboardTexture` (`gpu.createCheckerboardTexture`).
`MetalRenderer+Memory.mm`: `GPUBytesAllocatedForTests`, the device's
currentAllocatedSize, for the tests that bound a leak (#1276).
`MetalRenderer+Mesh.mm`: `RenderMeshView`, the mesh view pass (the spec:
`src/core/MeshView.h`). It keeps its depth and supersample targets for the
next pass at the same size. Each is freed 60 frames after the last pass that
drew into it (`TrimMeshTargets`, at BeginFrame), and one a pass with more
output pixels than the window drew into goes a second after the last such pass,
on the renderer's deadline (`NextDeadline` / `ServiceDeadline`, which
`App::NextDeadline` and `App::Service` answer): an idle session runs no
frames to trim them, and renders back to back keep their pair (#1279).

**Rendering Approach**: Vertex-based 2D rendering
- Accumulates vertices and indices during frame
- Batched geometry; separate batches for SDF (rounded) / gradient / plain
  quads. Flush before switching batch types or z-order breaks.
- Uses triangle primitives for all shapes

**Key Components**:
- `MTLDevice` - GPU device
- `MTLCommandQueue` - Command submission
- `MTLRenderPipelineState` - Shader pipeline
- `CAMetalLayer` - Drawable surface
- `MetalBufferPool` - reusable `MTLBuffer`s for vertex/index uploads

**Drawing Implementation**:
- `AddQuad()` - 4 vertices, 2 triangles
- `AddRoundedRect()` - Center quad + 4 edge rects + 4 corner arcs
- `AddArc()` - Fan of triangles from center

**Compute**: the `Apply*` / `Generate*` / `BrushStamp*` / `BrushSmudge` /
`ResizeTexture` ops and `CompileAndRunShader` (node kernels and Shader node programs) run as Metal
compute kernels. Never add a readback + CPU loop on the happy path. Every pipeline
comes from `MetalKernels::Make` and every dispatch goes through `MetalComputePass`
(`MetalCompute.h`, gated by `scripts/check-metal-dispatch.mjs`).

**When an op waits for the GPU** (#272): only when a CPU read follows: ReadTextureData, the histogram and key-stats tables, CommitComputeBatch, the EndFrame readback. Every other op encodes into the thread's open compute batch when one is open (`OpCommandBuffer`; a buffer of its own committed while the batch is open would run ahead of the writes it reads, #945), else commits its own buffer with `CommitWithoutWait`: no `waitUntilCompleted`, a GPU fault logged. The queue is in-order and hazard-tracked, and a buffer keeps its textures alive until it completes. A wait there blocks the caller (a JS executor runs on the main thread) on all the GPU work queued ahead. Done: `CompileAndRunShader`, `ResizeTexture`, `RotateTexture90` (#503), `ApplyColorAdjust`, `ApplyBlur`, `ApplyScatter` (#1309; the split files reach both helpers through `MetalRendererInternal.h`). The rest of the `Apply*` / `Generate*` ops still wait (#272), and `gpu-op-no-wait.test.tsx` pins the done ones.

**Compositing Layers** (group opacity):
- `PushCompositingLayer(opacity, bounds)` / `PopCompositingLayer()` - renders subtree to an offscreen MSAA texture at full opacity, then composites the resolved texture back at the group opacity
- **Texture pool**: `CompositingTextureSet` (MSAA color + resolve + stencil) managed in a `std::list` pool (`_compositingPool`). Sizes rounded up to 64px multiples for cache hits. Idle entries purged after 3 frames.
- **State save/restore**: `CompositingLayerState` (`_compositingStack`) saves and restores render targets, clip stacks, stencil state, transform, and opacity. Supports nesting.
- **Transform offset trick**: Composes `Translate(-screenBounds.x, -screenBounds.y)` into `_currentTransform` so all existing vertex submission code works unchanged on the smaller offscreen target.
- **Explicit clear**: Offscreen MSAA textures are `MTLStorageModePrivate` (undefined initial content), so each compositing layer begins with a clear-to-transparent render pass.

**Coordinate Transform**:
```metal
float2 clipPos = (pixelPos / viewportSize) * 2.0 - 1.0;
clipPos.y = -clipPos.y;  // Flip Y for Metal's coordinate system
```

### `CoreTextEngine.h` / `CoreTextEngine.mm`
`ITextEngine` implementation using CoreText. Text geometry is cap-mass
centred (spec in `CoreTextEngine.mm` ~227-302); do not reintroduce ascent-top or CSS
half-leading math.

- **Measure**: `CTFramesetterCreateWithAttributedString` +
  `CTFramesetterSuggestFrameSizeWithConstraints`
- **Draw**: fast path through the SDF `GlyphAtlas`; fallback rasterizes with
  `CTFrameDraw` / `CTLineDraw` into a `CGBitmapContext`, uploads an
  `MTLTexture`, and calls `renderer.DrawTexturedQuad`. Strikethrough is drawn
  manually (CoreText has no attribute for it).
- **Font cache** (`_fontCache`): `CTFontRef` by (family, size, weight);
  `FontWeight` maps to CoreText weight values.
- **Texture cache**: rasterized runs keyed by (text, font, size, weight,
  maxWidth, numberOfLines, overflow).
- **Aligned lines**: a centred or right-aligned line that fits draws through
  the single-line path at its flush offset; only a wrapping line goes through
  the framesetter.
- **Font registry** (`CoreTextFonts.mm`): `RegisterFont` and
  `GetAvailableSystemFonts`, the font picker's family list.
- **Text textures** (`CoreTextTextures.mm`): the LRU of rasterized fallback
  text, 512 entries and 32 MB. Over the bytes it drops only what the last two
  frames did not draw, so text on screen is never rasterized twice.
- **Atlas lines** (`CoreTextAtlasLine.mm`): `DrawViaGlyphAtlas`, and the
  shaped-line cache (#1116): a single-line atlas draw keeps its glyphs, run
  fonts and positions per (text, style, width), so a frame that redraws the
  line emits its quads without shaping it. 4 MB LRU; a font-scale change
  clears it. Large text (#1508) rasterizes for the size it shows at, in
  halving steps, and only the letters in the drawn area.

### Other shared files

| File | Purpose |
|------|---------|
| `GlyphAtlas.{h,mm}` | SDF glyph atlas (`GlyphKey` → `PackedGlyph`, paged `AtlasPage`s) backing the CoreText fast path. An evicted page gets a new texture: earlier quads of the same frame still draw from the old one |
| `MetalBufferPool.{h,mm}` | Reusable `MTLBuffer` pool for vertex/index uploads |
| `MetalCompute.{h,mm}` | The one compute path (#934): pipelines made with their buffer arguments reflected; a dispatch whose kernel reads a buffer bound short or not at all, or writes one bound as bytes, is refused and logged `[compute-cb]` once per kernel, which fails a test run |
| `AppleStrings.h` | `NSStringFromUTF8` (never nil: invalid UTF-8 becomes U+FFFD) and `SanitizeUTF8`. Use it wherever a `std::string` becomes an NSString for text: `stringWithUTF8String:` returns nil on a cut multi-byte character, and the throw that follows once stopped the frame loop |
| `AppleAppIdentity.h` | Display name read from `CFBundleName`; the one accessor for user-visible naming (#604) |
| `AppleClipboard.{h,mm}` | `IClipboard` over NSPasteboard (text + image) |
| `AppleDialogProvider.mm` | `DialogProvider` (NSAlert, NSOpenPanel/NSSavePanel, `NSColorSampler` eyedropper, openUrl) |
| `AppleForeignWindowWatch.{h,mm}` | Under `--test`: every sheet, panel or app-modal window the app shows without the provider (NSDocument, AppKit), for `TakeForeignWindowsForTests`; an app-modal one is aborted when found |
| `AppleFileSystem.{h,mm}` | `IFileSystem` (POSIX + FSEvents watching; rename fires two events, the batcher debounces) |
| `AppleHTTPClient.mm` | `PerformHTTPRequest` via NSURLSession |
| `AppleWebSocketClient.mm` | `IWebSocketClient` via `NSURLSessionWebSocketTask` |
| `AppleJpegEncoder.mm` | `EncodeRGBAToJpeg` via `NSBitmapImageRep` (PNG is encoded in core: `src/core/renderer/PngEncoder.cpp`) |
| `AppleVideoEngine.mm` | `IVideoEngine` on AVFoundation (proxies, thumbnails, playback sessions, export). Reference implementation for the Windows Media Foundation port |
| `AppleVideoFrameReader.h` / `.mm` | The sequential frame reader (#440) a bake reads a video through: forward-only AVAssetReader decodes, one at a time per reader on its own queue, each bounded (#1091), and the reason a reader that hit the bound or was failed by the system (#1494) gives. `AppleVideoEngine` keeps the readers by id |
| `AppleVideoLiveFrames.h` / `.mm` | The live frame service (#419 V3a): the compositor's render thread asks main-thread JS for a filtered frame or a custom transition's blend and waits for it; the request map, the source-frame wrap, completion, and the miss record the degrade surfacing reads. `AppleVideoEngine` wires it and answers |
| `AppleVideoInternal.h` | Private to the video engine: the composition tracks adapted from the shared core's lowered descriptor and the built composition (`ParseDescriptor`, `BuildComposition`) and the session texture upload, shared by playback, export and live serve (#762) |
| `AppleVideoTrace.h` | The per-frame video stage trace, off unless `MAGERIE_VIDEO_TRACE` is set (`MAGERIE_VIDEO_STAGE`): compositor asked / rendered / finished, live filter ask and answer, playback reader delivered, shown. `scripts/analyze-video-trace.mjs` reads it (#762) |
| `AppleAudioOutput.h` / `.mm` | The output device a session plays on: the device a UID names (`OutputDevice`), how far ahead of it a start goes (`StartLeadSec`: Core Audio's latency plus the renderer's measured 90 ms), and the app's own silent output on it (`OwnOutput`, `SilentOutput`, on `OwnOutputQueue`), which `AppleOwnedPlayback` runs so a start is heard on time (#904) |
| `AppleOwnedPlayback.h` / `.mm` | Playback sessions that own their output (#762), the only Mac playback path (it replaced the AVPlayer one): an `AVAssetReader` per loop pass decodes the composition a few frames ahead of the session's own clock (an `AVSampleBufferRenderSynchronizer` timebase that runs on across passes), and `Tick` shows the frame for it. Sound: the composition's audio mix, read at the sources' own rate into an `AVSampleBufferAudioRenderer` on that synchronizer; a start ramps in and the clock goes one output latency ahead (`StartLeadSec`, `AppleAudioOutput`), once the session's own silent output runs on the device (#904: until then a Bluetooth headset heard a start 0.23-0.49 s late); that output runs while the session plays and 10 s after a pause. A headless Magerie opens neither (`SoundOutputAllowed`): its sessions play as sessions with no sound do. A session that has never drawn a frame also waits for its first frame, at most 2 s from its create, so a clip played as it opens starts picture and sound together (#1043). `AppleVideoEngine` routes every session call here |
| `AppleOwnedVideoFeed.h` / `.mm` | The picture of an owned playback session: the composition's composed frames read on the session's queue, stamped on the timeline, a few ahead of its clock. A reader the system fails is made again where it stood, three tries in all, then the feed says why (#1476) |
| `AppleOwnedAudioFeed.h` / `.mm` | The sound of an owned playback session: the composition's audio mix read as float PCM on the session's audio queue, stamped on the timeline and ramped in at a start (`AudioFeed`, `PumpAudio`, `ArmAudio`), into its `AVSampleBufferAudioRenderer` |
| `AppleOwnedClockSound.h` / `.mm` | A session's sound pulled for the playback clock override (Headless H3): its composition's audio mix read at 48 kHz stereo from its clock anchor, kept across steps, mixed into a headless export's track (`OwnedPlayback::MixClockSound`) |
| `AppleUpdater.{h,mm}` | `IUpdater` wrapping Sparkle 2 (`SPUUpdaterDelegate` → C++ state machine). Not compiled in the Steam flavor |
| `PosixPty.cpp` | `IPty` / `IPtyFactory` via `forkpty` for the Terminal node (#561); signals its shell only while it has not reaped it, under one lock with the reap (#1286) |
| `CoreMLRuntime.{h,mm}` | `IInferenceRuntime` over native CoreML (`core/inference/InferenceRuntime.h`), made by `MakeCoreMLInferenceRuntime`; the only AI in the product is on-device |
| `PenLatency.{h,mm}` | Pen-to-screen delay, off unless `MAGERIE_PEN_LATENCY` is set: see [Pen-to-screen delay](#pen-to-screen-delay). The numbers and the line: `core/runtime/PenLatencyStats.{h,cpp}`, pinned by `js/tests/pen-latency-line.test.tsx` |

## Pen-to-screen delay

`MAGERIE_PEN_LATENCY=1` measures how long a pointer move takes to reach the screen, and changes nothing. Off, it costs one null check per pointer event and one flag check per frame.

How it measures:

- **Events.** `App::OnPointerEvent` stamps a press and each move with a button held (`App::TakePointerArrivals`, host time).
- **Frames.** Each frame-loop pass that renders takes the moves since the last rendered frame (`MetalView` `renderFrame`). It follows the newest of them through the window frame's commit (`MetalRenderer::EndFrame`), its `GPUEndTime` and its drawable's `presentedTime`.
- **What "shown" means.** A move counts as shown in the first frame built after it. A move whose result lands later (a pipeline that runs over several frames) is shown sooner here than the person sees it, so the numbers are a floor.

Lines on stderr: one per second of a gesture (a press to its release) and two when the gesture ends.

```
[pen-lat] g=3 t=1 frames=118 shown=116 samples=116 dropped=2 pending=0 fps=118.4 missed=1 hitches=0 delay med=29.6 p90=31.0 max=32.1 oldest med=32.9 p90=34.6 max=36.0 | wait med=2.1 p90=3.2 build med=1.7 p90=2.0 gpu med=3.5 p90=5.7 max=7.1 show med=22.4 p90=23.8 | os n=0 med=0.0 p90=0.0
[pen-lat] g=3 end 4.0 s first 1 s: frames=...
[pen-lat] g=3 end rest: frames=...
```

Fields:

- `g`: the gesture's number. `t`: the second of it, by when the frame's build began (`t=1` is the first second).
- `frames`: frames built in that second. `shown`: those on screen. `samples`: those that showed at least one new move. `dropped`: samples whose drawable never showed (`presentedTime` 0). `pending`: samples whose drawable had not reported yet when the line printed (0 in a healthy run).
- `fps`: shown frames per second, from their `presentedTime`s. `missed`: gaps between two shown frames of 1.5 refreshes or more (a refresh showed the frame before again). `hitches`: gaps over 2.5 refreshes, a frame more than two refreshes late. A gap across two lines is in neither.
- `delay`: the newest move a frame shows, to that frame on screen (ms). `oldest`: the same from the oldest move it shows, the worst a move waited.
- The split of `delay`, which sums to it (medians are taken per part, so theirs add up only roughly):
  - `wait`: the move to the frame-loop pass that builds it.
  - `build`: that pass's start (App::Update, then App::Render) to the commit.
  - `gpu`: the commit to the GPU end; `max` is the slowest frame's.
  - `show`: the GPU end to the screen (the queued drawables and the display's scanout).
- `os`: a real device's event `timestamp` to its arrival in `OnPointerEvent`, the OS's queue. It is 0 for injected test input, which carries no OS time.

**The window must be seen.** An occluded window is never composited, so every sample reports `dropped` and the gesture ends with a `no frame showed: ... visible=0` line. A `--test` window opens behind the app in front. `MAGERIE_PEN_LATENCY=front` orders the window above the other apps at each press, without activating the app (no key focus taken); use it only on a Mac nobody is using.

The fields and the split are pinned through `magerie._penLatencyLineForTests` (`js/tests/pen-latency-line.test.tsx`); a field added to the line goes in that test. Read the largest part of the split first: it is the only one worth an experiment. With a test driver, a press and release per stroke gives one gesture per stroke.
