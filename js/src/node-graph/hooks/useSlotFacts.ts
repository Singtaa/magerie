// Everything graph-derived that ONE node slot renders, built once per graph
// change and passed as that slot's own prop. Graph-wide maps in the shared
// slot context re-rendered every slot per graph change (~200 ms for one agent
// action on a 160-node board); now a node with unchanged facts gets the SAME
// object back (field-wise compare) and its memoized slot skips.
//
// Kinds that read the whole graph (upstream hashes, other nodes' labels,
// timeline wiring) carry the graph's identity in `graphStamp` instead: they
// re-render per graph change and read it through ctx.getConnections /
// ctx.getNodeMap. Few boards have many.

import { useMemo, useRef } from "react"
import type React from "react"
import type { GraphNode, Connection as ConnectionData } from "../types"
import type { ExportClassification } from "../../board"
import type { SlotFacts, FedRenderState } from "../graphNodeSlotCtx"
import type { FilterDropTarget, TimelineDropRequest, SignalBindRequest, TransitionDropRequest } from "./index"
import { alignedParamWiring, hasGenStatusButton, resolveCropSourceNodeId, sameKeysOr, EMPTY_PARAM_KEYS, EMPTY_PARAM_WIRING } from "../paramWiring"
import { isImageUpstreamDriven } from "../imageNodeMode"
import { wiredCodeInputs } from "../CodeNode"
import { getCodeSource, signingPortId } from "../../nodes"
import { videoFedNodeIds, resolvedPortType, isSamePortId } from "../../graph-model"
import { followsInput } from "../../nodes"
import { computeFedRenderHash, fedPositionOf, RENDERED_VIDEO_PARAM } from "../../video"
import type { FedVideoRender } from "../../video"
import { nodesAfter, userErrorMessage } from "../nodeStatus"
import type { UseSlotFactsOptions } from "./types/editing"

/** Read native paint sessions (or paint history) at render. */
const PAINT_READING_TYPES = new Set(["image", "brush", "flipbook", "videoTimelapse"])

/** Read beyond their own wires (see the header). */
const GRAPH_COUPLED_TYPES = new Set(["videoRender", "videoTimelapse", "flipbook", "frameBaker", "videoTimeline"])

const NO_CONNECTIONS: ConnectionData[] = []

/** For a node the last build didn't see (never expected). */
export const EMPTY_SLOT_FACTS: SlotFacts = Object.freeze({
    hasInput: false,
    connectedPorts: EMPTY_PARAM_KEYS,
    shownWirePorts: EMPTY_PARAM_KEYS,
    videoPorts: EMPTY_PARAM_KEYS,
    paramWiring: EMPTY_PARAM_WIRING,
    cropSourceNodeId: undefined,
    hasUpstreamImage: false,
    imageUpstreamDriven: false,
    instanceCount: 0,
    exportClassification: undefined,
    wiredCodeInputs: undefined,
    upstreamText: null,
    shapeSourceId: undefined,
    grainSourceId: undefined,
    videoSourceId: undefined,
    renderSourceId: undefined,
    renderSourceType: undefined,
    renderSourceState: "none",
    validDropPorts: EMPTY_PARAM_KEYS,
    hoveredPortId: null,
    layersOpen: false,
    layersPopover: undefined,
    genStatus: undefined,
    runtimeError: undefined,
    nodeError: undefined,
    upstreamError: false,
    fedRenderStale: false,
    fedPosition: "",
    graphStamp: null,
    kindStamp: "",
    renameTarget: null,
    filterDropTarget: null,
    timelineDropTarget: null,
    timelineDropRequest: null,
    signalBindRequest: null,
    transitionDropRequest: null,
    transitionDragActive: false,
    historyOpen: false,
    historyPreviewTextureId: undefined,
    floatingOverlays: undefined,
    paintVersion: 0,
})

function portSourceId(incoming: ConnectionData[], nodeId: string, port: string): string | undefined {
    const prefixed = `${nodeId}-${port}`
    for (const c of incoming) if (c.toPortId === port || c.toPortId === prefixed) return c.fromNodeId
    return undefined
}

function sourceIdByIncludes(incoming: ConnectionData[], fragment: string): string | undefined {
    for (const c of incoming) if (c.toPortId.includes(fragment)) return c.fromNodeId
    return undefined
}

/** A fed follower's ports that show as video (#1060): its image outputs,
 *  and each image input whose feed carries one. */
function videoPortIds(node: GraphNode, incoming: ConnectionData[], fed: ReadonlySet<string>, nodeMap: Map<string, GraphNode>): ReadonlySet<string> {
    const out = new Set<string>()
    for (const p of node.outputs) if (p.type === "image") out.add(p.id)
    for (const c of incoming) {
        const port = node.inputs.find(p => isSamePortId(node.id, p.id, c.toPortId))
        if (port?.type !== "image") continue
        const source = nodeMap.get(c.fromNodeId)
        if (source && resolvedPortType(source, c.fromPortId, true, fed) === "video") out.add(port.id)
    }
    return out
}

/** Stale: rendered from another graph than now feeds it. */
function fedRenderState(node: GraphNode, o: UseSlotFactsOptions): FedRenderState {
    const render = (node.params as Record<string, unknown> | undefined)?.[RENDERED_VIDEO_PARAM] as FedVideoRender | undefined
    if (!render?.assetRef) return "none"
    return render.graphHash === computeFedRenderHash(node.id, o.nodes, o.connections, signingPortId) ? "fresh" : "stale"
}

function sameFacts(a: SlotFacts, b: SlotFacts): boolean {
    for (const key in a) {
        if (a[key as keyof SlotFacts] !== b[key as keyof SlotFacts]) return false
    }
    return true
}

/** Each node's port ids that carry one of these wires. */
function wiredPorts(connections: ConnectionData[]): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>()
    const add = (nodeId: string, portId: string) => {
        let ports = out.get(nodeId)
        if (!ports) out.set(nodeId, ports = new Set())
        ports.add(portId)
    }
    for (const c of connections) { add(c.toNodeId, c.toPortId); add(c.fromNodeId, c.fromPortId) }
    return out
}

/** Reuses `prev`'s object for an unchanged node. Pure. */
export function buildSlotFacts(o: UseSlotFactsOptions, prev: ReadonlyMap<string, SlotFacts>): Map<string, SlotFacts> {
    const incomingBy = new Map<string, ConnectionData[]>()
    for (const c of o.connections) {
        let inc = incomingBy.get(c.toNodeId)
        if (!inc) incomingBy.set(c.toNodeId, inc = [])
        inc.push(c)
    }
    const portsBy = wiredPorts(o.connections)
    const shownPortsBy = o.shownConnections === o.connections ? portsBy : wiredPorts(o.shownConnections)

    const fed = videoFedNodeIds(o.nodes, o.connections, followsInput)
    const failed = o.nodeErrors && o.nodeErrors.size > 0 ? o.nodeErrors : null
    const afterFailed = failed ? nodesAfter(failed.keys(), o.connections) : null

    // Each fed node's, once per build: a Monitor reads its source's.
    const renderStates = new Map<string, FedRenderState>()
    const renderStateOf = (node: GraphNode) => {
        let state = renderStates.get(node.id)
        if (state === undefined) renderStates.set(node.id, state = fedRenderState(node, o))
        return state
    }

    const out = new Map<string, SlotFacts>()
    for (const node of o.nodes) {
        const id = node.id
        const type = node.type
        const old = prev.get(id)
        const incoming = incomingBy.get(id) ?? NO_CONNECTIONS
        const layersOpen = o.layersPopoverNodeIds.has(id)
        let upstreamText: string | null = null
        if (type === "markdown") {
            const fromId = portSourceId(incoming, id, "in-text")
            const upstream = fromId !== undefined ? o.nodeMap.get(fromId) : undefined
            if (upstream) {
                const t = (upstream.params as { text?: unknown } | undefined)?.text
                upstreamText = typeof t === "string" ? t : ""
            }
        }
        const videoSourceId = type === "videoMonitor" ? sourceIdByIncludes(incoming, "in-video") : undefined
        // A chain that failed to lower, or runs after one that did, has no
        // Render to offer.
        const renderSource = videoSourceId !== undefined && fed.has(videoSourceId)
            && !failed?.has(videoSourceId) && !afterFailed?.has(videoSourceId) ? o.nodeMap.get(videoSourceId) : undefined
        const next: SlotFacts = {
            hasInput: incoming.length > 0,
            connectedPorts: sameKeysOr(old?.connectedPorts, portsBy.get(id) ?? EMPTY_PARAM_KEYS),
            shownWirePorts: sameKeysOr(old?.shownWirePorts, shownPortsBy.get(id) ?? EMPTY_PARAM_KEYS),
            videoPorts: fed.has(id) ? sameKeysOr(old?.videoPorts, videoPortIds(node, incoming, fed, o.nodeMap)) : EMPTY_PARAM_KEYS,
            paramWiring: alignedParamWiring(node, incoming, o.nodeMap, old?.paramWiring),
            cropSourceNodeId: resolveCropSourceNodeId(node, incoming),
            hasUpstreamImage: type === "image" && portSourceId(incoming, id, "in-image") !== undefined,
            imageUpstreamDriven: isImageUpstreamDriven(node, incoming),
            instanceCount: o.instanceCountByNode.get(id) ?? 0,
            exportClassification: o.exportClassifications.get(id),
            wiredCodeInputs: getCodeSource(type) ? wiredCodeInputs(node, incoming) : undefined,
            upstreamText,
            shapeSourceId: type === "brush" ? portSourceId(incoming, id, "in-shape") : undefined,
            grainSourceId: type === "brush" ? portSourceId(incoming, id, "in-grain") : undefined,
            videoSourceId,
            renderSourceId: renderSource?.id,
            renderSourceType: renderSource?.type,
            renderSourceState: renderSource ? renderStateOf(renderSource) : "none",
            validDropPorts: o.validDropTargetsByNode.get(id) ?? EMPTY_PARAM_KEYS,
            hoveredPortId: o.hoveredPort?.nodeId === id ? o.hoveredPort.portId : null,
            layersOpen,
            layersPopover: layersOpen ? o.memoizedLayersPopovers.get(id) : undefined,
            genStatus: hasGenStatusButton(type) ? o.generationStatuses?.get(id) : undefined,
            runtimeError: o.codeRuntimeErrors?.get(id),
            nodeError: failed?.has(id) ? userErrorMessage(failed.get(id)!) : undefined,
            upstreamError: afterFailed?.has(id) ?? false,
            fedRenderStale: fed.has(id) && renderStateOf(node) === "stale",
            fedPosition: fed.has(id) ? fedPositionOf(o.nodes, o.connections, id, fed) : "",
            // An open History / Layers popover reads the action log and layers
            // at render, so it refreshes on graph changes.
            graphStamp: GRAPH_COUPLED_TYPES.has(type) || layersOpen || o.historyPopoverNodeId === id ? o.nodeMap : null,
            kindStamp: o.kindStamps.get(type)?.(id, o.nodes, o.connections) ?? "",
            renameTarget: o.renameTarget?.nodeId === id ? o.renameTarget : null,
            filterDropTarget: o.filterDropTarget?.nodeId === id ? o.filterDropTarget : null,
            timelineDropTarget: o.timelineDropTarget?.nodeId === id ? o.timelineDropTarget : null,
            timelineDropRequest: o.timelineDropRequest?.nodeId === id ? o.timelineDropRequest : null,
            signalBindRequest: o.signalBindRequest?.nodeId === id ? o.signalBindRequest : null,
            transitionDropRequest: o.transitionDropRequest?.nodeId === id ? o.transitionDropRequest : null,
            transitionDragActive: type === "videoTimeline" && o.transitionDragActive,
            historyOpen: o.historyPopoverNodeId === id,
            historyPreviewTextureId: o.historyPreview?.nodeId === id ? o.historyPreview.textureId : undefined,
            floatingOverlays: o.lassoTransformActive ? o.lassoOverlaysByNodeId.get(id) : o.floatingOverlaysByNodeId.get(id),
            paintVersion: PAINT_READING_TYPES.has(type) ? o.paintOverlayVersion : 0,
        }
        out.set(id, old && sameFacts(old, next) ? old : next)
    }
    return out
}

/** Rebuilds the facts from the last render's inputs, in place (#960: a
 *  patched node changed under them), and returns the ones that changed. */
export type SlotFactsRefresh = () => Map<string, SlotFacts>

/** Memoized on its inputs; the previous build is the reuse cache. */
export function useSlotFacts(options: UseSlotFactsOptions, refreshRef?: { current: SlotFactsRefresh | null }): ReadonlyMap<string, SlotFacts> {
    const prevRef = useRef<ReadonlyMap<string, SlotFacts>>(new Map())
    const optionsRef = useRef(options)
    optionsRef.current = options
    if (refreshRef) refreshRef.current = () => {
        // The map the board last rendered: updated in place, so its next
        // render (with the memo below reused) hands the slots the same facts.
        const prev = prevRef.current as Map<string, SlotFacts>
        const changed = new Map<string, SlotFacts>()
        for (const [id, facts] of buildSlotFacts(optionsRef.current, prev)) {
            if (prev.get(id) !== facts) { prev.set(id, facts); changed.set(id, facts) }
        }
        return changed
    }
    const {
        nodes, connections, shownConnections, nodeMap, exportClassifications, instanceCountByNode, validDropTargetsByNode,
        hoveredPort, layersPopoverNodeIds, memoizedLayersPopovers, historyPopoverNodeId, generationStatuses,
        codeRuntimeErrors, nodeErrors, kindStamps,
        renameTarget, filterDropTarget, timelineDropTarget, timelineDropRequest, signalBindRequest,
        transitionDropRequest, transitionDragActive, historyPreview,
        lassoTransformActive, lassoOverlaysByNodeId, floatingOverlaysByNodeId, paintOverlayVersion,
    } = options
    return useMemo(() => {
        const built = buildSlotFacts(options, prevRef.current)
        prevRef.current = built
        return built
        // `options` is a fresh literal per render; its fields are the deps.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        nodes, connections, shownConnections, nodeMap, exportClassifications, instanceCountByNode, validDropTargetsByNode,
        hoveredPort, layersPopoverNodeIds, memoizedLayersPopovers, historyPopoverNodeId, generationStatuses,
        codeRuntimeErrors, nodeErrors, kindStamps,
        renameTarget, filterDropTarget, timelineDropTarget, timelineDropRequest, signalBindRequest,
        transitionDropRequest, transitionDragActive, historyPreview,
        lassoTransformActive, lassoOverlaysByNodeId, floatingOverlaysByNodeId, paintOverlayVersion,
    ])
}
