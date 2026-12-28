# Architecture Notes

## Clean architecture: the definition (2026-10-20)

The review measured against it is reviews/clean-architecture-2026-10-20.md; fixes are tracked in #926.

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
- Callers never need to know call order or repeat configuration. The module sequences itself and has sensible defaults: no "remember to call `dispose()` first", no "close it this other way" (see the agent test in the review).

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
- The runner registers every file in one place (`js/tests/index.tsx`, about 1,530 lines of imports).
- The test bundle is separate from the app bundle.
- The tests-tsc ratchet and the test-quality gate scan `js/tests/`.
- Co-locating would need a globbing registry and an app-bundle exclusion, for little gain.
- The real cost is different: tests import feature internals (270 allowlisted deep imports, `scripts/check-deep-imports.mjs`). That allowlist is the debt to shrink. A test drives the feature through its entry file unless it pins an internal on purpose.

**Layer tables:** features are the folders. The tables below do not group folders into technical layers; they only say which way a feature may depend.

### Dependency direction, native (`src/`)

Lower never includes higher. Same-layer edges are allowed if acyclic. Gated by `scripts/check-native-layers.mjs`, which holds this table as code: a new folder fails until it has a layer.

| # | Layer | Folders | May include |
|---|---|---|---|
| 0 | Vendored | quickjs, yoga, sqlite, libtess2, libvterm, libdeflate | itself |
| 1 | Foundation | `Types.h` (value types), `Style.h` (style vocabulary), json, crypto, path, imaging, lasso, async, fs (interface), power, progress, runtime (main loop, app-data dir, crash kill point, test config), os shim | 0 |
| 2 | Boundaries | dialogs, clipboard, updater, websocket; and the `I*` headers in feature folders: IRenderer, ITextEngine, IVideoEngine, IPty (`terminal/Pty.h`) | 0-1 |
| 3 | Features | elements, renderer (scene walk), input (hit testing), animation, canvas, stroke, pipeline, graph, actions, video, storage, session, settings, sheet, terminal, http, icon, inference | 0-2, never a platform SDK |
| 4 | Bindings | `scripting/`, `scripting/bindings/` | 0-3 |
| 5 | Composition root | `app/` (App), the platform entry points (WinMain, main.mm, HeadlessHost.mm: the app with no window) | everything |
| P | Backends | `platform/apple/*`, `platform/windows/*` (their entry points are layer 5) | 0-3, implementing layer-2 interfaces; only backends and layer 5 include them |

- **Platform code** lives in `platform/`, behind a layer-2 interface. No `#if _WIN32` logic in layers 1-4 beyond one os shim header.
- **Platform services** are provided one way: injected at `App::Initialize`. Not globals, singletons and link-time factories side by side.
- **Bindings** get the services they use passed in (a `TextureRegistry&`, a `TaskQueue&`), not `App.h` as a service locator. Binding state belongs to the JS runtime. No new interface wraps App: that would be an adapter around internal code.
- **How bindings reach App (#926 A6).** Binding state lives in the JS runtime (`JSRuntime::CreateState` / `FindState`; the creation list is `scripting/bindings/BindingStates.cpp`, destroyed in reverse). Services come from `BindingServices` through `JSRuntime::Services(ctx)`: App fills it and changes an owner and its field together (`App::Set` / `App::Release`); `js/tests/binding-services.test.tsx` catches a missed set and the golden path's quit check a missed clear. The five bindings files that still include `App.h` call App behaviour, not a service: Document (the save flow, document owners, the reload hand-off), Element and its internal header (window, cursor, menus, input dispatch), MCP (its endpoint port, input dispatch) and Video's two engine test hooks. `check-native-layers.mjs` holds `bindings -> app` at five: a new one fails.
- **Include spelling (#926 A12).** One spelling per header, so grep finds every includer and no stray root decides what a name means: a core header from `src/core` (`"fs/FileSystem.h"`), a platform header from `src` (`"platform/windows/WindowsClipboard.h"`, also inside `platform/windows/`), never a bare same-folder name or `../`. Magerie's include roots are `src`, `src/core` and `src/core/layout` (for Yoga's own `<yoga/...>`); vendored libraries keep their own spelling (`"quickjs.h"`, `"vterm.h"`, `"sqlite3.h"`, `"tesselator.h"`). Gated by `check-include-spelling`.
- **How platform services reach the core (#926 A13).** One way in. Each entry point (`main.mm`, `WinMain.cpp`) builds a `PlatformServices` (file system, updater, dialogs, inference runtime, clipboard, and the factories for each App's video and terminal engines) and calls `InstallPlatformServices` once, before any window or App; the services are never deleted, so they outlive every App, static destructor and atexit handler. Each has one spelling (`GetFileSystem()`, `GetUpdater()`, `GetDialogs()`, `GetInference()`, `GetClipboard()`, `CreateVideoEngine()`, `CreateTerminalEngine()`), and `Platform()` before install fails loudly. They are process-scoped, so they are not in `BindingServices` (App-scoped, all released at Shutdown). Per-window things (renderer, text engine, dialog parent) stay per App. A `Null` updater or inference runtime and the `--test` clipboard are the entry point's explicit choices. OS calls with no service (pid, sockets, spawn) are in `src/core/os/`, one body per platform picked by CMake. Gated by `check-platform-services` and `check-core-platform-if`.

### Dependency direction, JS (`js/src/`)

Every edge counts: value, type, inline `import()`, `require`, and the alias. Lower never imports higher.

| # | Tier | Folders |
|---|---|---|
| 0 | Native contract | `magerie*.d.ts`, `globals.d.ts` |
| 1 | Kernel | styles, utils, signal |
| 2 | UI engine | reconciler, primitives, theme, number-drag |
| 3 | Data model | graph-model, node-types |
| 4 | Execution | pipeline-core, pipeline, nodes; the domain engines video, vector, canvas2d, share, addons, brush-simple |
| 5 | Document | document, assets, mal, canvas |
| 6 | UI kit | components (kit only; app pages live in their features) |
| 7 | Features | node-graph (core, then feature sub-folders: video, frame, paint), brush, lasso, mcp, panels, settings, ... |
| 8 | App | app, `index.tsx` |

- **Calling upward:** a lower tier that must call upward declares a provider in its own `types.ts`, and the higher tier installs it. Only at a genuine inversion, not to dodge an import.
- **`magerie-react`** is a facade for the app tier only; nothing in tiers 1-6 imports it.
- **Node domains** (video, brush, flipbook, frame) are separable feature folders, so non-core domains can lazy-load. Paint is not one: it is the board's own tool over every paintable body (Image, Flipbook, Brush preview), used from the slot, framing and the bodies, so it stays node-graph core (#926 A10 step 3). Inside node-graph each is a domain folder (`node-graph/video/` and so on, #926 A10) that the rest of node-graph reaches only through its `index.ts`, ideally only to register it (`registerNodeBody`). The layers gate holds this: `SUBMODULES` lists the domains, an import past a domain's index fails, and `CORE_TO_DOMAIN` counts core's imports of each, shrink-only. Its report also gives the names those imports take (the core's own, and the entry's re-exports apart), the measure a seam moves, and `DOMAIN_NAMES` holds both per domain, shrink-only too.
- **Domain engines** (#926 A3): a domain's model and logic with no UI sits in Execution, beside the nodes that run it; its UI is a node-graph sub-folder at Features. They were listed under Features and Document, but none has a `.tsx` file or imports anything above Execution, so the table was wrong, not the code.
  - **video:** the composition descriptor, timeline maths and audio reads. It imports signal, utils and pipeline-core.
  - **vector:** path fitting and the vector algorithms, over graph-model's data shapes. It imports graph-model, utils and styles.
  - **canvas2d:** the Canvas2D surface that script and Renderer2D nodes draw through. It imports pipeline and utils.
  - **share:** the magerie.com/share client, the paused flag and the publish sources the Publish node lists. It imports api-target and utils.
  - **addons:** the on-device model registry, install lifecycle and manager the Addon nodes run on. It imports fs and utils; its UI and the `useAddons` hook are the Settings page's, in settings.
  - **brush-simple:** the Simple brush mode's categories and macro maths, which the Brush node's defaults start from. It imports node-types only; `createDefaultBrushDefinition` is node-types' too, data beside its `BrushDefinition` type.
  - The gate's `ENGINES` set holds them there: an import of React, of the UI engine tier or of anything higher, or a `.tsx` file, fails the check.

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
- **Edges point down**, and a gate checks it.
- **The contract file changes** in the same commit as the behaviour it describes.

### Enforcement (today vs needed)

**Today:**
- `check-module-dag`: JS cycles, and the JS tier table counting every edge kind.
- `check-native-layers`: the C++ include direction (the native table above), every include spelling resolved; today's upward includes and same-layer cycles a shrink-only baseline.
- `check-core-platform-if`: platform `#if` lines in `src/core` outside `os/`, an exact per-file list, shrink only (#926 A13).
- `check-deep-imports`: every js/src import into another module's internals, type-only and inline `import("...")` types included (#922 L7); js/tests value imports, a shrink-only allowlist.
- `check-shape-files`: no code in a types.ts; the types an entry exports come from its types.ts (today's exceptions a by-name, shrink-only list); the unused-export ratchet.
- `check-binding-decls`: names only, plus the js/src declaration files typecheck.
- `check-js-boundary`.
- `check-handle-ownership`: every handed-back texture, id, subscription or `*Handle` typed with `magerie-handles.d.ts` and tagged `@owns` / `@borrowed`; a binding that mints a texture through TextureRegistry must be declared so (#926 A4).

**Needed:**
- a binding signature check (argument counts, null returns);
- a single-consumer check for `utils/` and the kit.

## Code Sharing Breakdown

Target platforms: macOS, Windows (iOS planned)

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

**Sharing percentages:**
- macOS <-> iOS: ~95% (everything except windowing)
- macOS <-> Windows: ~70% (core + scripting + JS, different GPU/text backends)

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
    │   └── shared/     # Implementations shared between macOS and future iOS
    └── windows/        # WinMain.cpp + all Windows implementations
```

### Interface-to-Implementation Mapping

| Interface | macOS/iOS Implementation | Windows Implementation |
|-----------|--------------------------|------------------------|
| `IRenderer` (`core/renderer/IRenderer.h`) | `MetalRenderer` (`platform/apple/shared/MetalRenderer.mm`) | `D2DRenderer` (`platform/windows/D2DRenderer.cpp`) |
| `ITextEngine` (`core/renderer/ITextEngine.h`) | `CoreTextEngine` (`platform/apple/shared/CoreTextEngine.mm`) | `DirectWriteEngine` (`platform/windows/DirectWriteEngine.cpp`) |
| `FileSystem` (`core/fs/FileSystem.h`) | `AppleFileSystem` (`platform/apple/shared/AppleFileSystem.mm`) | `WindowsFileSystem` (`platform/windows/WindowsFileSystem.cpp`) |
| `DialogProvider` (`core/dialogs/DialogProvider.h`) | `AppleDialogProvider` (`platform/apple/shared/AppleDialogProvider.mm`) | `WindowsDialogProvider` (`platform/windows/WindowsDialogProvider.cpp`) |

### Build System (CMake)

Platform selection in `CMakeLists.txt`:
- `if(APPLE)` → sets `MAGERIE_PLATFORM` to `"macos"` (or `"ios"`)
- `elseif(WIN32)` → sets `MAGERIE_PLATFORM` to `"windows"`
- Platform sources, include paths, and link libraries are conditionally added based on `MAGERIE_PLATFORM`
- macOS links Metal, MetalKit, Cocoa, CoreText, CoreGraphics, CoreServices, plus CoreML (on-device models) and AVFoundation / CoreMedia / CoreVideo (video)
- Windows links d3d11, dxgi, d2d1, dwrite, windowscodecs, plus winhttp, IMM32, Media Foundation (`mfplat`/`mfreadwrite`) and the Velopack static lib

## Architectural Gotchas

### Input Events Are Render-Dirty, Not Layout-Dirty (AGR P1.4)

`App::OnPointerEvent` (captured moves), `OnScroll`, `OnMagnify`, `OnKeyboardEvent`, and hover-path transitions mark **`_renderDirty` only**. Layout changes from input flow through the reconciler (React commit → `SetDirty()`), and the two native-side consumers of input that bypass React are render-time anyway: scroll offsets are composed in `GetWorldTransform()` / `BoxElement::Render` (never in `UpdateLayoutRects`), and text selection is drawn from `TextInputElement` fields.

The one exception: elements whose **native input handling can change their geometry** must opt into layout. Today that is text inputs (`Element::IsTextInput()`: native typing changes intrinsic size), checked for the captured element on drags and the focused element on key events.

**If you add a native element that mutates layout-relevant state directly inside its input handlers** (not via React), it will render stale rects until the next unrelated layout. Either consume the state at render time (preferred: scroll offset is the model) or extend the opt-in check in `App.cpp`. History: the blanket `_layoutDirty` this replaced forced a whole-tree Yoga pass + rect walk per pointer/scroll/key event (audit B15/B16); issue #56 (TextInput drag-selection going stale) is the regression class to watch.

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

**The same rule applies to a textured batch-KEY change.** `AddTexturedQuadUV` flushes the textured batch when the texture / luminance / filter key changes; it must flush regular, SDF and gradient FIRST (the `PushClip` / `PopClip` order), because anything pending there was submitted before the pending text. Field bug (2026-09-08, #619): a hierarchy row's label vanished after ten seconds of panning. The tooltip HUD's text had opened a second glyph-atlas page, the re-laid-out row's remove glyph was rasterized onto it, and the page switch mid-row flushed the label's quads while the row's rounded highlight was still pending in the SDF batch - the highlight then painted over the label. Only rows that re-laid-out after the page opened were affected, which is why it looked like "the selected row loses its text". Pinned by `js/tests/metal-batch-text-over-sdf.test.tsx` (tiny atlas pages force the switch inside one label; `readPixel` at both ends).

**Lesson:** When "data is correct but rendering is wrong," check GPU pipeline (batch ordering, draw order, stencil state).

### Frame Pass Encoders

The four batch flushes share ONE render encoder while they draw into the same target (`MetalRenderer::AcquireRenderEncoder`). On Apple's tile-based GPUs every render encoder loads its target into tile memory and stores it back; the frame target is 4x MSAA at the window's pixel size (2560x1600 on the Retina test window, ~65 MB a pass), and each flush used to open its own encoder, so a typical frame paid six full loads and stores plus a separate resolve pass.

- **The store action is decided when the encoder ends** (`MTLStoreActionUnknown` at creation). `EncodeResolve` on the target's own resolve attachment ends it with `MultisampleResolve`: the frame resolves into the drawable, and a compositing layer into its resolve texture, without writing the multisampled target back. Any other end (`EndRenderEncoder`) stores.
- **Every other encoder on the frame's command buffer starts with `EndRenderEncoder()`**: compute, blit, a resolve into another texture, a layer push. Metal allows one open encoder per command buffer. A new function that encodes onto `_commandBuffer` must do the same.
- **A reused encoder resets its scissor** to the full target: the flushes set a scissor only under a clip, and a clipped flush's scissor would otherwise clip the next one.
- **A compositing layer's first pass clears it** (the first flush's load action, transparent), instead of a separate clear-only encoder; a layer that draws nothing is cleared by `PopCompositingLayer` before it resolves.

Measured (2026-10-10, M4 Pro, size-200 brush stroke): render encoders 6 -> 1 a frame, wall frame time -0.5 ms. Pinned by `js/tests/compositing.test.tsx` "Render passes sharing an encoder" (an empty layer, a scissor across shared flushes; each red against its own fix removed).
