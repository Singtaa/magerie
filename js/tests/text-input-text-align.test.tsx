// Native textAlign on single-line TextInput.
//
// Pins three invariants of the C++ implementation that aren't exercised by
// the BrushRangeSlider tests:
//
//  1. textAlign: "right" anchors text to the right padding boundary.
//  2. textAlign: "center" with overflowing text falls back to left-aligned
//     scroll so the caret stays in view (the explicit fall-through inside
//     ComputeSingleLineTextOriginX).
//  3. PositionFromX (click → cursor) round-trips with the render-side text
//     origin under non-left alignment — proves render and hit-test math
//     stay in sync.

import React from "react"
import {
    describe,
    test,
    mountTestHarness,
    advanceFrames,
    flushAll,
    getRect,
} from "./framework"
import { View, TextInput } from "magerie-react"

interface NativeTextInput {
    setCursorPosition: (n: number) => unknown
    getCursorPosition: () => number
    getText: () => string
    getCursorScreenRect: () => { x: number; y: number; height: number }
    hitTestPosition: (x: number, y: number) => number
}

const PADDING = 8

function mountAlignedInput(opts: {
    text: string
    textAlign: "left" | "center" | "right"
    width: number
}): void {
    mountTestHarness(
        <View
            testID="host"
            style={{
                position: "absolute", left: 0, top: 0,
                width: opts.width + 40, padding: 20,
            }}
        >
            <TextInput
                testID="input"
                value={opts.text}
                style={{
                    width: opts.width, height: 28,
                    paddingHorizontal: PADDING,
                    paddingVertical: 6,
                    fontSize: 14,
                    textAlign: opts.textAlign,
                }}
            />
        </View>,
    )
    advanceFrames(2)
    flushAll()
}

function getInput(): NativeTextInput {
    const el = magerie.findElementByTestId("input")
    if (!el) throw new Error("input element not found")
    return el as unknown as NativeTextInput
}

function cursorScreenXAt(pos: number): number {
    const el = getInput()
    el.setCursorPosition(pos)
    flushAll()
    advanceFrames(1)
    return el.getCursorScreenRect().x
}

describe("TextInput textAlign", () => {
    test("textAlign: right anchors fitting text to the right padding boundary", () => {
        mountAlignedInput({ text: "abc", textAlign: "right", width: 120 })
        const inputRect = getRect("input")
        const endX = cursorScreenXAt(getInput().getText().length)
        const expectedRight = inputRect.x + inputRect.width - PADDING
        if (Math.abs(endX - expectedRight) > 1.5) {
            throw new Error(
                `Right-aligned end-of-text caret at x=${endX}, ` +
                `expected ~${expectedRight} (input.x+width-padding).`,
            )
        }
    })

    test("textAlign: center with overflowing text falls back to left-aligned scroll", () => {
        // 26 chars of latin in an 80px-wide input definitely overflows the
        // ~64px visible content area at fontSize 14.
        mountAlignedInput({
            text: "abcdefghijklmnopqrstuvwxyz",
            textAlign: "center",
            width: 80,
        })
        const inputRect = getRect("input")
        const startX = cursorScreenXAt(0)
        const expectedLeft = inputRect.x + PADDING
        if (Math.abs(startX - expectedLeft) > 1.5) {
            throw new Error(
                `Centered overflow: caret at pos 0 should sit at left padding ` +
                `(scroll=0 fallback), got x=${startX}, expected ~${expectedLeft}.`,
            )
        }
    })

    test("textAlign: center round-trips hit-test → cursor (render/hit-test math agree)", () => {
        // Uses hitTestPosition (no side effects) — handleClick would trigger
        // double/triple-click detection across rapid loop iterations and
        // SelectAll the text instead of returning the hit position.
        mountAlignedInput({ text: "abcdef", textAlign: "center", width: 140 })
        const el = getInput()
        const inputRect = getRect("input")

        for (const targetPos of [0, 2, 4, 6]) {
            el.setCursorPosition(targetPos)
            flushAll()
            advanceFrames(1)
            const caretScreenX = el.getCursorScreenRect().x
            const containerX = caretScreenX - inputRect.x
            // Hit-test at the same x where Render placed the caret.
            // PositionFromX must invert the render-side text-origin math.
            const hitPos = el.hitTestPosition(containerX, 14)
            if (Math.abs(hitPos - targetPos) > 1) {
                throw new Error(
                    `Round-trip mismatch at byte ${targetPos}: caret at ` +
                    `screenX=${caretScreenX} (containerX=${containerX}) ` +
                    `hit-tested back to byte ${hitPos}.`,
                )
            }
        }
    })
})
