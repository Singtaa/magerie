// Keycap ink: where a key label's glyphs land, measured from real pixels.
//
// The key pills kept reading low ("⌘1" in the Action Bar hint: 11 px of
// room above the glyphs, 3 px below, at 2x). The cause was the Mac text
// engine, not the pills: CoreText draws a line's baseline at the LINE's
// ascent, which is the max over its runs, and SF Pro has no ⌘ / ⇧ / CJK /
// emoji glyphs - those come from fallback fonts with taller ascents, so the
// whole run dropped by the difference (2 pt at fs 13) while the engine's
// cap-centering subtracted the PRIMARY font's ascent. These tests pin the
// glyph positions against a plain "1" and against the box around them.
//
// All coordinates are logical (getScreenRect space); readPixel samples the
// framebuffer at 1 logical px. Diagnostic lines are prefixed KEYCAP-INK:
//   ./test.sh --no-build --filter keycap-ink
//   build/Magerie.app/Contents/MacOS/Magerie --test 2>&1 | grep KEYCAP-INK

import React from "react"
import { describe, test, expect, mountTestHarness, getElement, advanceFrames } from "./framework"
import { View, Text } from "../src/magerie-react"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { Keycap } from "../src/components"
import { pillInk, isBalanced } from "./test-helpers"

const isBright = (p: { r: number; g: number; b: number }) => p.r + p.g + p.b > 400

/** First and last row in [y0, y1] with a bright pixel anywhere in [x0, x1]. */
function inkRows(x0: number, x1: number, y0: number, y1: number): { top: number; bottom: number } | null {
    let top = -1
    let bottom = -1
    for (let y = Math.floor(y0); y <= Math.ceil(y1); y++) {
        let hit = false
        for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) {
            const p = magerie.readPixel(x, y)
            if (p && isBright(p)) { hit = true; break }
        }
        if (hit) {
            if (top < 0) top = y
            bottom = y
        }
    }
    return top >= 0 ? { top, bottom } : null
}

function rect(id: string) {
    const e = getElement(id)
    if (!e) throw new Error(`keycap-ink: element not found: ${id}`)
    return e.getScreenRect()
}

// Each label ends in "1" so the SAME glyph can be compared across runs with
// and without a fallback-font glyph before it.
const LABELS = ["1", "⌘1", "⇧⌘1", "日本1", "😀1"]

describe("keycap ink: a fallback glyph keeps the primary font's baseline", () => {
    test("the trailing 1 sits where a plain 1 does, and nothing leaves its box", () => {
        magerie.setWindowSize(800, 600)
        mountTestHarness(
            <ThemeProvider theme={carbonTheme}>
                <View style={{ flex: 1, backgroundColor: "#101010", padding: 40, gap: 16, alignItems: "flex-start" }}>
                    {LABELS.map((label, i) => (
                        <View key={label} testID={`kc-box-${i}`} style={{ backgroundColor: "#333333", paddingHorizontal: 8, paddingVertical: 4 }}>
                            <Text testID={`kc-text-${i}`} style={{ fontSize: 13, color: "#ffffff" }}>{label}</Text>
                        </View>
                    ))}
                </View>
            </ThemeProvider>,
        )
        advanceFrames(3)
        magerie.forceRender()

        // The plain "1": its advance is the band the trailing 1 occupies in
        // every other label, and its rows are the reference.
        const plain = rect("kc-text-0")
        const oneWidth = plain.width
        const ref = inkRows(plain.x, plain.x + plain.width, plain.y - 6, plain.y + plain.height + 6)
        expect(`plain 1 ink: ${ref ? "found" : "NONE"}`).toBe("plain 1 ink: found")
        if (!ref) return
        const refTop = ref.top - plain.y
        const refBottom = ref.bottom - plain.y

        for (let i = 1; i < LABELS.length; i++) {
            const label = LABELS[i]
            const box = rect(`kc-box-${i}`)
            const t = rect(`kc-text-${i}`)
            // The last glyph's band, inset 1 px so a neighbour's edge
            // antialiasing does not count.
            const one = inkRows(t.x + t.width - oneWidth + 1, t.x + t.width - 1, box.y - 6, box.y + box.height + 6)
            const all = inkRows(box.x, box.x + box.width - 1, box.y - 8, box.y + box.height + 8)
            console.log(`KEYCAP-INK "${label}" text=${t.y}+${t.height} box=${box.y}+${box.height} one=${one?.top}-${one?.bottom} all=${all?.top}-${all?.bottom} ref=+${refTop}..+${refBottom}`)
            expect(`"${label}" ink: ${one && all ? "found" : "NONE"}`).toBe(`"${label}" ink: found`)
            if (!one || !all) continue
            // Same rows as the plain 1, relative to each text box.
            expect(`"${label}": trailing 1 at +${one.top - t.y}..+${one.bottom - t.y}`)
                .toBe(`"${label}": trailing 1 at +${refTop}..+${refBottom}`)
            // Tall fallback glyphs (CJK, emoji) must stay inside the padded
            // box: no clipping at the top, no spill at the bottom.
            expect(`"${label}": ink ${all.top >= box.y && all.bottom <= box.y + box.height - 1 ? "inside" : `OUTSIDE (ink ${all.top}-${all.bottom}, box ${box.y}-${box.y + box.height - 1})`} its box`)
                .toBe(`"${label}": ink inside its box`)
        }
    })
})

// Keycap: the one pill. Every size, a ⌘ key, a digit, a semibold ⌘S
// Device pixels (test-helpers/pillInk.ts): the 1x readPixel above resolves
// the engine's 2 pt drop, not a pill's half-point balance.

const SIZES = ["xs", "sm", "md", "lg"] as const
const KEYS: ReadonlyArray<{ label: string; weight?: 600 }> = [{ label: "⌘1" }, { label: "3" }, { label: "⌘S", weight: 600 }]

describe("keycap ink: Keycap centers its label", () => {
    test("every size: the ink sits inside the box with equal room above and below", () => {
        magerie.setWindowSize(800, 600)
        mountTestHarness(
            <ThemeProvider theme={carbonTheme}>
                <View style={{ flex: 1, backgroundColor: "#101010", padding: 40, gap: 16, alignItems: "flex-start" }}>
                    {SIZES.map(size => (
                        <View key={size} style={{ flexDirection: "row", gap: 16 }}>
                            {KEYS.map((k, i) => (
                                <Keycap key={k.label} testID={`kc-${size}-${i}`} label={k.label} size={size} fontWeight={k.weight} backgroundColor="#333333" color="#ffffff" />
                            ))}
                        </View>
                    ))}
                </View>
            </ThemeProvider>,
        )
        advanceFrames(3)
        magerie.forceRender()
        for (const size of SIZES) {
            KEYS.forEach((k, i) => {
                const name = `${size} "${k.label}"${k.weight ? " semibold" : ""}`
                const m = pillInk(`kc-${size}-${i}`)
                if ("error" in m) {
                    expect(`${name}: ${m.error}`).toBe(`${name}: measured`)
                    return
                }
                console.log(`KEYCAP-INK keycap ${name} box=${m.box.y}+${m.box.height} ink=${m.top}-${m.bottom} above=${m.above} below=${m.below} (device px)`)
                expect(`${name}: ink ${m.above >= 1 && m.below >= 1 ? "inside" : `touches the edge (above=${m.above} below=${m.below})`}`)
                    .toBe(`${name}: ink inside`)
                expect(`${name}: room above ${m.above} vs below ${m.below} device px ${isBalanced(m) ? "balanced" : "UNBALANCED"}`)
                    .toBe(`${name}: room above ${m.above} vs below ${m.below} device px balanced`)
            })
        }
    })
})
