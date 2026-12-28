import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    click,
    hover,
    getElement,
    expectElement,
    auditLayout,
} from "./framework"
import { View } from "magerie-react"
import { Button } from "../src/components"
import { defaultTheme } from "../src/theme"

describe("Button", () => {
    test("calls onPress when clicked", () => {
        let pressed = false
        mountTestHarness(
            <Button testID="btn" label="Press" onPress={() => { pressed = true }} />
        )
        click("btn")
        expect(pressed).toBe(true)
    })

    test("disabled button does not call onPress", () => {
        let pressed = false
        mountTestHarness(
            <Button testID="btn" label="Disabled" disabled onPress={() => { pressed = true }} />
        )
        click("btn")
        expect(pressed).toBe(false)
    })

    test("solid variant has background color", () => {
        mountTestHarness(
            <Button testID="btn" label="Solid" variant="solid" onPress={() => {}} />
        )
        const bg = getElement("btn").getStyle("backgroundColor")
        // Default solid uses buttonColors.background (surface color)
        expect(bg).toBe(defaultTheme.components.button.background)
    })

    test("outline variant does not have solid background", () => {
        mountTestHarness(
            <Button testID="btn" label="Outline" variant="outline" onPress={() => {}} />
        )
        const bg = getElement("btn").getStyle("backgroundColor")
        // Outline variant should not use the solid button background
        expect(bg).not.toBe(defaultTheme.components.button.background)
    })

    test("ghost variant does not have solid background", () => {
        mountTestHarness(
            <Button testID="btn" label="Ghost" variant="ghost" onPress={() => {}} />
        )
        const bg = getElement("btn").getStyle("backgroundColor")
        // Ghost variant should not use the solid button background
        expect(bg).not.toBe(defaultTheme.components.button.background)
    })

    test("hover changes background for solid variant", () => {
        mountTestHarness(
            <Button testID="btn" label="Hover" variant="solid" onPress={() => {}} />
        )
        hover("btn")
        const bg = getElement("btn").getStyle("backgroundColor")
        expect(bg).toBe(defaultTheme.components.button.backgroundHover)
    })

    // accentFILL, not accent (#517). The identity accent is a light cyan;
    // white on it measures 1.98:1, so any accent surface that carries a label
    // uses the darkened fill instead. Pinned here because the two tokens are
    // easy to confuse and only one of them is legible under text.
    test("primary intent fills with accentFill, and its label clears WCAG AA", () => {
        mountTestHarness(
            <Button testID="btn" label="Primary" variant="solid" intent="primary" onPress={() => {}} />
        )
        const bg = getElement("btn").getStyle("backgroundColor")
        expect(bg).toBe(defaultTheme.colors.accentFill)
        expect(bg).not.toBe(defaultTheme.colors.accent)
        expectElement("btn-label").toMeetWCAG("AA")
    })

    test("sm size has smaller padding", () => {
        mountTestHarness(
            <View style={{ flexDirection: "row" }}>
                <Button testID="btn-sm" label="Small" size="sm" onPress={() => {}} />
                <Button testID="btn-lg" label="Large" size="lg" onPress={() => {}} />
            </View>
        )
        const smPadding = getElement("btn-sm").getStyle("paddingLeft")
        const lgPadding = getElement("btn-lg").getStyle("paddingLeft")
        expect(smPadding).toBeLessThan(lgPadding)
    })

    test("outline variant uses custom color prop", () => {
        mountTestHarness(
            <Button testID="btn" label="Custom" variant="outline" color="#ff0000" onPress={() => {}} />
        )
        const borderColor = getElement("btn").getStyle("borderColor")
        expect(borderColor).toBe("#ff0000")
    })

})

describe("Button - Layout", () => {
    test("button is visible with correct sizing and contrast", () => {
        mountTestHarness(
            <View testID="container" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
                <Button testID="btn" label="Click Me" variant="solid" onPress={() => {}} />
            </View>
        )
        expectElement("btn").toBeVisible()
        expectElement("btn").toHaveNonZeroSize()
        expectElement("btn").toHaveRect({ height: { min: 20 } })
        expectElement("btn").toBeInsideOf("container")
        expectElement("btn").toMeetWCAG("AA")
        const errors = auditLayout("container").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    test("size variants both render with valid layout", () => {
        mountTestHarness(
            <View testID="row" style={{ flexDirection: "row", backgroundColor: "#1a1a2e", padding: 20, gap: 8 }}>
                <Button testID="btn-sm" label="Small" size="sm" onPress={() => {}} />
                <Button testID="btn-lg" label="Large" size="lg" onPress={() => {}} />
            </View>
        )
        expectElement("btn-sm").toBeVisible()
        expectElement("btn-lg").toBeVisible()
        expectElement("btn-lg").toBeRightOf("btn-sm")
        expectElement("btn-sm").toBeInsideOf("row")
        expectElement("btn-lg").toBeInsideOf("row")
    })
})
