// The pure reducer for NodeGraphAction, outside React so the MCP stored-graph
// editor can apply actions to a subgraph interior with the same semantics.

import type { Graph, GraphNode, NodeGraphAction } from "./types"
import { applyFrameAction, resizeFrameParams } from "./frame"
import { carryFrameMembers } from "./frameMemberCarry"
import { isPortVisibleForParams, toLocalPortId, inBoardForm, NODE_WIDTH, HEADER_HEIGHT, renameNodeAndInstances, completeAnnotations } from "../graph-model"
import { calculateNodeMinSize, committedNodeHeight, rebuildSubgraphPorts, createGraphNode } from "./nodeFactory"
import { commitSubgraph, loadSubgraphInternalGraph, getSubgraphActionBar } from "./graph-container"
import { cloneSubgraphPortable } from "../cloning"
import { reconcileSubgraphSlots } from "../board"
import { getNodeRegistry, keepsRotation, growingInputsChangeOf, isGrowingCountParam } from "../nodes"
import { translateAnchors } from "../vector"
import { getMinimalGeometryFor, NODE_PREVIEW_PADDING_H } from "./nodePreviewLayout"

function resizedNode(n: GraphNode, r: { width: number; height: number; x?: number; y?: number }): GraphNode {
    const next = {
        ...n,
        width: r.width,
        height: r.height,
        ...(r.x !== undefined ? { x: r.x } : {}),
        ...(r.y !== undefined ? { y: r.y } : {}),
    }
    // A Frame's rect IS its Size params: keep the pair in sync.
    if (n.type === "vectorFrame") {
        return { ...next, params: resizeFrameParams(n.params, r.width, r.height) }
    }
    return next
}

/** The level a setGraph leaves. An edit that rebuilds only nodes and
 *  connections (Release Instances, a code node's directive sync) says nothing
 *  about the board's drawings, so a graph with no annotations keeps the
 *  level's: the App saves this level (#894). A setGraph that means to clear
 *  them passes empty annotations. */
export function setGraphLevel(current: Graph, next: Graph): Graph {
    return next.annotations === undefined && current.annotations !== undefined
        ? { ...next, annotations: current.annotations }
        : next
}

export function applyGraphAction(graph: Graph, action: NodeGraphAction): Graph {
    const next = applyOneAction(graph, countWrite(graph, action))
    // A new node too: a script's or an agent's addNode may carry a count.
    const grows = next.connections !== graph.connections || action.type === "addNode" || action.type === "addNodes"
    return grows ? withGrownInputs(next) : next
}

/** A write to a growing count (a script or an older extension setting
 *  Multi-Blend's layerCount to "4") takes what the wires ask for instead,
 *  before the paramChange case prunes wires to ports it hides: the count
 *  follows the wires, so no write hides a wired input or shows an unwired
 *  one past the spare. */
function countWrite(graph: Graph, action: NodeGraphAction): NodeGraphAction {
    if (action.type !== "paramChange") return action
    const node = graph.nodes.find(n => n.id === action.nodeId)
    if (!node || !isGrowingCountParam(node.type, action.paramKey)) return action
    // With no count stored, the change is the count the wires ask for.
    const value = growingInputsChangeOf({ id: node.id, type: node.type }, graph.connections).find(c => c.param === action.paramKey)?.value
    return value === action.value ? action : { ...action, value }
}

/** capabilities.growingInputs: each count follows its node's wires in the
 *  step that changed them (a wire made, cut or replaced, a node deleted, a
 *  paste), so one history snapshot holds both and undo and redo bring them
 *  back together. Through the paramChange case, so a node whose height
 *  follows its params resizes as it would for the person's own write. */
function withGrownInputs(graph: Graph): Graph {
    let out = graph
    for (const node of graph.nodes) {
        for (const grown of growingInputsChangeOf(node, graph.connections)) {
            out = applyOneAction(out, { type: "paramChange", nodeId: node.id, paramKey: grown.param, value: grown.value, interim: false })
        }
    }
    return out
}

function applyOneAction(graph: Graph, action: NodeGraphAction): Graph {
        switch (action.type) {
            case "addNode": {
                return {
                    ...graph,
                    nodes: [...graph.nodes, action.node],
                }
            }

            case "addNodes": {
                const hasMembers = Boolean(action.paths?.length || action.groups?.length)
                if (action.nodes.length === 0 && !hasMembers) return graph
                const next: Graph = {
                    ...graph,
                    nodes: action.nodes.length ? [...graph.nodes, ...action.nodes] : graph.nodes,
                    connections: action.connections?.length
                        ? [...graph.connections, ...action.connections.map(inBoardForm)]
                        : graph.connections,
                }
                if (hasMembers) {
                    // As addVectorPath: a complete annotations object.
                    next.annotations = {
                        ...completeAnnotations(graph.annotations),
                        paths: action.paths?.length
                            ? [...(graph.annotations?.paths ?? []), ...action.paths]
                            : graph.annotations?.paths,
                        groups: action.groups?.length
                            ? [...(graph.annotations?.groups ?? []), ...action.groups]
                            : graph.annotations?.groups,
                    }
                }
                return next
            }

            case "extractFlipbookFrame": {
                // The dispatcher precomputes the list, so NodeGraph's setNodes
                // mirror can't drift from this write.
                const nodes = graph.nodes.map(n =>
                    action.frames && n.id === action.flipbookNodeId
                        ? { ...n, params: { ...n.params, frames: action.frames, activeFrame: action.activeFrame ?? 0 } }
                        : n,
                )
                return { ...graph, nodes: [...nodes, action.node] }
            }

            case "importFlipbookFrames": {
                return {
                    ...graph,
                    nodes: graph.nodes.map(n =>
                        n.id === action.nodeId
                            ? { ...n, params: { ...n.params, frames: action.frames, activeFrame: 0, width: action.width, height: action.height, importedSourceRevision: action.importedSourceRevision } }
                            : n,
                    ),
                }
            }

            case "removeNodes": {
                if (action.nodeIds.length === 0) return graph
                const nodeIdSet = new Set(action.nodeIds)

                // Deleting a Frame deletes its members in the same entry, so one
                // Cmd+Z restores both. Releasing them is an explicit act.
                const removedFrameIds = new Set<string>()
                for (const n of graph.nodes) {
                    if (nodeIdSet.has(n.id) && n.type === "vectorFrame") removedFrameIds.add(n.id)
                }
                let annotations = graph.annotations
                const owned = (frameId: string | undefined) => frameId !== undefined && removedFrameIds.has(frameId)
                const hasMembers = removedFrameIds.size > 0 && (
                    !!annotations?.paths?.some(p => owned(p.frameId)) || !!annotations?.groups?.some(g => owned(g.frameId))
                    || !!annotations?.images?.some(el => owned(el.frameId)) || !!annotations?.texts?.some(t => owned(t.frameId)))
                if (hasMembers) {
                    annotations = {
                        ...completeAnnotations(annotations),
                        paths: (annotations?.paths ?? []).filter(p => !owned(p.frameId)),
                        groups: (annotations?.groups ?? []).filter(g => !owned(g.frameId)),
                        ...(annotations?.images ? { images: annotations.images.filter(el => !owned(el.frameId)) } : {}),
                        ...(annotations?.texts ? { texts: annotations.texts.filter(t => !owned(t.frameId)) } : {}),
                    }
                }

                return {
                    ...graph,
                    nodes: graph.nodes.filter(n => !nodeIdSet.has(n.id)),
                    connections: graph.connections.filter(
                        c => !nodeIdSet.has(c.fromNodeId) && !nodeIdSet.has(c.toNodeId)
                    ),
                    ...(annotations !== graph.annotations ? { annotations } : {}),
                }
            }

            case "moveNodes": {
                if (action.dx === 0 && action.dy === 0) {
                    return graph
                }
                const nodeIdSet = new Set(action.nodeIds)
                // Dragged nodes go last, so they stay on top after the sync
                // effect resets nodeZOrder.
                const rest = graph.nodes.filter(n => !nodeIdSet.has(n.id))
                const moved = graph.nodes.filter(n => nodeIdSet.has(n.id))
                    .map(n => ({ ...n, x: n.x + action.dx, y: n.y + action.dy }))
                // A programmatic move (MCP, script, board CLI) must carry a
                // frame's members too, masks included (#1080); frame-local
                // geometry needs no re-raster.
                const movedFrames = new Set(moved.filter(n => n.type === "vectorFrame").map(n => n.id))
                const delta = { dx: action.dx, dy: action.dy }
                const ann = graph.annotations
                const annotations = movedFrames.size > 0 && ann
                    ? carryFrameMembers(ann, id => (id && movedFrames.has(id) ? delta : undefined))
                    : ann
                return {
                    ...graph,
                    nodes: [...rest, ...moved],
                    ...(annotations !== ann ? { annotations } : {}),
                }
            }

            case "arrangeNodes": {
                const byId = new Map(action.moves.filter(m => m.dx !== 0 || m.dy !== 0).map(m => [m.nodeId, m]))
                if (byId.size === 0) return graph
                const nodes = graph.nodes.map(n => {
                    const m = byId.get(n.id)
                    return m ? { ...n, x: n.x + m.dx, y: n.y + m.dy } : n
                })
                // A moved Frame's members by its delta (the node order stays:
                // nothing was dragged on top).
                const frameMove = new Map<string, { dx: number; dy: number }>()
                for (const n of graph.nodes) {
                    const m = byId.get(n.id)
                    if (m && n.type === "vectorFrame") frameMove.set(n.id, m)
                }
                const ann = graph.annotations
                const annotations = frameMove.size > 0 && ann
                    ? carryFrameMembers(ann, id => (id ? frameMove.get(id) : undefined))
                    : ann
                return { ...graph, nodes, ...(annotations !== ann ? { annotations } : {}) }
            }

            case "resizeNode": {
                return {
                    ...graph,
                    nodes: graph.nodes.map(n => (n.id === action.nodeId ? resizedNode(n, action) : n)),
                }
            }

            case "resizeNodes": {
                const byId = new Map(action.resizes.map(r => [r.nodeId, r]))
                let next: Graph = byId.size === 0 ? graph : {
                    ...graph,
                    nodes: graph.nodes.map(n => {
                        const r = byId.get(n.id)
                        return r ? resizedNode(n, r) : n
                    }),
                }
                // Each scale is that Frame's own scaleVectorFrame.
                for (const s of action.scales ?? []) {
                    next = applyFrameAction(next, { type: "scaleVectorFrame", ...s }) ?? next
                }
                return next
            }

            case "rotateNode": {
                // Only a type that draws a rotation takes one (#999).
                return {
                    ...graph,
                    nodes: graph.nodes.map(n =>
                        n.id === action.nodeId && keepsRotation(n.type)
                            ? { ...n, rotation: action.rotation }
                            : n
                    ),
                }
            }

            case "layerOp": {
                // The caller already mutated native; this updates the JS source
                // of truth.
                return {
                    ...graph,
                    nodes: graph.nodes.map(n => {
                        if (n.id !== action.nodeId) return n
                        return {
                            ...n,
                            params: {
                                ...n.params,
                                layers: action.layers,
                                activeLayerId: action.activeLayerId,
                            },
                        }
                    }),
                }
            }

            case "flipbookOp": {
                // Native side effects already ran; history is in the node's
                // ActionLog entry.
                return {
                    ...graph,
                    nodes: graph.nodes.map(n => {
                        if (n.id !== action.nodeId) return n
                        return {
                            ...n,
                            params: {
                                ...n.params,
                                frames: action.frames,
                                activeFrame: action.activeFrame,
                            },
                        }
                    }),
                }
            }

            case "paramChange": {
                let updated: Graph = {
                    ...graph,
                    nodes: graph.nodes.map(n => {
                        if (n.id !== action.nodeId) return n
                        const next: GraphNode = {
                            ...n,
                            params: {
                                ...n.params,
                                [action.paramKey]: action.value,
                            },
                        }
                        // Ports are derived from `portSlots`, so rebuild them for a
                        // new label to paint.
                        if (n.type === "subgraph" && action.paramKey === "portSlots") {
                            rebuildSubgraphPorts(next)
                        }
                        // Dynamic-height nodes follow their params. Mirrors
                        // NodeGraph.handleParamChange, so the managed graph never syncs
                        // a stale height back and a saved doc stores the right one.
                        // Interim writes keep the height, as there (#1321).
                        if (!action.interim) {
                            const height = committedNodeHeight(n, next.params as Record<string, unknown>)
                            if (height !== n.height) next.height = height
                        }
                        return next
                    }),
                }

                // Prune wires to ports a `visibleWhen` just hid (Number's mode
                // switch), or the data keeps a dangling connection. By local
                // id: a stored wire may name its port bare ("in-mesh-1").
                const updatedNode = updated.nodes.find(n => n.id === action.nodeId)
                if (updatedNode) {
                    const allPorts = [...updatedNode.inputs, ...updatedNode.outputs]
                    const hasGatedPorts = allPorts.some(p => p.visibleWhen !== undefined)
                    if (hasGatedPorts) {
                        const params = updatedNode.params as Record<string, unknown> | undefined
                        const id = updatedNode.id
                        const visibleIds = new Set(
                            allPorts.filter(p => isPortVisibleForParams(p, params)).map(p => toLocalPortId(id, p.id))
                        )
                        const pruned = updated.connections.filter(c => {
                            if (c.fromNodeId === id && !visibleIds.has(toLocalPortId(id, c.fromPortId))) return false
                            if (c.toNodeId === id && !visibleIds.has(toLocalPortId(id, c.toPortId))) return false
                            return true
                        })
                        if (pruned.length !== updated.connections.length) {
                            updated = { ...updated, connections: pruned }
                        }
                    }
                }

                return updated
            }

            case "addConnection":
                return {
                    ...graph,
                    connections: [...graph.connections, inBoardForm(action.connection)],
                }

            case "removeConnections": {
                const connectionIdSet = new Set(action.connectionIds)
                return {
                    ...graph,
                    connections: graph.connections.filter(c => !connectionIdSet.has(c.id)),
                }
            }

            case "replaceConnection":
                return {
                    ...graph,
                    connections: [
                        ...graph.connections.filter(c => c.id !== action.removeConnectionId),
                        inBoardForm(action.connection),
                    ],
                }

            case "addNodeWithConnection":
                return {
                    ...graph,
                    nodes: [...graph.nodes, action.node],
                    connections: [
                        ...(action.removeConnectionId
                            ? graph.connections.filter(c => c.id !== action.removeConnectionId)
                            : graph.connections),
                        inBoardForm(action.connection),
                    ],
                }

            case "selectNodes":
            case "selectConnections":
            case "clearSelection":
                return graph

            case "setGraph":
                return setGraphLevel(graph, action.graph)

            case "setNodeHidden": {
                const idSet = new Set(action.nodeIds)
                return {
                    ...graph,
                    nodes: graph.nodes.map(n =>
                        idSet.has(n.id) ? { ...n, hidden: action.hidden || undefined } : n
                    ),
                }
            }

            case "renameNode": {
                // Instances mirror the source's label; shared with NodeGraph's
                // setNodes path.
                return {
                    ...graph,
                    nodes: renameNodeAndInstances(graph.nodes, action.nodeId, action.label),
                }
            }

            case "makeClipSignalGraphUnique": {
                // The copy publishes the same channel until renamed, so the
                // binding survives: Make Unique comes BEFORE the rename, so the
                // rename lands on one clip.
                const timeline = graph.nodes.find(n => n.id === action.nodeId)
                if (!timeline || timeline.type !== "videoTimeline") return graph
                const tracks = (timeline.params as { tracks?: Array<{ clips: Array<Record<string, unknown>> }> } | undefined)?.tracks
                if (!Array.isArray(tracks)) return graph
                const clip = tracks.flatMap(t => t.clips).find(c => c.id === action.clipId)
                const ref = (clip?.signalGraph as { ref?: string } | undefined)?.ref
                if (!ref) return graph
                const source = graph.nodes.find(n => n.id === ref)
                if (!source || source.type !== "subgraph") return graph

                // As a library drop, but the copy stays in this document, so its
                // asset refs already resolve and are kept.
                const cloned = cloneSubgraphPortable(source, {
                    createNode: createGraphNode,
                    position: { x: source.x + (source.width ?? NODE_WIDTH) + 40, y: source.y },
                    assets: "keep",
                }).node
                cloned.label = `${source.label ?? "Subgraph"} 2`
                // The clone regenerates interior ids but not portSlots'.
                const interior = loadSubgraphInternalGraph(cloned)
                const reconciled = reconcileSubgraphSlots(interior, { portSlots: [], assetSlots: [] })
                cloned.params = { ...(cloned.params as object), ...reconciled }
                rebuildSubgraphPorts(cloned)

                const nextTracks = tracks.map(t => ({
                    ...t,
                    clips: t.clips.map(c => (c.id === action.clipId ? { ...c, signalGraph: { ref: cloned.id } } : c)),
                }))
                return {
                    ...graph,
                    nodes: graph.nodes
                        .map(n => (n.id === timeline.id
                            ? { ...n, params: { ...(n.params as object), tracks: nextTracks } }
                            : n))
                        .concat(cloned),
                }
            }

            case "renameSubgraphPort": {
                // A wrapper port and its inner node share one name: write the
                // INNER node and reconcile carries it out. The interior belongs
                // to the source, so one rename shows on every instance.
                const clicked = graph.nodes.find(n => n.id === action.nodeId)
                if (!clicked || clicked.type !== "subgraph") return graph
                const sourceId = clicked.instanceOf ?? clicked.id
                const source = graph.nodes.find(n => n.id === sourceId)
                if (!source) return graph

                const interior = loadSubgraphInternalGraph(source)
                if (!interior.nodes.some(n => n.id === action.slotNodeId)) return graph
                const renamed = {
                    ...interior,
                    nodes: renameNodeAndInstances(interior.nodes, action.slotNodeId, action.label),
                }
                // commitSubgraph reconciles every wrapper and runs the rename
                // transaction, all in this one undo entry.
                return commitSubgraph(graph, sourceId, renamed, getSubgraphActionBar(source))
            }

            case "setNodeExported": {
                const idSet = new Set(action.nodeIds)
                return {
                    ...graph,
                    nodes: graph.nodes.map(n =>
                        idSet.has(n.id) ? { ...n, exported: action.exported || undefined } : n
                    ),
                }
            }

            case "setNodeMinimal": {
                const idSet = new Set(action.nodeIds)
                // Minimal shrinks to the preview rect and shifts (x, y) so it sits
                // where the preview was; exiting inverts it. In the reducer, so
                // undo is deterministic without explicit sizes. The definition picks
                // the geometry.
                return {
                    ...graph,
                    nodes: graph.nodes.map(n => {
                        if (!idSet.has(n.id)) return n
                        const definition = getNodeRegistry().get(n.type)
                        if (action.minimal) {
                            const fullW = n.width ?? NODE_WIDTH
                            const geom = getMinimalGeometryFor(definition, fullW, HEADER_HEIGHT)
                            return {
                                ...n,
                                minimal: true,
                                x: n.x + geom.xShift,
                                y: n.y + geom.yShift,
                                width: geom.width,
                                height: geom.height,
                            }
                        }
                        const fullW = (n.width ?? NODE_WIDTH) + NODE_PREVIEW_PADDING_H * 2
                        const geom = getMinimalGeometryFor(definition, fullW, HEADER_HEIGHT)
                        const naturalHeight = calculateNodeMinSize(
                            n.type,
                            n.params as Record<string, unknown> | undefined,
                            false,
                        ).height
                        return {
                            ...n,
                            minimal: undefined,
                            x: n.x - geom.xShift,
                            y: n.y - geom.yShift,
                            width: fullW,
                            height: naturalHeight,
                        }
                    }),
                }
            }

            case "reorderNodes": {
                const idSet = new Set(action.nodeIds)
                const target = graph.nodes.filter(n => idSet.has(n.id))
                const rest = graph.nodes.filter(n => !idSet.has(n.id))
                return {
                    ...graph,
                    nodes: action.direction === "front"
                        ? [...rest, ...target]
                        : [...target, ...rest],
                }
            }

            case "addStroke": {
                const existing = graph.annotations?.strokes ?? []
                return {
                    ...graph,
                    annotations: { ...graph.annotations, strokes: [...existing, action.stroke] },
                }
            }

            case "removeStroke": {
                const existing = graph.annotations?.strokes ?? []
                const next = existing.filter(s => s.id !== action.strokeId)
                if (next.length === existing.length) return graph
                return {
                    ...graph,
                    annotations: { ...graph.annotations, strokes: next },
                }
            }

            case "removeStrokes": {
                const existing = graph.annotations?.strokes ?? []
                if (existing.length === 0 || action.strokeIds.length === 0) return graph
                const idSet = new Set(action.strokeIds)
                const next = existing.filter(s => !idSet.has(s.id))
                if (next.length === existing.length) return graph
                return {
                    ...graph,
                    annotations: { ...graph.annotations, strokes: next },
                }
            }

            case "moveStrokes": {
                if (action.dx === 0 && action.dy === 0) return graph
                const existing = graph.annotations?.strokes ?? []
                if (existing.length === 0 || action.strokeIds.length === 0) return graph
                const idSet = new Set(action.strokeIds)
                const next = existing.map(s =>
                    idSet.has(s.id)
                        ? {
                            ...s,
                            points: s.points.map(p => ({ ...p, x: p.x + action.dx, y: p.y + action.dy })),
                        }
                        : s
                )
                // A never-stroked loaded graph has no annotations, yet the
                // action implies strokes existed.
                return {
                    ...graph,
                    annotations: { ...(graph.annotations ?? {}), strokes: next },
                }
            }

            case "moveSelection": {
                if (action.dx === 0 && action.dy === 0) return graph
                const dx = action.dx
                const dy = action.dy
                const nodeIdSet = new Set(action.nodeIds)
                const strokeIdSet = new Set(action.strokeIds)
                const pathIdSet = new Set(action.pathIds ?? [])
                const textIdSet = new Set(action.textIds ?? [])
                const nextNodes = nodeIdSet.size > 0
                    ? graph.nodes.map(n => nodeIdSet.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n)
                    : graph.nodes
                const existingStrokes = graph.annotations?.strokes ?? []
                const nextStrokes = (strokeIdSet.size > 0 && existingStrokes.length > 0)
                    ? existingStrokes.map(s => strokeIdSet.has(s.id)
                        ? { ...s, points: s.points.map(p => ({ ...p, x: p.x + dx, y: p.y + dy })) }
                        : s)
                    : existingStrokes
                // A frame move carries its contents in one undo entry.
                const existingPaths = graph.annotations?.paths ?? []
                const nextPaths = (pathIdSet.size > 0 && existingPaths.length > 0)
                    ? existingPaths.map(p => pathIdSet.has(p.id)
                        ? { ...p, anchors: translateAnchors(p.anchors, dx, dy) }
                        : p)
                    : existingPaths
                const imageIdSet = new Set(action.imageIds ?? [])
                const existingImages = graph.annotations?.images ?? []
                const nextImages = (imageIdSet.size > 0 && existingImages.length > 0)
                    ? existingImages.map(el => imageIdSet.has(el.id)
                        ? { ...el, x: el.x + dx, y: el.y + dy }
                        : el)
                    : existingImages
                const existingTexts = graph.annotations?.texts ?? []
                const nextTexts = (textIdSet.size > 0 && existingTexts.length > 0)
                    ? existingTexts.map(t => textIdSet.has(t.id)
                        ? { ...t, x: t.x + dx, y: t.y + dy }
                        : t)
                    : existingTexts
                // Masks too: world-space anchors, like a path's.
                const groupIdSet = new Set(action.groupIds ?? [])
                const existingGroups = graph.annotations?.groups ?? []
                const nextGroups = (groupIdSet.size > 0 && existingGroups.length > 0)
                    ? existingGroups.map(g => (groupIdSet.has(g.id) && g.masks)
                        ? { ...g, masks: g.masks.map(mk => ({ ...mk, anchors: translateAnchors(mk.anchors, dx, dy) })) }
                        : g)
                    : existingGroups
                // Total over any well-formed action, as moveStrokes.
                const nextAnnotations = (strokeIdSet.size > 0 || pathIdSet.size > 0 || textIdSet.size > 0 || imageIdSet.size > 0 || groupIdSet.size > 0 || graph.annotations)
                    ? { ...(graph.annotations ?? {}), strokes: nextStrokes, paths: nextPaths, texts: nextTexts, images: nextImages, groups: nextGroups }
                    : graph.annotations
                return {
                    ...graph,
                    nodes: nextNodes,
                    annotations: nextAnnotations,
                }
            }

            case "clearStrokes": {
                if (!graph.annotations?.strokes?.length) return graph
                return {
                    ...graph,
                    annotations: { ...graph.annotations, strokes: [] },
                }
            }

            default:
                // A Frame's own actions reduce in its domain; anything else
                // (e.g. paintStroke) leaves the graph as it is.
                return applyFrameAction(graph, action) ?? graph
        }
}
