# Clipboard

Cross-platform native clipboard access.

## Files

- `Clipboard.h` defines `IClipboard`. `GetClipboard()` returns the installed platform service.
- `CfHtml.{h,cpp}`: Windows "HTML Format" (CF_HTML), parsed and built: the header's UTF-8 byte offsets around the markup. The fragment, and the whole HTML section, which a table reader needs because Excel opens its fragment inside the `<table>` (#1088).
- `RawImage.{h,cpp}`: which of another app's raw image formats a paste takes (a GIF, then a PNG, then a WebP, by the bytes' signatures), so an animated image keeps its frames instead of the one-frame bitmap beside it (#520). The Windows reader's pick; the Mac's raw flavours come in that order already.
- `ImageSourceURL.{h,cpp}`: a browser-copied image's source URL (`<img src>` against the page URL, CF_HTML, RFC 3986). Shared by both readers.
- `ClipboardTestMode.{h,cpp}`: under `--test` the WHOLE clipboard (text, image, and the flavours and file paths `_setClipboardForTests` writes) is an in-process buffer, below both the JS bindings and the native editor paths, so `./test.sh --parallel N` shards can never clobber each other through the machine-global pasteboard (#590).

## Implementations

| Platform | File | Backing API |
|----------|------|-------------|
| macOS | `src/platform/apple/shared/AppleClipboard.mm` | `NSPasteboard` |
| Windows | `src/platform/windows/WindowsClipboard.cpp` | `OpenClipboard`, `SetClipboardData`, `GetClipboardSequenceNumber` |

Both implement `IClipboard` (`Clipboard.h`; classes in `AppleClipboard.h` / `WindowsClipboard.h`). The entry point installs one with the other platform services (`runtime/PlatformServices.h`, #926 A13), or under `--test` installs `MakeTestModeClipboard()` (`ClipboardTestMode.cpp`), the process-local clipboard, so no test branch sits inside either platform class. The core reaches it through `GetClipboard()`.

## JS Surface

Wired through `core/scripting/bindings/TestInjectionBindings.cpp`: exposed under `magerie.*` clipboard helpers (set/get text, change-count polling, file-list, PNG dump), and `getClipboardFlavors` for smart paste (#1090, `js/src/paste`): `GetFlavors` reads the raw types, HTML, TSV and web URLs: macOS all four, Windows the types and the HTML (no TSV format exists there; web URLs wait for the #1090 Windows phase). `SetImagePNG` (`magerie.copyImagePNGToClipboard`) puts PNG bytes on the clipboard with no file between, PNG and TIFF on the Mac, CF_DIBV5 and the registered "PNG" format on Windows, for the laser's Alt capture. `SetFlavors` writes the Spreadsheet's copy as text, HTML and TSV in one change (#1088): on Windows CF_UNICODETEXT and "HTML Format", the text being the TSV.

## Change Detection

`GetChangeCount()` is intentionally coarse: the JS side polls it from a hook to invalidate cached pastes; expensive content reads only happen when the count changes. macOS returns `NSPasteboard.changeCount` (monotonic per pasteboard). Windows returns `GetClipboardSequenceNumber()` (system-wide monotonic counter).
