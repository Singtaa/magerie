// An edit inside a Subgraph reaches the board: the picture downstream of the
// Subgraph changes, and so does its instance's (the Handbook: "edit the inside
// once and every copy follows").
//
// Driven the two ways an inside changes: going in, editing and coming back
// out through the App's navigation (useSubgraphNavigation over the App's
// graphRef), and an agent's graph_action with a graphPath from the root,
// through the real MCP server, which commits the inside as one setGraph.
// Noise grouped into Subgraph S feeds Invert "inv"; an Alt-drag instance of S
// feeds Invert "inv2". The edit changes the Noise's seed. The harness runs
// each epoch on the eval lane, one node per slice, as a document open does,
// and the last test lands edits while those passes are open: the wrapper's
// key reads each level's content hash from an off-main pass.
//
// Each test edits twice: the first commit of a Subgraph rewrites its port
// slots with their keys in a different order, which re-keys the wrapper by
// accident, so only a second edit shows whether the key covers the inside.

import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, skip, wallSleep, missing } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, useGraphActions, createGraphNode, convertSelectionToSubgraph, subgraphToRuntimeGraph } from "../src/node-graph"
import type { Graph, GraphNode, GraphCommandBridge, NodeGraphAction, SubgraphInternalGraph } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import type { UsePipelineResult, SetGraphOptions } from "../src/pipeline"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { useSubgraphNavigation, useBoardGraphSwap, boardKeysReducer, INITIAL_BOARD_KEYS } from "../src/app"
import type { SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { generateConnectionId } from "../src/document"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { MCPAppRefs, JSONRPCRequest, JSONRPCResponse } from "../src/mcp"

const emptyRegistry = new CommandRegistry<Record<string, never>>()
const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

let SUB = ""

/** Noise grouped into Subgraph S > Invert "inv"; an instance of S > "inv2". */
function rootGraph(seed = 7): Graph {
    const noise = createGraphNode({ type: "noise", id: "noise", x: 0, y: 0, params: { width: 32, height: 32, seed } })
    const inv = createGraphNode({ type: "invert", id: "inv", x: 400, y: 0 })
    const flat: Graph = {
        nodes: [noise, inv],
        connections: [{ id: generateConnectionId(), fromNodeId: "noise", fromPortId: portOf(noise, "out-image", true), toNodeId: "inv", toPortId: portOf(inv, "in-image", false) }],
    }
    const grouped = convertSelectionToSubgraph(flat, new Set(["noise"]))
    if (!grouped) throw new Error("group")
    SUB = grouped.wrapperId
    const source = grouped.graph.nodes.find(n => n.id === SUB)!
    // As finishInstanceDrag makes it: the source's type and params, no
    // sidecar, pointing at the source.
    const instance = createGraphNode({ type: "subgraph", x: 0, y: 400, label: source.label, params: source.params ? { ...source.params } : undefined })
    instance.instanceOf = SUB
    const inv2 = createGraphNode({ type: "invert", id: "inv2", x: 400, y: 400 })
    const out = instance.outputs.find(p => p.type === "image")
    if (!out) throw new Error("instance has no image output")
    return {
        nodes: [...grouped.graph.nodes, instance, inv2],
        connections: [...grouped.graph.connections, { id: generateConnectionId(), fromNodeId: instance.id, fromPortId: out.id, toNodeId: "inv2", toPortId: portOf(inv2, "in-image", false) }],
    }
}

const board: {
    pipe: UsePipelineResult | null
    nav: UseSubgraphNavigationResult | null
    handleAction: ((a: NodeGraphAction) => void) | null
    graph: (() => Graph) | null
} = { pipe: null, nav: null, handleAction: null, graph: null }

/** The App's board as far as a level change and a board edit reach the
 *  pipeline (history-across-levels.test.tsx has the fuller one). */
function Harness({ root }: { root: Graph }) {
    const [{ documentKey, documentSwitchKey }, dispatchBoardKeys] = useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
    const navigateBoard = useCallback(() => dispatchBoardKeys({ type: "navigate" }), [])
    const graphRef = useRef<Graph>(root)
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    const [, setActionBarSeed] = useState<ActionBarData | undefined>(undefined)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0 })
    const setPipelineGraph = useCallback((nodes: ReturnType<typeof toExecutableNodes>, connections: Graph["connections"], opts?: SetGraphOptions) => {
        pipe.setGraph(nodes, connections, opts)
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }, [pipe])
    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        setPipelineGraph(toExecutableNodes(root.nodes), root.connections)
    }
    // The App's onActionApplied: its graphRef follows every board edit.
    const onActionApplied = useCallback((_: unknown, next: Graph) => { graphRef.current = next }, [])
    const getLevel = useCallback(() => subgraphPathRef.current.map(f => f.nodeId), [])
    const { graph, handleAction, setGraph, clearHistory, actionLog } =
        useGraphActions(useMemo(() => root, [root]), { onActionApplied, getLevel })
    const graphForChild = useBoardGraphSwap({ documentKey, documentSwitchKey, incomingGraph: graphRef.current, managedGraph: graph, setGraph, clearHistory })
    // The pipeline follows the level on screen, as the App's does.
    useEffect(() => {
        setPipelineGraph(toExecutableNodes(graph.nodes), graph.connections)
    }, [graph, setPipelineGraph])
    board.nav = useSubgraphNavigation({
        graphRef, subgraphPathRef, graphBridgeRef: bridgeRef, currentActionBarRef, setActionBarSeed,
        isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard,
        setPipelineGraph, setIsDirty: () => {},
    })
    board.pipe = pipe
    board.handleAction = handleAction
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
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            onBridgeReady={(b) => { bridgeRef.current = b }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** A named check: a failure says which one. */
function holds(label: string, ok: boolean): void {
    expect(`${label}: ${ok}`).toBe(`${label}: true`)
}

async function settle(): Promise<void> {
    flushAll(); advanceFrames(2)
    await board.pipe!.engine.execute()
    flushAll(); advanceFrames(2)
}

function pixels(nodeId: string): string | null {
    const out = board.pipe!.engine.getNodeOutput(nodeId, "out-image")
    if (!out || out.type !== "image" || !out.handle.isGPU) return null
    const data = magerie.gpu!.readbackTexture(out.handle.textureId)?.data
    return data ? JSON.stringify(Array.from(data)) : null
}

function level(): string[] {
    return board.nav!.subgraphPath.map(f => f.nodeId)
}

/** The seed of the Noise inside S, as the root holds it. */
function insideSeed(): unknown {
    const sub = board.graph!().nodes.find(n => n.id === SUB)
    const interior = sub?.subgraph ? subgraphToRuntimeGraph(sub.subgraph as SubgraphInternalGraph) : null
    return (interior?.nodes.find(n => n.type === "noise")?.params as { seed?: unknown } | undefined)?.seed
}

async function mountBoard(seed?: number): Promise<{ before: string }> {
    mountTestHarness(<Harness root={rootGraph(seed)} />)
    await settle()
    const before = pixels("inv")
    holds("liveness: the Subgraph's picture reaches the board", before !== null)
    holds("liveness: the instance shows the same picture", pixels("inv2") === before)
    return { before: before! }
}

function mcpServer(): ReturnType<typeof createMCPServer> {
    const refs: MCPAppRefs = {
        getGraph: () => board.graph!(),
        getDocumentName: () => "interior edit",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => board.handleAction!(a as NodeGraphAction),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } } as JSONRPCRequest)
    return server
}

/** An agent's graph_action from the root: the Noise inside S gets `seed`. */
function agentSetsSeed(server: ReturnType<typeof createMCPServer>, seed: number): boolean {
    const sub = board.graph!().nodes.find(n => n.id === SUB)!
    const noise = subgraphToRuntimeGraph(sub.subgraph as SubgraphInternalGraph).nodes.find(n => n.type === "noise")!
    const res = server.handleMessage({
        jsonrpc: "2.0", id: seed, method: "tools/call",
        params: { name: "graph_action", arguments: { graphPath: [SUB], actions: [{ action: "setParams", nodeId: noise.id, params: { seed } }] } },
    } as JSONRPCRequest) as JSONRPCResponse
    return (res.result as { structuredContent?: { success?: boolean } } | undefined)?.structuredContent?.success === true
}

describe("an edit inside a Subgraph reaches the board", () => {
    test("in, edit, out, twice: the Subgraph's picture changes each time, and its instance's follows", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        let { before } = await mountBoard()
        for (const [seed, previous] of [[99, 7], [55, 99]]) {
            board.nav!.enterSubgraph(SUB)
            flushAll(); advanceFrames(2)
            expect(level()).toEqual([SUB])
            const noise = board.graph!().nodes.find(n => n.type === "noise")
            if (!noise) throw new Error("no Noise inside")
            board.handleAction!({ type: "paramChange", nodeId: noise.id, paramKey: "seed", value: seed, previousValue: previous, interim: false })
            await settle()
            board.nav!.exitSubgraph(0)
            flushAll(); advanceFrames(2)
            expect(level()).toEqual([])
            // Liveness: the edit is in the Subgraph the root holds.
            expect(insideSeed()).toBe(seed)
            await settle()
            const after = pixels("inv")
            holds(`seed ${seed}: the Subgraph's picture changed`, after !== null && after !== before)
            holds(`seed ${seed}: the instance's picture follows`, pixels("inv2") === after)
            before = after!
        }
    })

    test("an agent's edit inside, from the root, twice: the Subgraph's picture changes each time, and its instance's follows", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        let { before } = await mountBoard()
        const server = mcpServer()
        for (const seed of [99, 55]) {
            // Liveness: the tool applied it, and the root holds it.
            holds(`seed ${seed}: the tool applied the edit`, agentSetsSeed(server, seed))
            expect(insideSeed()).toBe(seed)
            await settle()
            const after = pixels("inv")
            holds(`seed ${seed}: the Subgraph's picture changed`, after !== null && after !== before)
            holds(`seed ${seed}: the instance's picture follows`, pixels("inv2") === after)
            before = after!
        }
    })

    test("a move inside re-runs nothing: the board keeps its cached picture", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        await mountBoard()
        const textureOf = (id: string) => {
            const out = board.pipe!.engine.getNodeOutput(id, "out-image")
            return out && out.type === "image" && out.handle.isGPU ? out.handle.textureId : null
        }
        const server = mcpServer()
        const move = (id: number, dx: number): boolean => {
            const sub = board.graph!().nodes.find(n => n.id === SUB)!
            const noise = subgraphToRuntimeGraph(sub.subgraph as SubgraphInternalGraph).nodes.find(n => n.type === "noise")!
            const res = server.handleMessage({
                jsonrpc: "2.0", id, method: "tools/call",
                params: { name: "graph_action", arguments: { graphPath: [SUB], actions: [{ action: "moveNodes", positions: [{ nodeId: noise.id, x: noise.x + dx, y: noise.y + 40 }] }] } },
            } as JSONRPCRequest) as JSONRPCResponse
            return (res.result as { structuredContent?: { success?: boolean } } | undefined)?.structuredContent?.success === true
        }
        // The first commit rewrites the port slots (the file comment), so the
        // move under test is the second.
        holds("the tool applied the first move", move(3, 60))
        await settle()
        const before = textureOf("inv")
        // Liveness: the move went in.
        holds("the tool applied the move", move(4, 120))
        await settle()
        holds("the board's picture is the cached one", before !== null && textureOf("inv") === before)
    })

    test("edits inside that land while off-main passes run: the board ends on the last one", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        await mountBoard()
        const server = mcpServer()
        let landedMidPass = 0
        for (let seed = 101; seed <= 112; seed++) {
            const pending = [...board.pipe!.engine.getState().nodeStates.values()].some(st => st !== "clean")
            if (pending) landedMidPass++
            holds(`the tool applied seed ${seed}`, agentSetsSeed(server, seed))
            flushAll()
            await wallSleep(2)
        }
        // Liveness: edits landed while the last edit's pass still had work.
        holds("an edit landed while a pass was pending or open", landedMidPass > 0)
        expect(insideSeed()).toBe(112)
        await wallSleep(30)
        await settle()
        const last = pixels("inv")
        const lastInstance = pixels("inv2")
        // The reference: the same board built with the last seed.
        await mountBoard(112)
        const reference = pixels("inv")
        holds("the board shows the last edit", last !== null && last === reference)
        holds("the instance's picture follows", lastInstance === reference)
    })
})
