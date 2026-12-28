// useFullScreenTypography — #38 P2.2
//
// Full-screen overlays shift compact tokens up one step on the scale
// (see docs/ui-guidelines.md#typography). This test pins that shift so
// a base-token rename or scale tweak can't silently revert the sizing
// rule in full-screen contexts.

import React from "react"
import { Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, getText } from "./framework"
import { ThemeProvider, useTypography, useFullScreenTypography } from "../src/theme"

function Probe() {
    const base = useTypography()
    const full = useFullScreenTypography()
    return (
        <>
            <Text testID="base-md">{String(base.fontSizeMd)}</Text>
            <Text testID="base-lg">{String(base.fontSizeLg)}</Text>
            <Text testID="base-xl">{String(base.fontSizeXl)}</Text>
            <Text testID="base-2xl">{String(base.fontSize2xl)}</Text>
            <Text testID="full-md">{String(full.fontSizeMd)}</Text>
            <Text testID="full-base">{String(full.fontSizeBase)}</Text>
            <Text testID="full-xl">{String(full.fontSizeXl)}</Text>
            <Text testID="full-lg">{String(full.fontSizeLg)}</Text>
            <Text testID="full-2xl">{String(full.fontSize2xl)}</Text>
        </>
    )
}

function read(testId: string): number {
    return Number(getText(testId))
}

describe("useFullScreenTypography", () => {
    test("shifts fontSizeMd and fontSizeBase up to fontSizeLg", () => {
        mountTestHarness(
            <ThemeProvider>
                <Probe />
            </ThemeProvider>,
        )
        expect(read("full-md")).toBe(read("base-lg"))
        expect(read("full-base")).toBe(read("base-lg"))
    })

    test("shifts fontSizeXl up to fontSize2xl", () => {
        mountTestHarness(
            <ThemeProvider>
                <Probe />
            </ThemeProvider>,
        )
        expect(read("full-xl")).toBe(read("base-2xl"))
    })

    test("leaves fontSizeLg and fontSize2xl unchanged (no further shift)", () => {
        mountTestHarness(
            <ThemeProvider>
                <Probe />
            </ThemeProvider>,
        )
        expect(read("full-lg")).toBe(read("base-lg"))
        expect(read("full-2xl")).toBe(read("base-2xl"))
    })
})
