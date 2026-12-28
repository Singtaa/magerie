// Text style-prop reset on removal (#420, finding C).
//
// The reconciler's "removed props auto-reset" invariant: when a conditional
// style drops a prop (e.g. `[base, hovered ? { lineHeight: 40 } : null]`), the
// native element must fall back to its default, not keep the last-applied
// value stuck. js/src/reconciler/styleApply/text.ts previously applied several
// text props only `when !== undefined`, so removal left the prior native value
// in place. These tests drive the exact conditional-style + hover sequence and
// assert measured geometry returns to the no-prop baseline after the prop is
// removed.

import { View, Text, TextInput, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    advanceFrames,
    getRect,
    mountTestHarness,
    getTextElement,
    pointerSequence,
} from "./framework"

interface CursorInput {
    setSelection(start: number, end: number): void
    getCursorScreenRect(): { x: number; y: number; height: number }
}

// Hover a pressable (applies the conditional prop), then move the pointer far
// away (removes it). Each helper flushes layout + advances a frame so the
// reconciler + native layout settle before we measure.
function hover(pressableId: string) {
    magerie.injectHoverOnElement(pressableId)
    magerie.flushLayout()
    advanceFrames(1)
}

function unhover() {
    pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
    advanceFrames(1)
}

describe("Text style-prop reset on removal", () => {
    test("lineHeight: applied then removed returns height to baseline", () => {
        function Harness() {
            return (
                <View testID="root" style={{ flex: 1, padding: 20 }}>
                    <Pressable testID="lh-press" style={{ padding: 8 }}>
                        {({ hovered }: { hovered: boolean }) => (
                            <Text testID="lh-text" style={[
                                { fontSize: 20, color: "#ffffff" },
                                hovered ? { lineHeight: 40 } : null,
                            ]}>
                                Sample
                            </Text>
                        )}
                    </Pressable>
                </View>
            )
        }
        mountTestHarness(<Harness />)
        advanceFrames(2)

        const baseline = getRect("lh-text")

        hover("lh-press")
        const applied = getRect("lh-text")
        // Explicit lineHeight 40 must make the single line taller than natural.
        expect(applied.height).toBeGreaterThan(baseline.height)
        expect(applied.height).toBe(40)

        unhover()
        const restored = getRect("lh-text")
        // Removing lineHeight must reset to 0 ("auto"), restoring natural height.
        expect(restored.height).toBe(baseline.height)
    })

    test("textBoxTrim: 'none' then removed returns height to cap-trim baseline", () => {
        function Harness() {
            return (
                <View testID="root" style={{ flex: 1, padding: 20 }}>
                    <Pressable testID="tbt-press" style={{ padding: 8 }}>
                        {({ hovered }: { hovered: boolean }) => (
                            <Text testID="tbt-text" style={[
                                { fontSize: 20, color: "#ffffff" },
                                hovered ? { textBoxTrim: "none" as const } : null,
                            ]}>
                                Agjpy
                            </Text>
                        )}
                    </Pressable>
                </View>
            )
        }
        mountTestHarness(<Harness />)
        advanceFrames(2)

        // Baseline is the default cap-trim (true) height — reserves cap mass only.
        const baseline = getRect("tbt-text")

        hover("tbt-press")
        const applied = getRect("tbt-text")
        // textBoxTrim "none" reserves full ascent+descent, so the line is taller.
        expect(applied.height).toBeGreaterThan(baseline.height)

        unhover()
        const restored = getRect("tbt-text")
        // Removing textBoxTrim must restore native default cap-trim (true),
        // i.e. the shorter baseline height — not stay stuck on "none".
        expect(restored.height).toBe(baseline.height)
    })

    test("letterSpacing: applied then removed returns width to baseline", () => {
        function Harness() {
            return (
                <View testID="root" style={{ flex: 1, padding: 20, alignItems: "flex-start" }}>
                    <Pressable testID="ls-press" style={{ padding: 8, alignSelf: "flex-start" }}>
                        {({ hovered }: { hovered: boolean }) => (
                            <Text testID="ls-text" style={[
                                { fontSize: 20, color: "#ffffff" },
                                hovered ? { letterSpacing: 5 } : null,
                            ]}>
                                Spacing
                            </Text>
                        )}
                    </Pressable>
                </View>
            )
        }
        mountTestHarness(<Harness />)
        advanceFrames(2)

        const baseline = getRect("ls-text")

        hover("ls-press")
        const applied = getRect("ls-text")
        // 5pt of tracking across the glyphs widens the measured text.
        expect(applied.width).toBeGreaterThan(baseline.width)

        unhover()
        const restored = getRect("ls-text")
        // Removing letterSpacing must reset to 0, restoring original width.
        expect(restored.width).toBe(baseline.width)
    })
})

// Item 3b: same defect class, one layer up — <TextInput>. Its style fields are
// flattened into individual reconciler props by js/src/components/TextInput.tsx,
// then applied in hostConfig.ts under `if ("x" in props)` guards. A conditional
// TextInput style field that toggles on then off must return to baseline.
describe("TextInput style-prop reset on removal", () => {
    test("fontSize: applied then removed returns input height to baseline", () => {
        function Harness() {
            return (
                <View testID="root" style={{ flex: 1, padding: 20 }}>
                    <Pressable testID="ti-fs-press" style={{ padding: 8, alignSelf: "flex-start" }}>
                        {({ hovered }: { hovered: boolean }) => (
                            <TextInput
                                testID="ti-fs"
                                value="Agjpy"
                                style={hovered
                                    ? { width: 200, fontSize: 40 }
                                    : { width: 200 }}
                            />
                        )}
                    </Pressable>
                </View>
            )
        }
        mountTestHarness(<Harness />)
        advanceFrames(2)

        // Baseline: no fontSize in the style at all (native system default).
        const baseline = getRect("ti-fs")

        hover("ti-fs-press")
        const applied = getRect("ti-fs")
        // A single-line input auto-sizes its height from the font metrics, so
        // fontSize 40 makes it taller than the default-size baseline.
        expect(applied.height).toBeGreaterThan(baseline.height)

        unhover()
        const restored = getRect("ti-fs")
        // The fontSize KEY is now gone from the style. The native height must
        // return to the default-size baseline, not stay stuck at the 40px size.
        expect(restored.height).toBe(baseline.height)
    })

    test("letterSpacing: applied then removed returns cursor x to baseline", () => {
        function Harness() {
            return (
                <View testID="root" style={{ flex: 1, padding: 20 }}>
                    <Pressable testID="ti-ls-press" style={{ padding: 8, alignSelf: "flex-start" }}>
                        {({ hovered }: { hovered: boolean }) => (
                            <TextInput
                                testID="ti-ls"
                                value="MMMMMM"
                                style={hovered
                                    ? { width: 240, fontSize: 16, letterSpacing: 10 }
                                    : { width: 240, fontSize: 16 }}
                            />
                        )}
                    </Pressable>
                </View>
            )
        }
        mountTestHarness(<Harness />)
        advanceFrames(2)

        // Focus + place the cursor at the end so its screen x reflects the full
        // measured text width (which tracking widens).
        magerie.setFocusByTestId("ti-ls")
        const input = getTextElement("ti-ls") as unknown as CursorInput
        input.setSelection(6, 6)
        magerie.flushLayout()
        advanceFrames(1)
        const baselineX = input.getCursorScreenRect().x

        hover("ti-ls-press")
        input.setSelection(6, 6)
        magerie.flushLayout()
        advanceFrames(1)
        const appliedX = input.getCursorScreenRect().x
        // 10pt tracking across 6 glyphs pushes the end-of-text cursor right.
        expect(appliedX).toBeGreaterThan(baselineX)

        unhover()
        input.setSelection(6, 6)
        magerie.flushLayout()
        advanceFrames(1)
        const restoredX = input.getCursorScreenRect().x
        // The letterSpacing KEY is now gone. Tracking must reset to 0,
        // restoring the baseline cursor x (not stay stuck at 10pt tracking).
        expect(restoredX).toBe(baselineX)
    })
})
