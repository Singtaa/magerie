// Text Selection Tests
// Tests for the selectable prop on Text elements

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, click, hover, flushAll, pressKey, drag, getTextElement, primaryModifier } from "./framework"
import { View, Text } from "magerie-react"

describe("Text Selection", () => {

    test("selectable text element exists and is selectable", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="sel-text" selectable>Hello World</Text>
            </View>
        )

        const elem = getTextElement("sel-text")
        expect(elem.isSelectable()).toBe(true)
    })

    test("non-selectable text is not selectable by default", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="plain-text">Hello World</Text>
            </View>
        )

        const elem = getTextElement("plain-text")
        expect(elem.isSelectable()).toBe(false)
    })

    test("selectAll selects entire text", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="sel-text" selectable>Hello World</Text>
            </View>
        )

        const elem = getTextElement("sel-text")
        elem.selectAll()
        expect(elem.getSelectedText()).toBe("Hello World")
    })

    test("clearSelection removes selection", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="sel-text" selectable>Hello World</Text>
            </View>
        )

        const elem = getTextElement("sel-text")
        elem.selectAll()
        expect(elem.getSelectedText()).toBe("Hello World")
        elem.clearSelection()
        expect(elem.getSelectedText()).toBe("")
    })

    test("getSelectedText returns empty when no selection", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="sel-text" selectable>Hello World</Text>
            </View>
        )

        const elem = getTextElement("sel-text")
        expect(elem.getSelectedText()).toBe("")
    })

    test("clicking selectable text positions cursor without selection", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="sel-text" selectable>Hello World</Text>
            </View>
        )

        click("sel-text")
        const elem = getTextElement("sel-text")
        // After a single click, there should be no selection
        expect(elem.getSelectedText()).toBe("")
    })

    test("Cmd+A selects all text via handleSelectKeyDown", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="sel-text" selectable>Hello World</Text>
            </View>
        )

        const elem = getTextElement("sel-text")
        // The platform's Cmd: Meta on the Mac, Ctrl on Windows, where Meta is
        // the Windows key and selects nothing (#1030).
        elem.handleSelectKeyDown("a", primaryModifier())
        expect(elem.getSelectedText()).toBe("Hello World")
    })

    test("getSelectedTextByTestId binding works", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="sel-text" selectable>Hello World</Text>
            </View>
        )

        const elem = getTextElement("sel-text")
        elem.selectAll()

        const selected = magerie.getSelectedTextByTestId("sel-text")
        expect(selected).toBe("Hello World")
    })

    test("clipboard copy/paste roundtrip works", () => {
        const testString = "test clipboard " + Date.now()
        magerie.copyToClipboard(testString)
        const result = magerie.getClipboardText()
        expect(result).toBe(testString)
    })

    test("styled segments render and selectAll works across segments", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="seg-text" selectable>
                    <Text style={{ color: "#ffd43b" }}>{"Yellow "}</Text>
                    <Text style={{ color: "#4a9eff" }}>{"Blue "}</Text>
                    <Text style={{ color: "#b2bec3" }}>{"Gray"}</Text>
                </Text>
            </View>
        )

        const elem = getTextElement("seg-text")
        expect(elem.getText()).toBe("Yellow Blue Gray")
        elem.selectAll()
        expect(elem.getSelectedText()).toBe("Yellow Blue Gray")
    })

    test("single-color text still works with no segments (backward compat)", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="plain" selectable>Simple text</Text>
            </View>
        )

        const elem = getTextElement("plain")
        expect(elem.getText()).toBe("Simple text")
        elem.selectAll()
        expect(elem.getSelectedText()).toBe("Simple text")
    })

    test("drag selection across segment boundaries works", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="seg-drag" selectable style={{ fontSize: 14 }}>
                    <Text style={{ color: "#ff0000" }}>{"Hello "}</Text>
                    <Text style={{ color: "#00ff00" }}>{"World"}</Text>
                </Text>
            </View>
        )

        const elem = getTextElement("seg-drag")
        const rect = elem.getScreenRect()

        // Simulate drag across the entire text
        elem.handleSelectClick(rect.x + 2, rect.y + 5)
        elem.handleSelectDragStart(rect.x + 2, rect.y + 5)
        elem.handleSelectDragMove(rect.x + rect.width - 2, rect.y + 5)
        elem.handleSelectDragEnd()

        const selected = elem.getSelectedText()
        expect(selected.length).toBeGreaterThan(0)
        // Should span across both segments
        expect(selected).toContain(" ")
    })

    test("programmatic drag selection produces selected text", () => {
        mountTestHarness(
            <View style={{ width: 400, height: 200 }}>
                <Text testID="sel-text" selectable style={{ fontSize: 14 }}>
                    Hello World Selection Test
                </Text>
            </View>
        )

        const elem = getTextElement("sel-text")
        const rect = elem.getScreenRect()

        // Simulate drag via C++ handlers directly
        elem.handleSelectClick(rect.x + 2, rect.y + 5)
        elem.handleSelectDragStart(rect.x + 2, rect.y + 5)
        elem.handleSelectDragMove(rect.x + 80, rect.y + 5)
        elem.handleSelectDragEnd()

        const selected = elem.getSelectedText()
        expect(selected.length).toBeGreaterThan(0)
    })

    test("triple-click on single-line selectable Text selects the whole text", () => {
        // Pins the documented invariant: for single-line content, line range == whole text,
        // matching the prior select-all behavior.
        mountTestHarness(
            <View style={{ width: 400, height: 60 }}>
                <Text testID="single-line" selectable style={{ fontSize: 14 }}>
                    Hello World One Line
                </Text>
            </View>
        )

        const elem = getTextElement("single-line") as any
        const rect = elem.getScreenRect()
        const x = rect.x + 20
        const y = rect.y + rect.height / 2

        elem.handleSelectClick(x, y)
        elem.handleSelectClick(x, y)
        elem.handleSelectClick(x, y)

        expect(elem.getSelectedText()).toBe("Hello World One Line")
    })

    test("double-click + drag snaps selection to whole-word boundaries", () => {
        mountTestHarness(
            <View style={{ width: 600, height: 60 }}>
                <Text testID="word-drag" selectable style={{ fontSize: 14, fontFamily: "Menlo" }}>
                    alpha beta gamma delta epsilon
                </Text>
            </View>
        )

        const elem = getTextElement("word-drag") as any
        const rect = elem.getScreenRect()

        // Find x positions for known words by scanning hit positions
        // Use small font + long element so character widths are stable.
        // We don't know exact char widths so we sample x positions and compute
        // their resulting offsets via positionFromPoint, then choose two that
        // land in distinct words.
        // Anchor: somewhere in "alpha" (offsets 0-5).
        // Drag target: somewhere in "gamma" (offsets 11-16).
        const xAnchor = rect.x + 5
        const yMid = rect.y + rect.height / 2

        elem.handleSelectClick(xAnchor, yMid)
        elem.handleSelectClick(xAnchor, yMid)  // double-click = clickCount 2

        const afterDouble = elem.getSelectedText()
        expect(afterDouble).toBe("alpha")

        // Drag forward into "gamma" — selection should grow to a whole-word range.
        elem.handleSelectDragStart(xAnchor, yMid)
        // Walk x rightward until we land past offset 11 (start of "gamma")
        let xTarget = xAnchor
        for (let dx = 10; dx < rect.width; dx += 5) {
            const x = rect.x + dx
            elem.handleSelectDragMove(x, yMid)
            xTarget = x
            const sel = elem.getSelectedText()
            // We want a selection that already covers "alpha" up through some part
            // of "gamma" or beyond — i.e. selection length > "alpha beta " (11)
            if (sel.length > 11 && sel.startsWith("alpha")) break
        }
        elem.handleSelectDragEnd()

        const after = elem.getSelectedText()
        const text = "alpha beta gamma delta epsilon"
        // Word-snap invariant: selection start AND end land on word boundaries.
        const isAtWordBoundary = (pos: number) => {
            if (pos === 0 || pos === text.length) return true
            return /\w/.test(text[pos - 1]) !== /\w/.test(text[pos])
        }
        const start = text.indexOf(after)
        expect(start).toBeGreaterThanOrEqual(0)
        expect(after.length).toBeGreaterThan("alpha".length)
        expect(isAtWordBoundary(start)).toBe(true)
        expect(isAtWordBoundary(start + after.length)).toBe(true)
    })

    test("triple-click + drag snaps selection to whole-line boundaries", () => {
        mountTestHarness(
            <View style={{ width: 600, height: 200 }}>
                <Text testID="line-drag" selectable style={{ fontSize: 14, fontFamily: "Menlo" }}>
                    {"alpha line one\nbeta line two\ngamma line three\ndelta line four"}
                </Text>
            </View>
        )

        const elem = getTextElement("line-drag") as any
        const rect = elem.getScreenRect()

        // Triple-click somewhere on the first line → selects "alpha line one\n"
        const xClick = rect.x + 20
        const yLine0 = rect.y + 8
        elem.handleSelectClick(xClick, yLine0)
        elem.handleSelectClick(xClick, yLine0)
        elem.handleSelectClick(xClick, yLine0)

        const afterTriple = elem.getSelectedText()
        // First line plus trailing newline
        expect(afterTriple).toBe("alpha line one\n")

        // Drag down into line 2 — selection should be whole-line union.
        elem.handleSelectDragStart(xClick, yLine0)
        // Walk y downward until selection grows.
        for (let dy = 10; dy < rect.height; dy += 4) {
            elem.handleSelectDragMove(xClick, rect.y + dy)
            const s = elem.getSelectedText()
            if (s.length > "alpha line one\n".length) break
        }
        elem.handleSelectDragEnd()

        const after = elem.getSelectedText()
        // Line-snap invariant: selection must start at line 0 and end on a line boundary
        // (newline or end of text).
        expect(after.startsWith("alpha line one\n")).toBe(true)
        const validEnds = ["alpha line one\n", "alpha line one\nbeta line two\n", "alpha line one\nbeta line two\ngamma line three\n", "alpha line one\nbeta line two\ngamma line three\ndelta line four"]
        expect(validEnds.includes(after)).toBe(true)
    })
})
