# dialogs/

Cross-platform native dialog abstraction. Declares the `DialogProvider` interface that platform layers (macOS `NSAlert`/`NSOpenPanel`, Windows `MessageBox`/`IFileDialog`) implement.

## Public API

Defined in `DialogProvider.h`:

| Method | Purpose |
|--------|---------|
| `ShowAlert(AlertOptions, AlertCallback)` | Modal alert with buttons (default / cancel / destructive) |
| `ShowOpenPanel(OpenPanelOptions, OpenPanelCallback)` | File/directory picker, optional multi-select and extension filter |
| `ShowSavePanel(SavePanelOptions, SavePanelCallback)` | Save-as dialog with default filename, starting folder (`defaultPath`, used only when it is a directory) and extension filter |
| `ShowEyedropper(EyedropperCallback)` | Native screen color sampler |
| `OpenUrl(url)` | Open URL in the system default browser |
| `VideosFolder()` | The person's videos folder (Movies on the Mac, `FOLDERID_Videos` on Windows), where a never-saved board's takes go |
| `RevealInFileManager(path)` | Show the file selected in Finder (`activateFileViewerSelectingURLs`) or Explorer (`SHOpenFolderAndSelectItems`) |
| `MoveToTrash(path, error)` | Into the Trash (`trashItemAtURL`) or Recycle Bin (`IFileOperation` with `FOF_ALLOWUNDO`), where Put Back brings it back |

All methods return immediately; results arrive through callbacks on the main thread.

`GetDialogs()` (`DialogProvider.cpp`) is the one way to reach the provider: the entry point builds it (`MakeAppleDialogProvider` / `MakeWindowsDialogProvider`) and installs it with the other platform services (`runtime/PlatformServices.h`, #926 A13). Before that install it fails loudly.

**Each dialog belongs to the window that asked (#748).** Every window has its own `App` and JS runtime, so each options struct carries `parentWindow`, the asking App's native window (`BindingServices::dialogParentWindow`, which `App::SetDialogParentWindow` keeps: `NSWindow*` / `HWND`). macOS presents the alert and the panels as sheets on it, never on `[NSApp keyWindow]`: a sheet on another window did not keep the asking window open. A null `parentWindow` (headless) falls back to the key / active window. The answer itself can still outlive the asker (a window closing under the eyedropper, a hot reload under a sheet); `DialogBindings` tracks every pending callback per App and releases it before the runtime goes, so a late answer calls nothing.

## Platform implementations

- **macOS:** `src/platform/apple/shared/AppleDialogProvider.mm`: uses `NSAlert`, `NSOpenPanel`, `NSSavePanel`, `NSColorSampler`
- **Windows:** `src/platform/windows/WindowsDialogProvider.cpp`: uses `MessageBox`, `IFileDialog`
- JS surface: `src/core/scripting/bindings/DialogBindings.cpp`

## Files

| File | Purpose |
|------|---------|
| `DialogProvider.h` | Interface + option/callback structs |
| `DialogExpectations.h` / `.cpp` | Under `--test` only (#922 M22): the dialogs a test said it would raise. `DialogBindings` puts every alert / Open / Save through `Meet` before the provider: the first expectation of that kind whose `titleMatch` is in the title is used up and, when it carries an answer, answers on a later main-thread drain (both platforms alike); a dialog that meets none is recorded as unexpected and goes to the provider as before. Per App (`DialogBindingState`). Outside `--test` nothing is matched or recorded. Kind `Native`: a window the app showed WITHOUT the provider, which `_takeUnexpected` takes from `DialogProvider::TakeForeignWindowsForTests` (macOS: `AppleForeignWindowWatch`) and closes unless expected. The JS side: `js/tests/framework/dialogs.ts`. |
