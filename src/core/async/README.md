# Async: Background Task Queue

Generic thread pool for offloading heavy work (image decode, file I/O) from the main thread.

## Architecture

```
Main Thread                          Worker Threads
───────────                          ──────────────
Submit(workFn, completionFn, cancel)
  → workFn queued to _pending ────→ worker dequeues, calls workFn()
                                     result pushed to _completed
ProcessCompletions() ←───────────── completionFn(result) runs on main thread
  → returns true if any ran
  → callback marks any visible changes
```

### Components

| File | Purpose |
|------|---------|
| `TaskQueue.h` | Thread pool with submit/complete pattern |
| `TaskQueue.cpp` | Worker loop, completion processing |
| `DecodedImage.h` | Raw RGBA pixel buffer: thread-safe intermediate between decode and GPU upload |
| `MainThreadQueue.{h,cpp}` | `MainThreadQueue::Post(fn)` from any thread, `Drain()` on the main thread each host-loop tick (see below) |

### Thread Pool Sizing

`TaskQueue(numWorkers)`: pass 0 for auto-detection: `max(1, min(4, hardware_concurrency / 2))`. This keeps worker count modest since tasks are I/O-bound (image decode), not CPU-bound.

## Usage

### Basic Pattern

```cpp
#include "async/TaskQueue.h"
#include "async/DecodedImage.h"

// Submit work from main thread
auto cancel = MakeCancelToken();
taskQueue.Submit<DecodedImage>(
    // Worker thread: must be thread-safe, NO GPU/JS calls
    [&renderer, path]() -> DecodedImage {
        return renderer.DecodeImageFromFile(path);
    },
    // Main thread: safe to call GPU/JS/element APIs
    [elem, &renderer](DecodedImage decoded) {
        if (!decoded.valid()) return;
        void* texture = renderer.UploadTexture(decoded);
        // ... assign texture to element
    },
    cancel  // optional: skip completion if cancelled
);
```

### Frame Loop Integration

```cpp
// In App::Update() and App::Service(), budgeted so a burst cannot stall a frame:
_taskQueue->ProcessCompletions(kTaskCompletionBudgetUs);
```

A completion marks no frame by itself (#940), as a fired timer marks none (#932). What it changes on screen marks the frame: an element setter, a React commit from its JS callback, a write into a texture (`TextureRegistry`'s content-changed hook), or dirty Yoga. A completion that assigns element state directly, outside a setter, marks it itself (`ImageElement::SetSourceAsync` calls `MarkRenderDirty`). A completion that changes nothing on screen (an autosave tick, a document-owner beat) draws nothing. Pinned by `js/tests/completion-render-dirty.test.tsx`.

`App` owns three queues. `_taskQueue` handles general work, `_evalLane` runs pipeline evaluation and `_historyLane` handles history. Processing completions alone does not request a redraw.

### Cancellation

```cpp
// Cancel in-flight work (e.g., element destroyed, source changed):
cancel->store(true);
// If work already completed, completion callback is silently skipped.
// If work hasn't started yet, it's skipped entirely.
```

### Lifetime Safety

The cancel token pattern prevents use-after-free:
- Each `ImageElement` holds a `CancelToken` (`_loadingToken`)
- On destroy or source change, the old token is cancelled
- Worker may still be running, but its completion is never delivered

## Current Users

| Caller | Work (worker thread) | Completion (main thread) |
|--------|---------------------|--------------------------|
| `ImageElement::SetSourceAsync` | `IRenderer::DecodeImageFromFile` | `IRenderer::UploadTexture` → assign to element → `MarkRenderDirty` |
| `TextureRegistry::LoadImageFromDataAsyncCached` (AGR P4.4b, #319) | `IRenderer::DecodeImageFromData` | `IRenderer::UploadTexture` → `RegisterTexture` → decode-cache insert → deliver textureId to waiters. Keyed by assetRef: a decode cache + in-flight coalescing dedup repeat/concurrent requests. Reached from JS via `gpu.loadImageFromBytesAsync` (MAL and User Library pictures, and the fallback below). |
| `TextureRegistry::LoadImageAsyncCached` | the caller's read, then `IRenderer::DecodeImageFromData` | as above, same cache. `gpu.loadImageFromDocumentAsync` reads an asset from its document file read-only (as the timelapse segment copy does) and keeps the bytes only when they hash to the SHA-256 the document lists, keyed by the asset and that hash: the Image executor and ImageControl read embedded pictures this way, so the main thread reads nothing; they read on the main thread only when this fails. |
| `TextureRegistry::LoadImageAsync` | the caller's read, then `IRenderer::DecodeImageFromData` | `UploadTexture` → `RegisterTexture` → deliver; no cache, no coalescing, the caller holds the only reference. `gpu.loadImageFromDocumentAsync(..., { cache: false })`: a reopened Flipbook's frames, each copied into its canvas and let go, which the cache would keep alive. |
| `canvas.peekTimelapseAsync` | a parked recording's manifest read from its document file read-only, hashed against the one the document lists, then `CanvasRecorder::PeekBytes` | the peek (or null) to the JS callback: the Timelapse node's first look at a reopened canvas's recording |

## MainThreadQueue

Fire-and-forget worker-to-main-thread hop, no result type or cancel token. `App::Update()` drains it every frame on both platforms; `WindowsFrameLoop.cpp` also drains between ticks. Users: `Pipeline.cpp`, `WatchEventBatcher`, and the HTTP / Pipeline / Progress / Updater bindings; Windows HTTP + WebSocket completions. Apple impls may use GCD instead; both coexist.

## IRenderer Async API

Three virtual methods on `IRenderer` support the decode/upload split:

| Method | Thread Safety | Purpose |
|--------|--------------|---------|
| `DecodeImageFromFile(path)` | Thread-safe | Decode image file → raw RGBA pixels |
| `DecodeImageFromData(data, len)` | Thread-safe | Decode image buffer → raw RGBA pixels |
| `UploadTexture(DecodedImage)` | Main thread only | Upload raw pixels → GPU texture handle |

Both `MetalRenderer` and `D2DRenderer` implement these. The original `LoadImageFromFile`/`LoadImageFromData` remain available for synchronous callers (TextureRegistry, GPU pipeline).

## Dependencies

None (standard C++ threading primitives: `std::thread`, `std::mutex`, `std::condition_variable`).

## Extending

To add new async work types, follow the pattern:

1. Define a thread-safe work function that returns a result type
2. Define a main-thread completion that consumes the result
3. Call `taskQueue.Submit<ResultType>(work, completion, cancel)`
4. Hold a `CancelToken` for lifetime management
