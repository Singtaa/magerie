// BrushRangeSlider inline edit styling.
// Verifies that activating the inline value edit doesn't change the control's
// total height, and that both min and max edits center the TextInput in the
// same position (so neighbouring controls don't shift).

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    click,
    elementExists,
    getRect,
} from "./framework"
import { View } from "magerie-react"
import { BrushRangeSlider } from "../src/node-graph/controls"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"

const emptyRegistry = new CommandRegistry<{}>()

function Harness() {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                {/* Fixed-width parent so block bounds are deterministic. */}
                <View testID="slider-host" style={{ width: 220, padding: 12 }}>
                    <BrushRangeSlider
                        testID="rs-track"
                        label="Size"
                        minValue={0.25}
                        maxValue={0.75}
                        onChangeMin={() => { }}
                        onChangeMax={() => { }}
                    />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// The value labels sit inside the host with the host's 12px padding, so
// clicking near the inside-left edge hits "min" and inside-right hits "max".
function clickValueText(which: "min" | "max"): void {
    const hostRect = getRect("slider-host")
    const y = hostRect.y + 18 // ~middle of the label row
    const x = which === "min"
        ? hostRect.x + 30
        : hostRect.x + hostRect.width - 30
    magerie.injectClick(x, y)
    flushAll()
    advanceFrames(2)
}

describe("BrushRangeSlider inline edit styling", () => {
    test("editing preserves the control's overall height", () => {
        mountTestHarness(<Harness />)
        advanceFrames(2)

        const hostBefore = getRect("slider-host")

        clickValueText("min")
        if (!elementExists("range-slider-edit")) {
            throw new Error("Expected range-slider-edit TextInput to mount when min value is clicked")
        }

        const hostAfter = getRect("slider-host")
        if (Math.abs(hostBefore.height - hostAfter.height) > 0.5) {
            throw new Error(
                `Editing the slider changed the host height: before=${hostBefore.height}, after=${hostAfter.height}.`,
            )
        }
    })

    test("min and max edits both place the TextInput at the same center", () => {
        mountTestHarness(<Harness />)
        advanceFrames(2)

        clickValueText("min")
        if (!elementExists("range-slider-edit")) {
            throw new Error("Expected range-slider-edit on min click")
        }
        const minEditRect = getRect("range-slider-edit")
        const minEditCenterX = minEditRect.x + minEditRect.width / 2

        // Remount to reset state (no easy "cancel edit" path from outside)
        mountTestHarness(<Harness />)
        advanceFrames(2)

        clickValueText("max")
        if (!elementExists("range-slider-edit")) {
            throw new Error("Expected range-slider-edit on max click")
        }
        const maxEditRect = getRect("range-slider-edit")
        const maxEditCenterX = maxEditRect.x + maxEditRect.width / 2

        if (Math.abs(minEditCenterX - maxEditCenterX) > 1) {
            throw new Error(
                `Min edit center=${minEditCenterX}, max edit center=${maxEditCenterX} — should match.`,
            )
        }
    })

    test("drag commits the dragged value, not the start-of-drag prop", () => {
        // Regression: parents (BrushNode → NodeGraph.handleParamChange) skip
        // setNodes for interim=true paramChanges, so minValue/maxValue stay
        // frozen at the start-of-drag value during the entire gesture. The
        // old pointerUp committed those stale props and discarded the drag —
        // the user's drag silently snapped back on release. The fix tracks
        // the live value in a ref and commits that on pointerUp.
        const calls: Array<{ key: "min" | "max"; value: number; interim: boolean }> = []
        function StaticHarness() {
            return (
                <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
                    <KeybindingsProvider>
                        <View testID="slider-host" style={{ width: 220, padding: 12 }}>
                            <BrushRangeSlider
                                testID="rs-track"
                                label="Size"
                                minValue={0.25}
                                maxValue={0.75}
                                onChangeMin={(v, phase) => calls.push({ key: "min", value: v, interim: phase === "live" })}
                                onChangeMax={(v, phase) => calls.push({ key: "max", value: v, interim: phase === "live" })}
                            />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }
        mountTestHarness(<StaticHarness />)
        advanceFrames(2)

        // Drag from track center (equidistant from handles, tie-break picks
        // "min") rightward toward the max handle.
        const trackRect = getRect("rs-track")
        const startX = trackRect.x + trackRect.width / 2
        const y = trackRect.y + trackRect.height / 2
        const endX = trackRect.x + trackRect.width * 0.85
        magerie.injectDrag(startX, y, endX, y, { steps: 4 })
        flushAll()

        const finalCommits = calls.filter(c => !c.interim && c.key === "min")
        expect(finalCommits.length).toBeGreaterThan(0)
        const last = finalCommits[finalCommits.length - 1]
        // Without the fix, last.value === 0.25 (the stale start prop). With
        // the fix, it's the dragged value — clearly past 0.5 given the drag
        // ended at ~0.85 of the track and "min" can't exceed maxValue (0.75).
        expect(last.value).toBeGreaterThan(0.5)
    })

    test("typing \"1\" commits as 1% (0.01), not 100%", () => {
        // Regression: the prior parser used a "fits-in-[min,max] vs divide-by-100"
        // heuristic that mis-classified "1" as a raw 0..1 value (= 100%)
        // even though the formatter rendered values as percentages.
        // After the fix, the parser is symmetric with the formatter:
        // strip "%", parse, divide by 100. So "1" → 0.01 (= 1%).
        const calls: number[] = []
        function StaticHarness() {
            return (
                <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
                    <KeybindingsProvider>
                        <View testID="slider-host" style={{ width: 220, padding: 12 }}>
                            <BrushRangeSlider
                                testID="rs-track"
                                label="Size"
                                minValue={0.25}
                                maxValue={0.75}
                                onChangeMin={(v, phase) => { if (phase !== "live") calls.push(v) }}
                                onChangeMax={() => { }}
                            />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }
        mountTestHarness(<StaticHarness />)
        advanceFrames(2)

        clickValueText("min")
        if (!elementExists("range-slider-edit")) {
            throw new Error("Expected range-slider-edit on min click")
        }

        const el = magerie.findElementByTestId?.("range-slider-edit") as
            | { setText: (s: string) => unknown }
            | undefined
        if (!el) throw new Error("Could not find range-slider-edit TextInput element")
        el.setText("1")
        flushAll()

        magerie.injectKey?.("Enter", "Enter", {})
        flushAll()
        advanceFrames(2)

        expect(calls.length).toBeGreaterThan(0)
        const committed = calls[calls.length - 1]
        // 1% = 0.01; allow a small tolerance for step quantization.
        if (Math.abs(committed - 0.01) > 0.005) {
            throw new Error(`Typed "1" expecting 0.01 (1%), got ${committed}.`)
        }
    })

    test("activated TextInput renders text glyph-centered (textAlign: center)", () => {
        mountTestHarness(<Harness />)
        advanceFrames(2)

        clickValueText("min")
        if (!elementExists("range-slider-edit")) {
            throw new Error("Expected range-slider-edit on min click")
        }

        const inputRect = getRect("range-slider-edit")
        const inputCenterX = inputRect.x + inputRect.width / 2

        // Reach into the native TextInput element for cursor screen rect at
        // both ends of the text. Symmetric distances around the input's
        // horizontal centre prove the glyphs are centred (not left-aligned in
        // a centred container).
        const el = magerie.findElementByTestId("range-slider-edit") as
            | { setCursorPosition: (n: number) => unknown; getText: () => string; getCursorScreenRect: () => { x: number; y: number; height: number } }
            | undefined
        if (!el) throw new Error("Could not get native TextInput element")

        const text = el.getText()
        if (text.length < 2) throw new Error(`Expected non-trivial editText, got "${text}"`)

        el.setCursorPosition(0)
        flushAll()
        advanceFrames(1)
        const startX = el.getCursorScreenRect().x

        el.setCursorPosition(text.length)
        flushAll()
        advanceFrames(1)
        const endX = el.getCursorScreenRect().x

        const textCenterX = (startX + endX) / 2
        if (Math.abs(textCenterX - inputCenterX) > 1.5) {
            throw new Error(
                `Text glyphs not centered: start=${startX}, end=${endX}, ` +
                `text-center=${textCenterX}, input-center=${inputCenterX}.`,
            )
        }
    })
})
