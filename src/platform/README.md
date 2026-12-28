# Platform Implementations

Platform-specific code for each target operating system. Cross-platform
interfaces live in `src/core/`; each subdirectory here implements one
platform's flavor of those interfaces. `apple/` is the reference: when adding
an interface method, write the Mac version first and port it to Windows.

## Current Platforms

### `apple/`
macOS (the `shared/` vs `macos/` split keeps the AppKit-free code portable).
- Metal GPU rendering + compute kernels
- CoreText text engine + SDF glyph atlas
- Cocoa windowing, NSDocument-based document model, Sparkle updater

### `windows/`
Windows, at **full parity** (suite 100% green via `.\test.ps1`; no CI).
- Direct2D / D3D11 rendering, every renderer op on HLSL compute
- DirectWrite text engine, Win32 custom chrome, Velopack updater
- The bug stories and measurements behind its rules: `docs/windows-notes.md`

No other platform is planned.

## Platform Interface Contract

Each platform must implement these, and hand the process-wide ones to
`InstallPlatformServices` (`core/runtime/PlatformServices.h`) once, before any
window or `App`:

1. **Implement `IRenderer`** (`core/renderer/IRenderer.h`)
2. **Implement `ITextEngine`** (`core/renderer/ITextEngine.h`)
3. **Implement `IFileSystem`** (`core/fs/FileSystem.h`)
4. **Implement `DialogProvider`** (`core/dialogs/DialogProvider.h`)
5. **Implement `IWebSocketClient`** factory (`core/websocket/WebSocketClient.h`)
6. **Implement `IClipboard`** (`core/clipboard/Clipboard.h`)
7. **Implement free function `PerformHTTPRequest`** (`core/http/HTTPClient.h`)
8. **Implement `EncodeRGBAToJpeg`**. `core/renderer/PngEncoder.cpp` provides `EncodeRGBAToPng` on both platforms.
9. **Implement `IVideoEngine`** (`core/video/IVideoEngine.h`)
10. **Implement `IUpdater`** (`core/updater/Updater.h`; `NullUpdater` in tests and the Steam flavor)
11. **Implement `IPty` + `IPtyFactory`** (`core/terminal/Pty.h`) for the Terminal node
12. **Implement the inference runtime** (`IInferenceRuntime` in `core/inference/InferenceRuntime.h`, installed with the platform services: CoreML on Apple, ONNX Runtime + DirectML on Windows)
13. **Implement `IWebpageRenderer`** (`core/webpage/WebpageRenderer.h`) and `IWebVideoPlayer` (`core/webvideo/WebVideoPlayer.h`) for the Webpage node
14. **Provide Voice Notes' `ISpeechEngine` and `IVoiceWindow`** (`core/voice/`), or the null ones, which say why they cannot run
15. **Implement Record Mode's `IWindowVideoCapture` and `IVideoFileWriter`** (`core/record/`)
16. **Implement the user-activity and long-job holds** (`core/power/`)
17. **Provide a windowing entry point** that constructs an `App`, wires its
    renderer and text engine before `App::Initialize()`, and
    drives the host event loop (resize, input, paint, hot-reload polling).
18. **Call `App::Update()` every frame**: it drains `MainThreadQueue`
    (`core/async/MainThreadQueue.h`) so worker-thread callbacks reach the main
    thread for safe JS interop.

The build flavor both platforms honor: `MAGERIE_STEAM_BUILD` (updaters off,
`buildFlavor` = `"steam"`).
