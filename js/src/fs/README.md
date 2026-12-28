# File System Module

Abstraction layer for file system operations. Provides a consistent API that works with both:
- **MockFileSystem** - In-memory mock for development/testing
- **Native bindings** - Real file system access via C++ (implemented for macOS and Windows)

## API Overview

```typescript
import { getFS } from "./fs"  // getFS lives in factory.ts, re-exported from index.ts

const fs = getFS()

// Reading
await fs.exists("/path/to/file")           // true/false
await fs.stat("/path/to/file")             // FSResult<FileStats>
await fs.readDir("/path/to/dir", opts?)    // FSResult<FileStats[]> (ReadDirOptions: includeHidden, recursive, maxDepth)
await fs.readFile("/path/to/file.txt")     // FSResult<string>
await fs.readFileBuffer("/path/to/a.png")  // FSResult<ArrayBuffer>

// Writing
await fs.writeFile("/path/to/file.txt", "content")
await fs.writeFileBuffer("/path/to/a.png", buffer)
await fs.mkdir("/path/to/new/dir")

// Modifying
await fs.rename("/old/path", "/new/path")
await fs.copy("/src/path", "/dest/path")
await fs.delete("/path/to/file")
await fs.deleteRecursive("/path/to/dir")

// Watching
const handle = fs.watch("/path", (event) => {
    console.log(event.type, event.path)  // "create" | "modify" | "delete" | "rename"
})
handle.unsubscribe()

// Utilities
fs.join("a", "b", "c")     // "a/b/c"
fs.dirname("/a/b/c.txt")   // "/a/b"
fs.basename("/a/b/c.txt")  // "c.txt"
fs.extname("/a/b/c.txt")   // ".txt"
fs.resolve("rel/path")     // absolute path
fs.separator / fs.homeDir / fs.tempDir
```

`getFS()` (`factory.ts`) returns `NativeFileSystem` when `magerie.fs` is bound (`hasNativeFS()`), else the mock. `NativeFileSystem` (`native.ts`) wraps the **synchronous** `magerie.fs.*` bindings in a Promise-based API: the Promise is for interface uniformity with the mock, the native call itself blocks the JS thread (only `watch` runs off-thread). Keep large reads off hot paths.

## Result Type

All async operations return `FSResult<T>`:

```typescript
type FSResult<T> =
    | { ok: true; value: T }
    | { ok: false; error: FSError }

// Usage:
const result = await fs.readFile("/path/to/file.txt")
if (result.ok) {
    console.log(result.value)  // File content
} else {
    console.error(result.error.code, result.error.message)
}
```

## Error Codes

| Code | Meaning |
|------|---------|
| `NOT_FOUND` | Path doesn't exist |
| `PERMISSION` | No permission to access |
| `IS_DIRECTORY` | Expected file, got directory |
| `NOT_DIRECTORY` | Expected directory, got file |
| `ALREADY_EXISTS` | Path already exists |
| `NOT_EMPTY` | Directory not empty (for delete) |
| `INVALID_PATH` | Malformed path |
| `UNKNOWN` | Other errors |

## Native Implementation Notes

Native bindings are exposed as `magerie.fs` (`src/core/scripting/bindings/FileSystemBindings.cpp`), backed by `src/platform/apple/shared/AppleFileSystem.mm` (Foundation + FSEvents watcher) and `src/platform/windows/WindowsFileSystem.cpp` (Win32 + `ReadDirectoryChangesW` on a dedicated watch thread).

- **Watching** - both watchers batch/debounce rapid changes before invoking the JS callback; `WatchHandle.unsubscribe()` cancels in-flight kernel waits before returning
- **Error mapping** - platform errors are mapped to `FSErrorCode`
- **Dialogs** - `showOpenDialog` / `showSaveDialog` are optional on `FileSystemAPI` and are NOT implemented by `NativeFileSystem`; production code uses `magerie.dialog.showOpenDialog(...)` (`magerie-platform.d.ts`, see `app/useDocumentOpen.ts`)

## Mock File System

The mock (`mock.ts`) provides an in-memory file system initialized with sample project data.
Used for:
- Unit tests that must not touch the real disk
- Demo/showcase purposes

```typescript
import { getMockFS } from "./fs"

const mockFS = getMockFS()
// Has sample project with Textures/, Images/, Presets/, etc.
```
