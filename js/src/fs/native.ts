// Native File System Implementation
// Wraps the synchronous C++ bindings with Promise-based API

import type {
    FileSystemAPI,
    FileStats,
    FSResult,
    ReadDirOptions,
    WatchCallback,
    WatchHandle,
    WatchOptions,
} from "./types"

// Declare the native magerie.fs bindings
declare const magerie: {
    fs: {
        exists(path: string): boolean
        stat(path: string): FSResult<FileStats>
        readDir(path: string, options?: ReadDirOptions): FSResult<FileStats[]>
        readFile(path: string): FSResult<string>
        readFileBuffer(path: string): FSResult<ArrayBuffer>
        writeFile(path: string, content: string): FSResult<void>
        writeFileBuffer(path: string, content: ArrayBuffer): FSResult<void>
        mkdir(path: string): FSResult<void>
        rename(oldPath: string, newPath: string): FSResult<void>
        copy(srcPath: string, destPath: string): FSResult<void>
        delete(path: string): FSResult<void>
        deleteRecursive(path: string): FSResult<void>
        watch(path: string, callback: WatchCallback, options?: WatchOptions): WatchHandle
        join(...segments: string[]): string
        dirname(path: string): string
        basename(path: string): string
        extname(path: string): string
        resolve(path: string): string
        readonly separator: string
        readonly homeDir: string
        readonly tempDir: string
    }
}

class NativeFileSystem implements FileSystemAPI {
    get separator(): string {
        return magerie.fs.separator
    }

    get homeDir(): string {
        return magerie.fs.homeDir
    }

    get tempDir(): string {
        return magerie.fs.tempDir
    }

    async exists(path: string): Promise<boolean> {
        return magerie.fs.exists(path)
    }

    async stat(path: string): Promise<FSResult<FileStats>> {
        return magerie.fs.stat(path)
    }

    async readDir(path: string, options?: ReadDirOptions): Promise<FSResult<FileStats[]>> {
        return magerie.fs.readDir(path, options)
    }

    async readFile(path: string): Promise<FSResult<string>> {
        return magerie.fs.readFile(path)
    }

    async readFileBuffer(path: string): Promise<FSResult<ArrayBuffer>> {
        return magerie.fs.readFileBuffer(path)
    }

    async writeFile(path: string, content: string): Promise<FSResult<void>> {
        return magerie.fs.writeFile(path, content)
    }

    async writeFileBuffer(path: string, content: ArrayBuffer): Promise<FSResult<void>> {
        return magerie.fs.writeFileBuffer(path, content)
    }

    async mkdir(path: string): Promise<FSResult<void>> {
        return magerie.fs.mkdir(path)
    }

    async rename(oldPath: string, newPath: string): Promise<FSResult<void>> {
        return magerie.fs.rename(oldPath, newPath)
    }

    async copy(srcPath: string, destPath: string): Promise<FSResult<void>> {
        return magerie.fs.copy(srcPath, destPath)
    }

    async delete(path: string): Promise<FSResult<void>> {
        return magerie.fs.delete(path)
    }

    async deleteRecursive(path: string): Promise<FSResult<void>> {
        return magerie.fs.deleteRecursive(path)
    }

    watch(path: string, callback: WatchCallback, options?: WatchOptions): WatchHandle {
        return magerie.fs.watch(path, callback, options)
    }

    join(...segments: string[]): string {
        return magerie.fs.join(...segments)
    }

    dirname(path: string): string {
        return magerie.fs.dirname(path)
    }

    basename(path: string): string {
        return magerie.fs.basename(path)
    }

    extname(path: string): string {
        return magerie.fs.extname(path)
    }

    resolve(path: string): string {
        return magerie.fs.resolve(path)
    }
}

// Check if native bindings are available
export function hasNativeFS(): boolean {
    return typeof magerie !== "undefined" && magerie.fs !== undefined
}

// Singleton instance
let nativeFSInstance: NativeFileSystem | null = null

export function getNativeFS(): NativeFileSystem {
    if (!nativeFSInstance) {
        nativeFSInstance = new NativeFileSystem()
    }
    return nativeFSInstance
}
