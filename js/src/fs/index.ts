// File System Module
// Provides file system access for Explorer and other components

export type {
    FileStats,
    FileSystemAPI,
    FSResult,
    FSError,
    FSErrorCode,
    ReadDirOptions,
    WatchCallback,
    WatchEvent,
    WatchEventType,
    WatchHandle,
    WatchOptions,
} from "./types"

export { getMockFS } from "./mock"
export { getNativeFS, hasNativeFS } from "./native"
export { getFS } from "./factory"
