// The contrast audit reads what reaches the screen (#922 H8): every Text,
// tagged or not, against the ground composited natively in paint order
// (src/core/scripting/bindings/TextGround.h). Before it, auditLayout checked
// only tagged Text, against the nearest tagged ancestor's solid background,
// skipping translucent ones and ignoring opacity and siblings. Each case below
// passed that audit and fails this one for the contrast reason: the mount is
// asserted first, so a red here is never a mount that threw.

import React from "react"
import { View, Text } from "magerie-react"
import { Pressable } from "../src/components"
import {
    describe, test, expect, expectElement, mountTestHarness, auditLayout,
    getTextReadability, unknownTextGrounds, getElement, advanceFrames,
} from "./framework"
import type { LayoutIssue } from "./framework"
import { createContrastAllowlist } from "./framework/contrast-allowlist"

const DARK = "#1a1a2e"

function contrastOf(issues: LayoutIssue[], category: LayoutIssue["category"] = "contrast"): LayoutIssue[] {
    return issues.filter(i => i.category === category)
}

/** The snapshot holds this text: the mount reached the screen. */
function expectTextOnScreen(text: string): void {
    const tree = magerie.snapshotElementTree({ colors: true })
    let found = false
    const walk = (n: NonNullable<typeof tree>): void => {
        if (n.type === "Text" && n.text === text && n.rect.w > 0 && n.rect.h > 0) found = true
        n.children.forEach(walk)
    }
    if (tree) walk(tree)
    expect(found).toBe(true)
}

describe("contrast ground (#922 H8)", () => {
    test("an untagged white label on a light chip fails, named by its path", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View testID="chip" style={{ backgroundColor: "#3fc7eb", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, alignSelf: "flex-start" }}>
                    <Text style={{ color: "#ffffff", fontSize: 12 }}>Bake</Text>
                </View>
            </View>
        )
        expectElement("chip").toBeVisible()
        expectTextOnScreen("Bake")
        const issues = contrastOf(auditLayout("root"))
        expect(issues).toHaveLength(1)
        expect(issues[0].testId).toBeNull()
        expect(issues[0].path).toBe("chip > Text \"Bake\"")
        expect(issues[0].message).toContain("rgb(255,255,255)")
        expect(issues[0].message).toContain("bg: rgb(63,199,235)")
    })

    test("a tagged control on the accent fill passes", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View style={{ backgroundColor: "#0f7893", padding: 8, alignSelf: "flex-start" }}>
                    <Text testID="ok" style={{ color: "#ffffff", fontSize: 12 }}>Bake</Text>
                </View>
            </View>
        )
        expectTextOnScreen("Bake")
        expect(contrastOf(auditLayout("root"))).toHaveLength(0)
        const read = getTextReadability("ok")
        expect(read.backgroundColor).toEqual({ r: 15, g: 120, b: 147 })
        expect(read.meetsAA).toBe(true)
        expectElement("ok").toMeetWCAG("AA")
    })

    test("a translucent ground is composited, not skipped", () => {
        // rgba(255,255,255,0.3) over DARK is (95,95,109). The old audit skipped
        // any ground under 50% alpha and read #888 against DARK: a pass.
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View style={{ backgroundColor: "rgba(255,255,255,0.3)", padding: 8 }}>
                    <Text testID="grey" style={{ color: "#888888", fontSize: 12 }}>Track</Text>
                </View>
            </View>
        )
        expectTextOnScreen("Track")
        const read = getTextReadability("grey")
        expect(Math.abs(read.backgroundColor.r - 95)).toBeLessThanOrEqual(1)
        expect(Math.abs(read.backgroundColor.b - 109)).toBeLessThanOrEqual(1)
        expect(read.meetsAA).toBe(false)
        expect(contrastOf(auditLayout("root")).map(i => i.testId)).toEqual(["grey"])
    })

    test("a sibling pill painted under the text is its ground", () => {
        // The pill is the text's sibling, not its ancestor: the old ancestor walk
        // read DARK under the white text and passed it.
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View style={{ width: 120, height: 32 }}>
                    <View testID="pill" style={{ position: "absolute", left: 0, top: 0, width: 120, height: 32, backgroundColor: "#3fc7eb", borderRadius: 16 }} />
                    <Text testID="on-pill" style={{ position: "absolute", left: 20, top: 8, color: "#ffffff", fontSize: 12 }}>Mention</Text>
                </View>
            </View>
        )
        expectElement("pill").toHaveNonZeroSize()
        expectTextOnScreen("Mention")
        expect(getTextReadability("on-pill").backgroundColor).toEqual({ r: 63, g: 199, b: 235 })
        expect(contrastOf(auditLayout("root")).map(i => i.testId)).toEqual(["on-pill"])
    })

    test("an ancestor's opacity fades the text toward what lies beneath", () => {
        // #c0c0c0 on DARK reads about 10:1. In a 0.5-opacity group it reaches
        // the screen as (109,109,119): about 3.9:1, under AA.
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View style={{ opacity: 0.5 }}>
                    <Text testID="faded" style={{ color: "#c0c0c0", fontSize: 12 }}>Hint</Text>
                </View>
                <Text testID="solid" style={{ color: "#c0c0c0", fontSize: 12 }}>Hint</Text>
            </View>
        )
        expectTextOnScreen("Hint")
        const faded = getTextReadability("faded")
        expect(Math.abs(faded.textColor.r - 109)).toBeLessThanOrEqual(1)
        expect(faded.backgroundColor).toEqual({ r: 26, g: 26, b: 46 })
        expect(faded.meetsAA).toBe(false)
        expect(getTextReadability("solid").meetsAA).toBe(true)
        expect(contrastOf(auditLayout("root")).map(i => i.testId)).toEqual(["faded"])
    })

    test("the text's own opacity counts too", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <Text testID="dim" style={{ color: "#c0c0c0", fontSize: 12, opacity: 0.5 }}>Dim</Text>
            </View>
        )
        expectTextOnScreen("Dim")
        const dim = getTextReadability("dim")
        expect(Math.abs(dim.textColor.r - 109)).toBeLessThanOrEqual(1)
        expect(dim.meetsAA).toBe(false)
    })

    test("a gradient ground is unknown: reported and counted, neither pass nor failure", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View testID="banner" style={{ backgroundGradient: "linear-gradient(90deg, #000000, #ffffff)", padding: 8 }}>
                    <Text testID="over-gradient" style={{ color: "#ffffff", fontSize: 12 }}>Sale</Text>
                </View>
            </View>
        )
        expectTextOnScreen("Sale")
        const issues = auditLayout("root")
        expect(contrastOf(issues)).toHaveLength(0)
        const unknown = contrastOf(issues, "contrast-unknown")
        expect(unknown.map(i => [i.testId, i.severity])).toEqual([["over-gradient", "warning"]])
        expect(unknown[0].message).toContain("gradient")
        expect(unknownTextGrounds().some(g => g.where === "over-gradient" && g.unknown === "gradient")).toBe(true)
        expect(getTextReadability("over-gradient").groundUnknown).toBe("gradient")
        expect(() => expectElement("over-gradient").toMeetWCAG("AA")).toThrow("ground is unknown (gradient)")
        expect(() => expectElement("over-gradient").not.toMeetWCAG("AA")).toThrow("ground is unknown (gradient)")
    })

    // Every colour a gradient shows is a mix of its stops, so for text lighter
    // than all of them the lightest stop is the worst case: TextGround.cpp Spread.
    test("light text on a gradient is judged against its lightest stop; text darker than one stop stays unknown", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20, gap: 8 }}>
                <View style={{ backgroundGradient: "linear-gradient(90deg, #102030, #304050)", padding: 8 }}>
                    <Text testID="white-on-dark-ramp" style={{ color: "#ffffff", fontSize: 12 }}>Sale</Text>
                </View>
                <View style={{ backgroundGradient: "linear-gradient(90deg, #000000, #404040)", padding: 8 }}>
                    <Text testID="grey-on-ramp" style={{ color: "#707070", fontSize: 12 }}>Sale</Text>
                </View>
                <View style={{ backgroundGradient: "linear-gradient(90deg, #102030, #304050)", padding: 8 }}>
                    <Text testID="between-stops" style={{ color: "#203040", fontSize: 12 }}>Sale</Text>
                </View>
            </View>
        )
        expectTextOnScreen("Sale")
        const white = getTextReadability("white-on-dark-ramp")
        expect(white.groundUnknown).toBeNull()
        expect(white.backgroundColor).toEqual({ r: 48, g: 64, b: 80 })
        expect(white.meetsAA).toBe(true)
        // Known, so it can fail: #707070 on the ramp's #404040 is about 2.1:1.
        const grey = getTextReadability("grey-on-ramp")
        expect(grey.groundUnknown).toBeNull()
        expect(grey.backgroundColor).toEqual({ r: 64, g: 64, b: 64 })
        expect(grey.meetsAA).toBe(false)
        expect(contrastOf(auditLayout("root")).map(i => i.testId)).toEqual(["grey-on-ramp"])
        expect(getTextReadability("between-stops").groundUnknown).toBe("gradient")
    })

    test("where nothing paints, the ground is the window's clear colour", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, padding: 20 }}>
                <Text testID="on-window" style={{ color: "#ffffff", fontSize: 12 }}>Bare</Text>
            </View>
        )
        expectTextOnScreen("Bare")
        const read = getTextReadability("on-window")
        expect(read.groundUnknown).toBeNull()
        // The renderers' clear colour, read off the screen where nothing paints.
        // Red and green are 0.1 x 255 = 25.5, which the screen holds as 26 on
        // the Mac and 25 on Windows: one level either way.
        magerie.forceRender()
        const px = magerie.readPixel(600, 600)
        expect(px).not.toBeNull()
        for (const k of ["r", "g", "b"] as const) expect(read.backgroundColor[k]).toBeWithin(px![k], 1)
        expect(read.backgroundColor).toEqual({ r: 26, g: 26, b: 46 })
    })

    test("text faded to nothing is not judged", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View testID="gone" style={{ opacity: 0 }}>
                    <Text testID="hidden-text" style={{ color: "#222222", fontSize: 12 }}>Gone</Text>
                </View>
                <Text testID="present" style={{ color: "#222222", fontSize: 12 }}>Here</Text>
            </View>
        )
        expectTextOnScreen("Here")
        expect(getTextReadability("hidden-text").invisible).toBe(true)
        // The liveness half: the same colour, visible, does fail.
        expect(contrastOf(auditLayout("root")).map(i => i.testId)).toEqual(["present"])
    })
})

describe("contrast ground: containers and backdrops (#922 H8)", () => {
    test("toMeetWCAG on a container judges every Text inside it", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View testID="good-button" style={{ backgroundColor: "#0f7893", padding: 8, alignSelf: "flex-start" }}>
                    <Text style={{ color: "#ffffff", fontSize: 12 }}>Bake</Text>
                </View>
                <View testID="bad-button" style={{ backgroundColor: "#3fc7eb", padding: 8, alignSelf: "flex-start" }}>
                    <Text style={{ color: "#ffffff", fontSize: 12 }}>Bake</Text>
                </View>
                <View testID="empty-box" style={{ width: 20, height: 20, backgroundColor: "#333333" }} />
            </View>
        )
        expectTextOnScreen("Bake")
        expectElement("good-button").toMeetWCAG("AA")
        expectElement("bad-button").not.toMeetWCAG("AA")
        expect(() => expectElement("bad-button").toMeetWCAG("AA")).toThrow("bad-button > Text \"Bake\": 1.98 (text: rgb(255,255,255), bg: rgb(63,199,235))")
        expect(() => expectElement("empty-box").toMeetWCAG("AA")).toThrow("no visible Text inside it")
    })

    test("a backdrop blur under an opaque fill is known", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View style={{ backdropBlur: 10, backgroundColor: "#202020", padding: 8, alignSelf: "flex-start" }}>
                    <Text testID="on-solid-glass" style={{ color: "#ffffff", fontSize: 12 }}>Solid</Text>
                </View>
            </View>
        )
        expectTextOnScreen("Solid")
        const solid = getTextReadability("on-solid-glass")
        expect(solid.groundUnknown).toBeNull()
        expect(solid.backgroundColor).toEqual({ r: 32, g: 32, b: 32 })
    })

    // Frosted glass blurs what lies beneath it. Over one flat colour the blur
    // leaves that colour, but only when the blur's whole footprint (the text
    // plus the radius) sits on it: a stripe inside the footprint bleeds in.
    const glass = (left: number, top: number, testID: string, label: string, color = "#ffffff") => (
        <View style={{ position: "absolute", left, top, width: 120, height: 40, backdropBlur: 10, backgroundColor: "rgba(32,32,32,0.6)", padding: 8 }}>
            <Text testID={testID} style={{ color, fontSize: 12 }}>{label}</Text>
        </View>
    )
    // Under its glass's left padding: inside the footprint (the text plus the
    // 10 px radius), not under the text.
    const nearStripe = (top: number, testID: string) => (
        <View testID={testID} style={{ position: "absolute", left: 40, top, width: 4, height: 40, backgroundColor: "#ff0000" }} />
    )

    test("frosted glass over one flat colour reads as glass over it; a fill out of the blur's reach changes nothing", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK }}>
                {glass(40, 20, "over-flat", "Flat")}
                {/* Ends 4 px short of the footprint, which starts 2 px left of the glass. */}
                <View testID="far-stripe" style={{ position: "absolute", left: 30, top: 180, width: 4, height: 40, backgroundColor: "#ff0000" }} />
                {glass(40, 180, "stripe-out-of-reach", "Far")}
            </View>
        )
        expectTextOnScreen("Far")
        expectElement("far-stripe").toHaveNonZeroSize()
        // 0.6 of (32,32,32) over DARK (26,26,46).
        const flat = getTextReadability("over-flat")
        expect(flat.groundUnknown).toBeNull()
        expect(flat.backgroundColor).toEqual({ r: 30, g: 30, b: 38 })
        const far = getTextReadability("stripe-out-of-reach")
        expect(far.groundUnknown).toBeNull()
        expect(far.backgroundColor).toEqual({ r: 30, g: 30, b: 38 })
    })

    // Over several plain fills the blur is a mix of them, and the lightest of
    // them is the worst case for text lighter than all: TextGround.cpp Spread.
    test("frosted glass over several fills: light text is judged against the lightest; text darker than one fill, or a mark in reach, stays unknown", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK }}>
                {nearStripe(20, "stripe-light")}
                {glass(40, 20, "light-over-two", "Near")}
                {/* #383838 is lighter than the glass over DARK, darker than the glass over the red. */}
                {nearStripe(100, "stripe-between")}
                {glass(40, 100, "between-two", "Near", "#383838")}
                {/* A mark is not a fill: its colour reaches the blur only where its glyphs are. */}
                <Text testID="mark" style={{ position: "absolute", left: 40, top: 180, color: "#ffffff", fontSize: 12 }}>x</Text>
                {glass(40, 180, "mark-in-reach", "Near")}
            </View>
        )
        expectTextOnScreen("Near")
        expectElement("stripe-light").toHaveNonZeroSize()
        expectElement("stripe-between").toHaveNonZeroSize()
        expectElement("mark").toHaveNonZeroSize()
        // 0.6 of (32,32,32) over the red is (121,19,19), lighter than (30,30,38).
        const light = getTextReadability("light-over-two")
        expect(light.groundUnknown).toBeNull()
        expect(Math.abs(light.backgroundColor.r - 121)).toBeLessThanOrEqual(1)
        expect(Math.abs(light.backgroundColor.g - 19)).toBeLessThanOrEqual(1)
        expect(light.textColor).toEqual({ r: 255, g: 255, b: 255 })
        expect(light.meetsAA).toBe(true)
        expect(getTextReadability("between-two").groundUnknown).toBe("backdrop blur")
        expect(getTextReadability("mark-in-reach").groundUnknown).toBe("backdrop blur")
    })
})

describe("contrast ground: rules (#922 H8)", () => {
    test("an icon glyph needs 3:1, a letter 4.5:1", () => {
        // #6e6e6e on DARK is 3.35:1.
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20, gap: 8 }}>
                <Text testID="glyph" style={{ color: "#6e6e6e", fontSize: 12 }}>✕</Text>
                <Text testID="letter" style={{ color: "#6e6e6e", fontSize: 12 }}>x</Text>
            </View>
        )
        expectTextOnScreen("✕")
        expectElement("glyph").toMeetWCAG("AA")
        expectElement("letter").not.toMeetWCAG("AA")
        expect(contrastOf(auditLayout("root")).map(i => i.testId)).toEqual(["letter"])
    })

    test("a disabled control's text is exempt; the same control enabled is judged", () => {
        // #555555 on DARK is 2.4:1.
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20, gap: 8 }}>
                <Pressable testID="off-button" disabled onPress={() => {}} style={{ padding: 8 }}>
                    <Text testID="off-label" style={{ color: "#555555", fontSize: 12 }}>Crop</Text>
                </Pressable>
                <Pressable testID="on-button" onPress={() => {}} style={{ padding: 8 }}>
                    <Text testID="on-label" style={{ color: "#555555", fontSize: 12 }}>Crop</Text>
                </Pressable>
            </View>
        )
        expectTextOnScreen("Crop")
        expect(getTextReadability("off-label").inactive).toBe(true)
        expect(() => expectElement("off-label").toMeetWCAG("AA")).toThrow("an inactive control")
        expect(getTextReadability("on-label").inactive).toBe(false)
        expect(contrastOf(auditLayout("root")).map(i => i.testId)).toEqual(["on-label"])
    })

    test("a fade in flight is judged where it lands", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: DARK, padding: 20 }}>
                <View testID="fading" style={{ opacity: 0.3 }}>
                    <Text testID="fading-text" style={{ color: "#ffffff", fontSize: 12 }}>Tip</Text>
                </View>
            </View>
        )
        const fading = getElement("fading")
        magerie.animateTiming(fading, "opacity", 1, { duration: 10000 })
        advanceFrames(2)
        // Liveness: mid-fade, the screen shows less than the target.
        expect(magerie.isAnimating(fading, "opacity")).toBe(true)
        expect(fading.getOpacity()).toBeLessThan(0.5)
        const read = getTextReadability("fading-text")
        expect(read.textColor).toEqual({ r: 255, g: 255, b: 255 })
        expect(read.meetsAA).toBe(true)
        magerie.cancelAllAnimations(fading)
    })

    test("the allowlist keeps a listed red until its file stops producing it", () => {
        const list = createContrastAllowlist([
            { file: "a.test.tsx", where: "kept", fix: "errorText token" },
            { file: "a.test.tsx", where: "fixed", fix: "accentFill" },
            { file: "b.test.tsx", where: "unmet", fix: "accentFill" },
        ])
        list.startSuite("a.test")
        expect(list.allowed("kept")).toBe("errorText token")
        expect(list.allowed("new-red")).toBeNull()
        list.endSuite(true)
        // b.test ran only in part (a filter, an only, a skip): it is not judged.
        list.startSuite("b.test")
        list.endSuite(false)
        expect(list.stale().map(e => e.where)).toEqual(["fixed"])
    })
})
