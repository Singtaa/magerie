# Apple Platform

Platform-specific implementations for macOS.

## Subdirectories

### `macos/`
AppKit-side code: application entry point, menu bar, NSDocument lifecycle,
window management, Metal view.

### `shared/`
AppKit-independent code: Metal renderer, CoreText engine, and the
`Apple*` implementations of every `src/core` platform interface
(filesystem, clipboard, dialogs, HTTP, WebSocket, video, updater, PTY,
CoreML inference, image encoders).

## Architecture

```
macOS App
 └── AppDelegate (NSApplicationDelegate, owns AppleUpdater / Sparkle)
      └── MagerieDocument (NSDocument)
           └── MagerieWindowController
                └── MagerieWindow (NSWindow)
                     ├── MetalView (NSView + CAMetalLayer + CVDisplayLink)
                     └── App (core)
                          ├── MetalRenderer (shared)
                          └── CoreTextEngine (shared)
```

## Key Design Decisions

### ARC (Automatic Reference Counting)
All Objective-C++ files use ARC. Bridge casts (`__bridge`, `__bridge_retained`) handle conversions between ObjC objects and C++ void pointers.

### Threading
CVDisplayLink runs on a background thread and only sets an atomic
`_vsyncPending` flag; a `CFRunLoopObserver` on the main run loop
(`kCFRunLoopBeforeWaiting`) picks it up and calls `renderFrame`. Not
`dispatch_async`: that gets starved during event floods. All rendering and UI
updates happen on the main thread.

### Cleanup Order
Window cleanup happens in `windowWillClose:` before the window is deallocated, not in `applicationWillTerminate:` which may run after window deallocation.

### Product identity comes from the bundle
`shared/AppleAppIdentity.h` reads the display name ("Magerie") from
`CFBundleName` at runtime; CMake writes it via `macos/Info.plist.in`.
Internal identifiers (bundle id, autosave keys, cache paths,
`TERM_PROGRAM`) do not follow the name.
