# macOS Platform

AppKit-side application code. Uses NSDocument for document lifecycle management.

## Architecture

```
MagerieDocumentController (NSDocumentController; differs only under --test)
  → MagerieDocument (NSDocument) owns file path + lifecycle
    → MagerieWindowController (NSWindowController) bridges document ↔ window
      → MagerieWindow (NSWindow) owns App, MetalRenderer, CoreTextEngine
```

## Files

### `HeadlessHost.h` / `HeadlessHost.mm`
The app with no window:
the same App, MetalRenderer (no view: it draws each frame into a texture it
owns) and CoreTextEngine a window builds, and MetalView's timer-clock pump
(Update at 60 Hz while something wants frames, a dirty frame at most every
100 ms). One board per process. `main.mm` sets the activation policy to
Prohibited (no Dock icon, no menu bar, never active) and `setsid()`s it out of
the launching shell's session; dialogs answer at once with Cancel and log
(`AppleDialogProvider.mm`); SIGTERM / SIGINT quit as `quit_app` does.
Under `--parent-pipe` (the magerie CLI's own app) or `--export-job`, stdin is
the launcher's pipe, read on a thread of its own from before the App starts:
EOF quits as SIGTERM does, a quit not finished 15 s later ends the process, and
a `detach` line ends the watch (headless.md section 12). Launched by
`magerie start`, `run` and `export-take`.

### `main.mm`
Application entry point. Creates NSApp as `MagerieApplication` (an NSApplication
whose `requestUserAttention:` declines under `--test` and `--background`, so a
launch no person made never bounces in the Dock), builds the menu
bar (app menu, File, Edit, Window), and sets the app delegate. Menu titles use the
display name from `shared/AppleAppIdentity.h`.

- **File menu**: New and Open… route to JS (`magerieNewDocument:` /
  `magerieOpenDocument:`) and load into the CURRENT window; New Window (Cmd+Shift+N)
  is NSDocumentController `newDocument:`. Save, Save As…, Revert to Saved, Close
  are the stock NSDocument actions. Open Recent is rebuilt by
  `MagerieWindowController` from `magerie.setRecentDocuments()` (not
  NSDocumentController-managed) so items open in place.
- **Connect Claude Code to Magerie** / **Disconnect Claude Code from Magerie**
  (`magerieConnectClaudeCode:` / `magerieDisconnectClaudeCode:` -> the JS
  app commands `app.connectClaudeCode` / `app.disconnectClaudeCode`, which
  Windows finds by name) turn Settings > Integrations > Claude Code on or
  off (`js/src/app/AgentConnect.tsx`). A Connect also links the bundle's
  `magerie` onto PATH when none is there (`core/os/CommandInstall.h`); it
  was once an Install / Remove pair of its own.
- **Connect Codex to Magerie** / **Disconnect Codex from Magerie**
  (`magerieConnectCodex:` / `magerieDisconnectCodex:` -> JS `app.connectCodex`
  / `app.disconnectCodex`) do the same for Codex: Settings > Integrations >
  Register with Codex, one table in Codex's `config.toml` (`core/codexconfig/`).
- **About Magerie** opens the app's own About dialog (`magerieShowAbout:` ->
  JS `app.about`), not the system panel. Check for Updates is a button
  there and has no menu item. Everything Sparkle is under
  `#if MAGERIE_SPARKLE`; the Steam flavor
  (`MAGERIE_STEAM_BUILD`) turns that off, skips `AppleUpdater.mm`, and
  `main.mm` installs `MakeNullUpdater()`. Steam owns updates there.

### `AppDelegate.h` / `AppDelegate.mm`
NSApplicationDelegate implementation.

- `--headless` outside `--test` (`TestConfig::HeadlessApp`): builds a
  `HeadlessHost` instead of any document window, opens no untitled document,
  never reopens one.

- Delegates document lifecycle to NSDocumentController
- `applicationShouldOpenUntitledFile:` → YES (shows start screen on launch)
- `applicationShouldHandleReopen:hasVisibleWindows:` → creates new document if no windows
- Application dock menu with "New Window"

### `MagerieDocument.h` / `MagerieDocument.mm`
NSDocument subclass managing document file path and lifecycle.

- `makeWindowControllers` → creates MagerieWindowController
- `readFromURL:ofType:error:` → stores file URL for JS to read via `getInitialFilePath()`
- `saveToURL:ofType:forSaveOperation:completionHandler:` → requests JS to save via App callback
- `adoptFile:` → the window switched files (Open, Open Recent): NSDocument takes the new file as a revert does, so the date a Save checks and its record of the file are the new file's; the edited state is kept, and a Save As in flight is skipped. Setting `fileURL` alone made the next Save ask "changed by another application", then "renamed" (#1071). `adoptFile:nil` (File > New): the document is untitled, so File > Save asks for a path; it once kept the last file and its Save went nowhere (#1072). A write a BlobStore reports between saves moves the date too
- `autosavesInPlace` → NO (can be revisited; SQLite's rollback journal gives us atomic writes, so the outstanding question is just macOS Versions support)
- Receives dirty state updates from JS via `updateChangeCount:`

### `MagerieWindowController.h` / `MagerieWindowController.mm`
NSWindowController subclass bridging MagerieDocument ↔ MagerieWindow.

- Creates MagerieWindow with cascading frames
- Wires App callbacks: document edited → `updateChangeCount:`, document path → `setRepresentedURL:`
- Passes initial file path to App before JS initialization
- Populates the Open Recent submenu from the App recents callback

### `Window.h` / `Window.mm`
MagerieWindow, an NSWindow subclass and NSWindowDelegate.

- Creates and owns MetalView, MetalRenderer, CoreTextEngine, App
- Custom titlebar with transparent appearance and repositioned traffic lights
- Handles window resize (`windowDidResize:`), activation (`windowDidBecomeKey:`)
- Custom `zoom:` and fullscreen animations (system animations don't call windowDidResize)
- File drag-and-drop (NSDraggingDestination, through `MagerieExternalDrag.h`); the drag cursors and count badge for the export (`SetCursorImages`); the test-only drag injector
- Cleanup on close (`windowWillClose:`): stops display link, shuts down App

### `MagerieCursorImages.h` / `MagerieCursorImages.mm`
The OS cursor for a cursor style, and that cursor as an image. The window shows it; an export draws it into its frames, from a window or headless (`SetCursorImages`).

### `AppleVoiceWindow.h` / `AppleVoiceWindow.mm`
Voice Notes over another app's window (`voice/VoiceWindow.h`), macOS 15.2+, off until its switch in Settings: ScreenCaptureKit's own picker set to one window, Control-Option-V as a Carbon hot key (press and release, no permission), a small non-activating pill in the window's corner while the person talks, SCRecordingOutput for the window's video and SCScreenshotManager for a still per laser release. It never moves, focuses or opens another app's window, and captures nothing but the window picked.

### `MagerieExternalDrag.h` / `MagerieExternalDrag.mm`
The drag destination MetalView and MagerieWindow share: the operation for a drag's pasteboard (Copy for file URLs), the drag as `ExternalDrag` (pointer in top-left points, the count, on enter each item's image from its image components, else its file's icon, at most 8), the dropped files, and the red count badge the export draws. Test only: `MagerieInjectExternalDrag` runs a view's own destination methods with a fake `NSDraggingInfo` on a pasteboard of its own (`magerie.injectExternalDrag`).

### `MetalView.h` / `MetalView.mm`
NSView subclass with CAMetalLayer for Metal rendering.

- Creates and manages CAMetalLayer
- CVDisplayLink for vsync: sets an atomic `_vsyncPending`; a main run-loop
  observer renders (avoids `dispatch_async` starvation during event floods)
- Forwards mouse/keyboard/scroll/magnify events and Force Touch pressure to App
- Pen's eraser end (#899): a local monitor reads each tablet proximity event's
  `pointingDeviceType`, and the tablet points after it carry
  `PointerEvent.eraser`. Under `--test` the native-message sender builds
  those events from CGEvents (`sendTabletMessageForTests:`)
- Handles display scale changes and clipboard paste (Cmd+V with images)
- Control-Tab goes to the JS keybindings before the Window menu's Show Next Tab
  (`offerControlTabFirst:`): an overlay that binds it keeps it (the Omni
  menu's Nodes / Library), a decline reaches the menu as before

### `RefreshTurn.h`
Which refresh gets a frame. One rule for zoom, pan and drag: a refresh is used up
by a picture drawn in it, not by having come. One with no picture (nothing
wanted, or a held button's frame with nothing to draw) still draws a change that
comes in its first half (#1489).

### `TickLog.h`
MetalView's two frame logs on stderr: `MAGERIE_PRESENT_LOG` (each rendered
frame) and `MAGERIE_TICK_LOG` (what became of each vsync). Reading them:
[docs/debugging.md](../../../../docs/debugging.md).

### `MetalView+EditMenu.mm`
A MetalView category: the File and Edit menu items carried to the app's JS
commands (one action table, also read by `listNativeMenuCommands` and
`inspectNativeMenuItem`), Cut / Copy / Paste / Select All on a focused text
field, the items' enabled state, and the Edit and history chords' checks that
`performKeyEquivalent:` asks. Undo and Redo show their command's live chord
(`magerie.setMenuCommandShortcut`, applied by `Window.mm`) but never take it:
the chord goes to the keybindings. A press the keybindings pass on (a text
field's own Cmd+Z, a dialog's Cmd+C) reaches the main menu next, and an Edit or
history item refuses it (MetalView's `declinedKeyEquivalent`), so only a
click runs the item (#1033). The OS key sender's menu pass
(`performMenuKeyEquivalentForTests:`) runs that pass without a key window.

### `MetalView+KeyEvents.mm`
A MetalView category: an NSEvent as the app's `KeyboardEvent` (its key's name, its place on the keyboard, the modifiers, whether the shortcuts declined it).

### Build inputs
- `Info.plist.in`: CMake-configured plist (bundle name and id, Sparkle feed keys).
- `Magerie.icns`: the app icon.

## Lifecycle

1. `NSDocumentController` creates `MagerieDocument` (new or from file)
2. `MagerieDocument.makeWindowControllers` creates `MagerieWindowController`
3. `MagerieWindowController` creates `MagerieWindow` with MetalView, Renderer, TextEngine, App
4. `MetalView` starts CVDisplayLink
5. CVDisplayLink fires → `renderFrame` → `app->Update()` + `app->Render()`
6. User edits → JS calls `magerie.document.setDirty(true)` → `updateChangeCount:NSChangeDone`
7. User saves (Cmd+S) → NSDocument → `saveToURL:...` → JS performs save → `completeSave(true)`
8. User closes → NSDocument shows "Save / Don't Save / Cancel" sheet if dirty
9. `windowWillClose:` → stop display link, shutdown App
