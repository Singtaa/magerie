// An extension command in an Action Bar slot (docs/develop-your-own-tool.md
// Part 8): run it once, press Cmd+Alt+digit, and the slot holds it; a press
// runs it again through the App (`SlotCommandsProvider`) with the same
// args, and a refusal it gives shows above the bar. A slot whose extension is
// gone or broken dims, as a group with no members does.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, getText, expectElement } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents } from "./node-graph-utils"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph } from "../src/graph-model"
import type { ActionLog } from "../src/actions"
import { SlotCommandsProvider, commandMemoryFor, type ActionBarData, type ReplayableCommand, type SlotCommandHost } from "../src/action-bar"
import { extensionCommandOf } from "../src/extensions"
import { TooltipProvider } from "../src/tooltip"
import { effects } from "../src/theme"

interface Host { log: ActionLog; bridge: GraphCommandBridge | null }

function RoundTrip({ initial, host, bar, other }: { initial: Graph; host: { current: Host | null }; bar?: ActionBarData; other: SlotCommandHost }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    host.current = { log: actionLog, bridge: bridgeRef.current }
    return (
        <TooltipProvider>
            <SlotCommandsProvider value={other}>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                onBridgeReady={(b: GraphCommandBridge | null) => { bridgeRef.current = b; if (host.current) host.current.bridge = b }}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                initialActionBar={bar}
            />
            </SlotCommandsProvider>
        </TooltipProvider>
    )
}

const PACK: ReplayableCommand = { view: "board", name: "extension:sprite-sheet.packSheet", label: "Pack sprite sheet 8", title: "Pack sprite sheet", detail: "8", params: { columns: 8 }, needs: "none" }
const GONE: ReplayableCommand = { view: "board", name: "extension:tiles.seamless", label: "Seamless set", title: "Seamless set", params: {}, needs: "none" }

/** The App's side, as useExtensions gives it: it runs what it knows, and
 *  says which it cannot run now. */
function appCommands(ran: ReplayableCommand[]): SlotCommandHost {
    const gone = "Tiles is not loaded: its folder is gone."
    return {
        replay(command) {
            const id = extensionCommandOf(command)
            if (id === null) return null
            if (id === "tiles.seamless") return { ok: false, refusal: gone }
            ran.push(command)
            return { ok: true, refusal: "" }
        },
        unavailable: (command) => extensionCommandOf(command) === "tiles.seamless" ? gone : null,
    }
}

function mount(bar: ActionBarData | undefined, other: SlotCommandHost): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    const blur = createGraphNode({ type: "blur", id: "a", x: 100, y: 100, width: 100 })
    mountTestHarness(<RoundTrip initial={{ nodes: [blur], connections: [], annotations: { strokes: [], paths: [] } }} host={host} bar={bar} other={other} />)
    flushAll()
    hideFrameContents()
    expect(host.current!.bridge).toBeTruthy()
    return host
}

function slotsWith(entries: Array<[number, ReplayableCommand]>): ActionBarData {
    const slots: ActionBarData["slots"] = Array(10).fill(null)
    for (const [i, command] of entries) slots[i] = { kind: "command", command }
    return { slots }
}

const notice = () => (elementExists("action-bar-notice") ? getText("action-bar-notice-text") : null)

describe("extension slot: an Action Bar slot holding an extension's command", () => {
    test("a press replays it through the App with the args it was bound with", () => {
        const ran: ReplayableCommand[] = []
        const host = mount(slotsWith([[2, PACK]]), appCommands(ran))
        host.current!.bridge!.recallActionBarSlot(2)
        flushAll()
        expect(ran.map(c => [c.name, c.params])).toEqual([["extension:sprite-sheet.packSheet", { columns: 8 }]])
        expect(notice()).toBe(null)
    })

    test("a slot whose extension is gone dims, and a press says why above the bar and runs nothing", () => {
        const ran: ReplayableCommand[] = []
        const host = mount(slotsWith([[2, PACK], [3, GONE]]), appCommands(ran))
        expectElement("action-bar-slot-3-chip").toHaveStyle({ opacity: effects.opacityDisabled })
        expectElement("action-bar-slot-2-chip").toHaveStyle({ opacity: 1 })
        host.current!.bridge!.recallActionBarSlot(3)
        flushAll()
        advanceFrames(20)
        expect(notice()).toBe("Tiles is not loaded: its folder is gone.")
        expect(ran).toEqual([])
    })

    test("after a run, Cmd+Alt+digit binds the command with its args", () => {
        const ran: ReplayableCommand[] = []
        const host = mount(undefined, appCommands(ran))
        // What the runner does after a run that made a step.
        const log = host.current!.log
        log.append({ id: "ext-run-1", scope: "graph", kind: "graph-snapshot", label: "Pack sprite sheet", timestamp: Date.now(), apply: () => {}, revert: () => {} })
        commandMemoryFor(log).note(PACK, log.peekUndo())
        host.current!.bridge!.bindCommandSlot(5)
        flushAll()
        host.current!.bridge!.recallActionBarSlot(5)
        flushAll()
        expect(ran.map(c => [c.name, c.params])).toEqual([["extension:sprite-sheet.packSheet", { columns: 8 }]])
    })
})
