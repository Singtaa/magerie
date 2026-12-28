// #866: on Windows a write fails while another handle has its file open: a
// replace (writeFileAtomic, and the native atomic writes: session.json, the
// runtime file, canvas content files) whatever that handle's share mode, a
// plain write (settings.json, writeFile) when it does not share writes.
// Antivirus, the search indexer, a backup tool and our own CLI hold a file
// for milliseconds, and the write was lost: a setting, the agent token,
// just before a quit nothing writes them again. The fs layer now waits such
// a holder out, for a bounded time, and logs each blocked try. A rename
// (an autosave archive's .part into place) is held the same way.
//
// The holder is a handle of this process (sharing is per handle, not per
// process), opened as another program would open the file and closed on a
// native thread after a delay: the write meets the hold, and the hold ends
// while it waits.

import { describeIf, test, expect, afterEach, TEST_SETTINGS_PATH } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const WINDOWS = isWindowsPlatform()

function scratchFile(tag: string, name: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-866-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(dir, true)
    return magerie.fs.join(dir, name)
}

function text(path: string): string {
    const read = magerie.fs.readFile(path)
    return read.ok ? read.value : ""
}

describeIf(WINDOWS, "a write waits out a reader holding its file (#866)", () => {
    // Back on the run's scratch file: "" is the person's real settings.json.
    afterEach(() => { magerie.settings?._setPathForTests(TEST_SETTINGS_PATH) })

    test("a settings write while a reader holds settings.json (as .NET's ReadAllText opens it) lands once it lets go", () => {
        const settings = magerie.settings!
        const file = scratchFile("settings", "settings.json")
        settings._setPathForTests(file)
        settings.set("held866", "1")
        expect(settings.flush()).toBe(true)
        expect(JSON.parse(text(file)).held866).toBe(1)

        expect(magerie.fs._holdFileForTests(file, "read", 80)).toBe(true)
        const t0 = Date.now()
        settings.set("held866", "2")
        const waited = Date.now() - t0
        expect(JSON.parse(text(file)).held866).toBe(2)
        // Liveness: the write met the hold and waited it out.
        expect(waited >= 40).toBe(true)
    })

    test("a plain write while a reader holds the file lands once it lets go", () => {
        const file = scratchFile("plain", "plain.txt")
        expect(magerie.fs.writeFile(file, "one").ok).toBe(true)
        expect(magerie.fs._holdFileForTests(file, "read", 80)).toBe(true)
        const t0 = Date.now()
        const wrote = magerie.fs.writeFile(file, "two")
        const waited = Date.now() - t0
        expect(wrote.ok).toBe(true)
        expect(text(file)).toBe("two")
        expect(waited >= 40).toBe(true)
    })

    // A replace is blocked whatever the reader's share mode: Node's, which
    // shares delete too, as the golden-path harness reads the runtime file.
    test("an atomic write while a reader holds the file (as Node opens it) lands once it lets go", () => {
        const file = scratchFile("atomic", "mcp-token")
        expect(magerie.fs.writeFileAtomic(file, "old-token").ok).toBe(true)
        expect(magerie.fs._holdFileForTests(file, "readwritedelete", 80)).toBe(true)
        const t0 = Date.now()
        const wrote = magerie.fs.writeFileAtomic(file, "new-token")
        const waited = Date.now() - t0
        expect(wrote.ok ? wrote.value : wrote.error.message).toBe("written")
        expect(text(file)).toBe("new-token")
        expect(waited >= 40).toBe(true)
    })

    // Moving a file needs it shared for delete: a reader that does not (a
    // virus scanner on a file just written, as an autosave archive's .part
    // is before its rename) blocks it.
    test("a rename of a file a reader holds lands once it lets go", () => {
        const part = scratchFile("rename", "board.mage.part")
        const done = part.slice(0, -".part".length)
        expect(magerie.fs.writeFile(part, "archive").ok).toBe(true)
        expect(magerie.fs._holdFileForTests(part, "readwrite", 80)).toBe(true)
        const t0 = Date.now()
        const moved = magerie.fs.rename(part, done)
        const waited = Date.now() - t0
        expect(moved.ok ? "moved" : moved.error.message).toBe("moved")
        expect(text(done)).toBe("archive")
        expect(magerie.fs.exists(part)).toBe(false)
        expect(waited >= 40).toBe(true)
    })

    test("a reader that holds on past the bound fails the write within it, and leaves the file as it was", () => {
        const file = scratchFile("bound", "kept.txt")
        expect(magerie.fs.writeFile(file, "kept").ok).toBe(true)
        expect(magerie.fs._holdFileForTests(file, "read", 5000)).toBe(true)
        const t0 = Date.now()
        const wrote = magerie.fs.writeFile(file, "lost")
        const waited = Date.now() - t0
        expect(wrote.ok).toBe(false)
        expect(text(file)).toBe("kept")
        expect(waited < 2000).toBe(true)
    })
}, { platformGated: !WINDOWS })
