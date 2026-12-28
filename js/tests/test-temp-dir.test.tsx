// #697: test binaries running at once collided on temp files. Tests build
// scratch paths as join(magerie.fs.tempDir, "<name>-" + Date.now()), test.sh
// runs several binaries in parallel, and two in the same millisecond wrote the
// same file (video-transition-graph-e2e failed with "EXPORT FAILED" / "no
// video track"). A per-run TMPDIR could not separate them either, because the
// Mac temp dir came from NSTemporaryDirectory, which ignores TMPDIR.
//
// Now a --test process's tempDir is a folder of its own under the platform
// temp dir (src/core/runtime/TestTempDir.h), and the Mac honours TMPDIR.
//
// The collision itself needs two processes: run this file in two test
// binaries started together. Before the fix both use the same
// "697-shared.txt" and one reads the other's token; after it, each has its
// own folder. One process alone always passes that case.

import { describe, test, expect, skip, platform, runState } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const alive = (pid: number): boolean =>
    (magerie as unknown as { mcp?: { _isProcessAliveForTests?(pid: number): boolean } }).mcp?._isProcessAliveForTests?.(pid) ?? false

const trimSlash = (p: string) => p.replace(/[\\/]+$/, "")

describe("test temp dir is per process (#697)", () => {
    test("tempDir is this process's own folder, and stays put", () => {
        const dir = magerie.fs.tempDir
        const name = trimSlash(dir).split(/[\\/]/).pop() ?? ""
        const m = /^magerie-test-(\d+)$/.exec(name)
        expect(m !== null).toBe(true)
        expect(alive(Number(m![1]))).toBe(true)
        expect(magerie.fs.exists(dir)).toBe(true)
        expect(magerie.fs.tempDir).toBe(dir)
    })

    test("on macOS and Linux it lives under $TMPDIR when that is set", () => {
        if (isWindowsPlatform()) return skip(platform("macos", "Windows takes its temp dir from TMP / TEMP (GetTempPath)"))
        const env = magerie.getenv?.("TMPDIR") ?? ""
        if (!env) return skip(runState("no TMPDIR"))
        expect(trimSlash(magerie.fs.dirname(trimSlash(magerie.fs.tempDir)))).toBe(trimSlash(env))
    })

    test("a fixed file name is not shared with another test process", async () => {
        const path = magerie.fs.join(magerie.fs.tempDir, "697-shared.txt")
        const token = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
        expect(magerie.fs.writeFile(path, token).ok).toBe(true)
        // The overlap window for a second process started alongside this one.
        await new Promise<void>((r) => setTimeout(() => r(), 1000))
        const read = magerie.fs.readFile(path)
        expect(read.ok ? read.value : "").toBe(token)
    })
})
