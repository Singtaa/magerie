# fs/

Platform-agnostic file system abstraction. `IFileSystem` defines the API; platform layers provide the implementation (macOS via `platform/apple/shared/AppleFileSystem.mm`, Windows via `platform/windows/WindowsFileSystem.cpp`; JS surface in `scripting/bindings/FileSystemBindings.cpp`).

## Public API

Defined in `FileSystem.h`:

| Category | Methods |
|----------|---------|
| Read | `Exists`, `Stat`, `ReadDir`, `ReadFile`, `ReadFileBuffer` |
| Write | `WriteFile`, `WriteFileBuffer`, `Mkdir`, `WriteFileAtomic` (temp file at its final mode, exclusive + no-follow, fsync, rename; `exclusive` never replaces: for credentials and helper scripts), `EnsurePrivateDir` (0700 / owner + SYSTEM DACL; refuses a symlink). `Stat` reports `mode` (POSIX bits, 0 on Windows) |
| Modify | `Rename`, `Copy`, `Delete`, `DeleteRecursive` |
| Lock | `TryLockFile`: an exclusive, non-blocking lock held by the returned `FileLock` until it is destroyed or the process ends (flock / LockFileEx; per open file, not per process; not inherited by children). The session manager's liveness signal (#734), and a take's (record/, #1123) |
| Watch | `Watch`, `Unwatch` |
| Update (#871) | `UpdateFileAtomic(path, content)` replaces a file a person may manage themselves (settings.json): temp file beside the real one, fsync, one replace (Windows: waits out a holder), so a kill leaves the old or the new content. Unlike `WriteFileAtomic` it keeps what the file is: a symlink at `path` stays a link and its target is replaced, the target keeps its POSIX mode (Windows: a DACL of its own is copied to the replacement), and a new file gets what a plain write gives. Both share the temp-file steps (`OpenTempBeside`, `FillTemp`, which honours the write seam) |
| Publish (#872) | `PublishFile(tmpPath, finalPath)` puts a finished temp file in place with one replace, never a delete first (the video exports' publishes). A destination it cannot replace (held past the bound on Windows, a folder) is left as it was and the file is kept beside it as `KeptAsidePath(finalPath, 2)` = `<stem> (2)<ext>`, then (3) ..., or where it is when no such name can be taken: `PublishOutcome.keptAside` says so and `path` says where. An error only when the temp file is gone. Logged as `[fs] publish ...` |
| Update if unchanged | `UpdateFileIfUnchanged(path, content, before)`: `UpdateFileAtomic` for a file someone else also writes (Codex's config.toml). The temp file goes in only while the file still holds `before` (compared just before every try), and the replace is checked after: macOS swaps the names atomically (`renamex_np` `RENAME_SWAP`; `RENAME_EXCL` when there was no file), Windows replaces with a backup name (`ReplaceFileW`; a plain move with no replace when there was none), and the displaced file must be `before`, else it is put back and the answer is false (redo the edit). The recovery deletes only a file holding the new bytes or `before`: a write it cannot put back (a second one landing on the new file first, or a failed restore) is moved beside the file as `<name>.magerie-kept-<pid>-<n>`, never over a file there, and the error names it; there is no second restore; a file deleted meanwhile stays deleted, that write kept beside it. The window left: a writer that opened the file before the replace and writes into that open file after it, for as long as it holds it open (no time bound); its bytes go to the displaced copy, deleted once it reads as `before`. Test seams: `SetBeforeReplaceForTests` runs once between the final compare and the replace, `SetBeforeRestoreForTests` once before the recovery puts a write back (`RaceNextReplaceForTests`: both as appends; JS `magerie.fs._raceNextReplaceForTests`) |
| Held files (Windows, #866) | A replace fails while any other handle has the target open, whatever its share mode; a plain write while one does not share writes; a rename while one does not share deletes. Antivirus, the indexer, a backup tool or the magerie CLI hold a file for milliseconds, so `WindowsFileSystem` retries such a `WriteFile` / `WriteFileBuffer` open, `WriteFileAtomic` replace, `PublishFile` replace or `Rename` for up to `kHeldFileWaitMs` (250 ms, `FileSystem.h`, set from a measurement on Windows), logging each blocked try (`[fs] ... held by another handle`). Not `Delete`: `Stop` deletes a dir while this process holds its own draft open. macOS has no such failure (rename replaces whatever holds the file) |
| Test seam | `InterruptNextWriteForTests(pathSuffix, bytes)` (JS `magerie.fs._interruptNextWriteForTests`): the next `WriteFile` / `WriteFileAtomic` to a path ending in the suffix stops after `bytes` bytes where a kill would leave them (a plain write: the destination truncated; an atomic write: its temp file, never renamed) and fails. One shot. Each platform write path calls `TakeWriteInterrupt`; a new write path that matters for crash safety should too |
| Held-file seam | `HoldFileForTests(path, share, releaseAfterMs)` (JS `magerie.fs._holdFileForTests`): opens `path` as another program reading it would (`read`, `readwrite`, `readwritedelete`: .NET, Get-Content, Node) and closes it on a native thread after the delay. Windows only; false elsewhere |
| Paths | `Join`, `Dirname`, `Basename`, `Extname`, `Resolve`, `Separator`, `HomeDir`, `TempDir`, `BundleResourceDir` |
| Backups (#957) | `ExcludeFromBackup(path)` leaves a folder and everything under it out of the user's backups: Time Machine's `NSURLIsExcludedFromBackupKey` on the Mac (it survives and covers the subtree); nothing to set on Windows, where the default body returns true. `IsExcludedFromBackup(path)` reads it back, true for anything under a flagged folder too (JS `magerie.fs._isExcludedFromBackupForTests`); false where the platform has no such flag. The session root is the caller |

Error handling uses `FSResult<T> = std::variant<T, FSError>`. Errors carry a typed code (`NotFound`, `Permission`, `IsDirectory`, `NotDirectory`, `AlreadyExists`, `NotEmpty`, `InvalidPath`, `Unknown`), a message, and the offending path.

## Watching

`Watch()` returns a handle that can be passed to `Unwatch()`. Events fire as `WatchEvent { type, path, oldPath? }` where type is `Create`/`Modify`/`Delete`/`Rename`. `WatchEventBatcher` coalesces rapid events within a debounce window (default 500ms) and filters ignore patterns before invoking callbacks.

Default ignore patterns exclude `.git`, `node_modules`, `.DS_Store`, `.idea`, `.vscode`, `__pycache__`, and common editor/temp files: see `DEFAULT_IGNORE_PATTERNS`.

## Files

| File | Purpose |
|------|---------|
| `FileSystem.h` | `IFileSystem` interface + `FSResult`/`FSError`/`WatchEvent` types |
| `FileSystem.cpp` | Shared helpers (`MatchesIgnorePattern`, `MatchesGlobPattern`) |
| `WatchEventBatcher.h` | Debounce + filter wrapper for watch callbacks |
| `WatchEventBatcher.cpp` | Batcher implementation |
| `LongPath.h` / `LongPath.cpp` | `OsWidePath` / `OsPath` / `OsFsPath`: every path handed to the OS: file system and SQLite (#949), media and image files (#952). Windows: 248+ chars gets the `\\?\` form (Win32 refuses 260+ otherwise; the longPathAware opt-in needs a machine setting, off by default, #949). Identity elsewhere |
| `Quarantine.h` / `Quarantine.cpp` | `ClearQuarantine(path)`: recursively strips the macOS `com.apple.quarantine` xattr from a downloaded model addon (CoreML refuses quarantined `.mlpackage`s, #343). No-op returning true on Windows. |

## Globbing

`MatchesGlobPattern()` supports `*` (any chars except `/`) and `**` (any chars including `/`). Used by watch filters and ignore pattern matching.

## Singleton

`GetFileSystem()` is the one way to reach the file system: the entry point builds it and installs it with the other platform services (`runtime/PlatformServices.h`, #926 A13), before any App, and it lives until the process ends. Before that install it fails loudly (throws under `--test`, aborts otherwise).
