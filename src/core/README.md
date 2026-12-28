# Core Module

Platform-agnostic code that forms the foundation of the Magerie UI engine.

## Subdirectories

### `animation/`
Animation system: springs, timing functions, SharedValue API.

### `app/`
Application controller that manages the root element, layout updates, rendering, and input events.

### `runtime/`
Process-level foundation utilities: the main loop, the user's data dirs, test config, crash kill points, the agent runtime file.

### `storage/`
SQLite-backed BlobStore for the `.mage` document format. Vendors the SQLite amalgamation and provides content-addressed blob storage (SHA-256 dedup + refcount GC) with transactional saves backed by SQLite's rollback journal (DELETE mode, so no persistent `-wal` / `-shm` sidecars next to the user's file).

### `elements/`
UI element classes (Element, BoxElement, GridElement, RulerElement, PixelGridElement, TextElement, TextInputElement, PathElement, ImageElement, IconElement, TerminalElement, SpreadsheetElement, MeshViewElement, KeyBandElement) that form the visual tree.

### `fs/`
File system bindings for native file operations.

### `input/`
Hit testing and input handling (pointer events, keyboard events).

### `lasso/`
World-space lasso selection mask: rasterize ordered ops (Replace/Union/Subtract/Intersect) into 8-bit alpha masks and trace boundary polylines via Marching Squares. Drives the lasso tool's selection compositing.

### `layout/`
Flexbox layout. `layout/yoga/` is the vendored Yoga library (Meta), compiled into the app via `YOGA_SOURCES`.

### `path/`
SVG path parsing, tessellation, and hit testing.

### `renderer/`
Abstract renderer interfaces (IRenderer, ITextEngine) and the scene renderer that traverses the element tree.

### `async/`
Background task queue (`TaskQueue`) for offloading heavy work (image decode, file I/O) to worker threads; results marshal back via `ProcessCompletions()`. `MainThreadQueue` is the generic worker-to-main-thread `Post()` / `Drain()` hop platforms drain each frame.

### `dialogs/`
Cross-platform native dialog interface (`DialogProvider`): alerts, open/save panels, screen eyedropper, openUrl.

### `http/`
HTTP client interface (`PerformHTTPRequest`) and minimal `HTTPServer` used as the MCP transport.

### `icon/`
Singleton SVG icon parser/cache. Registers SVG strings, parses on first access into `IconData` consumed by `IconElement`.

### `imaging/`
Synchronous CPU image-processing helpers (`ImagingOps`) exposed as `magerie.imaging.*`; small buffers only, GPU paths stay in `IRenderer`.

### `inference/`
On-device local-model inference runtime behind `IInferenceRuntime` (`InferenceRuntime.h`, a platform service; `magerie.inference.*`): CoreML on Apple (`platform/apple/shared/CoreMLRuntime.mm`), ONNX Runtime + DirectML on Windows (`platform/windows/WindowsOnnxRuntime.cpp`, #355). Per-op pre/post-processing lives in JS. This is the only AI in the product; no hosted-model calls.

### `websocket/`
Platform-agnostic WebSocket client (`IWebSocketClient`) behind the JS WebSocket bindings.

### `scripting/`
QuickJS runtime integration and native bindings for JS-to-C++ communication.

### `actions/`
Native ActionLog / undo-redo command stack shared across the document.

### `canvas/`
Native stamping, layer store, and per-node paint undo backing the brush pipeline.

### `clipboard/`
Cross-platform clipboard interface (text + image read/write).

### `codexconfig/`
Magerie's entry in Codex's `config.toml` (Connect Codex to Magerie).

### `crypto/`
Vendored TweetNaCl Ed25519 signature verification for the addon registry signing gate (#364).

### `effect/`
The Effect node's engine: the model (emitters, a light), its deterministic simulation, the ops and the dump.

### `graph/`
`GraphCore` node/connection model: the native authority for graph topology.

### `json/`
The core's one JSON reader: strict RFC 8259, depth limit, UTF-8 validation (#819).

### `link/`
The App Link's listener: loopback sockets through which another app tells Magerie what is going on in it while a voice note records over its window.

### `mesh/`
The Mesh node's engine: the polygon mesh, its ops, undo, bytes and hash, rigs and clips, and the draw list the renderer gets.

### `os/`
What the core asks the OS for directly (`Process.h`, `Socket.h`, `Spawn.h`), with a `posix/` and a `windows/` body CMake picks, so no core file writes a platform `#if` for them (#926 A13).

### `pipeline/`
Native C++ scheduler: topo walk + dispatch, LRU output cache, dirty propagation (post-#141 P5).

### `power/`
Tells the OS what kind of work Magerie is doing: an agent request holds App Nap off until 30 s after the last one (`UserActivity.h`).

### `progress/`
Progress reporting plumbing for long-running tasks.

### `record/`
Record Mode's recorder: one `.mgr` file per take, and its video export.

### `scene/`
The Scene node's engine: placed sources, looks, lights, effects, clips, keys, the ops and the `.mscene` file.

### `session/`
Native `SessionManager` (`magerie.session.*`): lock file, worker-thread autosave timer, backup retention, crash detection and recovery.

### `settings/`
Persisted application settings (`Settings.h` / `Settings.cpp`).

### `sheet/`
The Spreadsheet node's engine (#1088): `SheetEngine`, one workbook over IronCalc (a Rust static library in `sheet/engine/`, behind the C ABI in `engine/include/magerie_sheet.h`), and `SheetRegistry`, the live workbooks by id. Bound as `magerie.sheet.*`.

### `stroke/`
The native stroke engine (#770): pointer samples to dabs, and the router that sends each dab to the canvases under it.

### `terminal/`
PTY-backed shell sessions for the Terminal node (#561): `TerminalEngine` shape, `Pty.h` platform PTY abstraction (forkpty on macOS, ConPTY on Windows), vendored libvterm parser.

### `updater/`
Auto-update integration (`IUpdater`): Sparkle on macOS, Velopack on Windows, `NullUpdater` in tests and in the Steam flavor (`MAGERIE_STEAM_BUILD`, where Steam owns updates).

### `video/`
Platform-abstracted video engine behind `IVideoEngine`: consumes JSON composition descriptors (contract in `js/src/video/types.ts`), produces thumbnails, filmstrips, and playback sessions that repaint a registered texture each `Tick()`.

### `voice/`
Voice Notes' speech engine interface (`ISpeechEngine`: audio in, timed words out) and `IVoiceWindow`.

### `webpage/`
The Webpage node's engine: a web page rendered once to an image (`IWebpageRenderer`).

### `webvideo/`
Live official players for YouTube and Vimeo links (`IWebVideoPlayer`).

## Key Files

- `Types.h` - the value types everything shares (Color, Point, Size, Rect, Mat3, Transform2D)
- `MeshView.h` - what `IRenderer::RenderMeshView` draws: the mesh draw list, the view spec and the 3D editor's inks, plain data `core/mesh` builds (the renderer never includes the mesh module); `MeshViewLight.cpp` fills a scene light's shader block for both renderers and reads a MeshLight from JSON (`MeshSceneLightFromJson`, for the mesh bindings and the view element)
- `MeshSpriteNoise.h`, `MeshSpriteFlame.h` - the glow sprites' built-in pictures, made on the CPU so both renderers upload the same bytes
- `JsMath.h` - JavaScript's number semantics as QuickJS computes them (`jsmath::`: rounding, `ToInt32`, `Imul`, the out-of-line C library calls) and `Mulberry32`, for byte-exact native twins of JS (the stroke engine, Scatter's layout)
- `Style.h` - the style vocabulary elements and the renderer share (font, flex and overflow enums, corner radii, shadow, glow, gradients); `LayoutEvent` is in `elements/LayoutEvent.h` (#926 A14)

## Architecture

```
App
 └── SceneRenderer
      └── IRenderer (platform-specific)
      └── ITextEngine (platform-specific)
 └── Element tree
      └── BoxElement, GridElement, RulerElement, PixelGridElement, TextElement, TextInputElement, PathElement, ImageElement, IconElement, TerminalElement, SpreadsheetElement, MeshViewElement, KeyBandElement
      └── Yoga nodes for layout
 └── AnimationController
      └── Spring/Timing animations
      └── SharedValue system
 └── TaskQueue (async)
      └── Worker threads for image decode, file I/O
      └── Main-thread completion callbacks
```

The core module defines interfaces that platform-specific code implements. This separation allows the same element tree and layout logic to work across Metal (macOS) and Direct2D (Windows).
