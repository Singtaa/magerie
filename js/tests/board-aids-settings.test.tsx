// The board aids in Settings: Rulers and Guides, off by
// default, and Pixel Grid, on by default, as rows in Node Graph > View. They
// read and write the same settings Shift+R and Cmd+' toggle (App.tsx writes
// rulersVisible / pixelGridVisible), so a write from the shortcut shows in
// the row and a click on the row reaches what the board reads.

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getRect,
    click,
    flushAll,
    expectElement,
    auditLayout,
    getText,
    scroll,
} from "./framework"
import { SettingsPage, getDefaultSettings, boardAids } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { ThemeProvider, getTheme } from "../src/theme"
import { switchEdge } from "./test-helpers"

const host: { write: ((partial: Partial<AppSettings>) => void) | null } = { write: null }

function Harness({ initial }: { initial: Partial<AppSettings> }) {
    const [settings, setSettings] = useState<AppSettings>(initial as AppSettings)
    host.write = (partial) => setSettings(prev => ({ ...prev, ...partial }))
    const aids = boardAids(settings)
    return (
        <ThemeProvider theme={getTheme(settings.theme)}>
            <View style={{ width: 800, height: 600 }}>
                <SettingsPage settings={settings} onSettingsChange={(p) => host.write?.(p)} />
                <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                    <Text testID="debug-board-rulers">{String(aids.rulers)}</Text>
                    <Text testID="debug-board-pixel-grid">{String(aids.pixelGrid)}</Text>
                </View>
            </View>
        </ThemeProvider>
    )
}

function openView(initial: Partial<AppSettings>) {
    mountTestHarness(<Harness initial={initial} />)
    click("settings-nav-node-graph")
    const inside = () => {
        const row = getRect("settings-pixel-grid")
        const pane = getRect("settings-content")
        return row.y >= pane.y && row.y + row.height <= pane.y + pane.height
    }
    for (let i = 0; i < 20 && !inside(); i++) scroll("settings-content", 0, -60)
    flushAll()
    expect(inside()).toBe(true)
}

/** The switch's top edge: the on and off pills paint it differently. */
function edgeOf(id: string): string {
    magerie.advanceTime(400)
    flushAll()
    const e = switchEdge(id)
    if ("error" in e) throw new Error(e.error)
    return JSON.stringify(e.edge)
}

describe("board aids in Settings", () => {
    test("defaults: rulers off for every user, the pixel grid on", () => {
        expect(getDefaultSettings().rulersVisible).toBe(false)
        expect(getDefaultSettings().pixelGridVisible).toBe(true)
        // A settings file from before either key existed reads the same.
        expect(boardAids({} as AppSettings)).toEqual({ rulers: false, pixelGrid: true })
    })

    describe("the rows", () => {
        beforeEach(() => openView(getDefaultSettings()))

        test("both rows show inside the View section, labelled plainly, and pass the audit", () => {
            for (const id of ["settings-rulers", "settings-pixel-grid"]) {
                expectElement(id).toBeVisible()
                expectElement(id).toBeInsideOf("settings-content")
                expectElement(`${id}-switch`).toBeVisible()
                expectElement(`${id}-label`).toMeetWCAG("AA")
            }
            expect(getText("settings-rulers-label")).toBe("Rulers and Guides")
            expect(getText("settings-pixel-grid-label")).toBe("Pixel Grid")
            // Under the View header, above Animate Transitions.
            expect(getRect("settings-rulers").y).toBeLessThan(getRect("settings-animate-transitions").y)
            expect(getRect("settings-rulers").y).toBeGreaterThan(getRect("settings-reset-view").y)
            expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
        })

        test("a click on a row flips what the board reads, visibly; Reset brings both defaults back", () => {
            const rulersOff = edgeOf("settings-rulers-switch")
            const gridOn = edgeOf("settings-pixel-grid-switch")
            click("settings-rulers")
            click("settings-pixel-grid")
            expect(getText("debug-board-rulers")).toBe("true")
            expect(getText("debug-board-pixel-grid")).toBe("false")
            expect(edgeOf("settings-rulers-switch")).not.toBe(rulersOff)
            expect(edgeOf("settings-pixel-grid-switch")).not.toBe(gridOn)
            click("settings-reset-view")
            expect(getText("debug-board-rulers")).toBe("false")
            expect(getText("debug-board-pixel-grid")).toBe("true")
            expect(edgeOf("settings-rulers-switch")).toBe(rulersOff)
            expect(edgeOf("settings-pixel-grid-switch")).toBe(gridOn)
        })
    })

    test("a write from Shift+R or Cmd+' shows in the rows", () => {
        // Start from a file with rulers on, as a dev build had.
        openView({ ...getDefaultSettings(), rulersVisible: true })
        const rulersOn = edgeOf("settings-rulers-switch")
        const gridOn = edgeOf("settings-pixel-grid-switch")
        // What App's graphToggleRulers / graphTogglePixelGrid write.
        host.write?.({ rulersVisible: false, pixelGridVisible: false })
        flushAll()
        expect(edgeOf("settings-rulers-switch")).not.toBe(rulersOn)
        expect(edgeOf("settings-pixel-grid-switch")).not.toBe(gridOn)
        host.write?.({ rulersVisible: true, pixelGridVisible: true })
        flushAll()
        expect(edgeOf("settings-rulers-switch")).toBe(rulersOn)
        expect(edgeOf("settings-pixel-grid-switch")).toBe(gridOn)
    })
})
