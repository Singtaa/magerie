// File System API Types
// This defines the shape of native bindings Track A needs to implement

export interface FileStats {
    name: string
    path: string           // Absolute path
    isDirectory: boolean
    isFile: boolean
    size: number           // Bytes (0 for directories)
    createdAt: number      // Unix timestamp ms
    modifiedAt: number     // Unix timestamp ms
}

export interface ReadDirOptions {
    // Include hidden files (starting with .)
    includeHidden?: boolean
    // Recursively read subdirectories (careful with large trees)
    recursive?: boolean
    // Max depth when recursive (default: unlimited)
    maxDepth?: number
}

export interface WatchOptions {
    // Watch recursively
    recursive?: boolean
    // Debounce rapid changes (ms)
    debounce?: number
    // Glob patterns to ignore (default: DEFAULT_IGNORE_PATTERNS in src/core/fs/FileSystem.h)
    ignorePatterns?: string[]
}

export type WatchEventType = "create" | "modify" | "delete" | "rename"

export interface WatchEvent {
    type: WatchEventType
    path: string
    // For rename events, the previous path
    oldPath?: string
}

export type WatchCallback = (event: WatchEvent) => void

export interface WatchHandle {
    // Stop watching
    unsubscribe: () => void
}

// Error types for better error handling
export type FSErrorCode =
    | "NOT_FOUND"        // Path doesn't exist
    | "PERMISSION"       // No permission to access
    | "IS_DIRECTORY"     // Expected file, got directory
    | "NOT_DIRECTORY"    // Expected directory, got file
    | "ALREADY_EXISTS"   // Path already exists
    | "NOT_EMPTY"        // Directory not empty (for delete)
    | "INVALID_PATH"     // Malformed path
    | "UNKNOWN"          // Other errors

export interface FSError {
    code: FSErrorCode
    message: string
    path: string
}

// Result type for operations that can fail
export type FSResult<T> =
    | { ok: true; value: T }
    | { ok: false; error: FSError }

/**
 * File System API - Native bindings interface
 *
 * All async operations return Promises.
 * All paths should be absolute.
 */
export interface FileSystemAPI {
    // Reading

    /** Check if path exists */
    exists(path: string): Promise<boolean>

    /** Get file/directory stats */
    stat(path: string): Promise<FSResult<FileStats>>

    /** Read directory contents (non-recursive by default) */
    readDir(path: string, options?: ReadDirOptions): Promise<FSResult<FileStats[]>>

    /** Read file contents as string (UTF-8) */
    readFile(path: string): Promise<FSResult<string>>

    /** Read file contents as binary (ArrayBuffer) */
    readFileBuffer(path: string): Promise<FSResult<ArrayBuffer>>

    // Writing

    /** Write string to file (creates if doesn't exist, overwrites if does) */
    writeFile(path: string, content: string): Promise<FSResult<void>>

    /** Write binary to file */
    writeFileBuffer(path: string, content: ArrayBuffer): Promise<FSResult<void>>

    /** Create directory (creates parent directories if needed) */
    mkdir(path: string): Promise<FSResult<void>>

    // Modifying

    /** Rename/move a file or directory. A file replaces a file at `newPath`
     *  (POSIX rename, on every platform); a directory onto an existing name
     *  is refused on Windows, so clear that first. */
    rename(oldPath: string, newPath: string): Promise<FSResult<void>>

    /** Copy file or directory */
    copy(srcPath: string, destPath: string): Promise<FSResult<void>>

    /** Delete file or empty directory */
    delete(path: string): Promise<FSResult<void>>

    /** Delete directory and all contents (recursive) */
    deleteRecursive(path: string): Promise<FSResult<void>>

    // Watching

    /** Watch path for changes */
    watch(path: string, callback: WatchCallback, options?: WatchOptions): WatchHandle

    // Dialogs (optional, platform-specific)

    /** Open file picker dialog */
    showOpenDialog?(options?: {
        title?: string
        filters?: { name: string; extensions: string[] }[]
        multiple?: boolean
        directory?: boolean
    }): Promise<string[] | null>

    /** Open save dialog */
    showSaveDialog?(options?: {
        title?: string
        defaultName?: string
        filters?: { name: string; extensions: string[] }[]
    }): Promise<string | null>

    // Utilities

    /** Join path segments */
    join(...segments: string[]): string

    /** Get directory name from path */
    dirname(path: string): string

    /** Get file name from path */
    basename(path: string): string

    /** Get file extension (including dot) */
    extname(path: string): string

    /** Resolve relative path to absolute */
    resolve(path: string): string

    /** Get platform-specific path separator */
    readonly separator: string

    /** Get home directory */
    readonly homeDir: string

    /** Get temp directory */
    readonly tempDir: string
}
