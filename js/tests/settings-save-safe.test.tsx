// #871: settings.json was written in place: truncated, then filled. A kill
// between the two (a crash, a forced quit, power loss) left a partial file;
// the next launch found invalid JSON, moved it aside as settings.json.bad
// and started with no settings at all.
//
// A save now writes a temp file beside the real one, flushes it, and puts it
// in place with one replace, so a kill leaves the old settings or the new,
// never a mix. It keeps what the file is: a settings.json that is a symlink
// (a dotfiles repo) stays a link and its target is what changes, and the
// file's permissions stay as the person set them.

import { describe, describeIf, test, expect, afterEach, skip, TEST_SETTINGS_PATH, missing } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const WINDOWS = isWindowsPlatform()

function scratchDir(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-871-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

function text(path: string): string {
    const read = magerie.fs.readFile(path)
    return read.ok ? read.value : ""
}

describe("A settings save survives a kill partway through (#871)", () => {
    // Back on the run's scratch file: "" is the person's real settings.json.
    afterEach(() => { magerie.settings?._setPathForTests(TEST_SETTINGS_PATH) })

    test("a kill mid-save leaves settings.json as it was, and the next launch has every setting", () => {
        const settings = magerie.settings!
        const file = magerie.fs.join(scratchDir("kill"), "settings.json")
        settings._setPathForTests(file)
        settings.set("kept871", JSON.stringify("before"))
        settings.set("other871", "1")
        const before = text(file)
        expect(JSON.parse(before).kept871).toBe("before")

        // The process dies 7 bytes into the next save.
        magerie.fs._interruptNextWriteForTests("settings.json", 7)
        settings.set("kept871", JSON.stringify("after"))
        // Liveness: the save met the kill.
        expect(magerie.fs._writeInterruptArmed()).toBe(false)

        // What the kill left on disk.
        expect(text(file)).toBe(before)
        // What the next launch reads.
        settings._setPathForTests(file)
        expect(settings.get("kept871")).toBe(JSON.stringify("before"))
        expect(settings.get("other871")).toBe("1")
        expect(magerie.fs.exists(`${file}.bad`)).toBe(false)
    })

    test("a save through a symlinked settings.json writes its target and keeps the link", () => {
        const settings = magerie.settings!
        const dir = scratchDir("link")
        const real = magerie.fs.join(dir, "dotfiles-settings.json")
        expect(magerie.fs.writeFile(real, JSON.stringify({ fromDotfiles: 1 })).ok).toBe(true)
        const link = magerie.fs.join(dir, "settings.json")
        if (!magerie.fs._symlinkForTests(real, link)) return skip(missing("symlinks"))
        settings._setPathForTests(link)

        settings.set("viaLink871", "2")
        // Written through the link: had the save replaced the link with a
        // file of its own, the target would still hold only fromDotfiles.
        expect(JSON.parse(text(real)).viaLink871).toBe(2)
        expect(JSON.parse(text(real)).fromDotfiles).toBe(1)
        // And it is still a link: the next save lands in the target too.
        settings.set("viaLink871", "3")
        expect(JSON.parse(text(real)).viaLink871).toBe(3)
    })
})

describeIf(!WINDOWS, "A settings save keeps the file's permissions (#871)", () => {
    afterEach(() => { magerie.settings?._setPathForTests(TEST_SETTINGS_PATH) })

    test("a settings.json the person made 0640 stays 0640 across a save", () => {
        const settings = magerie.settings!
        const file = magerie.fs.join(scratchDir("mode"), "settings.json")
        settings._setPathForTests(file)
        settings.set("mode871", "1")
        expect(magerie.fs.chmod(file, 0o640).ok).toBe(true)
        const statOf = () => { const st = magerie.fs.stat(file); return st.ok ? st.value.mode : -1 }
        expect(statOf()).toBe(0o640)

        settings.set("mode871", "2")

        expect(JSON.parse(text(file)).mode871).toBe(2)
        expect(statOf()).toBe(0o640)
    })
}, { platformGated: WINDOWS })
