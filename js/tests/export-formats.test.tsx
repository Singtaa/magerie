// Export format smoke tests
// Verifies that gpu.exportTexture actually writes valid (non-empty) files for
// each format claimed by the modal. Catches platform-encoder regressions where
// CGImageDestination silently rejects a UTI or the encoder fails for a format.

import { describe, test, expect } from "./framework"
import { EXPORT_FORMATS, exportFormatUnavailableReason, exportFormatOptionsFor } from "../src/nodes"

declare const magerie: {
    platform: string
    gpu: {
        createBlankTexture: (w: number, h: number, r: number, g: number, b: number, a: number) => string
        releaseTexture: (id: string) => void
        exportTexture: (textureId: string, path: string, format: string, quality: number) => boolean
    }
    fs: {
        tempDir: string
        join: (...segments: string[]) => string
        stat: (path: string) => { ok: true; value: { size: number } } | { ok: false; error: { code: string; message: string; path: string } }
        delete: (path: string) => { ok: true } | { ok: false; error: { code: string; message: string; path: string } }
    }
}

interface FormatCase {
    format: string
    extension: string
    quality: number
    minBytes: number
}

const isWindows = typeof magerie !== "undefined" && magerie.platform === "windows"

const FORMATS: FormatCase[] = [
    // PNG: lossless, 16x16 red square is small but always > 50 bytes (header + IDAT)
    { format: "png", extension: "png", quality: 100, minBytes: 50 },
    // JPEG: lossy at 90, also tiny but > 100 bytes
    { format: "jpeg", extension: "jpg", quality: 90, minBytes: 100 },
    { format: "tiff", extension: "tiff", quality: 100, minBytes: 100 },
    { format: "webp", extension: "webp", quality: 90, minBytes: 30 },
    // EXR is Mac-only for now. Windows has no native EXR encoder and we
    // haven't vendored OpenEXR (tracked under #164). When that lands,
    // un-gate this entry.
    ...(isWindows ? [] : [{ format: "exr", extension: "exr", quality: 100, minBytes: 100 } as FormatCase]),
]

describe("gpu.exportTexture — all formats", () => {
    for (const fc of FORMATS) {
        test(`writes a valid ${fc.format} file`, () => {
            const tex = magerie.gpu.createBlankTexture(16, 16, 1, 0, 0, 1)
            try {
                expect(tex.length > 0).toBe(true)

                const path = magerie.fs.join(magerie.fs.tempDir, `magerie-export-test-${fc.format}.${fc.extension}`)
                // Best-effort cleanup of a leftover from a previous run
                magerie.fs.delete(path)

                const ok = magerie.gpu.exportTexture(tex, path, fc.format, fc.quality)
                expect(ok).toBe(true)

                const st = magerie.fs.stat(path)
                expect(st.ok).toBe(true)
                if (st.ok) {
                    expect(st.value.size >= fc.minBytes).toBe(true)
                }

                magerie.fs.delete(path)
            } finally {
                magerie.gpu.releaseTexture(tex)
            }
        })
    }
})

// Regression guard for the WebP premultiplied-alpha bug. Pipeline textures
// are premultiplied; libwebp's RGBA APIs expect straight alpha, so without
// per-pixel unpremultiply WebP exports of semi-transparent images darken
// the RGB channels. We can't directly inspect pixel values without a WebP
// decoder, but we *can* assert that:
//   1) Every format encodes a non-trivial-alpha texture without errors.
//   2) The encoded file size differs from the fully-opaque case — proves
//      the alpha channel is actually being read & encoded, not silently
//      dropped or treated as opaque.
describe("gpu.exportTexture — non-trivial alpha", () => {
    function exportSize(tex: string, format: string, ext: string, quality: number, suffix: string): number {
        const path = magerie.fs.join(magerie.fs.tempDir, `magerie-alpha-${format}-${suffix}.${ext}`)
        magerie.fs.delete(path)
        const ok = magerie.gpu.exportTexture(tex, path, format, quality)
        expect(ok).toBe(true)
        const st = magerie.fs.stat(path)
        expect(st.ok).toBe(true)
        const size = st.ok ? st.value.size : 0
        magerie.fs.delete(path)
        return size
    }

    for (const fc of FORMATS) {
        // PNG is lossless and produces deterministic output for solid blocks
        // and may compress similarly across alpha values; skip the size-diff
        // assertion for it but still verify it encodes successfully.
        test(`${fc.format} encodes a 50% alpha texture`, () => {
            const opaque = magerie.gpu.createBlankTexture(32, 32, 1, 0.5, 0.25, 1)
            const semi   = magerie.gpu.createBlankTexture(32, 32, 1, 0.5, 0.25, 0.5)
            try {
                const opaqueSize = exportSize(opaque, fc.format, fc.extension, fc.quality, "opaque")
                const semiSize   = exportSize(semi,   fc.format, fc.extension, fc.quality, "semi")
                expect(opaqueSize > 0).toBe(true)
                expect(semiSize > 0).toBe(true)

                // Lossy formats (jpeg, webp) sample alpha into the encoded
                // payload, so opaque and semi-transparent solid blocks must
                // produce different file sizes — a regression sentinel for
                // "alpha was silently dropped or treated as opaque". Lossless
                // formats can tie on solid blocks (LZW/PNG-deflate compress
                // uniform regions identically regardless of pixel values).
                //
                // JPEG on Windows is the exception: WIC's JPEG encoder
                // produces identical file sizes for solid-color textures
                // regardless of alpha. The pixel-level alpha is still
                // encoded correctly — the size sentinel is encoder-
                // fingerprint-specific and doesn't translate cross-platform.
                // Documented in #178 / #164 as accept-as-platform-diff.
                const sizeSentinelApplies =
                    fc.format === "webp" || (fc.format === "jpeg" && !isWindows)
                if (sizeSentinelApplies) {
                    expect(opaqueSize !== semiSize).toBe(true)
                }
            } finally {
                magerie.gpu.releaseTexture(opaque)
                magerie.gpu.releaseTexture(semi)
            }
        })
    }
})

// Per-format platform gate (#495)
//
// The JS layer used to block ALL export on Windows, on the stale premise that
// D2DRenderer never overrode IRenderer::ExportTextureToFile. The suite above
// disproves that: it writes PNG / JPEG / TIFF / WebP on both platforms and
// only excludes EXR on Windows. What remains is a per-FORMAT rule, kept pure
// and platform-injected so the Windows branch is testable from a Mac.

describe("exportFormatUnavailableReason (#495)", () => {
    const MAC = { windows: false }
    const WIN = { windows: true }

    test("every format is available on macOS", () => {
        for (const format of EXPORT_FORMATS) {
            expect(exportFormatUnavailableReason(format, MAC)).toBe(null)
        }
    })

    test("Windows blocks EXR only", () => {
        const blocked = EXPORT_FORMATS.filter(f => exportFormatUnavailableReason(f, WIN) !== null)
        expect(blocked).toEqual(["exr"])
    })

    test("the four WIC/libwebp formats stay available on Windows", () => {
        // These are exactly the ones the suite above proves the native
        // encoder writes on Windows. A regression here would re-dark a
        // working feature, which is the bug #495 fixed.
        for (const format of ["png", "jpeg", "tiff", "webp"]) {
            expect(exportFormatUnavailableReason(format, WIN)).toBe(null)
        }
    })

    test("the EXR message names the limitation and the way out", () => {
        const reason = exportFormatUnavailableReason("exr", WIN)!
        expect(reason.includes("EXR")).toBe(true)
        expect(reason.includes("Windows")).toBe(true)
        // A bare "export failed" reads as transient I/O; the point of
        // returning a reason is to say what to do instead.
        expect(reason.includes("PNG")).toBe(true)
        // User-facing copy: no em dashes (project rule).
        expect(reason.includes("—")).toBe(false)
    })

    test("an unknown format is not blocked by this rule", () => {
        // The rule is a denylist for a known-missing encoder, not format
        // validation. Anything else falls through to the encoder's own result.
        expect(exportFormatUnavailableReason("avif", WIN)).toBe(null)
    })
})

describe("exportFormatOptionsFor: the pickers offer what the platform writes (#888)", () => {
    test("macOS offers all five, in catalog order", () => {
        expect(exportFormatOptionsFor({ windows: false }).map(o => o.value)).toEqual([...EXPORT_FORMATS])
    })

    test("Windows offers exactly the formats its rule does not block", () => {
        const win = { windows: true }
        const offered = exportFormatOptionsFor(win).map(o => o.value)
        expect(offered).toEqual(["png", "jpeg", "webp", "tiff"])
        expect(offered).toEqual(EXPORT_FORMATS.filter(f => exportFormatUnavailableReason(f, win) === null))
    })
})
