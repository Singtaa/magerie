// Glyph atlas P0 regression pins (#561 M1/M2).
//
// M1: a line containing a color-glyph (emoji) run must NEVER touch the glyph
//     atlas. The old code bailed out of DrawViaGlyphAtlas mid-loop, so runs
//     BEFORE the emoji had already pushed quads into the textured batch; the
//     caller then drew the whole string again via the full-texture path and
//     the Latin glyphs composited twice (subtly bolder AA edges). The fix
//     pre-scans runs before emitting anything, so the atlas sees zero
//     GetGlyph calls for a mixed line. Asserted via the glyph-count stats
//     rather than pixels: deterministic across font raster versions.
//
// M2: once every atlas page is full, eviction must free a WHOLE page for
//     reuse. The old code always wiped page 0 but kept packing into the last
//     page, so each new glyph re-wiped page 0 for itself: one eviction per
//     new glyph per frame. Asserted by shrinking the atlas (debug config) so
//     a modest glyph set overflows it, then bounding evictions per render
//     pass: page-at-a-time eviction stays small; per-glyph thrash is ~1 per
//     re-rasterized glyph.
//
// Both suites gate on debugGlyphAtlas() returning stats - the atlas exists on
// CoreText only (DirectWrite has no atlas; #561 W4 tracks the Windows twin).

import React from "react"
import {
    describeIf,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
} from "./framework"
import { View, Text } from "../src/magerie-react"

const HAS_ATLAS = typeof magerie.debugGlyphAtlas === "function" && magerie.debugGlyphAtlas() !== null

function mountTexts(children: React.ReactNode) {
    mountTestHarness(
        <View testID="atlas-root" style={{ flex: 1, backgroundColor: "#101010", padding: 20 }}>
            {children}
        </View>
    )
    advanceFrames(3)
    magerie.forceRender()
}

function stats() {
    const s = magerie.debugGlyphAtlas()
    if (!s) throw new Error("glyph atlas stats unavailable mid-suite")
    return s
}

describeIf(HAS_ATLAS, "glyph atlas P0 (#561)", () => {
    test("M1: mixed emoji line never touches the atlas", () => {
        // Reset to production geometry; also proves the debug binding works.
        expect(magerie.debugConfigureGlyphAtlas(2048, 8)).toBe(true)

        // Mount the harness WITHOUT the probe text: whatever chrome text the
        // harness renders populates the atlas now, so the deltas below are
        // attributable to the probe lines alone. fontSize 41 is used by
        // nothing else, so its glyphs are unique atlas entries.
        mountTexts(null)
        const s0 = stats()

        // A line with an emoji run must add NOTHING to the atlas. (Bug mode:
        // the "abc " run's glyphs were fetched before the emoji bail fired.)
        mountTexts(<Text testID="m1-mixed" style={{ color: "#ffffff", fontSize: 41 }}>abc 😀</Text>)
        const s1 = stats()
        expect(s1.glyphCount).toBe(s0.glyphCount)

        // Liveness gate: the same glyphs WITHOUT the emoji do take the atlas
        // path at this size - proves the M1 assertion above wasn't passing
        // because the atlas was dead. (In bug mode this also fails: the mixed
        // line already cached these glyphs, so the delta collapses to zero.)
        mountTexts(<Text testID="m1-plain" style={{ color: "#ffffff", fontSize: 41 }}>abc</Text>)
        const s2 = stats()
        expect(s2.glyphCount).toBeGreaterThan(s1.glyphCount)
    })

    test("M2: full-atlas eviction frees whole pages, not one slot per glyph", () => {
        try {
            // Shrink the atlas so 8 alphabet lines vastly overflow it.
            expect(magerie.debugConfigureGlyphAtlas(256, 2)).toBe(true)

            const sizes = [30, 31, 32, 33]
            mountTexts(
                <>
                    {sizes.map((fs) => (
                        <React.Fragment key={fs}>
                            <Text style={{ color: "#ffffff", fontSize: fs }}>abcdefghijklmnopqrstuvwxyz</Text>
                            <Text style={{ color: "#ffffff", fontSize: fs }}>ABCDEFGHIJKLMNOPQRSTUVWXYZ</Text>
                        </React.Fragment>
                    ))}
                </>
            )

            // 208 unique (glyph, font) pairs against ~16-56 slots: the atlas
            // thrashes on every pass by design. Measure evictions across ONE
            // additional full render pass so the bound is per-pass, not
            // accumulation-order dependent.
            expect(stats().pageCount).toBe(2)
            const before = stats().evictionCount
            magerie.forceRender()
            const perPass = stats().evictionCount - before

            // Liveness gate: the working set genuinely exceeds capacity, so a
            // steady-state pass must still evict (if this is 0 the overflow
            // trigger never fired and the bound below proves nothing).
            expect(perPass).toBeGreaterThan(0)

            // Page-at-a-time eviction: a pass re-packs ~208 glyphs at ~8-28
            // glyphs per page = well under 60 evictions. The fixed-victim bug
            // evicts once per re-rasterized glyph: 150+ per pass.
            expect(perPass).toBeLessThan(60)
        } finally {
            // Restore production geometry even on failure - later suites
            // render text through this same atlas.
            magerie.debugConfigureGlyphAtlas(2048, 8)
        }
    })
}, { platformGated: magerie.platform !== "macos" })
