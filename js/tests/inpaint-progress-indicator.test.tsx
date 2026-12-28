// Content-Aware Fill progress indicator: the inpaintStatus in-flight
// registry + the ImageNode busy pill it drives.
//
// The real fill needs the on-device model (seconds, machine-dependent), so
// these tests drive the registry directly — the same begin/end calls
// runContentAwareFill makes around its await — and assert the ImageNode
// renders/clears the pill. The registry doubles as the action's
// repeat-trigger guard, so guard semantics are covered by the same unit.

import React, { useCallback } from "react"
import { View } from "magerie-react"
import {
    NodeGraph,
    createGraphNode,
    beginInpaint,
    endInpaint,
    isInpaintInFlight,
} from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import {
    describe, test, expect, beforeEach, mountTestHarness,
    advanceFrames, elementExists, expectElement,
} from "./framework"

describe("Inpaint status registry", () => {
    beforeEach(() => {
        endInpaint("a")
        endInpaint("b")
    })

    test("begin/end toggle isInpaintInFlight per node", () => {
        expect(isInpaintInFlight("a")).toBe(false)
        beginInpaint("a")
        expect(isInpaintInFlight("a")).toBe(true)
        expect(isInpaintInFlight("b")).toBe(false)
        beginInpaint("b")
        endInpaint("a")
        expect(isInpaintInFlight("a")).toBe(false)
        expect(isInpaintInFlight("b")).toBe(true)
        endInpaint("b")
    })

    test("begin is idempotent; end without begin is a no-op", () => {
        beginInpaint("a")
        beginInpaint("a")
        expect(isInpaintInFlight("a")).toBe(true)
        endInpaint("a")
        expect(isInpaintInFlight("a")).toBe(false)
        endInpaint("a")
        expect(isInpaintInFlight("a")).toBe(false)
    })
})

const emptyRegistry = new CommandRegistry<{}>()

function Harness({ initialGraph, actionLog }: { initialGraph: Graph; actionLog: ActionLog }) {
    const handleAction = useCallback((_a: NodeGraphAction) => {}, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            initialGraph={initialGraph}
                            actionLog={actionLog}
                            onAction={handleAction}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("Inpaint progress pill on ImageNode", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        actionLog = new ActionLog()
        endInpaint("img1")
    })

    test("pill appears while in flight and clears on end", () => {
        const node = createGraphNode({ type: "image", id: "img1", x: 300, y: 150 })
        mountTestHarness(<Harness initialGraph={{ nodes: [node], connections: [] }} actionLog={actionLog} />)
        advanceFrames(3)

        expect(elementExists("inpaint-progress-img1")).toBe(false)

        beginInpaint("img1")
        advanceFrames(2)
        // Not toBeVisible(): the pill is pointerEvents:"none" (painting must
        // stay live under it) and the occlusion check is hitTest-based, so
        // pass-through overlays always read as "occluded". Size + containment
        // pin the render instead.
        expectElement("inpaint-progress-img1").toHaveNonZeroSize()
        expectElement("inpaint-progress-img1").toBeInsideOf("node-img1")

        endInpaint("img1")
        advanceFrames(2)
        expect(elementExists("inpaint-progress-img1")).toBe(false)
    })
})
