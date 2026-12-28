# Source Code

Native C++ side of Magerie. All systems and main data live here; JS is UI only.

## Directory Structure

- [`core/`](core/README.md) - platform-agnostic code: elements, layout (Yoga),
  renderer interfaces, graph/pipeline engine, canvas, storage, scripting
  (QuickJS + bindings), session, video, terminal, inference.
- [`platform/`](platform/README.md) - per-OS implementations of the `core/`
  interfaces: `apple/` (Metal, CoreText, Cocoa) and `windows/` (D3D11/D2D,
  DirectWrite, Win32).
- [`tools/`](tools/README.md) - small executables built beside the app:
  `bundlec` (JS to QuickJS bytecode, build time) and `magerie-route` (ships
  with the app, behind the `magerie` shell command).

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                        Platform Layer                        │
│  apple/: Window.mm, MetalView.mm, MetalRenderer, CoreText    │
│  windows/: WinMain.cpp, D2DRenderer, DirectWriteEngine       │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                         Core Layer                           │
│      App → SceneRenderer → Element Tree → Yoga Layout        │
│      JSRuntime (QuickJS) ↔ bindings ↔ GraphCore / Pipeline   │
└─────────────────────────────────────────────────────────────┘
```

## Adding a New Platform

1. Create `platform/<os>/`.
2. Implement the interface set listed in
   [`platform/README.md`](platform/README.md#platform-interface-contract)
   (`IRenderer`, `ITextEngine`, `IFileSystem`, `DialogProvider`, clipboard,
   HTTP, WebSocket, `IVideoEngine`, `IUpdater`, `IPtyFactory`, PNG/JPEG
   encoders, the inference runtime).
3. Create the windowing / event-loop entry point: construct `App`, wire the
   renderer + text engine + filesystem before `App::Initialize()`, forward
   input, call `App::Update()` + `App::Render()` each frame (`Update()` drains
   `MainThreadQueue`).
4. Follow the Apple code as the algorithm spec; every renderer kernel must be
   byte-exact against the Mac baselines in `js/tests/kernel-parity.test.tsx`.
