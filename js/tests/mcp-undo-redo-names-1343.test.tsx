// undo_redo names each step it applied, and the steps undo and redo would
// take next, so an agent can tell its own step from the person's without
// reading the board (#1343). The counts are steps, from the board's own
// history.

import React, { useMemo } from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { Graph, UseGraphActionsResult } from "../src/node-graph"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { MCPAppRefs, JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import { SettingsProvider } from "../src/settings"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider } from "../src/tooltip"

let actions: UseGraphActionsResult = null as unknown as UseGraphActionsResult
const graphRef: { current: Graph } = { current: { nodes: [], connections: [] } }

function Owner() {
    const initial = useMemo<Graph>(() => ({ nodes: [], connections: [] }), [])
    const a = useGraphActions(initial, { onActionApplied: (_action, g) => { graphRef.current = g } })
    actions = a
    return <NodeGraph initialGraph={a.graph} onAction={a.handleAction} actionLog={a.actionLog} />
}

type Answer = { success: boolean; stepsApplied: number; undoCount?: number; redoCount?: number; undone?: string[]; redone?: string[]; undoLabel?: string | null; redoLabel?: string | null }

function mountBoard(opts: { peek: boolean }) {
    graphRef.current = { nodes: [], connections: [] }
    mountTestHarness(<SettingsProvider><ThemeProvider><TooltipProvider><Owner /></TooltipProvider></ThemeProvider></SettingsProvider>)
    flushAll()
    const step = (a: { scope: string; label: string } | null | undefined) => a ? { scope: a.scope, label: a.label } : null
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
        getUndoCounts: () => {
            const s = actions.actionLog.getStepCounts()
            return { undoCount: s.undoSteps, redoCount: s.redoSteps }
        },
        ...(opts.peek ? { peekHistory: () => ({ undo: step(actions.actionLog.peekUndo()), redo: step(actions.actionLog.peekRedo()) }) } : {}),
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    return (name: string, args: Record<string, unknown>) => {
        const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse)
            .result as { isError?: boolean; structuredContent?: Record<string, unknown> }
        flushAll()
        return r.structuredContent ?? {}
    }
}

/** Two steps, one per call; the label of each as the board's history has it. */
function twoSteps(tool: ReturnType<typeof mountBoard>): [string, string] {
    tool("graph_action", { actions: [{ action: "addNode", type: "math", position: { x: 0, y: 0 } }] })
    const first = actions.actionLog.peekUndo()!.label
    tool("graph_action", { actions: [{ action: "addNode", type: "noise", position: { x: 300, y: 0 } }] })
    const second = actions.actionLog.peekUndo()!.label
    return [first, second]
}

describe("undo_redo names the steps it applied (#1343)", () => {
    test("one undo: the step's name, the counts, and what undo and redo would take next", () => {
        const tool = mountBoard({ peek: true })
        const [first, second] = twoSteps(tool)
        expect(actions.actionLog.getStepCounts().undoSteps).toBe(2)
        const a = tool("undo_redo", { direction: "undo" }) as Answer
        expect([a.stepsApplied, a.undoCount, a.redoCount]).toEqual([1, 1, 1])
        expect(a.undone).toEqual([second])
        expect([a.undoLabel, a.redoLabel]).toEqual([first, second])
        expect(actions.graph.nodes.map(n => n.type)).toEqual(["math"])
    })

    test("several steps, then redo: each named in the order applied", () => {
        const tool = mountBoard({ peek: true })
        const [first, second] = twoSteps(tool)
        const u = tool("undo_redo", { direction: "undo", steps: 2 }) as Answer
        expect(u.undone).toEqual([second, first])
        expect([u.undoCount, u.redoCount, u.undoLabel, u.redoLabel]).toEqual([0, 2, null, first])
        const r = tool("undo_redo", { direction: "redo", steps: 5 }) as Answer
        expect(r.stepsApplied).toBe(2)
        expect(r.redone).toEqual([first, second])
        expect("undone" in r).toBe(false)
        expect([r.undoCount, r.redoCount, r.undoLabel, r.redoLabel]).toEqual([2, 0, second, null])
    })

    test("a board that does not say whose each step is: counts, and no invented names", () => {
        const tool = mountBoard({ peek: false })
        twoSteps(tool)
        const a = tool("undo_redo", { direction: "undo" }) as Answer
        // Liveness: the undo ran.
        expect([a.stepsApplied, a.undoCount, a.redoCount]).toEqual([1, 1, 1])
        expect(["undone" in a, "undoLabel" in a, "redoLabel" in a]).toEqual([false, false, false])
    })
})
