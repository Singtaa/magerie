// File system factory
// Returns the active file system implementation

import { getMockFS } from "./mock"
import { hasNativeFS, getNativeFS } from "./native"
import type { FileSystemAPI } from "./types"

// Get the active file system implementation
// In production: uses native bindings via magerie.fs
// In development/tests: falls back to MockFileSystem
export function getFS(): FileSystemAPI {
    // Check for native implementation first
    if (hasNativeFS()) {
        return getNativeFS()
    }
    // Fall back to mock
    return getMockFS()
}
