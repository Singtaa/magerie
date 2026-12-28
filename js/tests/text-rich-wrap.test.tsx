// Text height measurement: explicit lineHeight on single-line content.
//
// Diagnosis (recorded 2026-05-04): when <Text style={{ lineHeight }}> contains
// content that fits on a single line, the engine measures the element's
// height as natural ascent (~fontSize × 0.75) and ignores the explicit
// lineHeight. Multi-line wrapped content correctly measures lineHeight ×
// line_count. The asymmetry causes MarkdownRenderer's bullet rows to render
// at different heights depending on whether the item wraps, which then
// breaks bullet vertical alignment and inter-item spacing.
//
// These tests are the spec for the C++ fix: <Text> MeasureFunc should report
// max(naturalAscentDescent, explicitLineHeight) for any line, including the
// single-line case. Currently only the multi-line code path applies the
// explicit lineHeight.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getRect,
} from "./framework"
import { View, Text } from "../src/components"

const FONT_SIZE = 15
const LINE_HEIGHT = 20

describe("Text measurement: explicit lineHeight", () => {
    test("multi-line wrapped Text measures lineHeight × line_count (sanity check)", () => {
        // Long sample at narrow width forces wrap. We don't pin a specific
        // line count — just assert the height is a multiple of lineHeight,
        // which proves the engine applies lineHeight to wrapped content.
        mountTestHarness(
            <View style={{ width: 200 }}>
                <Text testID="t" style={{ fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT }}>
                    The quick brown fox jumps over the lazy dog repeatedly today and again tomorrow.
                </Text>
            </View>
        )
        const { height } = getRect("t")
        // height / LINE_HEIGHT should be a clean integer (small tolerance
        // for rounding). e.g. 40, 60, 80.
        const lines = Math.round(height / LINE_HEIGHT)
        expect(lines).toBeGreaterThanOrEqual(2)
        expect(Math.abs(height - lines * LINE_HEIGHT)).toBeLessThanOrEqual(2)
    })

    test("FAILING: single-line Text honors explicit lineHeight", () => {
        // Wide container so content fits on one line.
        mountTestHarness(
            <View style={{ width: 600 }}>
                <Text testID="t" style={{ fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT }}>
                    short
                </Text>
            </View>
        )
        const { height } = getRect("t")
        // Currently: ~11 (natural ascent for 15px font).
        // Expected: ~20 (the explicit lineHeight).
        expect(height).toBeGreaterThanOrEqual(LINE_HEIGHT - 1)
        expect(height).toBeLessThanOrEqual(LINE_HEIGHT + 1)
    })

    test("FAILING: single-line Text with nested bold span honors explicit lineHeight", () => {
        mountTestHarness(
            <View style={{ width: 600 }}>
                <Text testID="t" style={{ fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT }}>
                    <Text style={{ fontWeight: "bold" }}>bold</Text> text
                </Text>
            </View>
        )
        const { height } = getRect("t")
        // Same bug as above plus exercises the nested-span code path used
        // by MarkdownRenderer's InlineText.
        expect(height).toBeGreaterThanOrEqual(LINE_HEIGHT - 1)
        expect(height).toBeLessThanOrEqual(LINE_HEIGHT + 1)
    })

    test("FAILING: single-line Text with nested smaller-fontSize span honors explicit lineHeight", () => {
        mountTestHarness(
            <View style={{ width: 600 }}>
                <Text testID="t" style={{ fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT }}>
                    <Text style={{ fontSize: FONT_SIZE - 2, fontFamily: "monospace" }}>code</Text> text
                </Text>
            </View>
        )
        const { height } = getRect("t")
        // The inline-code case in markdown.
        expect(height).toBeGreaterThanOrEqual(LINE_HEIGHT - 1)
        expect(height).toBeLessThanOrEqual(LINE_HEIGHT + 1)
    })
})

describe("Text measurement: rhythm consistency", () => {
    test("FAILING: single-line and multi-line Text rows in the same parent yield consistent line spacing", () => {
        // The visible bug in MarkdownRenderer: when one bullet wraps and
        // others don't, the wrapped item's lines are 20px each but the
        // single-line items are 11px each. The vertical rhythm doesn't
        // match across rows.
        mountTestHarness(
            <View style={{ width: 200, gap: 0 }}>
                <Text testID="single" style={{ fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT }}>
                    Short A
                </Text>
                <Text testID="wrapped" style={{ fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT }}>
                    The quick brown fox jumps over the lazy dog repeatedly today and again tomorrow.
                </Text>
            </View>
        )
        const single = getRect("single")
        const wrapped = getRect("wrapped")
        const wrappedLines = Math.round(wrapped.height / LINE_HEIGHT)
        const wrappedPerLine = wrapped.height / wrappedLines
        // The wrapped element's height-per-line should equal the single
        // element's height. If they differ, the engine is using two
        // different metrics for the two cases.
        expect(Math.abs(single.height - wrappedPerLine)).toBeLessThanOrEqual(1)
    })
})
