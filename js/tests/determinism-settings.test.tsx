// Record Mode determinism: a replay window runs on the settings its take was
// recorded with. The person's own (grid snap, nudge steps, transitions,
// keybindings, QuickShape, the recents a picker lists...) change what the
// same input does, so a replay on them goes its own way. And a replay never
// writes the person's settings file.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, pointerSequence, elementExists } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import { SettingsProvider, getDefaultSettings, saveSettings, loadSettings, useSettings, setSettingsOverride, takeSettingsSnapshot } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const P1: VectorPath = {
    id: "p1", anchors: [a(130, 140), a(190, 140), a(190, 200), a(130, 200)], closed: true,
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", // eslint-disable-line magerie/no-raw-hex-colors -- a member's fill, document data
}

interface Host { graph: Graph; update: (s: Partial<AppSettings>) => void }
function Board({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    const { updateSettings } = useSettings()
    host.current = { graph, update: updateSettings }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(act: NodeGraphAction) => handleAction(act)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </TooltipProvider>
    )
}

const tap = (x: number, y: number) => pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
function press(code: string) {
    magerie.injectKey(code, code)
    flushAll()
}
const minX = (host: { current: Host | null }) => Math.min(...host.current!.graph.annotations!.paths!.find((p) => p.id === "p1")!.anchors.map((q) => q.x))

/** The person's settings on disk; the board mounted, the member selected. */
function mount(person: Partial<AppSettings>): { current: Host | null } {
    saveSettings({ ...getDefaultSettings(), ...person })
    const host: { current: Host | null } = { current: null }
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<SettingsProvider><Board initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [P1] } }} host={host} /></SettingsProvider>)
    flushAll()
    tap(160, 170)
    expect(elementExists("vector-path-selection-p1")).toBe(true)
    return host
}

describe("Record Mode determinism: a replay runs on its take's settings", () => {
    afterEach(() => {
        setSettingsOverride(null)
        saveSettings(getDefaultSettings())
    })

    test("an arrow nudges by the take's Small Nudge, not the person's", () => {
        // Recorded with Small Nudge 4; the person replays with 1.
        const take = takeSettingsSnapshot({ ...getDefaultSettings(), nudgeSmall: 4 })
        const host = mount({ nudgeSmall: 1 })
        setSettingsOverride(take)
        flushAll()
        press("ArrowRight")
        expect(minX(host)).toBe(134)
    })

    test("a setting the replay changes stays in its window; the person's file keeps theirs", () => {
        const host = mount({ nudgeSmall: 1 })
        setSettingsOverride(takeSettingsSnapshot({ ...getDefaultSettings(), nudgeSmall: 4 }))
        flushAll()
        // The take changed it mid-way (the Settings page, say).
        host.current!.update({ nudgeSmall: 3 })
        flushAll()
        press("ArrowRight")
        expect(minX(host)).toBe(133)
        expect(magerie.settings!.get("nudgeSmall")).toBe("1")
        setSettingsOverride(null)
        flushAll()
        expect(loadSettings().nudgeSmall).toBe(1)
        press("ArrowRight")
        expect(minX(host)).toBe(134)
    })

    test("a take records what changes its input, not who the person is or their files", () => {
        const snapshot = takeSettingsSnapshot({
            ...getDefaultSettings(),
            gridSnapEnabled: true, gridSize: 16, animateTransitions: false, quickShapeDwellMs: 900,
            userKeybindings: [{ commandType: "tool.brush", shortcut: "Q" }] as AppSettings["userKeybindings"],
            omniRecents: ["blur"], penPressureCalibration: [{ x: 0, y: 0 }, { x: 1, y: 0.8 }],
            authToken: "secret", authEmail: "someone@example.com",
            recentDocuments: [{ path: "/Users/someone/board.mage", name: "board", lastOpened: 1 }] as AppSettings["recentDocuments"],
        })
        expect(snapshot.gridSnapEnabled).toBe(true)
        expect(snapshot.gridSize).toBe(16)
        expect(snapshot.animateTransitions).toBe(false)
        expect(snapshot.quickShapeDwellMs).toBe(900)
        expect(snapshot.userKeybindings?.length).toBe(1)
        expect(snapshot.omniRecents).toEqual(["blur"])
        expect(snapshot.penPressureCalibration?.length).toBe(2)
        for (const key of ["authToken", "authEmail", "mcpServerPort", "recentDocuments", "theme", "autoSaveEnabled"]) {
            expect(key in snapshot).toBe(false)
        }
    })
})
