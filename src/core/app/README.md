# App

Application controller that ties together rendering, layout, and input.

## Files

### `App.h` / `App.cpp` / `AppInput.cpp` / `AppServices.cpp` / `AppCursor.cpp` / `AppRecord.cpp` / `AppFrameCheck.cpp` / `AppHostedElements.cpp` / `AppSceneService.cpp` / `AppDocument.cpp`
Main application class. Also owns every native registry (`TextureRegistry`, `CanvasRegistry`, `LassoState`, `GraphRegistry`, `ActionLogRegistry`, `SessionManagerRegistry`, `PipelineRegistry`, `ExecutorRegistry`, `AnimatedValueRegistry`), the general `TaskQueue` plus a single-worker `_evalLane` queue, and the per-app binding states (HTTP, MCP, Settings). App owns their lifetimes; JS gets opaque handles.

**Responsibilities**:
- The pen-to-screen delay's stamps (`SetPointerArrivalClock`, `TakePointerArrivals`; off until a platform sets the clock) and its numbers and `[pen-lat]` line: `runtime/PenLatencyStats.{h,cpp}` (`MAGERIE_PEN_LATENCY`; the Mac follows the frames, `platform/apple/shared/PenLatency.mm`)
- Owns the root element and scene renderer
- Manages window size and dirty state
- Coordinates layout updates and rendering
- Keeps `BindingServices` current for the bindings (#926 A6): `App::Set` / `App::Release` change an owner and its field together; `AppServices.cpp` holds the test check that each field reads what App holds
- The document sinks (the open document's path and edited state, the recent documents, from JS to the platform layer) live in `AppDocument.cpp`
- Handles input events: pointer, keyboard, modifier, scroll and magnify dispatch live in `AppInput.cpp`, including the pointer pass-through replay (#1017)
- The cursor override and custom cursor image: `AppCursor.cpp` (hover resolution stays in `App.cpp`)
- Frame checks: `AppFrameCheck.cpp` holds the stale-frame check (#760) and the retain check (#1116, `MAGERIE_RETAIN_CHECK`). App's own paint marks (`MarkPaintChanged`) name no element, so they also redraw every retained layer; a commit's `markRenderDirty` / `markLayoutDirty`, a test's `forceRender` and the element-prototype setters only request a frame (`RequestFrame`, `RequestLayoutFrame`): their setters marked their elements
- The elements that draw a native service (Terminal, Spreadsheet, the 3D editor's mesh view): `AppHostedElements.cpp` hands them their service, pointer capture and redraw at start, and takes them back at shutdown; the Scene registry reaches the mesh view through `AppSceneService.cpp`, its `elements/MeshViewScenes.h`
- Record Mode: `AppRecord.cpp` owns the take recorder (`src/core/record/`) and wires it to every graph; each input door taps it
- Keeps focus when the focused element goes: a removal that takes it (`removeChild`, `removeAllChildren`) hands focus to the nearest focusable ancestor still in the window (`FocusHeirOnRemoval`, `InheritFocus`), so a field that closes leaves the keys with the board or panel it sat on, not with nothing (hotkeys review 4.2.12, `js/tests/focus-after-unmount.test.tsx`)
- Dev hot reload: `MaybeCheckHotReload` stats the bundle once a second, deferred while an element holds pointer capture (the ~700 µs stat dropped a frame mid-drag). `RequestScriptReload` (`magerie ui reload`, dev builds) reloads at the next check in any build. `ReloadJavaScript` first takes the script's board hand-off (`DocumentBindings::CollectReloadHandoff`) for the next script (#1028)

**Key Methods**:

```cpp
void Initialize(IRenderer*, ITextEngine*)  // Set up renderer and build scene
void Shutdown()                             // Clean up resources
void SetWindowSize(int, int)                // Handle resize, update root element
void Update()                               // Recalculate layout if dirty
void Render()                               // Render if dirty, clear dirty flag
```

**Input Methods**:
```cpp
void OnPointerEvent(PointerEvent)    // Full pointer event handling
void OnKeyboardEvent(KeyboardEvent)  // Keyboard event dispatch
bool OnScroll(float deltaX, deltaY, x, y)   // Scroll dispatch; returns consumed
                                            // (JS onScroll may decline with
                                            // `return false`; unconsumed wheel
                                            // zooms on Windows via OnMagnify)
void OnMagnify(float magnification, x, y)   // Pinch / wheel-fallthrough zoom
```

**Pointer Capture**:
```cpp
void SetPointerCapture(Element*)     // Route all pointer events to element
void ReleasePointerCapture(Element*) // Release capture
void EndPointerCapture()             // Drop capture AND re-arm the hover walk
bool HasPointerCapture(Element*)     // Check if element has capture
```

Pointer capture ensures drag operations continue even when the pointer moves outside the element's bounds. Capture is automatically released on pointer up.

Hover is NOT maintained while capture is held: `Update()`'s hover walk is
guarded by `!_capturedElement`, because a drag does not care what it passes
over and the walk is O(viewport). That makes the hover path stale the moment
capture ends, so **every path that ends capture goes through
`EndPointerCapture()`**, which sets `_hoverDirty` so the next `Update()`
re-evaluates from the current pointer position. Without it the element that
was pressed stayed hovered until the next Move event, or until an unrelated
layout pass happened to refresh it first - which is real-time luck, and showed
up as a port that stayed lit after a wire drop and as recorded takes that
disagreed for 17 frames depending on how fast the machine rendered (#677,
pinned by `js/tests/hover-after-capture.test.tsx`).

**Dirty Flag Pattern**:
- `_layoutDirty` / `_renderDirty` are set when state changes (resize, input,
  React commits via `markLayoutDirty`, etc.)
- `Update()` recalculates layout when `_layoutDirty`, then CLEARS it and sets
  `_renderDirty` (the layout phase owns the flag)
- `Render()` paints when `_renderDirty`, then clears only that flag; if it
  finds `_layoutDirty` still set (a caller skipped `Update()`) it runs the
  pending layout itself rather than painting stale rects
- Callers must not `Render()` without a preceding `Update()`: the self-heal
  is a safety net, not the contract (the Windows wheel handler once consumed
  `_layoutDirty` by rendering inline; see the timeline wheel-zoom fix)

**Demo Scene**:
`BuildDemoScene()` creates a fallback test UI when JavaScript initialization is disabled or fails. Production runs always use the React-driven scene built via `InitializeJavaScript()`.

### `SpikeLog.h`
`SpikeThresholdUs()`: `MAGERIE_UPDATE_SPIKE_US`, read once. `App::Update` prints an `[UPDATE-SPIKE]` phase line and `App::Render` a `[RENDER-SPIKE]` line for any Update or frame render at or over it (`scripts/bench-app.mjs --board` reads both). With `MAGERIE_RENDER_PROFILE=1` each such frame also prints a `[RENDER-PROFILE]` line, the frame by phase and element kind (`renderer/RenderProfile.h`).

## Integration Points

- Platform code (`platform/apple/macos/Window.mm` + `MetalView.mm`; `platform/windows/WinMain.cpp`) creates App and calls Initialize
- Platform code forwards window resize to SetWindowSize
- Platform code forwards pointer/keyboard/scroll/magnify events to the `On*` methods above
- The frame callback (CVDisplayLink on macOS, the Win32 message loop on Windows) triggers Update() and Render()

Process-level utilities App uses (the main loop, data dirs, test config, crash kill points) are in [`runtime/`](../runtime/README.md).
