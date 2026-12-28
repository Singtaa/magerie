// Timeline composition settings panel (#445)
//
// The below-pill Settings panel on the Video Timeline: aspect preset chips,
// resolution tier chips, custom W/H entry, orientation swap, and frame rate.
// Commits write the node's width/height/fps params; a preset lands BOTH
// dimensions as ONE undoable history entry (width interim + height final).

import React from "react"
import { describe, test, expect, mountTestHarness, click, type, clearInput, pressKey, getElement, getRect, expectElement, elementExists, auditLayout, getText, settle } from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"
import type { Graph } from "../src/node-graph/types"
import type { VideoTimelineParams, TimelineClip } from "../src/video"


function tclip(id: string, start: number, dur: number): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1 }
}

function timelineParams(): VideoTimelineParams {
    return {
        width: 1280, height: 720, fps: 30,
        tracks: [{ clips: [tclip("c1", 0, 5)] }, { clips: [] }],
    }
}

function makeGraph(): Graph {
    return {
        nodes: [{
            id: "vt1",
            type: "videoTimeline",
            x: 60, y: 60, width: 500, height: 260,
            label: "Video Timeline",
            inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
            params: timelineParams() as unknown as Record<string, unknown>,
        }],
        connections: [],
    }
}

const comp = () => getText("timeline-debug-comp-vt1")

async function mountTimeline(): Promise<void> {
    magerie.setWindowSize(1400, 1200)
    mountTestHarness(<NodeGraphWithProviders initialGraph={makeGraph()} />)
    await settle("getRect('timeline-settings-badge-vt1').width > 0", () => getRect("timeline-settings-badge-vt1").width > 0)
}

async function openSettings(): Promise<void> {
    click("timeline-settings-badge-vt1")
    await settle("getRect('timeline-settings-vt1').width > 0", () => getRect("timeline-settings-vt1").width > 0)
}

describe("Timeline settings panel", () => {
    test("badge toggles the panel; audit clean; summary shows the format", async () => {
        await mountTimeline()
        expect(elementExists("timeline-settings-vt1")).toBe(false)
        await openSettings()
        // Not toBeVisible: the slot's zero-size viewportCull wrapper reads as
        // "clipped by ancestor" (same convention as the inspector tests).
        expectElement("timeline-settings-vt1").toHaveNonZeroSize()
        // Panel centered on the NODE, not on the lanes area: centering on the
        // lanes (which start after the label gutter) drifts it right of node
        // center by gutterWidth/2 (user-reported).
        const panel = getRect("timeline-settings-vt1")
        const nodeRect = getRect("node-vt1")
        expect(Math.abs((panel.x + panel.width / 2) - (nodeRect.x + nodeRect.width / 2)) <= 2).toBe(true)
        expect(getText("timeline-settings-summary-vt1")).toBe("1280x720 · 30 fps")
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)
        click("timeline-settings-badge-vt1")
        expect(elementExists("timeline-settings-vt1")).toBe(false)
    })

    test("aspect chip keeps the tier (short side) and changes the ratio", async () => {
        await mountTimeline()
        await openSettings()
        expect(comp()).toBe("1280x720@30")
        click("timeline-settings-aspect-9-16-vt1")   // 16:9 720p -> vertical, short side stays 720
        expect(comp()).toBe("720x1280@30")
        click("timeline-settings-aspect-1-1-vt1")
        expect(comp()).toBe("720x720@30")
        click("timeline-settings-aspect-4-5-vt1")
        expect(comp()).toBe("720x900@30")
        click("timeline-settings-aspect-16-9-vt1")
        expect(comp()).toBe("1280x720@30")
    })

    test("tier chip keeps the ratio and changes the short side", async () => {
        await mountTimeline()
        await openSettings()
        click("timeline-settings-tier-1080-vt1")
        expect(comp()).toBe("1920x1080@30")
        click("timeline-settings-tier-2160-vt1")
        expect(comp()).toBe("3840x2160@30")
        // Vertical composition: the tier still means the SHORT side.
        click("timeline-settings-aspect-9-16-vt1")
        expect(comp()).toBe("2160x3840@30")
        click("timeline-settings-tier-720-vt1")
        expect(comp()).toBe("720x1280@30")
    })

    test("swap flips orientation; fps chips + custom entry commit", async () => {
        await mountTimeline()
        await openSettings()
        click("timeline-settings-swap-vt1")
        expect(comp()).toBe("720x1280@30")
        click("timeline-settings-swap-vt1")
        expect(comp()).toBe("1280x720@30")
        click("timeline-settings-fps-60-vt1")
        expect(comp()).toBe("1280x720@60")
        clearInput("timeline-settings-fpsinput-vt1")
        type("timeline-settings-fpsinput-vt1", "48")
        pressKey("Enter", "Enter")
        expect(comp()).toBe("1280x720@48")
    })

    test("custom width entry commits even-clamped", async () => {
        await mountTimeline()
        await openSettings()
        clearInput("timeline-settings-w-vt1")
        type("timeline-settings-w-vt1", "999")       // odd -> rounds to even (1000)
        pressKey("Enter", "Enter")
        expect(comp()).toBe("1000x720@30")
        // Garbage entry reverts the draft, params unchanged.
        clearInput("timeline-settings-h-vt1")
        type("timeline-settings-h-vt1", "abc")
        pressKey("Enter", "Enter")
        expect(comp()).toBe("1000x720@30")
    })

    test("settings and inspector are mutually exclusive", async () => {
        await mountTimeline()
        await openSettings()
        click("timeline-inspector-badge-vt1")
        await settle("getRect('timeline-inspector-vt1').width > 0", () => getRect("timeline-inspector-vt1").width > 0)
        expect(elementExists("timeline-settings-vt1")).toBe(false)
        click("timeline-settings-badge-vt1")
        expect(elementExists("timeline-inspector-vt1")).toBe(false)
        expectElement("timeline-settings-vt1").toHaveNonZeroSize()
        // Panel centered on the NODE, not on the lanes area: centering on the
        // lanes (which start after the label gutter) drifts it right of node
        // center by gutterWidth/2 (user-reported).
        const panel = getRect("timeline-settings-vt1")
        const nodeRect = getRect("node-vt1")
        expect(Math.abs((panel.x + panel.width / 2) - (nodeRect.x + nodeRect.width / 2)) <= 2).toBe(true)
    })
})

// Undo: a preset writes width+height as ONE history entry

function SettingsHistoryHarness() {
    const { graph, handleAction, undo } = useGraphActions(makeGraph())
    const vt = graph.nodes.find(n => n.id === "vt1")
    const p = vt?.params as unknown as VideoTimelineParams | undefined
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="settings-harness-root" style={{ width: 1200, height: 900, backgroundColor: "#101020" }}>
                        <NodeGraph initialGraph={graph} onAction={handleAction} />
                        <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                            <Text testID="debug-outer-comp">{`${p?.width ?? 0}x${p?.height ?? 0}@${p?.fps ?? 0}`}</Text>
                        </View>
                        <Pressable testID="undo-btn" style={{ position: "absolute", top: 0, left: 0, width: 40, height: 20 }} onPress={undo}>
                            <Text style={{ color: "#fff" }}>undo</Text>
                        </Pressable>
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("Timeline settings undo", () => {
    test("aspect preset lands both dimensions as one undoable entry", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<SettingsHistoryHarness />)
        await settle("getRect('timeline-settings-badge-vt1').width > 0", () => getRect("timeline-settings-badge-vt1").width > 0)
        await openSettings()
        click("timeline-settings-aspect-9-16-vt1")
        expect(getText("debug-outer-comp")).toBe("720x1280@30")
        click("undo-btn")   // ONE undo restores BOTH width and height
        await settle("getText('debug-outer-comp') === '1280x720@30'", () => getText("debug-outer-comp") === "1280x720@30")
        // The node's own params view resynced too (managed-graph sync).
        expect(comp()).toBe("1280x720@30")
    })
})
