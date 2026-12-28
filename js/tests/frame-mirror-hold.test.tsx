// A gesture that starts after the graph changed the members on its own holds
// what the board showed, not an older local value. The
// member lists are prop mirrors (hooks/propMirror.ts): while a gesture holds
// one, a render shows the mirror's local value. An agent's graph_action edits
// the graph with no local write, so the mirror's local value is older than
// what the board shows; a held gesture that renders the board then showed
// that older value until the gesture ended.
//
// The agent moves the Frame through the real graph_action tool (its moveNodes
// carries the members), then a drag on an image member in a non-base State
// holds the lists (an interim paramChange). Its live override renders only the
// Frame host, below NodeGraph (#926 A10 step 6b), so a second agent edit
// during the drag (a rename) is the board render that shows the held lists.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence, getPathBounds } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, getNodeGraphRenderCount } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, FrameImageElement } from "../src/graph-model"
import type { FrameState } from "../src/node-types"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { MCPAppRefs, JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import { PlaybackStore } from "../src/pipeline"

const STATE_2 = { states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }] as FrameState[], activeState: 1 }

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false }, ...STATE_2 },
    }
}

const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const P1: VectorPath = {
    id: "p1", anchors: [a(130, 140), a(190, 140), a(190, 200), a(130, 200)], closed: true, order: 0,
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
}
const I1: FrameImageElement = { id: "i1", frameId: "vf1", x: 300, y: 250, width: 60, height: 60, source: { kind: "node", nodeId: "src1" }, order: 1 }

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

interface Host {
    graph: Graph
    handleAction: (action: NodeGraphAction) => void
    /** Every action the board emitted, in order. */
    actions: NodeGraphAction[]
}

function RoundTrip({ initial, host, store }: { initial: Graph; host: { current: Host }; store: PlaybackStore }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current.graph = graph
    host.current.handleAction = handleAction
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(act: NodeGraphAction) => { host.current.actions.push(act); handleAction(act) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={store}
        />
    )
}

function mount(): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] }, handleAction: () => {}, actions: [] } }
    magerie.setWindowSize(1200, 900)
    const annotations = { strokes: [], paths: [P1], groups: [], images: [I1], texts: [] }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations }} host={host} store={texturedStore()} />)
    flushAll()
    advanceFrames(2)
    hideFrameContents()
    return host
}

/** The agent's graph_action, as the MCP server runs it: the owner applies
 *  each action it plans, as App's dispatchAction does. */
function agentGraphAction(host: { current: Host }, actions: unknown[]): boolean[] {
    const refs: MCPAppRefs = {
        getGraph: () => host.current.graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: act => host.current.handleAction(act),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: { actions } },
    } as JSONRPCRequest) as JSONRPCResponse
    const rows = (res.result as { structuredContent: { results: Array<{ success: boolean }> } }).structuredContent.results
    return rows.map(r => r.success)
}

const pathX = () => Math.round(getPathBounds("vector-path-p1")!.x)

describe("Frame members: a held gesture after an agent's edit", () => {
    test("a member the agent moved stays where it shows while another member's gesture holds the lists", () => {
        const host = mount()
        const x0 = pathX()
        // The agent moves the Frame 50 right; its members ride the move in the graph.
        const landed = agentGraphAction(host, [{ action: "moveNodes", positions: [{ nodeId: "vf1", x: 150, y: 100 }] }])
        flushAll(); advanceFrames(1)
        const moved = pathX() - x0
        // A drag on the image in State 2: an interim paramChange holds the lists.
        const cx = 300 + 50 + 30, cy = 250 + 30
        const sent = host.current.actions.length
        pointerSequence([{ type: "down", x: cx, y: cy }, { type: "move", x: cx + 10, y: cy }, { type: "move", x: cx + 20, y: cy }])
        const held = host.current.actions.slice(sent).some(act => act.type === "paramChange" && act.interim === true)
        // The agent renames the Frame mid-drag: the board renders while the
        // gesture holds the lists.
        const before = getNodeGraphRenderCount()
        const renamed = agentGraphAction(host, [{ action: "renameNode", nodeId: "vf1", label: "Renamed" }])
        flushAll()
        // The rename's own render, counted before the next move.
        const rendered = getNodeGraphRenderCount() - before > 0
        const sentMid = host.current.actions.length
        pointerSequence([{ type: "move", x: cx + 30, y: cy }])
        // Still the same gesture after the rename: the move writes interim.
        const stillHeld = host.current.actions.slice(sentMid).some(act => act.type === "paramChange" && act.interim === true)
        const midDrag = pathX() - x0
        pointerSequence([{ type: "up", x: cx + 30, y: cy }])
        flushAll(); advanceFrames(1)
        const after = pathX() - x0
        // Liveness first (the agent's move landed, the gesture held, the
        // rename landed and rendered the board mid-gesture, the gesture went
        // on), then the claim: the path stays at the agent's position.
        expect({ landed, moved, held, renamed, rendered, stillHeld, midDrag, after }).toEqual({ landed: [true], moved: 50, held: true, renamed: [true], rendered: true, stillHeld: true, midDrag: 50, after: 50 })
    })
})
