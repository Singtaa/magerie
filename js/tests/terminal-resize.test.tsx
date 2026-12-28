// A Terminal's shell has the size of its node, whoever set it (#1486).
//
// The shell was told its columns and rows only by an edge drag and by a new
// font size. A size set from outside, an agent's resizeNode or an undo, left
// it at the old ones, and programs in it drew for the old width.
//
// The harness wires NodeGraph to useGraphActions as GraphContentArea does,
// and the agent's verb to that owner as useMCPServer does.

import React, { useMemo } from "react"
import { View } from "magerie-react"
import { describeIf, test, expect, mountWithProviders, flushAll, elementExists, getText, click, drag, settle } from "./framework"
import { NodeGraph, useGraphActions, createGraphNode, askToStartIfAdded } from "../src/node-graph"
import type { Graph, UseGraphActionsResult } from "../src/node-graph"
import { terminalCellSize } from "../src/node-graph/TerminalNode"
import { createMCPContext } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

const AVAILABLE = typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()

let actions: UseGraphActionsResult = null as unknown as UseGraphActionsResult
const graphRef: { current: Graph } = { current: { nodes: [], connections: [] } }

function Owner({ graph }: { graph: Graph }) {
    const initial = useMemo<Graph>(() => graph, [graph])
    const a = useGraphActions(initial, { onActionApplied: (_action, g) => { graphRef.current = g } })
    actions = a
    return (
        <SettingsProvider>
            <TooltipProvider>
                <View testID="terminal-resize-root" style={{ width: 1200, height: 780 }}>
                    <NodeGraph initialGraph={a.graph} onAction={a.handleAction} actionLog={a.actionLog} />
                </View>
            </TooltipProvider>
        </SettingsProvider>
    )
}

/** The grid a node of this size holds: 6 px of padding a side. */
function gridOf(width: number, height: number): string {
    const cell = terminalCellSize(13)
    return `${Math.floor((width - 12) / cell.width)}x${Math.floor((height - 12) / cell.height)}`
}

const nodeGrid = (id: string) => {
    const n = graphRef.current.nodes.find(x => x.id === id)!
    return gridOf(n.width!, n.height!)
}

/** A board with one Terminal, its shell running; returns the session's size. */
async function mountRunning(id: string): Promise<() => string> {
    const term = createGraphNode({ type: "terminal", x: 60, y: 60, width: 560, height: 360, id, label: "Terminal" })
    askToStartIfAdded(term)
    const graph: Graph = { nodes: [term], connections: [] }
    graphRef.current = graph
    mountWithProviders(<Owner graph={graph} />)
    flushAll()
    await settle("the shell starts", () => elementExists(`terminal-view-${id}`), { budgetMs: 8000 })
    const session = getText(`terminal-debug-session-${id}`)
    return () => {
        const st = magerie.terminal.getStatus(session)
        return st ? `${st.cols}x${st.rows}` : "no session"
    }
}

function agentContext() {
    const refs: MCPAppRefs = {
        getGraph: () => graphRef.current,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (action) => actions.handleAction(action),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => actions.undo(),
        redo: () => actions.redo(),
        getCanUndo: () => actions.actionLog.getState().canUndo,
        getCanRedo: () => actions.actionLog.getState().canRedo,
    }
    return createMCPContext(refs)
}

describeIf(AVAILABLE, "a Terminal's shell follows its node's size (#1486)", () => {
    test("an agent's resizeNode, its undo and its redo each reach the shell", { timeout: 30000 }, async () => {
        const size = await mountRunning("tr1")
        const small = gridOf(560, 360), large = gridOf(900, 600)
        expect(size()).toBe(small)
        expect(large).not.toBe(small)

        expect(agentContext().applyGraphVerb("main", { action: "resizeNode", nodeId: "tr1", width: 900, height: 600 }).success).toBe(true)
        flushAll()
        expect(nodeGrid("tr1")).toBe(large)
        await settle("the shell at the agent's size", () => size() === large, { budgetMs: 2000, diagnose: size })

        actions.undo()
        flushAll()
        await settle("the shell at the size before it", () => size() === small, { budgetMs: 2000, diagnose: size })

        actions.redo()
        flushAll()
        await settle("the shell at the agent's size again", () => size() === large, { budgetMs: 2000, diagnose: size })
    })

    test("a drag of the corner ends with the shell at the node's size", { timeout: 30000 }, async () => {
        const size = await mountRunning("tr2")
        const before = size()
        click("node-tr2")
        flushAll()
        // Each size the shell is told: a render between the drag's end and the
        // committed size would tell it the old one and then the new one.
        const told: string[] = []
        const terminal = magerie.terminal
        const real = terminal.resizeSession
        terminal.resizeSession = (id, cols, rows) => { told.push(`${cols}x${rows}`); return real.call(terminal, id, cols, rows) }
        try {
            drag("resize-handle-tr2", 180, 120, { steps: 6 })
            flushAll()
            // Liveness: the drag resized the node by more than a cell.
            expect(nodeGrid("tr2")).not.toBe(before)
            await settle("the shell at the dragged size", () => size() === nodeGrid("tr2"), { budgetMs: 2000, diagnose: size })
        } finally {
            terminal.resizeSession = real
        }
        expect(told[told.length - 1]).toBe(nodeGrid("tr2"))
        // The press itself may tell the start size once; after the first new
        // size it never comes back.
        const grown = told.findIndex(s => s !== before)
        expect(told.slice(grown).filter(s => s === before)).toEqual([])
    })
})
