// A node inside a Subgraph that failed and was healed from the root shows no
// Error chip when you go inside (#883).
//
// The inner node's failure reaches JS as an error event under its own id, but
// an interior node's settle never does (#874). A root edit reaches the
// pipeline incrementally (useGraphPipelineSync), with no full push to prune
// ids, so the inner entry outlived the heal and entering the Subgraph put it
// on screen. Errors are kept only for the level on screen; on the root the
// Subgraph's own error stands for it (#882).
//
//   n1 Noise -> [S: Too small] -> i1 Invert
// "Too small" throws on an input under 64 px, so narrowing the Noise on the
// root fails the inside and widening it heals it, without going inside.

import React, { useCallback, useMemo, useReducer, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, elementExists, skip, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { View } from "magerie-react"
import { NodeGraph, useGraphActions, createGraphNode, convertSelectionToSubgraph, subgraphToRuntimeGraph } from "../src/node-graph"
import type { Graph, GraphNode, GraphCommandBridge, NodeGraphAction, SubgraphInternalGraph } from "../src/node-graph"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import type { UsePipelineResult, PortOutput, ExecutionContext, PipelineError } from "../src/pipeline"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { useGraphPipelineSync, useSubgraphNavigation, useBoardGraphSwap, boardKeysReducer, INITIAL_BOARD_KEYS } from "../src/app"
import type { SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"
import type { Connection } from "../src/graph-model"
import type { DocumentHandle } from "../src/document"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { nodeRegistry } from "../src/nodes"
import { passThroughGPUHandle } from "../src/nodes/imageHandles"

const TOO_SMALL = "test:too-small"

nodeRegistry.register({
    type: TOO_SMALL,
    displayName: "Too small",
    description: "Throws on an input under 64 px, or while Fail is on",
    category: "FILTERS",
    ports: { inputs: [{ id: "in-image", name: "Input", type: "image" }], outputs: [{ id: "out-image", name: "Output", type: "image" }] },
    parameters: { fail: { type: "checkbox", label: "Fail", description: "Throw", default: false } },
    getDefaultParams: () => ({ fail: false }),
    execute: async (params: { fail?: boolean }, context: ExecutionContext): Promise<PortOutput[]> => {
        if (params.fail) throw new Error("Failed on purpose")
        const input = context.getInput("in-image")
        if (!input || input.type !== "image" || !input.handle.isGPU || !context.gpu) {
            return [{ portId: "out-image", output: { type: "error", message: "Missing image input" } }]
        }
        if (input.handle.width < 64) throw new Error("Needs at least 64 px")
        return [{ portId: "out-image", output: { type: "image", handle: passThroughGPUHandle("too-small", input.handle, context.gpu) } }]
    },
} as never)

const emptyRegistry = new CommandRegistry<Record<string, never>>()
const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

let SUB = ""

function rootGraph(): Graph {
    const n1 = createGraphNode({ type: "noise", id: "n1", x: 0, y: 0, params: { width: 128, height: 128 } })
    const f1 = createGraphNode({ type: TOO_SMALL as never, id: "f1", x: 300, y: 0, label: "Too small" })
    const i1 = createGraphNode({ type: "invert", id: "i1", x: 600, y: 0 })
    const wire = (from: GraphNode, to: GraphNode): Connection => ({ id: `c-${from.id}-${to.id}`, fromNodeId: from.id, fromPortId: portOf(from, "out-image", true), toNodeId: to.id, toPortId: portOf(to, "in-image", false) })
    const grouped = convertSelectionToSubgraph({ nodes: [n1, f1, i1], connections: [wire(n1, f1), wire(f1, i1)] }, new Set(["f1"]))
    if (!grouped) throw new Error("group")
    SUB = grouped.wrapperId
    return grouped.graph
}

const board: {
    pipe: UsePipelineResult | null
    nav: UseSubgraphNavigationResult | null
    onAction: ((a: NodeGraphAction) => void) | null
    graph: (() => Graph) | null
} = { pipe: null, nav: null, onAction: null, graph: null }

/** The App's board: NodeGraph's actions go to the history and to the
 *  production pipeline sync, as GraphContentArea sends them, and a level
 *  change pushes through the same sync. */
function Harness({ root }: { root: Graph }) {
    const [{ documentKey, documentSwitchKey }, dispatchBoardKeys] = useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
    const navigateBoard = useCallback(() => dispatchBoardKeys({ type: "navigate" }), [])
    const graphRef = useRef<Graph>(root)
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    const [, setActionBarSeed] = useState<ActionBarData | undefined>(undefined)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef, documentKey }))
    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes(root.nodes), root.connections)
    }
    const onActionApplied = useCallback((_: unknown, next: Graph) => { graphRef.current = next }, [])
    const getLevel = useCallback(() => subgraphPathRef.current.map(f => f.nodeId), [])
    const { graph, handleAction, setGraph, clearHistory, actionLog } =
        useGraphActions(useMemo(() => root, [root]), { onActionApplied, getLevel })
    const graphForChild = useBoardGraphSwap({ documentKey, documentSwitchKey, incomingGraph: graphRef.current, managedGraph: graph, setGraph, clearHistory })
    const onAction = useCallback((action: NodeGraphAction) => {
        handleAction(action)
        sync.handleAction(action)
    }, [handleAction, sync])
    dispatchGraphActionRef.current = onAction
    board.nav = useSubgraphNavigation({
        graphRef, subgraphPathRef, graphBridgeRef: bridgeRef, currentActionBarRef, setActionBarSeed,
        isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard,
        setPipelineGraph: sync.setPipelineGraph, setIsDirty: () => {},
    })
    board.pipe = pipe
    board.onAction = onAction
    board.graph = () => graphRef.current
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            key={documentKey}
                            initialGraph={graphForChild}
                            actionLog={actionLog}
                            toolMode="select"
                            onAction={onAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            nodeErrors={pipe.nodeErrors}
                            onBridgeReady={(b) => { bridgeRef.current = b }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

async function settle(): Promise<void> {
    flushAll(); advanceFrames(2)
    await board.pipe!.engine.execute()
    flushAll(); advanceFrames(2)
}

/** A named check: a failure says which one. */
function holds(label: string, ok: boolean): void {
    expect(`${label}: ${ok}`).toBe(`${label}: true`)
}

function innerId(): string {
    const sub = board.graph!().nodes.find(n => n.id === SUB)!
    return subgraphToRuntimeGraph(sub.subgraph as SubgraphInternalGraph).nodes.find(n => n.type === TOO_SMALL)!.id
}

/** The Noise's width, set on the root: under 64 px the inside fails. */
function noiseWidth(value: number, previousValue: number): void {
    board.onAction!({ type: "paramChange", nodeId: "n1", paramKey: "width", value, previousValue, interim: false })
}

describe("A node inside a Subgraph, failed and healed from the root (#883)", () => {
    test("shows no Error chip when you go inside; a live failure still does", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        mountTestHarness(<Harness root={rootGraph()} />)
        await settle()
        const inner = innerId()
        const innerFailures: string[] = []
        board.pipe!.engine.on<PipelineError>("error", (e) => { if (e.nodeId === inner) innerFailures.push(e.message) })
        holds("no chip at first", !elementExists(`node-error-${SUB}`))

        noiseWidth(32, 128)
        await settle()
        holds("narrowed on the root, the inside fails", innerFailures.length > 0)
        holds("and the Subgraph shows it", elementExists(`node-error-${SUB}`))

        // A width it hasn't had: back to 128 would be a cache hit that
        // never runs the inside.
        noiseWidth(96, 32)
        await settle()
        holds("widened again, the Subgraph clears", !elementExists(`node-error-${SUB}`))
        const keptAtRoot = [...board.pipe!.nodeErrors.keys()]

        board.nav!.enterSubgraph(SUB)
        flushAll(); advanceFrames(2)
        holds("inside, the node is drawn", elementExists(`node-${inner}`))
        holds("inside, no chip on entering", !elementExists(`node-error-${inner}`))
        await settle()
        holds("inside, no chip after a pass", !elementExists(`node-error-${inner}`))
        expect(keptAtRoot).toEqual([])

        // A failure on the level on screen still shows.
        board.onAction!({ type: "paramChange", nodeId: inner, paramKey: "fail", value: true, previousValue: false, interim: false })
        await settle()
        holds("failed inside, it shows inside", elementExists(`node-error-${inner}`))
    })
})
