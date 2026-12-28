// Text truncation detection — getTextTruncation + expectElement().toNotBeTruncated()
// + auditLayout "truncated" category.
//
// Closes the audit gap: when a label is too long for its container the engine
// ellipsizes it ("Some long lab...") but the rendered rect stays *inside* the
// container, so every rect-based check (toBeVisible / toBeInsideOf /
// auditLayout("overflow")) stays green. These tests pin that the new
// natural-vs-available-width comparison catches single-line truncation and does
// NOT false-fire on text that fits or wraps to multiple lines.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    expectElement,
    auditLayout,
    getTextTruncation,
} from "./framework"
import { View, Text } from "../src/magerie-react"

const LONG = "This is a very long label that will not fit"

describe("text truncation", () => {
    test("single-line text clipped by a narrow container is detected", () => {
        mountTestHarness(
            <View testID="root">
                <Text testID="trunc" numberOfLines={1} style={{ width: 60, textOverflow: "ellipsis" }}>
                    {LONG}
                </Text>
            </View>
        )
        advanceFrames(2)

        const t = getTextTruncation("trunc")
        expect(t.isTruncated).toBe(true)
        expect(t.maxLines).toBe(1)
        // Full text needs far more than the 60px box.
        expect(t.naturalWidth).toBeGreaterThan(t.availableWidth + 1)
        expect(t.availableWidth).toBeGreaterThan(0)
    })

    test("toNotBeTruncated() fails on truncated text and passes when negated", () => {
        mountTestHarness(
            <View testID="root">
                <Text testID="trunc" numberOfLines={1} style={{ width: 60, textOverflow: "ellipsis" }}>
                    {LONG}
                </Text>
            </View>
        )
        advanceFrames(2)

        // The matcher is the strong (throwing) gate.
        expect(() => expectElement("trunc").toNotBeTruncated()).toThrow("truncated")
        // Negated form asserts it IS truncated — should not throw.
        expectElement("trunc").not.toNotBeTruncated()
    })

    test("text that fits on one line is not flagged", () => {
        mountTestHarness(
            <View testID="root">
                <Text testID="fits" numberOfLines={1} style={{ width: 300 }}>
                    OK
                </Text>
            </View>
        )
        advanceFrames(2)

        const t = getTextTruncation("fits")
        expect(t.isTruncated).toBe(false)
        expect(t.maxLines).toBe(1)
        // No throw.
        expectElement("fits").toNotBeTruncated()
    })

    test("multi-line wrapped text is not flagged as truncated", () => {
        mountTestHarness(
            <View testID="root">
                {/* No numberOfLines — the long string wraps instead of clipping. */}
                <Text testID="wrapped" style={{ width: 60 }}>
                    {LONG}
                </Text>
            </View>
        )
        advanceFrames(2)

        const t = getTextTruncation("wrapped")
        // numberOfLines unset => 0 (wraps freely) => never flagged as truncated.
        expect(t.maxLines).toBe(0)
        expect(t.isTruncated).toBe(false)
        expectElement("wrapped").toNotBeTruncated()
    })

    test("auditLayout reports a 'truncated' issue for the clipped label only", () => {
        mountTestHarness(
            <View testID="root">
                <Text testID="trunc" numberOfLines={1} style={{ width: 60, textOverflow: "ellipsis" }}>
                    {LONG}
                </Text>
                <Text testID="fits" numberOfLines={1} style={{ width: 300 }}>
                    OK
                </Text>
            </View>
        )
        advanceFrames(2)

        const truncated = auditLayout("root").filter(i => i.category === "truncated")
        expect(truncated.length).toBe(1)
        expect(truncated[0].testId).toBe("trunc")
        expect(truncated[0].message).toContain("truncated")
    })

    test("auditLayout truncation check can be disabled", () => {
        mountTestHarness(
            <View testID="root">
                <Text testID="trunc" numberOfLines={1} style={{ width: 60, textOverflow: "ellipsis" }}>
                    {LONG}
                </Text>
            </View>
        )
        advanceFrames(2)

        const truncated = auditLayout("root", { checkTruncation: false }).filter(i => i.category === "truncated")
        expect(truncated.length).toBe(0)
    })
})
