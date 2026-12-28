import React from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    getElement,
    mountTestHarness,
} from "./framework"

describe("text vertical centering", () => {
    test("fixed height containers", () => {
        function TestComp() {
            return (
                <View style={{ flexDirection: "column", gap: 4 }}>
                    {[10, 13, 16, 24].map(s => (
                        <View key={s} testID={`c${s}`} style={{ height: 40, justifyContent: "center", alignItems: "center" }}>
                            <Text testID={`t${s}`} style={{ fontSize: s, color: "#ffffff" }}>Test</Text>
                        </View>
                    ))}
                </View>
            )
        }
        mountTestHarness(<TestComp />)

        for (const size of [10, 13, 16, 24]) {
            const cr = getElement(`c${size}`).getScreenRect()
            const tr = getElement(`t${size}`).getScreenRect()
            const topGap = tr.y - cr.y
            const bottomGap = (cr.y + cr.height) - (tr.y + tr.height)
            expect(Math.abs(topGap - bottomGap)).toBeLessThanOrEqual(1)
        }
    })

    test("auto-height with padding - no border", () => {
        function TestComp() {
            return (
                <View style={{ flexDirection: "row", gap: 16 }}>
                    {[10, 14, 20].map(size => (
                        <View key={size} testID={`nb${size}`} style={{
                            backgroundColor: "#2a2a4e",
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                        }}>
                            <Text testID={`nt${size}`} style={{ color: "#ffffff", fontSize: size }}>Size {size}</Text>
                        </View>
                    ))}
                </View>
            )
        }
        mountTestHarness(<TestComp />)

        for (const size of [10, 14, 20]) {
            const cr = getElement(`nb${size}`).getScreenRect()
            const tr = getElement(`nt${size}`).getScreenRect()
            // Container should be taller than text (due to padding)
            expect(cr.height).toBeGreaterThan(tr.height)
            // Text should be within container bounds
            expect(tr.y).toBeGreaterThanOrEqual(cr.y)
            expect(tr.y + tr.height).toBeLessThanOrEqual(cr.y + cr.height)
        }
    })

    test("auto-height with padding and border", () => {
        function TestComp() {
            return (
                <View style={{ flexDirection: "row", gap: 16 }}>
                    {[10, 14, 20].map(size => (
                        <View key={size} testID={`wb${size}`} style={{
                            backgroundColor: "#2a2a4e",
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            borderWidth: 1,
                            borderColor: "#444444",
                        }}>
                            <Text testID={`wt${size}`} style={{ color: "#ffffff", fontSize: size }}>Size {size}</Text>
                        </View>
                    ))}
                </View>
            )
        }
        mountTestHarness(<TestComp />)

        for (const size of [10, 14, 20]) {
            const cr = getElement(`wb${size}`).getScreenRect()
            const tr = getElement(`wt${size}`).getScreenRect()
            // Container should be taller than text (due to padding + border)
            expect(cr.height).toBeGreaterThan(tr.height)
            // Text should be within container bounds
            expect(tr.y).toBeGreaterThanOrEqual(cr.y)
            expect(tr.y + tr.height).toBeLessThanOrEqual(cr.y + cr.height)
        }
    })

    test("slider-like containers (h=18, h=24 with absolute centering)", () => {
        function TestComp() {
            return (
                <View style={{ flexDirection: "column", gap: 8 }}>
                    {/* Reproduces Slider component layout exactly */}
                    {[18, 24, 30].map(h => (
                        <View key={h} testID={`sl-c${h}`} style={{
                            height: h,
                            width: 200,
                            backgroundColor: "#1a1a2e",
                            borderRadius: 4,
                            overflow: "hidden",
                        }}>
                            <View testID={`sl-abs${h}`} style={{
                                position: "absolute",
                                left: 0, right: 0, top: 0, bottom: 0,
                                justifyContent: "center",
                                alignItems: "center",
                            }}>
                                <Text testID={`sl-t${h}`} style={{
                                    color: "#ffffff",
                                    fontSize: h * 0.5,
                                    fontWeight: "medium",
                                }}>0.50</Text>
                            </View>
                        </View>
                    ))}
                </View>
            )
        }
        mountTestHarness(<TestComp />)

        for (const h of [18, 24, 30]) {
            const cr = getElement(`sl-c${h}`).getScreenRect()
            const tr = getElement(`sl-t${h}`).getScreenRect()
            const topGap = tr.y - cr.y
            const bottomGap = (cr.y + cr.height) - (tr.y + tr.height)
            const diff = topGap - bottomGap
            expect(Math.abs(diff)).toBeLessThanOrEqual(1)
        }
    })

    test("textBoxTrim none restores full ascent+descent height", () => {
        function TestComp() {
            return (
                <View style={{ flexDirection: "column", gap: 4 }}>
                    <Text testID="no-trim" style={{ fontSize: 28, fontWeight: "bold", color: "#ffffff", textBoxTrim: "none" }}>
                        Magerie
                    </Text>
                    <Text testID="cap-trim" style={{ fontSize: 28, fontWeight: "bold", color: "#ffffff", textBoxTrim: "cap" }}>
                        Magerie
                    </Text>
                </View>
            )
        }
        mountTestHarness(<TestComp />)

        const noTrimRect = getElement("no-trim").getScreenRect()
        const capTrimRect = getElement("cap-trim").getScreenRect()

        // Non-trimmed text (explicit opt-out) should be taller than cap-trimmed (includes ascent overhead + descent)
        // For 28pt SF Pro Bold: full=28, capHeight≈20
        expect(capTrimRect.height).toBeLessThan(noTrimRect.height)
        expect(noTrimRect.height - capTrimRect.height).toBeGreaterThanOrEqual(5)
    })

    test("textBoxTrim cap aligns text visually with icon in flex row", () => {
        function TestComp() {
            return (
                <View style={{ flexDirection: "column", gap: 20 }}>
                    <View testID="row-cap-trim" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                        <View testID="icon-cap-trim" style={{ width: 28, height: 28, backgroundColor: "#fff" }} />
                        <Text testID="text-cap-trim" style={{ fontSize: 28, fontWeight: "bold", color: "#fff", textBoxTrim: "cap" }}>Magerie</Text>
                    </View>
                </View>
            )
        }
        mountTestHarness(<TestComp />)

        const iconRect = getElement("icon-cap-trim").getScreenRect()
        const textRect = getElement("text-cap-trim").getScreenRect()

        const iconCenter = iconRect.y + iconRect.height / 2
        const textCenter = textRect.y + textRect.height / 2

        // Visual centers should be very close (within 1pt)
        expect(Math.abs(iconCenter - textCenter)).toBeLessThanOrEqual(1)
    })

    test("bare text has positive height proportional to font size", () => {
        function TestComp() {
            return (
                <View style={{ flexDirection: "column", gap: 4 }}>
                    {[10, 14, 17, 20].map(size => (
                        <Text key={size} testID={`bare${size}`} style={{ fontSize: size, color: "#ffffff" }}>Bare {size}</Text>
                    ))}
                </View>
            )
        }
        mountTestHarness(<TestComp />)

        let prevHeight = 0
        for (const size of [10, 14, 17, 20]) {
            const tr = getElement(`bare${size}`).getScreenRect()
            expect(tr.height).toBeGreaterThan(0)
            // Larger font size should produce taller text
            expect(tr.height).toBeGreaterThan(prevHeight)
            prevHeight = tr.height
        }
    })
})
