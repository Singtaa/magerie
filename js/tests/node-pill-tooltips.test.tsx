// Node pill badge tooltips — the bottom-pill icon buttons (layers, gear,
// share, Run, instance link) route hover to the global bottom-right HUD
// via registry keys (nodePill.*). Pins:
//   1. every nodePill.* registry key the badges reference exists
//   2. hovering a badge's tooltip wrapper shows the HUD with the right title
//   3. the Tooltip wrapper doesn't break the badge's click or its 22px size

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    hover,
    click,
    expectElement,
    advanceFrames,
    flushAll,
} from "./framework"
import { View } from "../src/magerie-react"
import { TooltipProvider, tooltipRegistry, DWELL_DEFAULT_MS } from "../src/tooltip"
import { LayersBadge, TimelapseBadge, ExportBadge, RunButton } from "../src/node-graph/NodeBadges"

const PAST_DWELL = DWELL_DEFAULT_MS + 220

function mountBadges(onToggle: (id: string) => void = () => {}) {
    mountTestHarness(
        <TooltipProvider>
            <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
                <View style={{ flexDirection: "row", gap: 8, marginTop: 40, marginLeft: 40 }}>
                    <LayersBadge nodeId="n1" open={false} onToggle={onToggle} />
                    <TimelapseBadge nodeId="n1" open={false} onToggle={onToggle} />
                    <ExportBadge nodeId="n1" exported={false} onToggleExport={onToggle} />
                    <RunButton nodeId="n1" onRun={onToggle} />
                </View>
            </View>
        </TooltipProvider>
    )
    advanceFrames(2)
}

function hoverAndGetHudTitle(wrapperId: string): string {
    hover(wrapperId)
    magerie.advanceTime(PAST_DWELL)
    flushAll()
    advanceFrames(2)
    expectElement("tooltip").toBeVisible()
    const title = magerie.findElementByTestId("tooltip-title") as { getText?: () => string } | null
    return title?.getText?.() ?? ""
}

describe("Node pill tooltips - registry", () => {
    test("all nodePill.* keys the badges reference exist", () => {
        const reg = tooltipRegistry as Record<string, { title?: string }>
        for (const key of [
            "nodePill.layers",
            "nodePill.settings",
            "nodePill.export",
            "nodePill.run",
            "nodePill.goToSource",
        ]) {
            expect(!!reg[key]).toBe(true)
            expect(!!reg[key].title).toBe(true)
        }
    })
})

describe("Node pill tooltips - HUD", () => {
    test("hovering each badge shows its registry title in the HUD", () => {
        mountBadges()
        expect(hoverAndGetHudTitle("node-layers-badge-tip-n1")).toBe(tooltipRegistry["nodePill.layers"].title)
        expect(hoverAndGetHudTitle("node-timelapse-badge-tip-n1")).toBe(tooltipRegistry["nodePill.settings"].title)
        expect(hoverAndGetHudTitle("node-export-badge-tip-n1")).toBe(tooltipRegistry["nodePill.export"].title)
        expect(hoverAndGetHudTitle("node-run-button-tip-n1")).toBe(tooltipRegistry["nodePill.run"].title)
    })
})

describe("Node pill tooltips - badge behavior intact", () => {
    test("badges keep their 22px hit target and still fire on click", () => {
        const pressed: string[] = []
        mountBadges((id) => pressed.push(id))

        expectElement("node-layers-badge-n1").toHaveRect({ width: 22, height: 22 })
        expectElement("node-timelapse-badge-n1").toHaveRect({ width: 22, height: 22 })
        expectElement("node-export-badge-n1").toHaveRect({ width: 22, height: 22 })

        click("node-layers-badge-n1")
        click("node-timelapse-badge-n1")
        click("node-export-badge-n1")
        click("node-run-button-n1")
        flushAll()
        expect(pressed.length).toBe(4)
    })
})
