// Phase 0 of the Text tool (#408): magerie.getAvailableSystemFonts() enumerates
// installed OS font family names for the font picker. Backed by
// CTFontManagerCopyAvailableFontFamilyNames on macOS and the DirectWrite system
// font collection on Windows, cached after first call.

import { describe, test, expect } from "./framework"

describe("getAvailableSystemFonts binding", () => {
    test("returns a non-empty array of strings", () => {
        const fonts = magerie.getAvailableSystemFonts()
        expect(Array.isArray(fonts)).toBe(true)
        expect(fonts.length).toBeGreaterThan(0)
        expect(fonts.every(f => typeof f === "string" && f.length > 0)).toBe(true)
    })

    test("contains a known system font", () => {
        const fonts = magerie.getAvailableSystemFonts()
        // These ship on both macOS and Windows; at least one must be present.
        const known = ["Arial", "Helvetica", "Times New Roman", "Courier New", "Segoe UI"]
        expect(fonts.some(f => known.includes(f))).toBe(true)
    })

    test("is sorted case-insensitively and de-duped", () => {
        const fonts = magerie.getAvailableSystemFonts()
        const seen = new Set<string>()
        for (let i = 0; i < fonts.length; i++) {
            const lower = fonts[i].toLowerCase()
            expect(seen.has(lower)).toBe(false)
            seen.add(lower)
            if (i > 0) {
                expect(fonts[i - 1].toLowerCase() <= lower).toBe(true)
            }
        }
    })

    test("skips CoreText hidden dot-prefixed families", () => {
        // ".SF NS", ".AppleSystemUIFont" etc. are not user-selectable.
        const fonts = magerie.getAvailableSystemFonts()
        expect(fonts.every(f => f[0] !== ".")).toBe(true)
    })
})
