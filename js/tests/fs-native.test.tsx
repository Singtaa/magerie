// File System Native Bindings Tests
// Tests the native file system API exposed via magerie.fs

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { getFS, hasNativeFS } from "../src/fs"
import type { FileSystemAPI } from "../src/fs"

// Declare global magerie for direct access check
declare const magerie: { fs?: unknown } | undefined

describe("Native File System", () => {
    describe("hasNativeFS", () => {
        test("should detect native file system is available", () => {
            // This should be true in the native Magerie app
            expect(hasNativeFS()).toBe(true)
        })
    })
})

// These tests require native FS
describeIf(hasNativeFS(), "Native File System - Path Utilities", () => {
    let fs: FileSystemAPI
    // Anchored test paths use the platform separator so assertions stay valid
    // on both macOS (`/`) and Windows (`\`). `fs.separator` is the canonical
    // signal; hardcoded `/foo/bar` strings used to break the whole describe
    // on Windows because join/dirname/basename all return native-separator
    // results.
    let SEP: string
    const ROOT = (...segs: string[]) => SEP + segs.join(SEP)

    beforeEach(() => {
        fs = getFS()
        SEP = fs.separator
    })

    test("join should combine path segments", () => {
        const result = fs.join(ROOT("foo"), "bar", "baz")
        expect(result).toBe(ROOT("foo", "bar", "baz"))
    })

    test("join should handle trailing slashes", () => {
        const result = fs.join(ROOT("foo") + SEP, SEP + "bar" + SEP, "baz")
        expect(result).toBe(ROOT("foo", "bar", "baz"))
    })

    test("dirname should return parent directory", () => {
        expect(fs.dirname(ROOT("foo", "bar", "baz.txt"))).toBe(ROOT("foo", "bar"))
        // On macOS, dirname("/foo") is "/". On Windows, dirname("\foo") is "\".
        expect(fs.dirname(ROOT("foo"))).toBe(SEP)
    })

    test("basename should return filename", () => {
        expect(fs.basename(ROOT("foo", "bar", "baz.txt"))).toBe("baz.txt")
        expect(fs.basename(ROOT("foo", "bar") + SEP)).toBe("bar")
    })

    test("extname should return extension", () => {
        expect(fs.extname(ROOT("foo", "bar.txt"))).toBe(".txt")
        expect(fs.extname(ROOT("foo", "bar.test.js"))).toBe(".js")
        expect(fs.extname(ROOT("foo", "bar"))).toBe("")
    })

    test("separator is the OS native path separator", () => {
        // macOS / Linux → "/", Windows → "\".
        expect(["/", "\\"]).toContain(fs.separator)
    })

    test("homeDir should return a valid path", () => {
        expect(fs.homeDir).toBeTruthy()
        // macOS: starts with "/" (e.g. /Users/foo). Windows: drive-letter
        // form (e.g. C:\Users\foo). Both are "valid"; check the platform
        // shape, not a hardcoded POSIX prefix.
        if (fs.separator === "/") {
            expect(fs.homeDir.startsWith("/")).toBe(true)
        } else {
            // Drive letter + colon + backslash (e.g. "C:\")
            expect(/^[A-Za-z]:\\/.test(fs.homeDir)).toBe(true)
        }
    })

    test("tempDir should return a valid path", () => {
        expect(fs.tempDir).toBeTruthy()
        if (fs.separator === "/") {
            expect(fs.tempDir.startsWith("/")).toBe(true)
        } else {
            expect(/^[A-Za-z]:\\/.test(fs.tempDir)).toBe(true)
        }
    })
})

describeIf(hasNativeFS(), "Native File System - File Operations", () => {
    let fs: FileSystemAPI
    let testDir: string

    beforeEach(async () => {
        fs = getFS()
        // Create a unique test directory in temp folder
        const timestamp = Date.now()
        const random = Math.floor(Math.random() * 10000)
        testDir = fs.join(fs.tempDir, `magerie-test-${timestamp}-${random}`)
        const result = await fs.mkdir(testDir)
        if (!result.ok) {
            throw new Error(`Failed to create test dir: ${result.error.message}`)
        }
    })

    afterEach(async () => {
        if (!testDir) return
        // Clean up test directory
        try {
            await fs.deleteRecursive(testDir)
        } catch (_e) {
            // Cleanup best-effort
        }
    })

    test("exists should return true for existing directory", async () => {

        const exists = await fs.exists(testDir)
        expect(exists).toBe(true)
    })

    test("exists should return false for non-existing path", async () => {

        const exists = await fs.exists(fs.join(testDir, "nonexistent"))
        expect(exists).toBe(false)
    })

    test("mkdir should create directory", async () => {

        const newDir = fs.join(testDir, "new-folder")
        const result = await fs.mkdir(newDir)
        expect(result.ok).toBe(true)
        expect(await fs.exists(newDir)).toBe(true)
    })

    test("mkdir should create nested directories", async () => {

        const nestedDir = fs.join(testDir, "a", "b", "c")
        const result = await fs.mkdir(nestedDir)
        expect(result.ok).toBe(true)
        expect(await fs.exists(nestedDir)).toBe(true)
    })

    test("writeFile and readFile should work", async () => {

        const filePath = fs.join(testDir, "test.txt")
        const content = "Hello, World!"

        const writeResult = await fs.writeFile(filePath, content)
        expect(writeResult.ok).toBe(true)

        const readResult = await fs.readFile(filePath)
        expect(readResult.ok).toBe(true)
        if (readResult.ok) {
            expect(readResult.value).toBe(content)
        }
    })

    test("writeFile should create parent directories", async () => {

        const filePath = fs.join(testDir, "deep", "nested", "file.txt")
        const content = "Nested content"

        const writeResult = await fs.writeFile(filePath, content)
        expect(writeResult.ok).toBe(true)

        const readResult = await fs.readFile(filePath)
        expect(readResult.ok).toBe(true)
        if (readResult.ok) {
            expect(readResult.value).toBe(content)
        }
    })

    test("readFile should return error for non-existing file", async () => {

        const result = await fs.readFile(fs.join(testDir, "nonexistent.txt"))
        expect(result.ok).toBe(false)
        if (!result.ok) {
            expect(result.error.code).toBe("NOT_FOUND")
        }
    })

    test("stat should return stats for file", async () => {

        const filePath = fs.join(testDir, "stat-test.txt")
        await fs.writeFile(filePath, "content")

        const result = await fs.stat(filePath)
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.value.isFile).toBe(true)
            expect(result.value.isDirectory).toBe(false)
            expect(result.value.name).toBe("stat-test.txt")
        }
    })

    test("stat should return stats for directory", async () => {

        const result = await fs.stat(testDir)
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.value.isFile).toBe(false)
            expect(result.value.isDirectory).toBe(true)
        }
    })

    test("readDir should list directory contents", async () => {

        // Create some files
        await fs.writeFile(fs.join(testDir, "file1.txt"), "1")
        await fs.writeFile(fs.join(testDir, "file2.txt"), "2")
        await fs.mkdir(fs.join(testDir, "subdir"))

        const result = await fs.readDir(testDir)
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.value.length).toBe(3)
            // Should be sorted: directories first, then alphabetically
            expect(result.value[0].name).toBe("subdir")
            expect(result.value[0].isDirectory).toBe(true)
        }
    })

    test("readDir should skip hidden files by default", async () => {

        await fs.writeFile(fs.join(testDir, ".hidden"), "hidden")
        await fs.writeFile(fs.join(testDir, "visible.txt"), "visible")

        const result = await fs.readDir(testDir)
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.value.length).toBe(1)
            expect(result.value[0].name).toBe("visible.txt")
        }
    })

    test("rename should move file", async () => {

        const oldPath = fs.join(testDir, "old.txt")
        const newPath = fs.join(testDir, "new.txt")
        await fs.writeFile(oldPath, "content")

        const result = await fs.rename(oldPath, newPath)
        expect(result.ok).toBe(true)
        expect(await fs.exists(oldPath)).toBe(false)
        expect(await fs.exists(newPath)).toBe(true)
    })

    // One rule on both platforms: POSIX rename replaces the target, and
    // Windows refused it ("Already exists"), so a take's board written as
    // .part and renamed onto its reserved name failed on Windows only (m148).
    test("rename onto an existing file replaces it", async () => {
        const oldPath = fs.join(testDir, "new-content.txt")
        const newPath = fs.join(testDir, "reserved.txt")
        await fs.writeFile(oldPath, "the new content")
        await fs.writeFile(newPath, "")

        const result = await fs.rename(oldPath, newPath)
        expect(result.ok ? "" : result.error.message).toBe("")
        expect(await fs.exists(oldPath)).toBe(false)
        const read = await fs.readFile(newPath)
        expect(read.ok ? read.value : read.error.message).toBe("the new content")
    })

    test("rename moves a directory with its files (control)", async () => {
        const oldDir = fs.join(testDir, "staging")
        const newDir = fs.join(testDir, "installed")
        await fs.mkdir(oldDir)
        await fs.writeFile(fs.join(oldDir, "a.txt"), "a")

        const result = await fs.rename(oldDir, newDir)
        expect(result.ok ? "" : result.error.message).toBe("")
        expect(await fs.exists(oldDir)).toBe(false)
        const read = await fs.readFile(fs.join(newDir, "a.txt"))
        expect(read.ok ? read.value : read.error.message).toBe("a")
    })

    test("copy should duplicate file", async () => {

        const srcPath = fs.join(testDir, "source.txt")
        const destPath = fs.join(testDir, "copy.txt")
        await fs.writeFile(srcPath, "content")

        const result = await fs.copy(srcPath, destPath)
        expect(result.ok).toBe(true)
        expect(await fs.exists(srcPath)).toBe(true)
        expect(await fs.exists(destPath)).toBe(true)
    })

    test("delete should remove file", async () => {

        const filePath = fs.join(testDir, "to-delete.txt")
        await fs.writeFile(filePath, "content")

        const result = await fs.delete(filePath)
        expect(result.ok).toBe(true)
        expect(await fs.exists(filePath)).toBe(false)
    })

    test("deleteRecursive should remove directory with contents", async () => {

        const dirPath = fs.join(testDir, "to-delete")
        await fs.mkdir(dirPath)
        await fs.writeFile(fs.join(dirPath, "file.txt"), "content")

        const result = await fs.deleteRecursive(dirPath)
        expect(result.ok).toBe(true)
        expect(await fs.exists(dirPath)).toBe(false)
    })
})
