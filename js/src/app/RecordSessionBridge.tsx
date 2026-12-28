// Record Mode's view of this window's board (record/, docs/design/record-mode.md):
// what the board is, how to write it into a take, and its UI state for the
// checkpoints. Not in App.tsx, whose size is capped by a ratchet.

import { useEffect, useRef } from "react"
import type { MutableRefObject } from "react"
import { setRecordHost, stopTakeForBoardSwitch, carryOnTake, replayAvailable, recoverTakes } from "../record"
import type { BoardBake, RecordPaintDoor } from "../record"
import type { LiveGraph } from "../determinism"
import type { ActiveTool } from "../document"
import type { GraphCommandBridge, Graph, NodeGraphAction, GraphNode } from "../node-graph"
import { createGraphNode } from "../node-graph"
import { restartTakeBoard } from "./openTakeReplay"
import type { OpenTakeReplayDeps } from "./openTakeReplay"
import type { SubgraphFrame } from "./types"

export interface RecordSessionBridgeProps {
    filePathRef: MutableRefObject<string | null>
    documentNameRef: MutableRefObject<string>
    isDirtyRef: MutableRefObject<boolean>
    graphBridgeRef: MutableRefObject<GraphCommandBridge | null>
    /** A replay window's board doors (a scrub back restarts the board). */
    takeReplayDepsRef: MutableRefObject<OpenTakeReplayDeps | null>
    /** The board's graph and the action door a replay's snap goes through. */
    graphRef: MutableRefObject<Graph>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    subgraphPathRef: MutableRefObject<SubgraphFrame[]>
    /** Begins a take's board: the board now, as a file that stands alone. */
    beginTakeBoardRef: MutableRefObject<((archivePath: string) => BoardBake | null) | null>
    /** The board's door to what paints (GraphContentArea sets it). */
    paintDoorRef: MutableRefObject<RecordPaintDoor | null>
    activeTool: ActiveTool
    /** Changes on every open or New: a take is one board's. */
    documentSwitchKey: number
    /** File > Open Recent's list: a take joins it at Stop. */
    addRecentDocument: (path: string) => void
    removeRecentDocument: (path: string) => void
}

export function RecordSessionBridge(props: RecordSessionBridgeProps): null {
    const propsRef = useRef(props)
    propsRef.current = props

    useEffect(() => {
        // A replay window needs the host too (its view), so: replay's test.
        if (!replayAvailable()) return
        setRecordHost({
            getBoard: () => {
                const p = propsRef.current
                return { filePath: p.filePathRef.current ?? "", name: p.documentNameRef.current || "Untitled", dirty: p.isDirtyRef.current }
            },
            // The whole board, painted layers included, standing alone; the
            // layers land off the main thread while the take records.
            bakeBoard: (path) => propsRef.current.beginTakeBoardRef.current?.(path) ?? null,
            getUiState: () => {
                const p = propsRef.current
                const bridge = p.graphBridgeRef.current
                const vp = bridge?.getViewport()
                return {
                    view: vp ? { x: vp.x, y: vp.y, scale: vp.scale } : null,
                    selection: bridge?.getSelectedNodeIds() ?? [],
                    tool: p.activeTool,
                    subgraphPath: p.subgraphPathRef.current.map((f) => f.label || f.nodeId),
                }
            },
            setView: (view) => propsRef.current.graphBridgeRef.current?.setViewport(view),
            getBoardState: (nodeIds) => {
                const g = propsRef.current.graphRef.current
                const only = nodeIds ? new Set(nodeIds) : null
                return {
                    nodes: (only ? g.nodes.filter((n) => only.has(n.id)) : g.nodes).map((n) => ({ id: n.id, type: n.type, x: n.x, y: n.y, width: n.width, height: n.height, label: n.label, params: n.params as Record<string, unknown> })),
                    wireIds: g.connections.map((c) => c.id),
                }
            },
            getBoardHashes: (withEntries) => magerie.record?.boardHashes(withEntries) ?? null,
            // A Subgraph node holds its level as `subgraph` ({ nodes,
            // connections }), which the graph's types leave unknown.
            getLiveGraph: () => propsRef.current.graphRef.current as unknown as LiveGraph,
            snapNode: (nodeId, patch) => {
                const p = propsRef.current
                const dispatch = p.dispatchGraphActionRef.current
                const node = p.graphRef.current.nodes.find((n) => n.id === nodeId)
                if (!dispatch || !node) return
                if (patch.x !== undefined && patch.y !== undefined && (patch.x !== node.x || patch.y !== node.y)) {
                    dispatch({ type: "moveNodes", nodeIds: [nodeId], dx: patch.x - node.x, dy: patch.y - node.y, interim: false })
                }
                if (patch.width !== undefined && patch.height !== undefined && patch.width > 0 && patch.height > 0) {
                    dispatch({ type: "resizeNode", nodeId, width: patch.width, height: patch.height, interim: false })
                }
                if (patch.label !== undefined && patch.label !== node.label) dispatch({ type: "renameNode", nodeId, label: patch.label })
                for (const [paramKey, value] of Object.entries(patch.params ?? {})) {
                    dispatch({ type: "paramChange", nodeId, paramKey, value, interim: false })
                }
            },
            addNode: (node) => {
                const created = createGraphNode({ type: node.type as GraphNode["type"], id: node.id, x: node.x, y: node.y })
                created.params = { ...created.params, ...node.params }
                if (node.width && node.width > 0) created.width = node.width
                if (node.height && node.height > 0) created.height = node.height
                if (node.label) created.label = node.label
                propsRef.current.dispatchGraphActionRef.current?.({ type: "addNode", node: created })
            },
            removeNode: (nodeId) => propsRef.current.dispatchGraphActionRef.current?.({ type: "removeNodes", nodeIds: [nodeId] }),
            getPaintState: () => propsRef.current.paintDoorRef.current?.get() ?? null,
            setPaintState: (state) => propsRef.current.paintDoorRef.current?.set(state),
            restartBoard: async () => {
                const deps = propsRef.current.takeReplayDepsRef.current
                return deps ? restartTakeBoard(deps) : false
            },
            addRecent: (path) => propsRef.current.addRecentDocument(path),
            removeRecent: (path) => propsRef.current.removeRecentDocument(path),
        })
        // A take a crash cut short is finished, off the main thread, and the
        // panel says so when it is.
        void recoverTakes()
        return () => {
            stopTakeForBoardSwitch()
            setRecordHost(null)
        }
    }, [])

    // Another board in this window ends the take, before the switch lands;
    // the new board's own starts once it has.
    const lastSwitch = useRef(props.documentSwitchKey)
    if (lastSwitch.current !== props.documentSwitchKey) {
        lastSwitch.current = props.documentSwitchKey
        stopTakeForBoardSwitch()
    }
    useEffect(() => { carryOnTake() }, [props.documentSwitchKey])
    return null
}
