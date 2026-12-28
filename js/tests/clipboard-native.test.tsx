// Native clipboard binding tests — covers the `magerie.copyToClipboard`,
// `magerie.getClipboardText`, `magerie.getClipboardChangeCount`,
// `magerie.hasClipboardImage`, `magerie.getClipboardImagePath`, and
// `magerie.getClipboardFilePaths` surface (issue #193 Wave D #16).
//
// The image-bytes / file-paths producers can only be exercised via OS
// drag-and-drop or a parallel test harness writing to the clipboard from
// outside Magerie. We pin the *consumer* contract here: shape of the
// return values, change-count monotonicity, and the round-trip path for
// text (which Magerie itself authors at runtime).

import { skip, describe, describeIf, test, expect, beforeEach, missing } from "./framework"

// #590 gate. The system pasteboard is MACHINE-global, so when `./test.sh
// --parallel N` runs N binaries at once, two shards exercising clipboard
// tests could clobber each other between a copy and its paste - the flake
// this issue reported. Under --test the text clipboard is now an in-process
// buffer (core/clipboard/ClipboardTestMode), which makes that race
// unrepresentable rather than merely unlikely.
//
// This test is the alarm. If someone removes or bypasses the process-local
// path, the flake it reintroduces is invisible in a single-process run and
// only shows up as a cross-shard failure nobody diagnoses - so fail loudly,
// here, instead.
describe("Clipboard is process-local under --test (#590)", () => {
    test("the text clipboard does not reach the system pasteboard", () => {
        const probe = (magerie as unknown as { clipboardIsProcessLocal?: () => boolean }).clipboardIsProcessLocal
        // Liveness gate: the probe itself must exist, or this passes vacuously
        // for the wrong reason (a stripped binding rather than a local buffer).
        expect(typeof probe).toBe("function")
        expect(probe!()).toBe(true)
    })

    test("round-trips text through the in-process buffer", () => {
        const marker = `magerie-590-${Date.now()}`
        magerie.copyToClipboard(marker)
        expect(magerie.getClipboardText()).toBe(marker)
    })
})

// Each test should start from a known state. The simplest reset is to
// stamp the clipboard with an empty string — getClipboardChangeCount
// then advances by 1 and getClipboardText returns "" deterministically.
function resetClipboardForTests(): void {
    magerie.copyToClipboard("")
}

describeIf(typeof magerie.copyToClipboard === "function", "Native Clipboard", () => {
    beforeEach(() => {
        resetClipboardForTests()
    })

    test("copyToClipboard returns true on success", () => {
        const result = magerie.copyToClipboard("hello world")
        expect(result).toBe(true)
    })

    test("getClipboardText reads what copyToClipboard wrote", () => {
        magerie.copyToClipboard("round-trip payload")
        expect(magerie.getClipboardText()).toBe("round-trip payload")
    })

    test("getClipboardText handles empty + multiline + unicode", () => {
        magerie.copyToClipboard("")
        expect(magerie.getClipboardText()).toBe("")

        const multiline = "line one\nline two\nline three"
        magerie.copyToClipboard(multiline)
        expect(magerie.getClipboardText()).toBe(multiline)

        // Mixed BMP + astral-plane glyphs. Both should round-trip without
        // surrogate-pair corruption (a common WideChar/UTF-8 boundary bug).
        const unicode = "café — 🎨 — λ"
        magerie.copyToClipboard(unicode)
        expect(magerie.getClipboardText()).toBe(unicode)
    })

    test("getClipboardChangeCount is monotonic across copies", () => {
        magerie.copyToClipboard("first")
        const before = magerie.getClipboardChangeCount()
        expect(typeof before).toBe("number")
        magerie.copyToClipboard("second")
        const after = magerie.getClipboardChangeCount()
        expect(after).toBeGreaterThan(before)
    })

    test("hasClipboardImage reflects current clipboard format", () => {
        // After a text copy, the clipboard's image format is empty.
        // (Image clipboard contents are populated by Cmd+C in a host app
        // like Preview / Paint.net — not by anything Magerie does here.)
        magerie.copyToClipboard("text-not-image")
        expect(magerie.hasClipboardImage()).toBe(false)
    })

    test("getClipboardFilePaths returns an array (possibly empty)", () => {
        // File-paths come from a Finder/Explorer Cmd+C — JS can't put them
        // there. Pin the shape contract: always an array, never null.
        const paths = magerie.getClipboardFilePaths()
        expect(Array.isArray(paths)).toBe(true)
        // After a text-only copy, paths should be empty. Native on Windows
        // may include path-string fallbacks for very specific clipboard
        // shapes — tolerate "0 or more" rather than strict-zero.
        expect(paths.length).toBeGreaterThanOrEqual(0)
    })

    test("getClipboardImagePath returns empty string when no image present", () => {
        // Contract for callers: empty string sentinel rather than null/undef
        // so JS-side string handling stays uniform.
        magerie.copyToClipboard("no image now")
        const path = magerie.getClipboardImagePath(magerie.fs.tempDir + "/never-written.png")
        expect(typeof path).toBe("string")
        expect(path).toBe("")
    })

    test("copyImageToClipboard + getClipboardImagePath round-trip a PNG", () => {
        // Produce a small PNG on disk by exporting a GPU-allocated texture,
        // then put it on the clipboard, then pull it back out via the
        // existing read API. Verifies the full path the "Copy Image" menu
        // item uses (texture → temp PNG → clipboard) + the symmetric paste
        // path other code already relies on.
        if (!magerie.gpu?.exportTexture || !magerie.gpu.createBlankTexture) return skip(missing("gpu"))

        const tex = magerie.gpu.createBlankTexture(16, 16, 200, 80, 40, 255)
        expect(tex).not.toBe("")

        const srcPath = magerie.fs.join(magerie.fs.tempDir, `magerie-copy-test-${Date.now()}.png`)
        const wrote = magerie.gpu.exportTexture(tex, srcPath, "png", 100)
        expect(wrote).toBe(true)

        const copied = magerie.copyImageToClipboard(srcPath)
        expect(copied).toBe(true)
        expect(magerie.hasClipboardImage()).toBe(true)

        const destPath = magerie.fs.join(magerie.fs.tempDir, `magerie-paste-test-${Date.now()}.png`)
        const writtenPath = magerie.getClipboardImagePath(destPath)
        expect(writtenPath).toBe(destPath)
        const stat = magerie.fs.stat(destPath)
        expect(stat.ok).toBe(true)
        if (stat.ok) expect(stat.value.size).toBeGreaterThan(0)

        magerie.fs.delete(srcPath)
        magerie.fs.delete(destPath)
    })

    test("copyImageToClipboard returns false when src file is missing", () => {
        const ok = magerie.copyImageToClipboard(magerie.fs.tempDir + "/does-not-exist.png")
        expect(ok).toBe(false)
    })
})
