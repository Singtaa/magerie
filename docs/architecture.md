# Architecture Notes

## Design principles

### Goal

- Most changes touch one folder.
- A reader uses a module from its interface alone, without opening its internals. Having to read an implementation file in order to *use* a module is a defect in the contract.
- Dependencies point one way. A lower layer never names a higher one, not even in a type.

### Deep modules

**Shape:**
- A small, simple interface over substantial work, at every level: function, class, file, feature folder.
- No splitting into tiny functions or classes to keep them short.
- If understanding one piece always means reading another, keep them together.

**Callers:**
- No pass-through layers that only forward calls.
- A module sequences its own operations and supplies sensible defaults. Callers should be able to use it without knowing its internal setup order.

**Placement:**
- Organize by feature, not by technical layer.
- A feature's UI, logic, data access and tests live together, and its public API goes through one entry file. Other features import only from that entry file.
- Code moves to shared code (`utils/`, the UI kit in `components/`, a core foundation header) only once a second real consumer exists.

**Interfaces:**
- Interfaces and adapters only at real boundaries: platform backends, storage, network, the OS, external APIs, the JS/native line.
- Never around internal code.

**Size:**
- A size cap prompts a split by concept, never mid-concept. A file over its cap that is one concept stays whole, and the cap gets a reasoned exception.

### How this maps onto Magerie

| Rule | JS | C++ |
|---|---|---|
| Feature folder | `js/src/<feature>/` | `src/core/<module>/`, plus its backends in `src/platform/*` |
| Entry file | `index.ts`, re-exports only | the module's public header, named in its README |
| Shape | `types.ts` (public types) | the public header |
| Tests | `js/tests/<feature>-*.test.tsx` (see below) | engine tests in `js/tests`, plus `--test` hooks |
| Shared code | `utils/`, `components/` (kit), `styles/`, `theme/` | layer 1 below |

**Tests stay in `js/tests/`, named by feature.** This is a deliberate exception to "tests live with the feature":
- The runner registers every test file in `js/tests/index.tsx`.
- The test bundle is separate from the app bundle.
- Test type checks and code quality checks scan `js/tests/`.
- Co-locating would need a globbing registry and an app-bundle exclusion, for little gain.
- Test through the feature's entry file. `scripts/check-deep-imports.mjs` checks exceptions for tests that need access to internals.

**Layer tables:** features are the folders. The tables below do not group folders into technical layers; they only say which way a feature may depend.

### Dependency direction, native (`src/`)

Lower never includes higher. Same-layer edges are allowed if acyclic. Gated by `scripts/check-native-layers.mjs`, which holds this table as code (`LAYERS`, the truth where the two differ): a new folder fails until it has a layer.

| # | Layer | Folders | May include |
|---|---|---|---|
| 0 | Vendored | quickjs, yoga, sqlite, libtess2, libvterm, libdeflate, TweetNaCl | itself |
| 1 | Foundation | the shared headers at `src/core/` (`Types.h`, `Style.h`, `JsMath.h`, `MeshView.h` and its light, `MeshSprite*.h`), json, crypto, path, imaging, lasso, async, fs (interface), power, progress, runtime (main loop, app-data dir, crash kill point, test config), os shim | 0 |
| 2 | Boundaries | dialogs, clipboard, updater, websocket, webpage, codexconfig, link; and the boundary headers in feature folders: IRenderer, ITextEngine, IVideoEngine and its test hooks, IPty (`terminal/Pty.h`), IWebVideoPlayer (`webvideo/WebVideoPlayer.h`) | 0-1 |
| 3 | Features | elements, renderer (scene walk), input (hit testing), animation, canvas, stroke, pipeline, graph, actions, video, webvideo, mesh, scene, effect, record, voice, storage, session, settings, sheet, terminal, http, icon, inference | 0-2, never a platform SDK |
| 4 | Bindings | `scripting/`, `scripting/bindings/` | 0-3 |
| 5 | Composition root | `app/` (App), the platform entry points (WinMain, main.mm; HeadlessHost.mm and WindowsHeadlessHost.cpp: the app with no window) | everything |
| P | Backends | `platform/apple/*` (including Swift speech sources in `apple/speech/`), `platform/windows/*` (their entry points are layer 5) | 0-3, implementing layer-2 interfaces; only backends and layer 5 include them |

CMake also builds libwebp and links the Rust spreadsheet engine, `sheet_engine`.

- **Platform code** lives in `platform/` or behind the OS interfaces in `src/core/os/`. `scripts/check-core-platform-if.mjs` lists the existing exceptions and rejects new platform conditionals in the core.
- **Platform services** are provided one way: `InstallPlatformServices`, once, before any App (below). Not globals, singletons and link-time factories side by side.
- **Bindings** get the services they use passed in (a `TextureRegistry&`, a `TaskQueue&`), not `App.h` as a service locator. Binding state belongs to the JS runtime. No new interface wraps App: that would be an adapter around internal code.
- **How bindings reach App.** Binding state lives in the JS runtime (`JSRuntime::CreateState` / `FindState`; the creation list is `scripting/bindings/BindingStates.cpp`, destroyed in reverse). Services come from `BindingServices` through `JSRuntime::Services(ctx)`: App fills it and changes an owner and its field together (`App::Set` / `App::Release`); `js/tests/binding-services.test.tsx` catches a missed set and the golden path's quit check a missed clear. The five bindings files that still include `App.h` call App behaviour, not a service: Document (the save flow, document owners, the reload hand-off), Element and its internal header (window, cursor, menus, input dispatch), MCP (its endpoint port, input dispatch) and Video's two engine test hooks. `check-native-layers.mjs` holds `bindings -> app` at five: a new one fails.
- **Include spelling.** One spelling per header, so grep finds every includer and no stray root decides what a name means: a core header from `src/core` (`"fs/FileSystem.h"`), a platform header from `src` (`"platform/windows/WindowsClipboard.h"`, also inside `platform/windows/`), never a bare same-folder name or `../`. Magerie's include roots are `src`, `src/core` and `src/core/layout` (for Yoga's own `<yoga/...>`); vendored libraries keep their own spelling (`"quickjs.h"`, `"vterm.h"`, `"sqlite3.h"`, `"tesselator.h"`). Gated by `check-include-spelling`.
- **How platform services reach the core.** One way in. Each entry point (`main.mm`, `WinMain.cpp`) builds a `PlatformServices` (file system, updater, dialogs, inference runtime, clipboard, webpage renderer, speech engine, voice window, whether the executable can run a background export, and the factories for each App's video and terminal engines) and calls `InstallPlatformServices` once, before any window or App; the services are never deleted, so they outlive every App, static destructor and atexit handler. Each has one spelling (`GetFileSystem()`, `GetUpdater()`, `GetDialogs()`, `GetInference()`, `GetClipboard()`, `CreateVideoEngine()`, `CreateTerminalEngine()`), and `Platform()` before install fails loudly. They are process-scoped, so they are not in `BindingServices` (App-scoped, all released at Shutdown). Per-window things (renderer, text engine, dialog parent) stay per App. A `Null` updater or inference runtime and the `--test` clipboard are the entry point's explicit choices. OS calls with no service (pid, sockets, spawn) are in `src/core/os/`, one body per platform picked by CMake. Gated by `check-platform-services` and `check-core-platform-if`.

### Dependency direction, JS (`js/src/`)

Every edge counts: value, type, inline `import()`, `require`, and the alias. Lower never imports higher. Gated by `scripts/check-module-dag.mjs`, which holds this table as code (`TIERS`, the truth where the two differ).

| # | Tier | Folders |
|---|---|---|
| 0 | Native contract | `magerie*.d.ts`, `globals.d.ts` |
| 1 | Kernel | styles, utils, signal, live, fs, tokenizers, sl, distribution, determinism, `startup-timing.ts`, `api-target.ts` |
| 2 | UI engine | reconciler, primitives, theme, animation, commands, keybindings, number-drag |
| 3 | Data model | graph-model, node-types |
| 4 | Execution | pipeline-core, pipeline, nodes, inference, image-array; the domain engines video, webvideo, vector, canvas2d, mesh, scene, effect, sheet, share, addons, brush-simple |
| 5 | Document | document, assets, mal, canvas, actions, cloning, context, library, user-library, board |
| 6 | UI kit | components (kit only; app pages live in their features), editor, keycap, notifications, progress, tooltip, spreadsheet, timeline |
| 7 | Features | node-graph (core, then feature sub-folders: video, frame, mesh and others), brush, lasso, mcp, panels, settings, voice, record, mesh-editor, scene-editor, effect-editor, ... |
| 8 | App | app, `index.tsx`, `magerie-react.ts` |

- **Calling upward:** a lower tier that must call upward declares a provider in its own `types.ts`, and the higher tier installs it. Only at a genuine inversion, not to dodge an import.
- **`magerie-react`** is a facade for the app tier only; nothing in tiers 1-6 imports it.
- **Node domains** are the video, brush, flipbook, frame, spreadsheet, mesh, scene and skeleton folders inside `node-graph`. Import each through its `index.ts`. Painting stays in the board core because it works across node types. `SUBMODULES` in `scripts/check-module-dag.mjs` defines these boundaries.
- **Domain engines** contain the model and execution logic. Their UI lives in the feature tier.
  - **video** handles composition descriptors, timeline calculations and audio reads. It imports signal, utils, pipeline-core, node-types, graph-model and determinism.
  - **vector:** path fitting and the vector algorithms, over graph-model's data shapes. It imports graph-model, utils and styles.
  - **canvas2d:** the Canvas2D surface that script and Renderer2D nodes draw through. It imports pipeline and utils.
  - **share:** the magerie.com/share client, the paused flag and the publish sources the Publish node lists. It imports api-target and utils.
  - **addons:** the on-device model registry, install lifecycle and manager the Addon nodes run on. It imports fs and utils; its UI and the `useAddons` hook are the Settings page's, in settings.
  - **brush-simple:** the Simple brush mode's categories and macro maths, which the Brush node's defaults start from. It imports node-types only; `createDefaultBrushDefinition` is node-types' too, data beside its `BrushDefinition` type.
  - **webvideo, mesh, scene, effect, sheet:** each folder's README.
  - The check's `ENGINES` set holds them there: an import of React, of the UI engine tier or of anything higher, or a `.tsx` file, fails the check.

### Contract files

| File | Carries | Never carries |
|---|---|---|
| C++ public header (the module's entry file) | what it is (one line); ownership and release of every returned handle; thread affinity; units and coordinate space; failure behaviour (return value, null, exception); invariants | platform SDK includes; the private state of a widely included class (pimpl it); test-only types |
| Boundary interface (`I*.h`) | a class-level contract block (ownership, threading); pure virtual by default | silent no-op defaults (a default only where "unsupported" is a valid answer, and its comment says so); platform types or backend names |
| `magerie-*.d.ts` (one per binding domain, mirrors its `*Bindings.cpp`) | full types (no `unknown` where a type exists); `\| null` exactly where native returns null; a one-line JSDoc: units, sync or async, and an `@owns` / release rule for every handle | members native no longer registers; test hooks in a production file |
| `types.ts` | every public type: props, actions, options, results, handles; a one-line doc where the name does not say it | functions or classes; re-exports from other modules |
| `types/` (only where one `types.ts` would pass the 1500-line cap) | the same, split by concern into sibling files; `types/index.ts` re-exports them and is not an entry file. The module's runtime values go to a sibling file outside `types/` (`node-types/`: `constants.ts`, `brushDefaults.ts`) | the same as `types.ts` |
| `index.ts` | the whole public surface, re-exports only; registration side effects where deliberate | test-only exports; exports nobody imports |
| `README.md` | purpose; tier; what it may import; entry points; lifecycle (who creates, who disposes); one usage snippet | history; file lists the rules already imply |

### Definition of done for a module

- **The agent test passes:** create it, call its main operation, and know who owns what and on which thread, from the contract files alone.
- **No caller sequencing:** no call order to remember, no configuration to repeat.
- **Dependencies point down.** The checks below enforce this direction.
- **The contract file changes** in the same commit as the behaviour it describes.

### Enforcement (today vs needed)

**Today:**
- `check-module-dag`: JS cycles, and the JS tier table counting every edge kind.
- `check-native-layers`: the C++ include direction (the native table above), every include spelling resolved; today's upward includes and same-layer cycles a shrink-only baseline.
- `check-core-platform-if`: platform `#if` lines in `src/core` outside `os/`, an exact per-file list, shrink only.
- `check-deep-imports`: every js/src import into another module's internals, type-only and inline `import("...")` types included; js/tests value imports, a shrink-only allowlist.
- `check-shape-files`: no code in a types.ts; the types an entry exports come from its types.ts (today's exceptions a by-name, shrink-only list); a limit on unused exports.
- `check-binding-decls`: names only, plus the js/src declaration files typecheck.
- `check-js-boundary`.
- `check-single-consumer` keeps code used by only one module out of `js/src/utils/` and `js/src/components/`, with a shrinking list of exceptions.
- `check-handle-ownership`: every handed-back texture, id, subscription or `*Handle` typed with `magerie-handles.d.ts` and tagged `@owns` / `@borrowed`; a binding that mints a texture through TextureRegistry must be declared so.

**Needed:**
- A binding signature check for argument counts and null returns.

## Code Sharing Breakdown

Magerie builds for macOS and Windows.

| Layer | macOS | Windows | Notes |
|-------|-------|---------|-------|
| React/TS (`js/`) | Y | Y | 100% shared - pure JS in QuickJS |
| QuickJS (vendored) | Y | Y | 100% shared - pure C |
| Yoga (vendored) | Y | Y | 100% shared - pure C |
| Core (elements, animation, path, async) | Y | Y | 100% shared |
| JS Bindings | Y | Y | 100% shared |
| IRenderer/ITextEngine | Y | Y | 100% shared - interfaces |
| Metal + CoreText | Y | - | macOS only |
| Direct2D + DirectWrite | - | Y | Windows only |
| Windowing | Y | Y | Platform-specific |

### Platform Directory Structure

```
src/
├── core/               # All platform-agnostic code
│   ├── renderer/       # IRenderer.h, ITextEngine.h (abstract interfaces)
│   ├── async/          # TaskQueue (background thread pool + completion marshaling)
│   ├── fs/             # FileSystem.h (abstract base)
│   ├── dialogs/        # DialogProvider.h (abstract base)
│   └── ...             # elements, animation, scripting, path, input, etc.
└── platform/
    ├── apple/
    │   ├── macos/      # main.mm, AppDelegate, Window, MetalView
    │   ├── shared/     # renderer, text, video, file system and other platform services
    │   └── speech/     # Optional Swift support for Voice Notes
    └── windows/        # WinMain.cpp + all Windows implementations
```

### Interface-to-Implementation Mapping

| Interface | macOS Implementation | Windows Implementation |
|-----------|--------------------------|------------------------|
| `IRenderer` (`core/renderer/IRenderer.h`) | `MetalRenderer` (`platform/apple/shared/MetalRenderer.mm`) | `D2DRenderer` (`platform/windows/D2DRenderer.cpp`) |
| `ITextEngine` (`core/renderer/ITextEngine.h`) | `CoreTextEngine` (`platform/apple/shared/CoreTextEngine.mm`) | `DirectWriteEngine` (`platform/windows/DirectWriteEngine.cpp`) |
| `IFileSystem` (`core/fs/FileSystem.h`) | `AppleFileSystem` (`platform/apple/shared/AppleFileSystem.mm`) | `WindowsFileSystem` (`platform/windows/WindowsFileSystem.cpp`) |
| `DialogProvider` (`core/dialogs/DialogProvider.h`) | `AppleDialogProvider` (`platform/apple/shared/AppleDialogProvider.mm`) | `WindowsDialogProvider` (`platform/windows/WindowsDialogProvider.cpp`) |

### Build System (CMake)

Platform selection in `CMakeLists.txt`:
- `if(APPLE)` sets `MAGERIE_PLATFORM` to `"macos"` for desktop builds. The `"ios"` branch has no corresponding app target in this tree.
- `elseif(WIN32)` → sets `MAGERIE_PLATFORM` to `"windows"`
- Platform sources, include paths, and link libraries are conditionally added based on `MAGERIE_PLATFORM`
- macOS links Metal, MetalKit, Cocoa, CoreText, CoreGraphics, CoreServices, plus CoreML (on-device models) and AVFoundation / CoreMedia / CoreVideo (video)
- Windows links d3d11, dxgi, d2d1, dwrite, windowscodecs, winhttp, IMM32 and Media Foundation (`mfplat`/`mfreadwrite`). Builds with the updater also use the Velopack DLL.

## Architectural Gotchas

### Input Events Are Render-Dirty, Not Layout-Dirty (AGR P1.4)

`App::OnPointerEvent` (captured moves), `OnScroll`, `OnMagnify`, `OnKeyboardEvent`, and hover-path transitions mark **`_renderDirty` only**. Layout changes from input flow through the reconciler (React commit → `SetDirty()`), and the two native-side consumers of input that bypass React are render-time anyway: scroll offsets are composed in `GetWorldTransform()` / `BoxElement::Render` (never in `UpdateLayoutRects`), and text selection is drawn from `TextInputElement` fields.

`AppInput.cpp` checks `IsTextInput()` on the captured element during drags and on the focused element for key events. `TextInputElement` returns true. `TerminalElement` returns true when it has a session.

If a native input handler changes geometry, make sure it schedules layout. For changes like scrolling, apply the offset at render time instead.

### Input Event Grace Period

**Problem:** A "grace period" blocking input events based on time-since-last-layout can create permanent blocking.

```cpp
// WRONG - grace period reset by events it guards against
void App::OnScroll(...) {
    if (elapsed < 100) return;  // Block during "layout settling"
    // ... process scroll
}

void App::markLayoutDirty() {
    _layoutChangeTime = now;  // Reset on every React commit!
}
```

**Why it breaks:** Scroll -> state update -> React re-render -> markLayoutDirty() -> grace period reset -> scroll blocked forever.

**Fix:** Use capture mechanisms instead of time-based guards:
```cpp
void App::OnScroll(...) {
    // Release capture after 1000ms of no scroll
    if (_scrollCapturedElement && elapsed > 1000) {
        _scrollCapturedElement = nullptr;
    }
    _lastScrollTime = now;
    // Use captured element or find via hit test
}
```

**Red flags:**
- "Events work once then stop working"
- "Events work after a pause but not during continuous interaction"
- Debug logging shows "blocked by grace period" continuously

### CSS `transition: "all"` Causes Zoom Stutter

**`transition: "all"` is a TypeScript error.** `TransitionShorthand` excludes the `"all"` literal (and `` `all ${string}` `` template forms) so the wrong thing fails to compile.

```tsx
// WRONG - type error, also would cause stutter during pinch zoom
<View style={{
    width: scaledSize,
    transition: "all 100ms ease-out",  // ts(2322): not assignable to TransitionValue
}} />

// CORRECT - name the properties you actually want to animate
<View style={{
    width: scaledSize,
    transition: "backgroundColor 100ms ease-out",
}} />
```

**Why the rule exists:** During pinch zoom, magnify events arrive every ~8ms. If size has 100ms transitions, each event starts a conflicting animation. The runtime still warns once per element if a non-literal string happens to parse to `"all"` at runtime, but the type system catches the common case at compile time.

**Rule:** Only transition color/opacity. Let size/position be immediate during gestures.

### Metal Renderer Batch Types

Four separate batches:
- **Regular** (`_vertices`): Elements with `borderRadius: 0`
- **SDF** (`_sdfVertices`): Elements with `borderRadius > 0`
- **Gradient** (`_gradientVertices`): Elements with gradients
- **Textured** (`_texturedVertices`): images and glyph-atlas text, keyed by (texture, luminance flag, filter)

**Problem:** Before fix, batches only flushed at EndFrame() in order: regular -> SDF -> gradient. This caused z-ordering bugs where parent SDF elements drew ON TOP of child regular elements.

**Fix:** Flush other batch types before adding to a different batch, preserving z-ordering during tree traversal.

**The same rule applies to a textured batch-KEY change.** `AddTexturedQuadUV` flushes the textured batch when the texture / luminance / filter key changes; it must flush regular, SDF and gradient FIRST (the `PushClip` / `PopClip` order), because anything pending there was submitted before the pending text. Field bug (2026-09-08): a hierarchy row's label vanished after ten seconds of panning. The tooltip HUD's text had opened a second glyph-atlas page, the re-laid-out row's remove glyph was rasterized onto it, and the page switch mid-row flushed the label's quads while the row's rounded highlight was still pending in the SDF batch - the highlight then painted over the label. Only rows that re-laid-out after the page opened were affected, which is why it looked like "the selected row loses its text". Pinned by `js/tests/metal-batch-text-over-sdf.test.tsx` (tiny atlas pages force the switch inside one label; `readPixel` at both ends).

**Lesson:** When "data is correct but rendering is wrong," check GPU pipeline (batch ordering, draw order, stencil state).

### Frame Pass Encoders

The four batch flushes share ONE render encoder while they draw into the same target (`MetalRenderer::AcquireRenderEncoder`). On Apple's tile-based GPUs every render encoder loads its target into tile memory and stores it back; the frame target is 4x MSAA at the window's pixel size (2560x1600 on the Retina test window, ~65 MB a pass), and each flush used to open its own encoder, so a typical frame paid six full loads and stores plus a separate resolve pass.

- **The store action is decided when the encoder ends** (`MTLStoreActionUnknown` at creation). `EncodeResolve` on the target's own resolve attachment ends it with `MultisampleResolve`: the frame resolves into the drawable, and a compositing layer into its resolve texture, without writing the multisampled target back. Any other end (`EndRenderEncoder`) stores.
- **Every other encoder on the frame's command buffer starts with `EndRenderEncoder()`**: compute, blit, a resolve into another texture, a layer push. Metal allows one open encoder per command buffer. A new function that encodes onto `_commandBuffer` must do the same.
- **A reused encoder resets its scissor** to the full target: the flushes set a scissor only under a clip, and a clipped flush's scissor would otherwise clip the next one.
- **A compositing layer's first pass clears it** (the first flush's load action, transparent), instead of a separate clear-only encoder; a layer that draws nothing is cleared by `PopCompositingLayer` before it resolves.

Measured (2026-10-10, M4 Pro, size-200 brush stroke): render encoders 6 -> 1 a frame, wall frame time -0.5 ms. Pinned by `js/tests/compositing.test.tsx` "Render passes sharing an encoder" (an empty layer, a scissor across shared flushes; each red against its own fix removed).
