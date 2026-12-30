# Native Bindings

JavaScript bindings that expose C++ APIs to QuickJS. Every stored JS
callback goes through `SafeJSCall` and is owned by a `JSCallbackHandler`
on the runtime's binding state (see `../README.md`). The JS-side declarations
live in `js/src/magerie-<domain>.d.ts` (#491); keep them in sync.

## File map

| File | JS surface | Backs |
|------|-----------|-------|
| `ElementBindings.{h,cpp}` + `ElementPrototype{Base,Box,Text,Graphics,Sheet,KeyBand,MeshView}.cpp` + `ElementBindingsHelpers.cpp` / `ElementBindingsInternal.h` | `magerie.create*Element()`, element prototypes, `magerie.findElementByTestId`, `magerie.buildFlavor` | `core/elements/` |
| `TestInjectionBindings.cpp` | the test surface: time, focus, clipboard, document commands, scroll and magnify | test harness |
| `InputInjectionBindings.cpp` | `magerie.injectPointerEvent`, `injectClick*`, `injectDrag*`, `injectHover*`, `injectFileDrop`: pointer input as a hand sends it (#922 M15) | test harness, ContextMenu (`injectPointerEvent`) |
| `FrameLoopTestBindings.cpp` | `magerie._frame*ForTests` and kin: the vsync source and display sleep, main-queue posts, the frame-latency slot and its held wait (#824), the paused driver, stalls, loop counts | frame-loop tests (`frame-latency-slot`, the frames-only-for-drawing suites) |
| `VoiceTestBindings.cpp` | `magerie._fakeSpeechForTests`: the streaming speech engine (`voice/`) on a decoder and a mic that follow a script | `speech-engine`, `voice-addon-gate` |
| `WebProxyTestBindings.cpp` | `magerie.webpage._proxy*ForTests`, `_isPublicAddressForTests`: the Webpage node's proxy (`webpage/WebProxy.h`) with made-up names and one local origin behind every address | `webpage-proxy` |
| `TextureTestBindings.cpp` | `magerie._textureDigestForTests`: a texture's 8-bit readback hashed natively (FNV-1a), so a sweep over hundreds of images never loops over their bytes in JS. `_textureMarkForTests` / `_textureSweepForTests`: the runner counts and frees the textures a suite left alive (#1271) | `determinism-executors` |
| `WindowTestBindings.cpp` | `captureWindow`, `readWindowPixel`, `windowCoverage` (the window as the OS composites it, #922 M23) and `_testWindowForTests` (the test window's place on the desktop: Windows keeps a `--test` window hidden unless a test shows it) | the dev/test UI tools (`js/src/mcp/uiTools.ts`); `test-window-hidden` and `needsVisibleWindow` |
| `LiveCountTestBindings.cpp` | `_elementCountForTests` (the element map, which drops an element at unmount), `_imageElementCountsForTests` (Image elements until destroyed, and the textures they own, #1274), `runGC`, `jsAllocationCount`, `jsMemoryUsage`, `_liveAllocationsForTests` (heap and GPU bytes in live allocations, #1276; `true` first gives back the freed GPU memory D3D's driver still counts) | the release tests (`image-element-release`, `element-map-release`, `texture-release-memory`), `png-encode-memory` |
| `JSBytes.cpp` | `ReadJSBytes`: the bytes of an ArrayBuffer or a typed array's view, never leaving an exception pending; the one place bindings read bytes (#1093, gated by `check-js-boundary.mjs`) | `byte-read-probe` |
| `RuntimeLedger.cpp` | what a script owns natively, released at its runtime's teardown; `HandOutTexture` for every `OwnedTexture` handout (#1092) | `js-runtime-teardown` |
| `BindingStates.cpp` | the list that creates the runtime-owned binding states (its reverse is their teardown order), and `magerie._bindingStateTeardownOrderForTests`, `_bindingStateSlotSelfTestForTests` (#926 A6) | `binding-state-teardown` |
| `WindowDocumentBindings.cpp` | `magerie.window`'s document commands: `openNew`, `openFile`, `openNewAdopting` / `takePendingAdopt` (the cross-window adopt queue), `isHeadless`, `quitApp` (headless only) | `app/`, `mcp/` (`quit_app`) |
| `WindowPictureBindings.cpp` | `magerie.window.pictureRegion`: a PNG of the window inside one rect, drawn and read back now, area-averaged down to a longest edge (never up). `pictureRegionLater`: the same picture, the frame drawn now and the rest on a worker, a ring drawn on it | `mcp/` (`picture_board`), `voice/track.ts` |
| `ElementMenuBindings.cpp` | the OS menu bar's bridge: `setMenuCommandHandler`, `setMenuCommandValidator`, `setMenuCommandShortcut`, `setMenuCommandHidden`, and the test hooks `injectMenuCommand`, `listNativeMenuCommands`, `inspectNativeMenuItem` | `app/` (`useMenuCommandBridge`, `AppBridges` shortcuts, `AgentConnect`), the menu tests |
| `AgentLogBindings.cpp` | `magerie.agentLog`: the instance's log ring (`runtime/AgentLog.h`): `noteToolCall`, `read(since, max, kinds?)`, `nextSeq` | `mcp/` (`logs`, the server's tool-call lines and dialog notes) |
| `ElementSnapshotBindings.cpp` | `magerie.snapshotElementTree`: the element tree as `ElementSnapshot` objects (rect, opacity, scroll, style, paintIndex, hovered, pressed, text; `colors` under `{ colors: true }`) | frame debugger, `auditLayout`, `getVisibility`, explore, `magerie ui tree` |
| `ClipboardBindings.cpp` | the clipboard: `copyToClipboard`, `getClipboardText`, `getClipboardChangeCount`, the image and file-path reads, `getClipboardFlavors` (smart paste), and the test-only `_setClipboardForTests` | board copy / paste (`node-graph/hooks/usePasteNodes.ts`, `paste/`), test harness |
| `HoldKeyBindings.cpp` | the key held to talk (`core/input/HoldKey.h`): `setHoldKey`, `setHoldTakesEscape` | `voice/talkKey.ts` |
| `KeyInjectionBindings.cpp` | the keyboard's test hooks: `injectKeyboardEvent`, `injectKey`, `injectType`, `injectModifierState`, `injectWindowDeactivate` | test harness (`injectKey`, `pressKey`) |
| `ScreenProbeBindings.{h,cpp}` | `magerie.pressReceipt`: where a press on an element lands (#922 H6); `paintedElementsAt`, `paintedFraction`: what is drawn at a point, whether an element shows (H7) | the test framework's gestures and `toBePainted`, `ui_click` |
| `TextGround.{h,cpp}` | `snapshotElementTree({ colors: true })`: each Text's final colour and the ground under it, composited in paint order (#922 H8) | the contrast audit |
| `TestOnlyBindings.h` | registers every `*ForTests` binding, only under `--test` / `--dev-ui` (`SetTestOnlyProperty`; `scripts/check-js-boundary.mjs` fails a bypass) | test harness |
| `AnimationBindings` | `magerie.createSharedValue` / `animateSharedValue*` / `animate` | `core/animation/` |
| `EnumBindings`, `ColorBindings`, `TextBindings` (`magerie.getFontMetrics`, `measureText`, `getAvailableSystemFonts`) | style enums, `magerie.Color`, text metrics | `core/`, `ITextEngine` |
| `GPUBindings` | `magerie.gpu.*` | `IRenderer` compute ops |
| `IconBindings`, `ImagingBindings` (`magerie.imaging.*`: `dilateMask`, `inpaintComposite`, `lamaPack`, `isoContour`, `decodeFileStraightRGBA8`, `encodeStraightRGBA8`) | icons, CPU image helpers | `core/icon/`, `core/imaging/` |
| `CommandInstallBindings` | `magerie.commandLine` | Command installation |
| `MeshBindings`, `MeshGltfBindings`, `MeshModifyBindings`, `MeshPoseBindings` | `magerie.mesh` | Geometry, glTF, modifiers and poses |
| `SceneBindings` | `magerie.scene`, `magerie.sceneView` | Scenes and views |
| `EffectBindings` | `magerie.effect` | Effects |
| `RecordBindings` | `magerie.record` | Take recording and playback |
| `VoiceBindings` | `magerie.voice` | Voice Notes and App Link |
| `WebpageBindings`, `WebVideoBindings` | `magerie.webpage`, `magerie.webVideo` | Page rendering and web video |
| `PipelineValuesJS` | Pipeline value conversion | JavaScript and native pipeline values |
| `SheetBindings` (`magerie.sheet.*`: workbooks by id, cell input and values, undo, sheets, bytes) | the Spreadsheet node's engine (#1088) | `core/sheet/` |
| `SkinBindings` (`magerie.skin.*`: `bind`, `shells`, `rigid`, `smooth`, `prune`, `mirror`, `transfer`, plain typed arrays in and out) | automatic skin weights (3d-rigging-review finding 5) | `core/mesh/bind/` |
| `GraphBindings` | `magerie.graph.*` | `core/graph/` (`GraphRegistry`) |
| `PipelineBindings` + `PipelineSchedulerBindings` (`getSchedulerStats`, `getActivity`, the test-only tick and slice drivers) + `PipelineRegionBindings` (a fed request's video inputs, `runRegion`, `runRegionProbed`, #1060; `runFilterChildGraph`, `runTransitionChildGraph`). The handle's `setHistogramSink` / `requestHistogram` / `cancelHistogram` (#1308): `TextureRegistry::RequestHistogram` with the pipeline id as owner; the sink, one call per frame with what landed, is held in `PipelineBindingState` and dropped with the pipeline | `magerie.pipeline.*` | `core/pipeline/` |
| `ActionLogBindings` | `magerie.actionLog.*` | `core/actions/` |
| `CanvasBindings` + `CanvasTimelapseTestBindings` (the timelapse capture test hooks: `timelapseCaptureStats`, the async / ceiling / mask / mirror / staging switches, `drainReadbackStaging`, split out by feature for the native size cap) + `CanvasProjectedStrokeBindings` (a projected stroke's `setStrokeLayer`, `strokeLayerTextureId`, `flushHeldPixel`) | `magerie.canvas.*` | `core/canvas/`, `core/renderer/ReadbackStagingPool.h` |
| `StrokeRouterBindings` | `magerie.stroke.createDabRouter` (adds itself to the shared `magerie.stroke`) | `core/stroke/DabRouter` |
| `LassoBindings` | `magerie.lasso.*` | `core/lasso/` |
| `SessionBindings` | `magerie.session.*` | `core/session/` |
| `BlobStoreBindings` | `magerie.blobstore.*` | `core/storage/` |
| `DocumentBindings` | `magerie.document.*` | NSDocument / Win32 document lifecycle |
| `FileSystemBindings`, `DialogBindings`, `HTTPBindings`, `WebSocketBindings` | `magerie.fs`, `magerie.dialog` + `magerie.shell`, `magerie.http`, `magerie.ws` | `core/fs/`, `core/dialogs/`, `core/http/`, `core/websocket/` |
| `MCPBindings` | `magerie.mcp.*` | `core/http/HTTPServer` |
| `PowerBindings` | `magerie.power.longJobs()` (the long jobs running now, by kind) | `core/power/` |
| `ProgressBindings` | `magerie.progress.*` | `core/progress/` |
| `SettingsBindings` | `magerie.settings.*` (`get`/`getAll`/`has`/`set`/`setMany`/`remove`/`replace`/`subscribe`/`flush`/`reload`/`filePath`) | `core/settings/` |
| `CryptoBindings` | `magerie.crypto.*` (`randomHex`, `verifyEd25519`) | `core/crypto/` |
| `ScriptRunBindings` | `magerie.script.run`: a build script in a JS context of its own, with one bridge function to the app's `host` callback (two strings and, when a call moves them, bytes: an ArrayBuffer, a typed array's or a DataView's window, copied once each way, and `{ json, bytes }` back) and a time limit; a module script's imports through a loader that takes only relative paths inside the script's folder and asks the host for each file | `scripting/JSRuntime` (the interrupt check) |
| `StrokeSettingsJs` | `ReadStrokeSettings`: a JS `BrushSettings` as every `magerie.stroke` binding reads it (#770: optionals absent on undefined or null, raw fields ToNumber) | `core/stroke/` |
| `StrokeQuickShapeBindings` | `magerie.stroke.replayQuickShape` (#770 P1), added to the shared `magerie.stroke` object | `core/stroke/` |
| `StrokeCoordinatorBindings` | `magerie.stroke.Coordinator` (#770 P1): a QuickJS class (not a handle registry) whose finalizer owns the native `StrokeCoordinator`; its callbacks (onDab or a `createDabRouter` handle, onBeforeRestamp, clock) are reported through `gc_mark`, so a callback closing over the facade is a collectable cycle. With a router handle the dab never becomes a JS object, and a hook throw ends the call with the hook's exception. `beginStroke`'s 10th argument is route B (#770 P2, `Coordinator.routeB`). Called only through `js/src/brush/nativeStrokeCoordinator.ts` | `core/stroke/` |
| `InferenceBindings` | `magerie.inference.*` (`isAvailable`, `loadModel`, `describe`, `predict`, `unloadModel`; on-device only) | `core/inference/` |
| `UpdaterBindings` | `magerie.updater.*` (`checkForUpdates`, `installPendingUpdate`, `onStateChanged`; inert on `NullUpdater` / Steam flavor) | `core/updater/` |
| `VideoBindings` | `magerie.video.*` | `core/video/` |
| `TerminalBindings` | `magerie.terminal.*` (lifecycle + read-only debug dump only; NO write/input API by design) | `core/terminal/` |

Handle-style bindings (graph, pipeline, actionLog, canvas, session,
blobstore) share one pattern: a per-runtime state object holds the JS
prototype + callback registry, native objects live in a registry on
`App`, and the JS handle carries a private id looked up at dispatch.

## Details

### `ElementBindings.h` / `ElementBindings.cpp`
Bindings for all element classes; prototype setup is split per family in `ElementPrototype*.cpp`, shared helpers in `ElementBindingsHelpers.cpp` / `ElementBindingsInternal.h`.

**Factory Functions**:
- `magerie.createBoxElement()`, `createTextElement()`, `createTextInputElement()`, `createPathElement()`, `createImageElement()`, `createIconElement()`, `createGridElement()`, `createTerminalElement()`, `createSpreadsheetElement()`, `createKeyBandElement()`, `createMeshViewElement()`, `createPixelGridElement()`, `createRulerElement()`

**Element Methods** (all return `this` for chaining):
- Layout: `setWidth()`, `setHeight()`, `setPadding()`, `setMargin()`, `setGap()`
- Flex: `setFlexDirection()`, `setJustifyContent()`, `setAlignItems()`, `setFlexGrow()`
- Child management: `addChild()`, `removeChild()`, `removeAllChildren()`
- Pointer capture: `setPointerCapture()`, `releasePointerCapture()`, `hasPointerCapture()`
- Transforms: `setTransform()` for translateX/Y, scaleX/Y, rotation, etc.
- Hit testing: `setHitSlop()` for expanding hit areas

**BoxElement Methods**:
- `setBackgroundColor()`, `setBorderColor()`, `setBorderWidth()`, `setCornerRadius()`

**TextElement Methods**:
- `setText()`, `getText()`
- `setFontSize()`, `setFontWeight()`, `setTextColor()`

**Test Utilities** (for automated testing):
- `magerie.findElementByTestId()` - Find element by testID
- `magerie.injectClickOnElement()` - Simulate click
- `magerie.injectDragOnElement()` - Simulate drag
- `magerie.injectKey()` - Simulate keyboard input
- `magerie.flushLayout()` - Force layout recalculation
- `magerie.advanceTime()` - Advance animation time

### `AnimationBindings.h` / `AnimationBindings.cpp`
Bindings for the animation system.

**SharedValue API**:
- `magerie.createSharedValue(initial)` / `destroySharedValue(id)`
- `magerie.setSharedValue(id, value)` / `getSharedValue(id)`
- `magerie.animateSharedValueSpring(id, target, config)` / `animateSharedValueTiming(id, target, config)` / `cancelSharedValueAnimation(id)` / `isSharedValueAnimating(id)`

**Element property animation**: `magerie.animate` / `animateSpring(element, property, toValue, config)` / `animateTiming` / `cancelAnimation` / `cancelAllAnimations` / `isAnimating`, `magerie.AnimatableProperty` enum.

### `BlobStoreBindings.h` / `BlobStoreBindings.cpp`
Bindings for the SQLite-backed BlobStore used by `.mage` documents.

**API** (`magerie.blobstore` namespace):
- `magerie.blobstore.create(path)` - Create a new document file (SQLite, DELETE journal, schema applied)
- `magerie.blobstore.open(path)` - Open an existing document file (validates schema; auto-migrates legacy WAL files to DELETE journal at open time)
- `magerie.blobstore.openReadOnly(path)` - Read-only handle (`isReadOnly()`; mutators refuse)

**Store handle methods**:
- `readManifest()` / `writeManifest(json)` - Document meta + graph as one JSON row
- `readAsset(id)` / `writeAsset(id, type, data, originalPath?)` - Binary assets (CAS-backed, SHA-256 dedup)
- `readAssetText(id)` / `writeAssetText(id, type, content, originalPath?)` - UTF-8 text variants
- `hasAsset(id)` / `getAsset(id)` / `listAssets()` / `deleteAsset(id)` - Asset registry queries
- `begin()` / `commit()` / `rollback()` / `inTransaction()` - Transactional save boundary
- `compact()` - Full `VACUUM` (see `core/storage/README.md`)

**State**: `BlobStoreBindingState` (owned by the runtime, `JSRuntime::FindState`) holds open store handles keyed by an internal ID.

### `ColorBindings.h` / `ColorBindings.cpp`
Color utilities.

**API**:
```javascript
magerie.Color.fromHex("#RRGGBB")
magerie.Color.fromRGBA(r, g, b, a)  // 0-1 range
magerie.Color.white()
magerie.Color.black()
magerie.Color.transparent()
```

### `EnumBindings.h` / `EnumBindings.cpp`
Layout and styling enums.

**Available Enums**:
- `magerie.Edge` - Left, Top, Right, Bottom, Horizontal, Vertical, All
- `magerie.FlexDirection` - Row, RowReverse, Column, ColumnReverse
- `magerie.Justify` - FlexStart, Center, FlexEnd, SpaceBetween, SpaceAround, SpaceEvenly
- `magerie.Align` - Auto, FlexStart, Center, FlexEnd, Stretch, Baseline
- `magerie.FlexWrap` - NoWrap, Wrap, WrapReverse
- `magerie.Position` - Relative, Absolute
- `magerie.Overflow` - Visible, Hidden
- `magerie.BackgroundEdge` - Extent, CapAlphabetic (Text background vertical edge)
- `magerie.FontWeight` - Thin, ExtraLight, Light, Regular, Medium, SemiBold, Bold, ExtraBold, Black
- `magerie.StrokeCap` - Butt, Round, Square
- `magerie.StrokeJoin` - Miter, Round, Bevel
- `magerie.FillRule` - NonZero, EvenOdd
- `magerie.ImageResizeMode` - Cover, Contain, Stretch, Center
- `magerie.Modifier` - Shift, Ctrl, Alt, Meta (for keyboard events)
- `magerie.MouseButton` - None, Left, Right, Middle (bitmask)

### `FileSystemBindings.h` / `FileSystemBindings.cpp`
Native file system operations.

**API** (`magerie.fs.*`):
- Read: `exists(path)`, `stat(path)`, `readDir(path)`, `readFile(path)`, `readFileBuffer(path)`, `readFileBase64(path)`
- Write: `writeFile(path, content)`, `writeFileBuffer(path, buf)`, `writeFileAtomic(path, content, opts)`, `mkdir(path)`, `ensurePrivateDir(path)`, `chmod(path, mode)`
- Modify: `rename(src, dst)`, `copy(src, dst)`, `delete(path)`, `deleteRecursive(path)`, `clearQuarantine(path)`
- Watch: `watch(path, options, callback)` returns handle for unwatch
- Paths: `join`, `dirname`, `basename`, `extname`, `resolve`, `processCacheDir(name)`; getters `separator`, `homeDir`, `tempDir`, `bundleResourceDir`

### `DocumentBindings.h` / `DocumentBindings.cpp`
JS ↔ native bridge for the NSDocument-based document lifecycle.

**API** (`magerie.document` namespace):
- `magerie.document.setDirty(bool)` - Drives `updateChangeCount:` (macOS) and the save-on-close sheet
- `magerie.document.setFilePath(string)` - Drives `setRepresentedURL:` (proxy icon)
- `magerie.document.onSaveRequested(callback)` - Register handler for when native requests a save
- `magerie.document.completeSave(bool)` - JS tells native the save result
- `magerie.document.getInitialFilePath()` - The file this window shows: set by native before JS init (Finder double-click, Open Recent), then by `setFilePath`, so the script a reload boots reopens the document open then (#1028)
- `magerie.document.onBeforeReload(callback)` / `takeReloadHandoff()` - The board across a reload (#1028): `App::ReloadJavaScript` runs the callback before the teardown and keeps the string it returns; the next script takes it once. Test-only: `_simulateReloadHandoffForTests()` (the hook without the reload) and `_requestReloadForTests()` (`App::RequestScriptReload`: a reload at the next frame, behind `magerie ui reload`)

### `DialogBindings.h` / `DialogBindings.cpp`
Native dialogs (alerts, file pickers, eyedropper) plus shell URL opening.

**API**:
- `magerie.dialog.showAlert(options, callback)` - Modal alert with default/cancel/destructive buttons
- `magerie.dialog.showOpenDialog(options, callback)` - Open file/directory picker
- `magerie.dialog.showSaveDialog(options, callback)` - Save-as dialog
- `magerie.dialog.showEyedropper(callback)` - Screen color sampler
- `magerie.shell.openUrl(url)` - Open URL in the default browser

**Callbacks can outlive their runtime (#748).** A dialog answers later, and its window can close (`App::Shutdown`) or hot-reload (`App::ReloadJavaScript`) while it is up. Every callback is a `PendingDialogCallback` tracked by the runtime's `DialogBindingState`; both teardown paths destroy the runtime's states while its context is alive (`JSRuntime::DestroyStates`), which frees each pending value while the context is alive and nulls its `ctx`, so a later answer calls nothing. An answered callback frees its value on the main thread at once, so the provider's last copy can die on any thread. `_releasePendingForTests()` runs the same release (`js/tests/dialog-callback-liveness.test.tsx`).

### `RuntimeLedger.h` / `RuntimeLedger.cpp`
What a script owns natively (#1092): every texture reference a binding handed it and every graph, pipeline and action log it created. The registries outlive a runtime, so before the ledger the old script's objects stayed registered after every reload with nothing left to release them (7 MB a reload). Every binding that returns an `OwnedTexture` hands it out with `HandOutTexture(c, id)` (gated by `scripts/check-handle-ownership.mjs`); `gpu.retainTexture` / `releaseTexture` and a pipeline's own pair take counts back and forth, and `graph`, `pipeline` and `actionLog` `create` / `release` note their ids. The `RuntimeLedger` state goes next to last in `DestroyStates`: it gives back each output in its pipelines' caches as an eviction would, releases its pipelines, graphs and action logs and the texture references still counted, and logs a `[js-teardown] released what the script still held` line when there was any. A texture an async read delivers after its runtime went is released at once (`DropUnclaimedTexture`). Session managers are not in it: the next script takes them over by id. Pinned by `js/tests/js-runtime-teardown.test.tsx` and its place in the teardown order by `binding-state-teardown`.

### `GPUBindings.h` / `GPUBindings.cpp`
GPU texture operations for painting and image processing. Reads its services through `JSRuntime::Services(ctx)` (`BindingServices.h`), not `App.h` (#926 A6).

`GPUBrushBindings.cpp` registers the brush ops on the same namespace (`brushStamp*`, `brushSmudge`, `applyWetEdges`, `applyBurntEdges`), split out by feature for the native size cap. `GPUAnalysisBindings.cpp` registers the analysis ops the same way: `computeKeyStats` and `computeHistogram`, which read small tables back, and `computeHistogramRange`, Auto Levels' stats texture built on the GPU with nothing read back (#1305). `applyKeyRegions` and `applyKeyRegionsAsync` are the three Flood Fill to Position / BBox Size / Gradient nodes' one op (#1306): the output texture, or `{ overflow: true }` past 49,152 regions; the async one reads only the 1x1 verdict, a frame later through `TextureRegistry::ApplyKeyRegions`. It also holds the Color Palette's `extractColorPalette` and `extractColorPaletteAsync`. The async one queues the downsample's copy (`TextureRegistry::RequestDownsample`, collected per frame), runs k-means on a worker, and answers its callback once, null on failure (#1307). `GPUFillBindings.cpp` (Color Drop's `computeBottleneckMap{,Async}`) and `GPUDrainageBindings.cpp` (Fill Hollows and Flow's `computeDrainage{,Async}`) run a CPU pass over a texture's pixels through `PixelJob.h`: in place for a tool call, or async (the read a frame later, the work on a TaskQueue worker, the upload back on the main thread, cancellable by id). `GPURouteBindings.cpp` (Route's `computeRoute{,Async}`) uses its read variant, which answers an ArrayBuffer of floats instead of a texture. `GPUScatterBindings.cpp` registers the instance compositors, `applyScatter` (a stamp, its 16-float instance list, the optional mask, Angle map and stamp atlas) and `applyParticles`. `GPUReadBindings.cpp` registers `readStraightRGBA8`, a picture's pixels as straight RGBA bytes for a build script (design v2; the work is `TextureRegistry::ReadStraightRGBA8`), `{ error }` in words rather than a throw.

### `IconBindings.h` / `IconBindings.cpp`
Icon registry for the SVG icon system.

### `LassoBindings.h` / `LassoBindings.cpp`
Lasso mask rasterization (`magerie.lasso`):
- `rasterizeAndTrace(ops, bbox, pxPerUnit, clipPolygons?)` - Mask + Marching Squares boundary polylines
- `rasterizeOpsToMask(ops, originX, originY, pxPerUnit, w, h, clipPolygons?)` - Raw 8-bit alpha mask

### `WebSocketBindings.h` / `WebSocketBindings.cpp`
WebSocket client (`magerie.ws`): `connect` / `send` / `close` / `isConnected`, plus open/message/close/error callbacks. No production consumer today; pinned by `js/tests/websocket-nonblocking.test.tsx`.

### `HTTPBindings.h` / `HTTPBindings.cpp`
HTTP bindings (`magerie.http.request`, `magerie.http.download` streaming to a file with cancel). Async dispatch via TaskQueue so the synchronous `PerformHTTPRequest()` runs off the main thread.

### `MCPBindings.h` / `MCPBindings.cpp`
MCP server bindings for the Model Context Protocol transport.

**API** (`magerie.mcp` namespace):
- `magerie.mcp.startServer(port, handler)` -- Start HTTP server on `port`. `handler` receives request objects `{ method, path, body, contentType }` and returns response objects `{ status, contentType, body, headers? }`. Returns `true` on success.
- `magerie.mcp.stopServer()` -- Stop the running server and free resources.
- `magerie.mcp.getPort()` -- Get the port the server is listening on (0 if not running).
- `magerie.mcp.isRunning()` -- Check if the server is currently running.
- `magerie.mcp.getEnvPort()` -- `MAGERIE_MCP_PORT` override for dev workflows (0 if unset).
- `magerie.mcp.completeRequest(requestId, response)` -- Finish a request the handler deferred (parked socket).
- `magerie.mcp.pushSSEEvent(data)` / `getSSEConnectionCount()` -- Server-sent events to connected MCP clients.
- `magerie.mcp.registerClaudeCode(port, cb)` / `unregisterClaudeCode(cb)` -- Registers (or removes) the MCP server with the user's Claude Code install at user scope (#531); builds its whole argv natively (see `core/os/README.md`).
- `magerie.mcp.closeSSEConnections()` -- Drop every kept SSE socket while the server runs on (#714).
- `magerie.mcp.setAdvertised(bool)` / `isShellAuthorization(header)` -- Agent Server switch state in the runtime file, and the Terminal-shell credential check (see `core/app/README.md`).
- `magerie.mcp.getPid()` / `otherInstanceOnPort(port)` -- Instance discovery; `_setRuntimeDirForTests`, `_noteFocusedAtForTests`, `_isProcessAliveForTests` are test hooks.

**State:** `MCPBindingState` (owned by the runtime, `JSRuntime::FindState`) holds the `HTTPServer` instance and the JS handler callback. The handler is called on the main thread via `ProcessPending()`.

### `TestInjectionBindings.cpp`
Test utilities for simulating user input in automated tests. The live counts unmount tests pin are in `LiveCountTestBindings.cpp` (table above).

### `InputInjectionBindings.cpp`
The pointer injectors, delivered as the OS delivers them (#922 M15): a press of `button` (0 left, 1 middle, 2 right) holds that button in `buttons` on its down and moves, a hover keeps its modifiers, and `injectFileDrop(testId | null, paths, { x, y })` drops at a point. `injectPointerEvent` takes `buttons` and `pointerType: "pen"` beside the pen fields. The key injectors stay in `KeyInjectionBindings.cpp`, where `injectKey(key, code, { repeat })` adds held-key repeats and `injectType` sends one key per code point (US-layout `code` and Shift for ASCII, `Unidentified` beyond it).

## Implementation Notes

- JS objects hold a `_nativeId` property (the native element id)
- Prototypes use inheritance: BoxElement → Element, TextElement → Element, etc.
- Methods return `this` (via `JS_DupValue`) to enable chaining
- `BindingStates.cpp` creates per-runtime states. Bindings use `JSRuntime::FindState<T>(ctx)` to retrieve them. The runtime destroys them in reverse order. (#926 A6)
