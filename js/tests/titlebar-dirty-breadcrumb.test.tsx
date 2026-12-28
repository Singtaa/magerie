// Verifies the dirty indicator stays visible while inside a subgraph.
//
// Regression: when breadcrumbs are present, TitleBar swaps the document-name
// pill for the breadcrumb trail. The breadcrumb branch did not render the
// "•" dirty marker, so editing inside a subgraph appeared to leave the
// document clean — and the marker only "appeared" on exit when the doc-name
// display returned. The fix appends "•" to the first breadcrumb (the doc
// root) when isDirty is true.

import React from "react"
import { View, Text } from "magerie-react"
import { TitleBar } from "../src/panels"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getText,
} from "./framework"

registerUiIcons()
registerAppIcons()

function Harness({ isDirty, withBreadcrumbs }: { isDirty: boolean; withBreadcrumbs: boolean }) {
    const breadcrumbs = withBreadcrumbs
        ? [
            { label: "My Doc", onClick: () => { } },
            { label: "Inner Subgraph", onClick: () => { } },
        ]
        : undefined
    return (
        <SettingsProvider>
            <ThemeProvider>
                <View testID="harness-root" style={{ width: 1200, height: 600 }}>
                    <TitleBar
                        documentName="My Doc"
                        isDirty={isDirty}
                        onAction={() => { }}
                        activeTool="pointer"
                        isPlaying={false}
                        gridSnapEnabled={false}
                        gridSize={20}
                        gridMajorEvery={5}
                        breadcrumbs={breadcrumbs}
                    />
                </View>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("TitleBar - dirty indicator in breadcrumb mode", () => {
    test("doc-name display shows dot left of name when dirty (root level)", () => {
        mountTestHarness(<Harness isDirty={true} withBreadcrumbs={false} />)
        const text = getText("titlebar-document-name")
        expect(text).toBe("• My Doc")
    })

    test("doc-name display omits dot when clean (root level)", () => {
        mountTestHarness(<Harness isDirty={false} withBreadcrumbs={false} />)
        const text = getText("titlebar-document-name")
        expect(text).toBe("My Doc")
    })

    test("first breadcrumb shows dot left of name when dirty inside subgraph", () => {
        mountTestHarness(<Harness isDirty={true} withBreadcrumbs={true} />)
        const text = getText("titlebar-breadcrumb-root")
        expect(text).toBe("• My Doc")
    })

    test("first breadcrumb omits dot when clean inside subgraph", () => {
        mountTestHarness(<Harness isDirty={false} withBreadcrumbs={true} />)
        const text = getText("titlebar-breadcrumb-root")
        expect(text).toBe("My Doc")
    })
})
