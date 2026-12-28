// Mock File System - For development before native bindings exist
// This allows Track B to build Explorer interactions while Track A implements native FS

import type {
    FileSystemAPI,
    FileStats,
    FSResult,
    FSError,
    ReadDirOptions,
    WatchCallback,
    WatchHandle,
    WatchOptions,
} from "./types"

// In-memory file system for mocking
interface MockNode {
    name: string
    isDirectory: boolean
    content?: string          // For files
    children?: Map<string, MockNode>  // For directories
    createdAt: number
    modifiedAt: number
}

function createError(code: FSError["code"], message: string, path: string): FSError {
    return { code, message, path }
}

function fail<T>(code: FSError["code"], message: string, path: string): FSResult<T> {
    return { ok: false, error: createError(code, message, path) }
}

function success<T>(value: T): FSResult<T> {
    return { ok: true, value }
}

class MockFileSystem implements FileSystemAPI {
    private root: MockNode
    private watchers: Map<string, Set<WatchCallback>> = new Map()

    readonly separator = "/"
    readonly homeDir = "/Users/demo"
    readonly tempDir = "/tmp"

    constructor() {
        // Initialize with sample project structure
        this.root = this.createSampleProject()
    }

    private createSampleProject(): MockNode {
        const now = Date.now()

        const createFile = (name: string, content: string = ""): MockNode => ({
            name,
            isDirectory: false,
            content,
            createdAt: now - Math.random() * 86400000,
            modifiedAt: now - Math.random() * 3600000,
        })

        const createDir = (name: string, children: MockNode[]): MockNode => ({
            name,
            isDirectory: true,
            children: new Map(children.map(c => [c.name, c])),
            createdAt: now - Math.random() * 86400000 * 7,
            modifiedAt: now - Math.random() * 86400000,
        })

        return createDir("project", [
            createDir("Textures", [
                createFile("Wood Grain.png"),
                createFile("Marble Surface.png"),
                createFile("Brushed Metal.png"),
                createFile("Canvas Fabric.png"),
            ]),
            createDir("Images", [
                createFile("Reference Photo.png"),
                createFile("Initial Sketch.png"),
                createDir("Backgrounds", [
                    createFile("Sunset.jpg"),
                    createFile("Forest.jpg"),
                    createFile("City Night.jpg"),
                ]),
            ]),
            createDir("Presets", [
                createFile("Warm Tones.preset"),
                createFile("Cool Blues.preset"),
                createFile("Vintage Film.preset"),
            ]),
            createDir("Materials", [
                createFile("Skin Shader.mat"),
                createFile("Glass Refraction.mat"),
            ]),
            createFile("Project Notes.md", "# Project Notes\n\nTODO: Add notes here"),
            createFile("main.mage", '{"version": 1, "nodes": []}'),
        ])
    }

    private parsePath(path: string): string[] {
        // Normalize and split path
        const normalized = path.replace(/\\/g, "/").replace(/\/+/g, "/")
        const parts = normalized.split("/").filter(Boolean)
        // Remove leading "project" if present (our mock root)
        if (parts[0] === "project") {
            return parts.slice(1)
        }
        return parts
    }

    private getNode(path: string): MockNode | null {
        const parts = this.parsePath(path)
        let current = this.root

        for (const part of parts) {
            if (!current.isDirectory || !current.children) {
                return null
            }
            const next = current.children.get(part)
            if (!next) {
                return null
            }
            current = next
        }

        return current
    }

    private getParentAndName(path: string): { parent: MockNode; name: string } | null {
        const parts = this.parsePath(path)
        if (parts.length === 0) return null

        const name = parts.pop()!
        let parent = this.root

        for (const part of parts) {
            if (!parent.isDirectory || !parent.children) {
                return null
            }
            const next = parent.children.get(part)
            if (!next) {
                return null
            }
            parent = next
        }

        return { parent, name }
    }

    private nodeToStats(node: MockNode, path: string): FileStats {
        return {
            name: node.name,
            path,
            isDirectory: node.isDirectory,
            isFile: !node.isDirectory,
            size: node.content?.length ?? 0,
            createdAt: node.createdAt,
            modifiedAt: node.modifiedAt,
        }
    }

    private emitWatch(path: string, type: "create" | "modify" | "delete" | "rename", oldPath?: string) {
        // Check all watchers to see if they match this path
        for (const [watchPath, callbacks] of this.watchers) {
            if (path.startsWith(watchPath) || watchPath.startsWith(path)) {
                for (const cb of callbacks) {
                    cb({ type, path, oldPath })
                }
            }
        }
    }

    // API Implementation

    async exists(path: string): Promise<boolean> {
        return this.getNode(path) !== null
    }

    async stat(path: string): Promise<FSResult<FileStats>> {
        const node = this.getNode(path)
        if (!node) {
            return fail("NOT_FOUND", `Path not found: ${path}`, path)
        }
        return success(this.nodeToStats(node, path))
    }

    async readDir(path: string, options?: ReadDirOptions): Promise<FSResult<FileStats[]>> {
        const node = this.getNode(path)
        if (!node) {
            return fail("NOT_FOUND", `Directory not found: ${path}`, path)
        }
        if (!node.isDirectory) {
            return fail("NOT_DIRECTORY", `Not a directory: ${path}`, path)
        }

        const results: FileStats[] = []
        const children = Array.from(node.children?.values() ?? [])

        for (const child of children) {
            if (!options?.includeHidden && child.name.startsWith(".")) {
                continue
            }

            const childPath = `${path}/${child.name}`
            results.push(this.nodeToStats(child, childPath))

            // Recursive reading
            if (options?.recursive && child.isDirectory) {
                const depth = (options.maxDepth ?? Infinity) - 1
                if (depth > 0) {
                    const subResult = await this.readDir(childPath, {
                        ...options,
                        maxDepth: depth,
                    })
                    if (subResult.ok) {
                        results.push(...subResult.value)
                    }
                }
            }
        }

        // Sort: directories first, then alphabetically
        results.sort((a, b) => {
            if (a.isDirectory !== b.isDirectory) {
                return a.isDirectory ? -1 : 1
            }
            return a.name.localeCompare(b.name)
        })

        return success(results)
    }

    async readFile(path: string): Promise<FSResult<string>> {
        const node = this.getNode(path)
        if (!node) {
            return fail("NOT_FOUND", `File not found: ${path}`, path)
        }
        if (node.isDirectory) {
            return fail("IS_DIRECTORY", `Cannot read directory as file: ${path}`, path)
        }
        return success(node.content ?? "")
    }

    async readFileBuffer(path: string): Promise<FSResult<ArrayBuffer>> {
        const result = await this.readFile(path)
        if (!result.ok) return result as FSResult<ArrayBuffer>
        const encoder = new TextEncoder()
        return success(encoder.encode(result.value).buffer as ArrayBuffer)
    }

    async writeFile(path: string, content: string): Promise<FSResult<void>> {
        const info = this.getParentAndName(path)
        if (!info) {
            return fail("INVALID_PATH", `Invalid path: ${path}`, path)
        }

        const { parent, name } = info
        if (!parent.isDirectory || !parent.children) {
            return fail("NOT_DIRECTORY", `Parent is not a directory: ${path}`, path)
        }

        const existing = parent.children.get(name)
        if (existing?.isDirectory) {
            return fail("IS_DIRECTORY", `Cannot write to directory: ${path}`, path)
        }

        const now = Date.now()
        const isNew = !existing

        parent.children.set(name, {
            name,
            isDirectory: false,
            content,
            createdAt: existing?.createdAt ?? now,
            modifiedAt: now,
        })

        this.emitWatch(path, isNew ? "create" : "modify")
        return success(undefined)
    }

    async writeFileBuffer(path: string, content: ArrayBuffer): Promise<FSResult<void>> {
        const decoder = new TextDecoder()
        return this.writeFile(path, decoder.decode(content))
    }

    async mkdir(path: string): Promise<FSResult<void>> {
        const info = this.getParentAndName(path)
        if (!info) {
            return fail("INVALID_PATH", `Invalid path: ${path}`, path)
        }

        const { parent, name } = info
        if (!parent.isDirectory || !parent.children) {
            return fail("NOT_DIRECTORY", `Parent is not a directory: ${path}`, path)
        }

        if (parent.children.has(name)) {
            return fail("ALREADY_EXISTS", `Path already exists: ${path}`, path)
        }

        const now = Date.now()
        parent.children.set(name, {
            name,
            isDirectory: true,
            children: new Map(),
            createdAt: now,
            modifiedAt: now,
        })

        this.emitWatch(path, "create")
        return success(undefined)
    }

    async rename(oldPath: string, newPath: string): Promise<FSResult<void>> {
        const oldInfo = this.getParentAndName(oldPath)
        const newInfo = this.getParentAndName(newPath)

        if (!oldInfo) {
            return fail("NOT_FOUND", `Source not found: ${oldPath}`, oldPath)
        }
        if (!newInfo) {
            return fail("INVALID_PATH", `Invalid destination: ${newPath}`, newPath)
        }

        const node = oldInfo.parent.children?.get(oldInfo.name)
        if (!node) {
            return fail("NOT_FOUND", `Source not found: ${oldPath}`, oldPath)
        }

        // A file replaces a file at the destination, as native rename does on
        // both platforms; a directory at either end is refused, as Windows does.
        const existing = newInfo.parent.children?.get(newInfo.name)
        if (existing && (existing.isDirectory || node.isDirectory)) {
            return fail("ALREADY_EXISTS", `Destination exists: ${newPath}`, newPath)
        }

        // Remove from old location
        oldInfo.parent.children?.delete(oldInfo.name)

        // Add to new location with new name
        node.name = newInfo.name
        node.modifiedAt = Date.now()
        newInfo.parent.children?.set(newInfo.name, node)

        this.emitWatch(newPath, "rename", oldPath)
        return success(undefined)
    }

    async copy(srcPath: string, destPath: string): Promise<FSResult<void>> {
        const srcNode = this.getNode(srcPath)
        if (!srcNode) {
            return fail("NOT_FOUND", `Source not found: ${srcPath}`, srcPath)
        }

        const destInfo = this.getParentAndName(destPath)
        if (!destInfo) {
            return fail("INVALID_PATH", `Invalid destination: ${destPath}`, destPath)
        }

        if (destInfo.parent.children?.has(destInfo.name)) {
            return fail("ALREADY_EXISTS", `Destination exists: ${destPath}`, destPath)
        }

        // Deep copy the node
        const copyNode = (node: MockNode, newName: string): MockNode => {
            const now = Date.now()
            if (node.isDirectory) {
                return {
                    name: newName,
                    isDirectory: true,
                    children: new Map(
                        Array.from(node.children?.entries() ?? []).map(
                            ([name, child]) => [name, copyNode(child, name)]
                        )
                    ),
                    createdAt: now,
                    modifiedAt: now,
                }
            } else {
                return {
                    name: newName,
                    isDirectory: false,
                    content: node.content,
                    createdAt: now,
                    modifiedAt: now,
                }
            }
        }

        destInfo.parent.children?.set(destInfo.name, copyNode(srcNode, destInfo.name))
        this.emitWatch(destPath, "create")
        return success(undefined)
    }

    async delete(path: string): Promise<FSResult<void>> {
        const info = this.getParentAndName(path)
        if (!info) {
            return fail("NOT_FOUND", `Path not found: ${path}`, path)
        }

        const node = info.parent.children?.get(info.name)
        if (!node) {
            return fail("NOT_FOUND", `Path not found: ${path}`, path)
        }

        if (node.isDirectory && node.children && node.children.size > 0) {
            return fail("NOT_EMPTY", `Directory not empty: ${path}`, path)
        }

        info.parent.children?.delete(info.name)
        this.emitWatch(path, "delete")
        return success(undefined)
    }

    async deleteRecursive(path: string): Promise<FSResult<void>> {
        const info = this.getParentAndName(path)
        if (!info) {
            return fail("NOT_FOUND", `Path not found: ${path}`, path)
        }

        if (!info.parent.children?.has(info.name)) {
            return fail("NOT_FOUND", `Path not found: ${path}`, path)
        }

        info.parent.children.delete(info.name)
        this.emitWatch(path, "delete")
        return success(undefined)
    }

    watch(path: string, callback: WatchCallback, _options?: WatchOptions): WatchHandle {
        if (!this.watchers.has(path)) {
            this.watchers.set(path, new Set())
        }
        this.watchers.get(path)!.add(callback)

        return {
            unsubscribe: () => {
                this.watchers.get(path)?.delete(callback)
            },
        }
    }

    // Utilities

    join(...segments: string[]): string {
        return segments.join("/").replace(/\/+/g, "/")
    }

    dirname(path: string): string {
        const parts = path.split("/")
        parts.pop()
        return parts.join("/") || "/"
    }

    basename(path: string): string {
        return path.split("/").pop() ?? ""
    }

    extname(path: string): string {
        const name = this.basename(path)
        const dot = name.lastIndexOf(".")
        return dot > 0 ? name.slice(dot) : ""
    }

    resolve(path: string): string {
        // In mock, just return as-is (already absolute in our fake FS)
        if (path.startsWith("/")) return path
        return `/project/${path}`
    }
}

// Singleton instance for development
let mockFS: MockFileSystem | null = null

export function getMockFS(): MockFileSystem {
    if (!mockFS) {
        mockFS = new MockFileSystem()
    }
    return mockFS
}
