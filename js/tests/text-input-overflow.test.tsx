// TextInput single-line overflow behavior
//
// Reproduces the chat-input overflow issue: a TextInput with flex: 1 inside a
// narrow row should have its rect constrained by the flex container, and long
// text inside it should not make the element grow beyond its allotted space.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    flushAll,
    getRect,
} from "./framework"
import { View, TextInput } from "magerie-react"

describe("TextInput single-line overflow", () => {
    test("TextInput with flex:1 stays within its flex row container when filled with long text", () => {
        const longText = "The quick brown fox jumps over the lazy dog 0123456789 ".repeat(8)

        mountTestHarness(
            <View
                testID="container"
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: 400,
                    height: 60,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 10,
                    backgroundColor: "#111111",
                }}
            >
                <TextInput
                    testID="long-input"
                    value={longText}
                    style={{
                        flex: 1,
                        fontSize: 12,
                        backgroundColor: "transparent",
                        paddingHorizontal: 0,
                        paddingVertical: 0,
                    }}
                />
            </View>
        )
        flushAll()

        const container = getRect("container")
        const input = getRect("long-input")

        // The input must not extend beyond its container's content area.
        const contentLeft = container.x + 10
        const contentRight = container.x + container.width - 10
        expect(input.x).toBeGreaterThanOrEqual(contentLeft - 0.5)
        expect(input.x + input.width).toBeLessThanOrEqual(contentRight + 0.5)

        // Input width should be roughly the container's content width (380px).
        expect(input.width).toBeGreaterThan(300)
        expect(input.width).toBeLessThan(400)
    })

    test("caret stays visible inside the element when text overflows the width", () => {
        // When the cursor is at the end of long text, the native element scrolls
        // horizontally so the caret is drawn inside the visible content area.
        mountTestHarness(
            <View
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: 240,
                    height: 40,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 10,
                }}
            >
                <TextInput
                    testID="scroll-input"
                    defaultValue={"0123456789".repeat(12)}
                    style={{
                        flex: 1,
                        fontSize: 12,
                        backgroundColor: "transparent",
                        paddingHorizontal: 0,
                        paddingVertical: 0,
                    }}
                />
            </View>
        )
        flushAll()

        // Focus the input and put the cursor at the very end so EnsureCursorVisible
        // scrolls the text leftward and the caret sits near the right edge.
        const el = magerie.findElementByTestId?.("scroll-input") as
            | { setCursorPosition: (n: number) => unknown; getText: () => string; getCursorScreenRect: () => { x: number; y: number; height: number } }
            | undefined
        expect(el).toBeTruthy()
        magerie.setFocusByTestId?.("scroll-input")
        el!.setCursorPosition(el!.getText().length)
        flushAll()

        const rect = getRect("scroll-input")
        const cursor = el!.getCursorScreenRect()
        expect(cursor.x).toBeGreaterThanOrEqual(rect.x - 1)
        expect(cursor.x).toBeLessThanOrEqual(rect.x + rect.width + 1)
    })

    test("TextInput with flex:1 next to a fixed-width sibling stays within remaining space", () => {
        const longText = "This is a long piece of text that should overflow horizontally ".repeat(5)

        mountTestHarness(
            <View
                testID="row"
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: 400,
                    height: 40,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 10,
                }}
            >
                <View
                    testID="left-label"
                    style={{ width: 60, height: 20, marginRight: 6, backgroundColor: "#444444" }}
                />
                <TextInput
                    testID="mid-input"
                    value={longText}
                    style={{
                        flex: 1,
                        fontSize: 12,
                        backgroundColor: "transparent",
                        paddingHorizontal: 0,
                        paddingVertical: 0,
                    }}
                />
                <View
                    testID="right-marker"
                    style={{ width: 20, height: 20, marginLeft: 6, backgroundColor: "#888888" }}
                />
            </View>
        )
        flushAll()

        const row = getRect("row")
        const leftLabel = getRect("left-label")
        const midInput = getRect("mid-input")
        const rightMarker = getRect("right-marker")

        // Right marker must stay anchored inside the row's content area — if the
        // TextInput grew to fit its long text, the marker would be pushed off-screen.
        const contentRight = row.x + row.width - 10
        expect(rightMarker.x + rightMarker.width).toBeLessThanOrEqual(contentRight + 0.5)

        // Input's right edge must not intrude into the right marker's space.
        expect(midInput.x + midInput.width).toBeLessThanOrEqual(rightMarker.x + 0.5)

        // Input's left edge should be immediately after the left label + its margin.
        expect(midInput.x).toBeGreaterThanOrEqual(leftLabel.x + leftLabel.width + 5)
    })

    // Regression guard for TextInputElement::SetSelection scrolling the view.
    // The native C++ change adds EnsureCursorVisible() to SetSelection (mirror
    // of what SetText already does) — without it, programmatic
    // selection={{start: len, end: len}} from JS sets the cursor at the end
    // internally but the view stays anchored to the start of the text. The
    // existing scroll test above uses setCursorPosition; this one uses
    // setSelection so we'd catch a regression that removes the new line.
    test("setSelection at end scrolls a long single-line input to show the tail", () => {
        const longText = "0123456789".repeat(12)

        mountTestHarness(
            <View
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: 240,
                    height: 40,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 10,
                }}
            >
                <TextInput
                    testID="select-input"
                    defaultValue={longText}
                    style={{
                        flex: 1,
                        fontSize: 12,
                        backgroundColor: "transparent",
                        paddingHorizontal: 0,
                        paddingVertical: 0,
                    }}
                />
            </View>
        )
        flushAll()

        const el = magerie.findElementByTestId?.("select-input") as
            | { setSelection: (s: number, e: number) => unknown; getText: () => string; getCursorScreenRect: () => { x: number; y: number; height: number } }
            | undefined
        expect(el).toBeTruthy()
        const len = el!.getText().length
        // Programmatically set the selection to a zero-width range at the end —
        // the same shape TextControl uses when displaying readonly paths.
        // Don't focus first: the bug is precisely that selection-without-focus
        // didn't scroll, so we test that path.
        el!.setSelection(len, len)
        flushAll()

        const rect = getRect("select-input")
        const cursor = el!.getCursorScreenRect()
        // Cursor should be inside the visible content area, not off to the right.
        expect(cursor.x).toBeGreaterThanOrEqual(rect.x - 1)
        expect(cursor.x).toBeLessThanOrEqual(rect.x + rect.width + 1)
    })
})
