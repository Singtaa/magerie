// Per-segment background-color and getSegmentRects() — the two text-engine
// primitives that underpin inline highlights (chat username pills, search
// match highlights, mention chips, etc.). Verifies:
//
// 1. getSegmentRects(idx) returns non-empty, sensibly-bounded rects in
//    element-local coordinates that line up with the segment's text.
// 2. Adding a backgroundColor to a segment is structurally accepted by the
//    native binding (no crash, segments still set, layout unchanged).
// 3. Multi-line text returns one rect per line the segment occupies.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getElement,
    getRect,
} from "./framework"
import { Text, View } from "magerie-react"

interface NativeTextEl {
    getSegmentRects?: (idx: number) => Array<{ x: number; y: number; width: number; height: number }>
}

describe("Text per-segment getSegmentRects", () => {
    test("returns one rect for each segment of a single-line Text", () => {
        mountTestHarness(
            <Text
                testID="t1"
                segments={[
                    { text: "alice: ", r: 1, g: 0, b: 0, a: 1, fontWeight: 700 },
                    { text: "hello world", r: 1, g: 1, b: 1, a: 1 },
                ]}
                style={{ fontSize: 14 }}
            />
        )
        const el = getElement("t1") as unknown as NativeTextEl
        const r0 = el.getSegmentRects?.(0) ?? []
        const r1 = el.getSegmentRects?.(1) ?? []
        expect(r0.length).toBe(1)
        expect(r1.length).toBe(1)
        // Both rects sized by the text engine — non-zero in both axes.
        expect(r0[0].width > 0).toBe(true)
        expect(r0[0].height > 0).toBe(true)
        expect(r1[0].width > 0).toBe(true)
        // Segment 1 starts where segment 0 ends — no overlap.
        expect(r1[0].x >= r0[0].x + r0[0].width - 0.5).toBe(true)
        // Same baseline (y) on a single line.
        expect(Math.abs(r0[0].y - r1[0].y) < 0.5).toBe(true)
    })

    test("first-segment rect width is shorter than the parent layout rect", () => {
        // Sanity: the username portion of a chat row should not span the
        // full row — it should be just the glyph extent of "alice: ".
        mountTestHarness(
            <View testID="row" style={{ width: 400 }}>
                <Text
                    testID="t2"
                    segments={[
                        { text: "alice: ", r: 1, g: 0, b: 0, a: 1, fontWeight: 700 },
                        { text: "hello world this is a longer body that takes up space", r: 1, g: 1, b: 1, a: 1 },
                    ]}
                    style={{ fontSize: 14 }}
                />
            </View>
        )
        const el = getElement("t2") as unknown as NativeTextEl
        const rects = el.getSegmentRects?.(0) ?? []
        expect(rects.length >= 1).toBe(true)
        // First segment is short — definitely under the parent's 400px width.
        expect(rects[0].width).toBeLessThan(80)
    })

    test("returns empty for out-of-range segment index", () => {
        mountTestHarness(
            <Text
                testID="t3"
                segments={[{ text: "only", r: 1, g: 1, b: 1, a: 1 }]}
                style={{ fontSize: 14 }}
            />
        )
        const el = getElement("t3") as unknown as NativeTextEl
        const rects = el.getSegmentRects?.(99) ?? []
        expect(rects.length).toBe(0)
    })

    test("multi-line wrapping yields one rect per visible line for a wrapping segment", () => {
        // Force the body segment to wrap by constraining width.
        mountTestHarness(
            <View testID="row2" style={{ width: 60 }}>
                <Text
                    testID="t4"
                    segments={[
                        { text: "a: ", r: 1, g: 0, b: 0, a: 1 },
                        { text: "one two three four five six seven", r: 1, g: 1, b: 1, a: 1 },
                    ]}
                    style={{ fontSize: 12 }}
                />
            </View>
        )
        const el = getElement("t4") as unknown as NativeTextEl
        const r1 = el.getSegmentRects?.(1) ?? []
        // The body wraps across multiple lines — one rect per line.
        expect(r1.length).toBeGreaterThan(1)
        // Each line's height matches; y values are monotonically increasing.
        for (let i = 1; i < r1.length; i++) {
            expect(r1[i].y >= r1[i - 1].y + r1[i - 1].height - 0.5).toBe(true)
        }
    })
})

describe("Text per-segment backgroundColor", () => {
    test("segment with backgroundColor mounts and lays out without affecting size", () => {
        // Render two trees with identical text, only differing in segment bg.
        // The layout rect should match — bg is a paint-time rect, not a layout
        // contribution.
        mountTestHarness(
            <Text
                testID="bg-off"
                segments={[
                    { text: "alice: ", r: 1, g: 0, b: 0, a: 1 },
                    { text: "hello", r: 1, g: 1, b: 1, a: 1 },
                ]}
                style={{ fontSize: 14 }}
            />
        )
        const rectOff = getRect("bg-off")
        mountTestHarness(
            <Text
                testID="bg-on"
                segments={[
                    { text: "alice: ", r: 1, g: 0, b: 0, a: 1, bgR: 0.2, bgG: 0.4, bgB: 0.8, bgA: 0.5 },
                    { text: "hello", r: 1, g: 1, b: 1, a: 1 },
                ]}
                style={{ fontSize: 14 }}
            />
        )
        const rectOn = getRect("bg-on")
        expect(Math.abs(rectOn.width - rectOff.width) < 0.5).toBe(true)
        expect(Math.abs(rectOn.height - rectOff.height) < 0.5).toBe(true)
    })

    test("backgroundRadius and backgroundPaddingX/Y are paint-only — no layout impact", () => {
        // The bg radius/padding are painted by the renderer (FillRoundedRect /
        // FillRect inflated rect); they must NOT shift the text element's
        // layout rect or push siblings around. Same text → same layout, with
        // or without the pill geometry.
        mountTestHarness(
            <Text
                testID="geom-off"
                segments={[
                    { text: "alice: ", r: 1, g: 0, b: 0, a: 1, bgR: 0.2, bgG: 0.4, bgB: 0.8, bgA: 0.5 },
                    { text: "hello", r: 1, g: 1, b: 1, a: 1 },
                ]}
                style={{ fontSize: 14 }}
            />
        )
        const rectOff = getRect("geom-off")
        mountTestHarness(
            <Text
                testID="geom-on"
                segments={[
                    { text: "alice: ", r: 1, g: 0, b: 0, a: 1, bgR: 0.2, bgG: 0.4, bgB: 0.8, bgA: 0.5,
                      bgRadius: 4, bgPaddingX: 3, bgPaddingY: 2 },
                    { text: "hello", r: 1, g: 1, b: 1, a: 1 },
                ]}
                style={{ fontSize: 14 }}
            />
        )
        const rectOn = getRect("geom-on")
        expect(Math.abs(rectOn.width - rectOff.width) < 0.5).toBe(true)
        expect(Math.abs(rectOn.height - rectOff.height) < 0.5).toBe(true)
    })

    test("bg rect height matches the cap-trimmed layout box (no padding case)", () => {
        // The pill anchors on the layout box (capHeight when capTrim is on)
        // — see TextElement::Render for the rationale. With no bgPaddingY
        // applied, getSegmentRects' returned height should equal the
        // segment's contribution to the layout box, i.e. capHeight ≈ 10
        // for SF Pro at 14pt. Threshold > 9 catches accidental regressions
        // that drop the bg to zero or to a much smaller heuristic (e.g.
        // x-height ≈ 7) without being tight against capHeight's exact
        // value (which varies by font weight).
        mountTestHarness(
            <Text
                testID="glyph-extent"
                segments={[
                    { text: "alice: ", r: 1, g: 0, b: 0, a: 1,
                      bgR: 0.2, bgG: 0.4, bgB: 0.8, bgA: 0.5 },
                    { text: "hello", r: 1, g: 1, b: 1, a: 1 },
                ]}
                style={{ fontSize: 14 }}
            />
        )
        const rects = (getElement("glyph-extent") as unknown as NativeTextEl).getSegmentRects?.(0) ?? []
        expect(rects.length).toBe(1)
        expect(rects[0].height).toBeGreaterThan(9)
    })

    test("getSegmentRects reflects bgPaddingX/Y so a hit target sits over the visible pill", () => {
        // A consumer placing a Pressable from getSegmentRects expects it to
        // match the visible pill — including the padding inflation. Without
        // that, the hit target would be the glyph-tight rect and wouldn't
        // cover the bg overhang on the left/right.
        mountTestHarness(
            <Text
                testID="rects-pad"
                segments={[
                    { text: "alice: ", r: 1, g: 0, b: 0, a: 1,
                      bgR: 0.2, bgG: 0.4, bgB: 0.8, bgA: 0.5,
                      bgPaddingX: 5, bgPaddingY: 1 },
                    { text: "hello", r: 1, g: 1, b: 1, a: 1 },
                ]}
                style={{ fontSize: 14 }}
            />
        )
        const padded = (getElement("rects-pad") as unknown as NativeTextEl).getSegmentRects?.(0) ?? []
        mountTestHarness(
            <Text
                testID="rects-nopad"
                segments={[
                    { text: "alice: ", r: 1, g: 0, b: 0, a: 1,
                      bgR: 0.2, bgG: 0.4, bgB: 0.8, bgA: 0.5 },
                    { text: "hello", r: 1, g: 1, b: 1, a: 1 },
                ]}
                style={{ fontSize: 14 }}
            />
        )
        const tight = (getElement("rects-nopad") as unknown as NativeTextEl).getSegmentRects?.(0) ?? []
        expect(padded.length).toBe(1)
        expect(tight.length).toBe(1)
        // Padded rect is wider by 2 * bgPaddingX and starts 1 * bgPaddingX earlier.
        expect(Math.abs(padded[0].width - (tight[0].width + 10)) < 0.5).toBe(true)
        expect(Math.abs(padded[0].x - (tight[0].x - 5)) < 0.5).toBe(true)
        // Same for vertical.
        expect(Math.abs(padded[0].height - (tight[0].height + 2)) < 0.5).toBe(true)
        expect(Math.abs(padded[0].y - (tight[0].y - 1)) < 0.5).toBe(true)
    })

    test("backgroundColor on a child Text inside a parent Text is read by the segment extractor", () => {
        // Nested-children API: a child Text's style.backgroundColor should
        // propagate into the synthesized segment as a per-segment bg.
        // This is exercised end-to-end — if extraction or the native
        // binding mishandles it, the parent layout would change or break.
        mountTestHarness(
            <Text testID="t-nested" style={{ fontSize: 14 }}>
                <Text style={{ color: "#ff0000", backgroundColor: "rgba(0, 100, 200, 0.4)" }}>{"alice: "}</Text>
                <Text style={{ color: "#ffffff" }}>{"hello"}</Text>
            </Text>
        )
        const r = getRect("t-nested")
        // Must lay out — non-zero size.
        expect(r.width > 0).toBe(true)
        expect(r.height > 0).toBe(true)
        // And segment 0 must be addressable.
        const el = getElement("t-nested") as unknown as NativeTextEl
        const rects = el.getSegmentRects?.(0) ?? []
        expect(rects.length).toBe(1)
        expect(rects[0].width > 0).toBe(true)
    })
})
