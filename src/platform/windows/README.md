# Windows Platform Implementation

Win32-native implementation of Magerie. **Status: full parity.**
`#160` closed 2026-05-18; the suite is 100% green on Windows, verified by local
`.\test.ps1` runs (there is deliberately no CI). Every `IRenderer` op runs an
HLSL compute kernel, byte-exact with the Mac baselines: the #162 campaigns
closed the `Apply*` / `Generate*` / `BrushStamp*` set, `ApplyFloodFillRandomGrayscale`
landed under #443, and the three ops the naming missed (`BrushSmudge`,
`ApplySharpen`, `ResizeTexture`) were ported under #503 on 2026-07-27. CPU
paths remain only as documented fallbacks for non-UAV-capable / BGRA8 bitmaps.
Clipboard, Dialogs, HTTP, WebSocket are runtime-verified on hardware (#161);
video export and the Terminal node (ConPTY) are live.

`docs/windows-notes.md` has the bug stories and measurements behind the rules
here. Read the section that fits before you change something.

## Files

| File | Backing API |
|------|-------------|
| `WinMain.cpp` | Startup and shutdown, `WindowProc` routing to the units below, App wiring, `--test` mode |
| `D2DRenderer.{cpp,h}` | Direct2D + D3D11 compute (HLSL kernels through `RunCompute`; `CompileAndRunShader` for node kernels and Shader node programs, whose HLSL is emitted in JS) |
| `D2DRenderer+<Op>.cpp`, `D2DRendererInternal.h` | Ops split out of `D2DRenderer.cpp` (#190), one per file, sharing the internal header (the shape: `src/core/renderer/README.md`, "Splitting a renderer op out"). `D2DRenderer+Gradient.cpp`: `csGenerateGradient` and `GenerateGradientTexture`. `D2DRenderer+Checker.cpp`: `FillCheckerRect`, an Image's transparency checker as a 2x2 tile bitmap brush, wrapped, nearest neighbour (#1274). `D2DRenderer+TexturedQuad.cpp`: `DrawTintedBitmap`, an Image's tint and luminanceAsAlpha as a ColorMatrix (#986). `D2DRenderer+Glow.cpp`: the glow's distance field (`DrawGlowSDF`, #601). `D2DRenderer+ImageProbe.cpp`: `ProbeImageSize`, an image file's size from the WIC frame with no pixels copied (#1084: a drop sizes its node). `D2DRenderer+StoredImage.cpp`: `DecodeStoredImage`, a picture file's pixels as stored (a WIC converter to 32bppRGBA or 64bppRGBA, no colour context applied; orientation from the photo metadata), the twin of `MetalRenderer+StoredImage.mm`. `D2DRenderer+Target.cpp`: the frame target, a window's swap chain or a headless host's offscreen texture (`InitializeOffscreen`). `D2DRenderer+FloatUpload.cpp`: `CreateTextureFromRGBAFloats`, an R32G32B32A32_FLOAT `AllocComputeBitmap` filled from floats in memory (the mesh's bake data). `D2DRenderer+Memory.cpp`: what the GPU holds. `ReleaseTexture`, which flushes the immediate context past 256 MB released since the last Present, so a frameless loop of released textures frees as it goes (D3D11 destroys one only once the work queued before it is submitted, #1277), and `TrimReleased`, the mesh pass's deadline trim, which gives what it frees back to the system at once (ClearState, Flush, `IDXGIDevice3::Trim`: the driver keeps freed memory counted to the process until a Trim); and `GPUBytesAllocatedForTests`, this process's dedicated video memory in use (QueryVideoMemoryInfo, local segment), for the tests that bound a leak (#1276). `D2DRenderer+Readback.cpp`: the async readback (#766), a pooled staging texture read in place while mapped (#1141). `D2DRenderer+Resize.cpp`: `ResizeTexture` (a bilinear / box kernel, a CPU fallback for a source it cannot read) and `ResizeAndReadTexture`, the Color Palette's small read (#891). `D2DRenderer+Scatter.cpp`: `ApplyScatter` and `ApplyParticles`, the instance compositors, each culling its list per 16x16 tile (#1146); Scatter's tiles read each copy's box from `csScatterBounds`, which runs the keep mask once a copy. `D2DRenderer+BlurShaders.cpp`: `kSeparableBlurHLSL`, `kBlurResampleHLSL` and `kBlurTiledHLSL`, the Blur's kernels (a large radius boxes down, blurs small and comes back by a cubic B-spline; the separable passes are staged per 64 x 2 group, 4 outputs a thread, `core/renderer/BlurPlan.h`; Metal's in-place second pass has no twin here, since cs_5_0 loads no float4 from a UAV), and `RunBlurTiled`, the tiled pair's dispatch, out of `D2DRenderer.cpp` at its size cap; `ApplyBlur` stays there. `D2DRenderer+Histogram.cpp`: `ComputeHistogram`, the 256 bins read back through a staging buffer (#508), `BeginHistogram` / `PollHistogram`, the same copy behind an event query, mapped with `DO_NOT_WAIT` (#1308), and `ComputeHistogramRange`, the same counts turned into Auto Levels' 2x1 stats texture by a second pass, nothing mapped (#1305). `D2DRenderer+Label.cpp`: `LabelComponents`, Flood Fill's region labels, a union-find over a structured parent buffer (init and unite on u0, the write through `RunCompute`), three passes at any size and shape, nothing mapped; init unites each 16x16 block in groupshared memory, so unite works only across block borders. `D2DRenderer+KeyRegions.cpp`: `ApplyKeyRegions`, the three Flood Fill to ... nodes' op (#1306), the twin of `MetalRenderer+KeyRegions.mm`: a structured-buffer hash table, 64-bit sums as uint2 (SM5 has no 64-bit ints), four dispatches, nothing mapped. `D2DRenderer+Mesh.cpp`: `RenderMeshView`, the mesh view pass (the spec: `src/core/MeshView.h`), the twin of `MetalRenderer+Mesh.mm`: VS+PS stages compiled on first use from one HLSL string (`kMeshViewHLSL`, in `D2DRenderer+MeshShaders.cpp`, out of the pass's file at its size cap), surfaces against a D32_FLOAT depth target with back faces culled, instanced butt-ended line quads and round-join discs, at 2x then box-filtered into a premultiplied RGBA8 `AllocComputeBitmap` (+1, the caller registers it). Numbered inks (`MeshInk` in `MeshView.h`) pick each line, join and face tint's colour and width. `RenderMeshViewReusing` (the 3D editor's viewport) draws into the caller's bitmap when its size matches and keeps the supersample and depth targets between passes. Each is freed 60 frames after the last pass that drew into it (`TrimMeshTargets`, at BeginFrame), and one a pass with more output pixels than the window drew into goes a second after the last such pass, on the renderer's deadline (`NextDeadline` / `ServiceDeadline`), and that trim gives the memory back at once (`TrimReleased`), since no frame may follow and the driver keeps freed memory counted to the process (#1279, Metal's rule). `MeshTargetBytesForTests` counts the kept pair. The depth target is typeless (D32 view for the surfaces and lines, R32 view for the joins): the joins draw with no depth target, each kept or dropped whole by its centre's depth, read in its VS. The ground grid (`MeshDrawList.ground`) draws first, with the line shaders and no depth test or write, so the surfaces cover it. Its own textures on the immediate context under D2D's lock, never D2D's target |
| `DirectWriteEngine.{cpp,h}` | DirectWrite text engine (cap-mass-centred geometry, matches CoreText) |
| `DirectWriteLayoutCache.{cpp,h}` | The engine's built-layout cache (#1321): every built `IDWriteTextLayout`, drawn again while its key holds; 4 MB LRU; `MAGERIE_NO_TEXT_LAYOUT_CACHE=1` turns it off |
| `WindowsFileSystem.{cpp,h}` | Win32 + `ReadDirectoryChangesW` watching |
| `WindowsFileSystem+Watch.cpp` | `Watch` / `Unwatch`: one `ReadDirectoryChangesW` per watched folder, re-armed by the watch worker thread, out of `WindowsFileSystem.cpp` at its size cap |
| `WindowsFileSystem+Links.cpp` | `ReadLink`: what a symbolic link or a junction names, from its reparse point (`FSCTL_GET_REPARSE_POINT`), there or not, so the path policy judges a link that leads nowhere by where it would lead. `JunctionForTests`: a junction (`FSCTL_SET_REPARSE_POINT`), which needs no privilege, for the folder-link tests |
| `WicFactory.{cpp,h}` | `ThreadWicFactory()`: the per-thread WIC factory every WIC user goes through (joins a COM apartment first when the thread has none); `SRGBSourceForFrame`, the sRGB step every WIC decoder takes (#790); `WicOrientationOf` and `OrientedWicSource`, a photo's EXIF orientation, which every import, the size probe and the straight decode apply, as the Mac does (#1372) |
| `WindowsAnimatedImage.{cpp,h}` | `DecodeAnimatedImage`: an imported image's frames (#518): animated WebP (libwebp) and APNG (#922 M2), then GIF and the other WIC containers, as whole premultiplied canvases |
| `WindowsJpegEncoder.cpp` | `EncodeRGBAToJpeg` via WIC (PNG is encoded in core: `src/core/renderer/PngEncoder.cpp`) |
| `WindowsClipboard.{h,cpp}` | `IClipboard`: `OpenClipboard`, WIC for image conversion, `GetClipboardSequenceNumber` |
| `WindowsCommandPath.{h,cpp}` | The magerie command on the user PATH: `HKCU` `Environment` Path read and written (type kept), `WM_SETTINGCHANGE`; called by the Velopack install / update / uninstall hooks in `WinMain` and the Steam first launch (once, a marker). Planner: `core/os/CommandPath.h` |
| `WindowsCloseFlow.{cpp,h}` | Save-on-close by hand (#330): a dirty document's close asks Save / Don't Save / Cancel and closes once the Save completes; a dirty session end is vetoed with a shutdown-block reason (#331) |
| `WindowsDialogProvider.cpp` | `MessageBoxW`, `IFileOpenDialog` / `IFileSaveDialog`, `ShellExecuteW` |
| `WindowsEyedropper.{cpp,h}` | The screen colour sampler behind `ShowEyedropper`: a layered overlay over the virtual desktop takes the click, a loupe follows the cursor, `BitBlt` off the screen DC reads the pixel |
| `WindowsHeadlessHost.{cpp,h}` | `--headless` outside `--test`: the App with no HWND on `D2DRenderer`'s offscreen target, the Mac host's pass and clock on thread messages, the named quit event `Local\MagerieQuit-<pid>` (the launcher's `stop`) and Ctrl+C / console close as a clean quit. Under `--parent-pipe`, stdin is the launcher's pipe, read on a thread of its own from before the App starts: EOF quits, a quit not finished 15 s later ends the process, and a `detach` line ends the watch (section 12) |
| `WindowsFrameLoop.{cpp,h}` | The main loop: frames only for drawing, paced on the DWM vblank grid behind the frame-latency waitable; the vsync source and the display's sleep and wake; the timer clock with no vsync; the wake event; `MAGERIE_FRAME_LOG` / `FRAME_DIAG` / `PRESENT_LOG` |
| `WindowsKeyboard.{cpp,h}` | The keyboard into the app: key and `WM_CHAR` messages to one `KeyboardEvent` per keystroke (#767), IMM32 composition into `TextInputElement` (#168), the fixed File / debug chords (the File ones are the native menu command list, #922 H9), held keys released on focus loss |
| `WindowsPointer.{cpp,h}` | Pointer input into the app: the mouse (device-rate trail #395, wheel scroll-else-zoom), Windows Ink pens through `WM_POINTER*` (#397), Wintab pens (#898), in-stroke spike rejection (#564), the mouse swallowed while a pen is down, and the fake pen the suite drives |
| `WindowsTestInput.h` | The `WM_MAGERIE_TEST_INPUT` protocol (#767): message id and ops the suite sends through `magerie._sendNativeMessageForTests` |
| `WindowsTestLog.{cpp,h}` | Test mode's log: CRT and iostream channels into one file, one write position, unbuffered (#663); the crash tracer that writes `__MAGERIE_CRASH__` and a stack into it (#308), and a minidump into `MAGERIE_CRASH_DUMP_DIR` when that is set (#1163). Outside --test, the session log (#1079): a launch nobody redirected and not from `.\run.ps1` (`MAGERIE_STDERR_TO_CONSOLE=1`) writes the same capture to `<session>\logs\<pid>.log`, earlier runs pruned (`core/runtime/SessionLog.h`), named by `MAGERIE_SESSION_LOG` |
| `WindowsStdioDrain.{cpp,h}` | No console or pipe write on the UI thread (#914): stdout and stderr that reach a pipe, or the console `.\run.ps1` attaches, write into a pipe of our own; a reader thread queues it (1 MB, overflow dropped and counted) and a writer thread forwards it, then says `[stdio] dropped N bytes`. A file is kept as it is. Golden path step 12 pins it |
| `WindowsWindow.{cpp,h}` | The main window: class and creation, the 1280x800 logical fit (exact under `--test`), custom chrome (`WM_NCCALCSIZE` / `WM_NCHITTEST`, the JS titlebar's window buttons), DPI icons, Win 11 round corners, the cursor (styles, the brush ring's RGBA cursor, the test probe), Explorer file drops. Under `--test` the window is hidden from the compositor unless a test shows it (`TestWindowRequest`, `MAGERIE_TEST_WINDOW`); a dev build's normal run that names `MAGERIE_TEST_WINDOW` (the golden path's launches) is placed the same way, its MessageBox dialogs hidden too. Each placed run says at its first present how much of the window is on a screen with nothing above it, and after 120 presents whether DXGI's frame statistics are live, as context (`NoteTestWindowShown`, #1305); `test.ps1` fails a `visible` run short of all of it. `LetTestWindowBeCaptured`: the test window without its no-activate and tool styles while a capture item is made (Windows Graphics Capture refuses either, #1467) |
| `WindowsCursorImages.{cpp,h}` | The cursor styles' OS cursors (one map for the window and Record Mode's export), and a style's cursor as a premultiplied image at a scale, drawn over black and over white so the art's alpha comes out (#1135) |
| `WindowsWindowVideo.{cpp,h}` | Record Mode's export (`core/record/WindowVideo.h`): Windows.Graphics.Capture on the app's own window (no OS cursor, no border) into a Media Foundation sink writer, H.264 on the GPU's encoder plus AAC, one serial queue thread; the frames placed on the take's clock (`TakeFrameClock`), the sound joined at the holds (`TakeSoundJoin`). A window it cannot capture refuses with a message. Measured on a 37.6 s take at 2560x1600, every frame new: 37.600 s, 2256 frames at 60 fps, none dropped, NVIDIA's encoder, about 0.035 ms of CPU a frame (`[export-win]` on stderr) |
| `WindowsWindowVideoFrames.{cpp,h}` | The export's frames on its own D3D11 device: a captured BGRA frame into one of eight NV12 slots (the video processor, BT.709 studio range, fit to the video's size), each slot held until the encoder is done with it |
| `WindowsAppSound.{cpp,h}` | The app's own sound for the export: WASAPI process loopback on this process tree (Windows 11 or Server 2022; elsewhere the video has no sound and says so), stamped on the QPC clock the capture's frames carry, silence filled in while the app plays nothing |
| `WebView2DataDir.{cpp,h}` | The user-data folder of each WebView2 environment (the video players', the Webpage renderer's): one per use under `%TEMP%`, and per run under `--test` (`Magerie-test-webview2\<pid>-<name>`, dead runs' folders swept); the Webpage renderer's is per process in the app too, as its browser arguments name its proxy's port |
| `WintabInput.{cpp,h}` | Wintab pens (#898): a driver with Windows Ink off sends the pen only as Wintab packets plus synthesized mouse. Loads the driver's `wintab32.dll` from System32, opens a system context and decodes packets (pressure, tilt, buttons, the eraser end's `TPS_INVERT`) into screen-space samples. `WindowsPointer.cpp` turns them into pen events, swallows the driver's mouse messages while the pen is in range, and lets Windows Ink win (the first `WM_POINTER` pen message closes the context). Never loaded under `--test`, which drives a fake context. `MAGERIE_WINTAB_DIAG=<file>` logs every packet, proximity change and mouse decision |
| `WindowsDialogs.h` | `AnswerNextSavePanel`: the dev/test Save As answer (`magerie ui menu save-as`, the golden path) |
| `WindowsHTTPClient.cpp` | `PerformHTTPRequest` over WinHTTP (synchronous) |
| `WindowsWebSocketClient.cpp` | `IWebSocketClient` over WinHTTP `WinHttpWebSocket*` |
| `WindowsVideoEngine.cpp` | `IVideoEngine` on Media Foundation; ports `AppleVideoEngine.mm` behavior, all capabilities true. The engine class only; its parts are the `WindowsVideo*.cpp` files below (#819 item 6). Release builds all seven with `/GL` and links with `/LTCG` (`CMakeLists.txt`), so calls between them still inline: without it, export ran 3.6% slower |
| `WindowsVideoInternal.h` | What the video engine's files share, in `magerie::winvideo`: the shared types and the functions one file defines and another calls. Not a public header; each video file includes it first |
| `WindowsVideoPlacedAudio.h` | The engine's sound read by presentation time (`PlacedAudioReader`), on a thread that bounds each read (`BoundedAudioReads`, #1094). Included by `WindowsVideoInternal.h` |
| `WindowsVideoMedia.cpp` | Media Foundation reads: probe, decode, thumbnails, the filmstrip, the sequential frame reader, the in-flight MF worker count (#683) |
| `WindowsVideoComposition.cpp` | The descriptor through the shared core (`core/video/Descriptor.h`), adapted to `ClipSpec` / `AudioClipSpec` |
| `WindowsVideoAudioDecode.cpp` | Per-clip audio decode and resampling for the mix and the export |
| `WindowsVideoCompose.cpp` | The playback session's clock and picture: clip decode, compositing, transitions, `DecodeLoop` |
| `WindowsVideoLive.cpp` | The live frame service: a compositor thread asks main-thread JS for a filtered or transition frame, as bytes or as a shared texture |
| `WindowsVideoGpu.h/.cpp` | The GPU compositor (#1052): a session's lanes drawn on the video decode device, one draw per lane, into a frame the renderer shares (the Monitor), the encoder's surface (a movie export) or a readback (an image export) |
| `WindowsVideoShare.h/.cpp` | Frames the video device and the renderer's device both open (#1052 c): NT handle plus keyed mutex, so live filters, transitions and the Monitor's composites move between the devices with no CPU copy |
| `WindowsVideoAudioOut.cpp` | The session's sound: the mix-ahead thread, the WASAPI output thread, waveform peaks |
| `WindowsVideoExport.cpp` | Proxy transcode, composition export, the graph bake (frame export) |
| `WindowsVideoEngine.h` | Test-only output seams (#762): invalidate the open playback streams, hide the default output device (WinMain's `WM_MAGERIE_TEST_INPUT`) |
| `Mp4TrackTiming.{cpp,h}` | Reads from an MP4/MOV/M4A container what its sound and picture tracks skip and delay (edit list), and where the sound starts and ends (`iTunSMPB`), so the video engine trims the AAC priming and padding Media Foundation leaves in. What Media Foundation did with an edit list is read from its first stamp (`video/EditListStamps.h`, #1536): pictures go through `VideoReader` (`WindowsVideoInternal.h`), sound through `PlacedAudioReader` (`WindowsVideoPlacedAudio.h`), and nothing else reads a file by time |
| `WindowsInstances.{cpp,h}` | The other Magerie processes of this install (one per window): Restart to update asks them to close first, and a start beside one leaves a waiting update alone (#1512). One that hangs for 15 s, or a headless one (`magerie start` / `run`) with unsaved changes, stops the update with a message: Update.exe would kill both. A headless one with nothing unsaved is ended by it |
| `WindowsUpdater.{cpp,h}` | `IUpdater` over Velopack (`vendor/vpkc`), worker thread. Restart closes the windows through `RequestClose` (save question included); Update.exe starts as the process's last act. Not compiled in the Steam flavor |
| `ConPty.cpp` | `IPty` / `IPtyFactory` over ConPTY: the vendored `conpty.dll` when `vendor/conpty/` is present (pinned pseudoconsole, #561 P4), else the OS one; the board banner is printed by the shell, see `IPtyFactory::PrintsBoardBanner`; the spawn clears an inherited "ignore Ctrl+C" bit so ^C always reaches the shell (`core/terminal/README.md`) |
| `WindowsSpeechEngine.{h,cpp}` | Voice Notes' engine (`core/voice/StreamingSpeechEngine.h`) on this computer's parts: the mic picked, else the default one (WASAPI shared, event driven, 16 kHz mono; read only, never its volume or mute) and its privacy switches. Built only with `vendor/sherpa-onnx/` |
| `WindowsSpeechMics.{h,cpp}` | The connected mics for Voice Notes' list: name, default, virtual, muted, volume. Opens no stream |
| `WindowsSpeechDecoder.{h,cpp}` | sherpa-onnx's streaming recognizer as `ISpeechDecoder`. Its own file: `/EHs`, for ONNX Runtime's exceptions through `extern "C"` |
| `WindowsOnnxRuntime.{h,cpp}` | `IInferenceRuntime` (`core/inference/InferenceRuntime.h`), made by `MakeOnnxInferenceRuntime`: ONNX Runtime, DirectML EP first, CPU EP fallback (#355) |
| `Magerie.rc.in`, `resource.h` | Icon + VERSIONINFO (`ProductName`, which the Steam relay gate reads) |

## Build Requirements

- Visual Studio 2022 with the C++ workload
- Windows SDK (Direct2D, DirectWrite, WIC, WinHTTP, Media Foundation, Common Item Dialog)
- CMake 3.20+
- `scripts/fetch-onnxruntime.ps1` and `scripts/fetch-conpty.ps1` pull the ONNX Runtime + DirectML and conpty.dll payloads

## Linked Libraries

`CMakeLists.txt` links:

- `d3d11`, `d2d1`, `dxgi`, `dwrite`, `dxguid` - rendering + text (`dxguid`: D2D effect CLSIDs)
- `windowscodecs` - WIC (PNG/JPEG decode, clipboard image conversion)
- `winhttp` - HTTP client + WebSocket client
- `ole32`, `oleaut32`, `shell32`, `shlwapi`, `comctl32` - COM, file dialogs, shell helpers
- `winmm` (`timeBeginPeriod`), `dwmapi` (Win 11 rounded corners), `imm32` (IME composition)
- `mfplat`, `mfreadwrite`, `mfuuid` - Media Foundation video engine
- `mmdevapi` (process loopback activation), `windowsapp` (C++/WinRT: Windows.Graphics.Capture) - Record Mode's export
- `dbghelp` - test-mode crash tracer

## Architecture Notes

### DPI Awareness
Per-Monitor DPI Awareness V2. Renderer works in physical pixels; layout in
DIP (logical) coordinates. `WM_DPICHANGED` triggers a reflow and refreshes
the window icon.

### Message Loop
`WinMain.cpp` starts `RunFrameLoop` in `WindowsFrameLoop.cpp`. It processes messages and waits on `MsgWaitForMultipleObjectsEx` when idle. `App::MaybeCheckHotReload` checks for file changes at most once per second and defers checks during capture.

### MainThreadQueue Drain

The frame loop drains queued callbacks before update. `App::Update` and `App::Service` also call `MainThreadQueue::Drain()`.

### Test Mode
- `--test` flag parsed via `TestConfig::Parse`.
- stdout/stderr redirected to `magerie_test_output.txt` placed **next to the
  .exe** (not the cwd) so `test.ps1` can locate it deterministically.
- Test runner is `test.ps1`. See it for the parity flags with `test.sh`.

### COM
`CoInitializeEx(COINIT_APARTMENTTHREADED)` once in `WinMain`. Worker threads
that touch COM (file pickers, dialog COM panels) re-initialize per thread.
WIC users never call `CoCreateInstance` themselves: `ThreadWicFactory()`
(`WicFactory.h`) joins the calling thread to the MTA when it has no apartment.
A bare call on a TaskQueue worker worked only while some other thread held the
MTA open, so a fresh launch decoded every embedded image to nothing (Image
nodes white, then saved white). The video engine's own threads hold a
`ComMtaScope` for their Media Foundation work.

### Image colour on import
The four WIC decoders in `D2DRenderer.cpp` (`LoadImageFromFile/Data`,
`DecodeImageFromFile/Data`) convert a file tagged with a non-sRGB colour
context (a Display P3 or Adobe RGB ICC profile, EXIF colour space 2) to sRGB
(`SRGBSourceForFrame`, #790), as the Mac's sRGB decode bitmap does. A
matrix-shaper profile (nearly every RGB one) and EXIF Adobe RGB convert
in-house (`ConvertMatrixShaper`: tone curves, the profile's matrix and sRGB's
inverse, clipped like ColorSync's relative colorimetric); only a LUT-based or
CMYK profile goes through `IWICColorTransform`, which takes no rendering
intent and compresses out-of-gamut colour instead. Untagged files and sRGB
profiles keep their exact bytes.
The clipboard decode (`WindowsClipboard.cpp`) does not convert yet.

### Flavors
`MAGERIE_STEAM_BUILD` drops `WindowsUpdater.cpp` (Velopack) and reports
`buildFlavor` `"steam"`. It is a CMake option, see the root `CMakeLists.txt`.

## Adding a Native Subsystem

Pattern, mirroring the existing files:

1. Declare the cross-platform surface in `src/core/<area>/`.
2. Implement the Apple side in `src/platform/apple/shared/Apple<X>.{h,mm}`.
3. Implement the Windows side in `src/platform/windows/Windows<X>.{h,cpp}`.
4. Add the Windows source to `PLATFORM_SOURCES` in `CMakeLists.txt`.
5. Link any new Win32 libs in the Windows `target_link_libraries` block.
6. If async, marshal callbacks back to the main thread via
   `magerie::MainThreadQueue::Post`.
7. Add a kernel-parity fixture if it touches pixels (`js/tests/kernel-parity.test.tsx`).
