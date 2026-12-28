// graph_action's graph verbs, decided in one place. `planGraphVerb` turns a
// verb into NodeGraphActions under the board's rules (node-graph/editRules.ts:
// managed satellites, managed wires, wirable ports), and both paths apply it:
//   - the live level dispatches it action by action, so history, pipeline and
//     code sync see what a user edit produces (createContext applyGraphVerb);
//   - a stored interior folds it through the same reducer here, and the caller
//     commits it as one undoable setGraph (createContext applyStoredGraphActions).

import type { Graph, GraphNode, GrowingInputs } from "../graph-model"
import { wouldCreateCycle, canConnect, wireTypeError, growingInputIds, growingInputSpecs } from "../graph-model"
import {
    createGraphNode,
    calculateNodeMinSize,
    applyGraphAction,
    syncCodeSourceNode,
    deletableNodeIds,
    removableConnections,
    isWirablePort,
    compositeWireCheck,
    nearestFreeSpot,
    nodesOverlap,
    NODE_WIDTH,
    NODE_HEIGHT,
} from "../node-graph"
import type { NodeGraphAction } from "../node-graph"
import { skeletonWiresMoved } from "../mesh"
import { getNodeRegistry, getCodeSource, followsInput, wireRules, isExportablePrimitive, nodePortId, growingInputsChangeOf } from "../nodes"
import type { GraphMutationAction, GraphVerbAction, GraphVerbRow, NodePlacementView, StoredActionRow } from "./types"
import { validateActionShape } from "./actionShape"
import { agentParamWrite, agentAddNodeRefusal } from "./paramGuard"
import { applySubgraphVerb } from "./subgraphVerbs"
import { placeUnpositionedNode } from "./automaticPlacement"

const GRAPH_VERBS = new Set([
    "addNode", "removeNodes", "moveNodes", "setParams", "addConnection", "removeConnections",
    "setHidden", "setExported", "renameNode", "resizeNode", "convertToSubgraph", "exportOpenPorts",
])

/** True for an action this module decides (the rest are view/async actions
 *  only the live level runs: triggerButton, zoomToFit, setSelection,
 *  duplicateNodes). */
export function isGraphVerb(action: GraphMutationAction): action is GraphVerbAction {
    return GRAPH_VERBS.has(action.action)
}

/** What a verb does to a level: the actions to apply in order, or why not. */
export type VerbPlan =
    | {
        ok: true
        actions: NodeGraphAction[]
        /** The created node (addNode, convertToSubgraph) or wire (addConnection). */
        id?: string
        /** The created interface nodes (exportOpenPorts). */
        ids?: string[]
        warnings?: string[]
        /** addNode: the node's rect as placed. */
        rect?: { x: number; y: number; width: number; height: number }
        /** A `code` write: report this node's code sync once applied. */
        codeNodeId?: string
    }
    | { ok: false; error: string }

export interface PlanOptions {
    /** The id a new wire gets: fresh on the live board; on a stored interior
     *  the endpoint id a stored read reports (resolveStoredInterior). */
    connectionId: (fromNodeId: string, fromPortId: string, toNodeId: string, toPortId: string) => string
    /** Cycle check; defaults to the JS walk over the level's wires. The live
     *  level passes the native shadow's, as the board's own drop does. */
    wouldCreateCycle?: (fromNodeId: string, toNodeId: string) => boolean
    placementView?: NodePlacementView | null
}

/** True for a code-source node (capabilities.codeSource): its `code` param
 *  drives directive-declared ports (`//@input` / `//@output`). A `code` write
 *  on one re-syncs the port manifest through the same `syncManifest` press
 *  the in-app editor sends after its debounced commit (CodeNode.tsx ->
 *  useGraphPipelineSync): ports rebuild, stale wires prune, compile/directive
 *  errors land in `params._error`. */
export function isCodeSourceNode(type: string): boolean {
    return getCodeSource(type) !== undefined
}

/** The node types whose title shows the export badge, so setExported has
 *  something a person sees: the primitives (Image, Text, Number, Color, ...;
 *  getExportablePortInfo), a Subgraph (NodeBadges rendersExportBadge), a
 *  Brush (BrushNode) and every code node (CodeNode). */
function hasExportBadge(type: string): boolean {
    return isExportablePrimitive(type) || type === "subgraph" || type === "brush" || isCodeSourceNode(type)
}

const NO_MATCHING_NODES = "No matching nodes (check nodeIds against the graph resource)"
const NO_MATCHING_CONNECTIONS = "No matching connections (check connectionIds against the graph resource)"
const CONNECTION_FAILED = "Connection failed (type mismatch, cycle, or invalid ports)"

/** A wire to a port the node lacks, in words: the node and the port ids it
 *  has, in the short form a wire takes ("in-image", not its name "image"). */
function noSuchPort(node: GraphNode, side: "input" | "output", asked: string): string {
    const ports = side === "input" ? node.inputs : node.outputs
    const ids = ports.map(p => p.id.startsWith(`${node.id}-`) ? p.id.slice(node.id.length + 1) : p.id)
    const who = node.label ? `"${node.label}" (${node.id})` : `node ${node.id}`
    const has = ids.length > 0 ? `Its ${side}s: ${ids.join(", ")}.` : `It has no ${side}s.`
    // A code node's ports are its declarations: one that does not compile
    // declares none, and its error is the reason (a bare refusal once hid a
    // Shader error through eight bisecting runs).
    const error = (node.params as Record<string, unknown> | undefined)?._error
    const why = typeof error === "string" && error.length > 0
        ? ` Its code does not compile, and a port comes from a declaration in it: ${error}`
        : ""
    return `Connection failed: ${who} has no ${side} "${asked}". ${has}${why}`
}

/** A setParams write to a growing count, in words: what the count does. */
function growingCountIgnored(spec: GrowingInputs): string {
    return `"${spec.param}" is set from the wires (one spare past the highest wired input, at most ${spec.max}), ` +
        "so the write was ignored. Wire the input you want, shown or not, and the count follows."
}

/** An addConnection into an input past a growing node's most, in words.
 *  Null for any other unknown port (the general refusal). */
function growingInputsRefusal(nodeType: string, portId: string): string | null {
    const def = getNodeRegistry().get(nodeType)
    if (!def) return null
    const local = portId.slice(portId.lastIndexOf("in-"))
    for (const spec of growingInputSpecs(def.capabilities?.growingInputs)) {
        const ids = growingInputIds(spec)
        const prefixed = spec.prefix !== undefined && new RegExp(`^${spec.prefix}\\d+$`).test(local)
        const lettered = spec.ids !== undefined && /^in-[a-z]$/.test(local)
        if (!prefixed && !lettered) continue
        return `Connection refused: ${def.displayName} takes ${spec.max} of these inputs at most, ${ids[0]} to ${ids[ids.length - 1]}, ` +
            `and has no "${portId}". Wire one of those (a hidden one shows as it is wired).`
    }
    return null
}

/** The ids of `ids` that name an item of `items`; empty for a non-array (an
 *  untyped caller's typo'd ids fail, not no-op). */
function knownIds(ids: unknown, items: ReadonlyArray<{ id: string }>): string[] {
    if (!Array.isArray(ids)) return []
    const known = new Set(items.map(x => x.id))
    return ids.filter((id): id is string => known.has(id))
}

const syncPress = (nodeId: string, nodeType: string): NodeGraphAction =>
    ({ type: "nodeButtonPress", nodeId, nodeType, buttonKey: "syncManifest" })

/** The node fields an action names a node by. */
const NODE_REF_KEYS = ["nodeId", "fromNode", "toNode"] as const
const NODE_REF_LIST_KEYS = ["nodeIds"] as const

/**
 * `raw` with every node it names by label rewritten to that node's id, on
 * `graph` (one level): `magerie picture "Height"` takes a name, so a
 * graph_action does too (the cold agent runs of 3 Dec 2026 named a node they
 * had just labelled and lost a round to "Node not found"). An id wins over a
 * label; a label two nodes share is refused with their ids, as resolveNodeArg
 * does; a string no node has is left as it is for the action's own refusal.
 */
export function resolveNodeLabels<T>(graph: { nodes: ReadonlyArray<{ id: string; label?: string }> }, raw: T): { ok: true; action: T } | { ok: false; error: string } {
    const ids = new Set(graph.nodes.map(n => n.id))
    let error = ""
    const one = (ref: unknown): unknown => {
        if (typeof ref !== "string" || ids.has(ref)) return ref
        const labelled = graph.nodes.filter(n => n.label === ref)
        if (labelled.length === 1) return labelled[0].id
        if (labelled.length > 1 && !error) error = `${labelled.length} nodes are labelled "${ref}": ${labelled.map(n => n.id).join(", ")}. Give one's id.`
        return ref
    }
    if (raw === null || typeof raw !== "object") return { ok: true, action: raw }
    const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
    for (const k of NODE_REF_KEYS) if (k in out) out[k] = one(out[k])
    for (const k of NODE_REF_LIST_KEYS) if (Array.isArray(out[k])) out[k] = (out[k] as unknown[]).map(one)
    if (Array.isArray(out.positions)) {
        out.positions = (out.positions as unknown[]).map(p => p !== null && typeof p === "object" ? { ...(p as Record<string, unknown>), nodeId: one((p as Record<string, unknown>).nodeId) } : p)
    }
    return error ? { ok: false, error } : { ok: true, action: out as T }
}

/**
 * A node an agent adds where another already sits moves to the nearest clear
 * spot, as a node let go from a wire on the board does (nearestFreeSpot): an
 * agent cannot see how tall a node will be, and a batch of eight landed in
 * piles (the hero runs of 3 Dec 2026). Moves `node` and says where and why;
 * undefined when the asked spot was clear.
 */
function placeClear(graph: Graph, node: GraphNode): string | undefined {
    const width = node.width ?? NODE_WIDTH
    const height = node.height ?? NODE_HEIGHT
    const occupied = graph.nodes.map(n => ({ x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT }))
    const asked = { x: node.x, y: node.y, width, height }
    const hit = graph.nodes.find((_, i) => nodesOverlap(asked, occupied[i]))
    if (!hit) return undefined
    // Any spot round the board will do: the bounds of every node and this one,
    // with a node's room beyond each edge, so a clear spot always exists.
    const all = [...occupied, asked]
    const pad = width + height
    const minX = Math.min(...all.map(r => r.x)) - pad
    const minY = Math.min(...all.map(r => r.y)) - pad
    const maxX = Math.max(...all.map(r => r.x + r.width)) + pad
    const maxY = Math.max(...all.map(r => r.y + r.height)) + pad
    const spot = nearestFreeSpot(asked, occupied, { x: minX, y: minY, width: maxX - minX, height: maxY - minY })
    node.x = Math.round(spot.x)
    node.y = Math.round(spot.y)
    return `Moved to (${node.x}, ${node.y}): the spot asked overlapped ${JSON.stringify(hit.label || hit.id)} (${hit.id}). rect is where it is and how big.`
}

/** Decide what `raw` does to `graph`, under the board's rules. Pure. */
export function planGraphVerb(graph: Graph, given: GraphVerbAction, opts: PlanOptions): VerbPlan {
    const named = resolveNodeLabels(graph, given)
    if (!named.ok) return { ok: false, error: named.error }
    const raw = named.action
    const registry = getNodeRegistry()
    switch (raw.action) {
        case "addNode": {
            // A removed type adds the node it was folded into, as a saved
            // one loads, and says so.
            const former = registry.get(raw.type) ? undefined : registry.formerType(raw.type)
            if (former) {
                const plan = planGraphVerb(graph, { ...raw, type: former.type, params: former.fold.params({ ...(raw.params ?? {}) }) }, opts)
                if (!plan.ok) return plan
                const ports = Object.entries(former.fold.ports ?? {}).map(([was, now]) => `${was} is ${now}`).join(", ")
                const note = `"${raw.type}" was folded into "${former.type}" (${registry.get(former.type)!.displayName}): added that; ` +
                    `name "${former.type}" from now on${ports ? ` (its ports: ${ports})` : ""}`
                return { ...plan, warnings: [...(plan.warnings ?? []), note] }
            }
            if (!registry.get(raw.type)) return { ok: false, error: `Failed to add node of type "${raw.type}"` }
            const refused = agentAddNodeRefusal(raw.type, raw.params)
            if (refused) return { ok: false, error: refused }
            // The factory the board uses: node-prefixed port ids, directive
            // and portSlot manifests, content-based min size. Nothing asks
            // it to start: an agent's Terminal or Webpage waits for the
            // person's click (only the person's add asks it, #1384).
            const { position } = raw
            const node = createGraphNode({ type: raw.type, x: position?.x ?? 0, y: position?.y ?? 0, params: raw.params, label: raw.label })
            const moved = position ? placeClear(graph, node) : placeUnpositionedNode(graph, node, opts.placementView)
            const hasCode = !!raw.params && "code" in raw.params
            return {
                ok: true,
                actions: [{ type: "addNode", node }, ...(hasCode && isCodeSourceNode(raw.type) ? [syncPress(node.id, raw.type)] : [])],
                id: node.id,
                rect: { x: node.x, y: node.y, width: node.width ?? NODE_WIDTH, height: node.height ?? NODE_HEIGHT },
                ...(moved ? { warnings: [moved] } : {}),
                ...(hasCode ? { codeNodeId: node.id } : {}),
            }
        }
        case "removeNodes": {
            const known = knownIds(raw.nodeIds, graph.nodes)
            if (known.length === 0) return { ok: false, error: NO_MATCHING_NODES }
            // A managed satellite goes only with the node that manages it,
            // as on the board (useGraphDeletion).
            const deletable = deletableNodeIds(graph.nodes, raw.nodeIds)
            const kept = known.filter(id => !deletable.includes(id))
            const note = kept.length > 0
                ? `Managed nodes go only with the node that manages them; include it to delete: ${kept.map(id => JSON.stringify(id)).join(", ")}`
                : ""
            if (kept.length === known.length) return { ok: false, error: note }
            return { ok: true, actions: [{ type: "removeNodes", nodeIds: deletable }], ...(note ? { warnings: [`${note} (skipped)`] } : {}) }
        }
        case "moveNodes": {
            // Absolute positions as deltas from where each node is now. The
            // interim flag on all but the last collapses the moves into one
            // undo step on the live level (useGraphActions -> useGraphHistory).
            const at = new Map(graph.nodes.map(n => [n.id, { x: n.x, y: n.y }]))
            const moves: Array<{ nodeId: string; dx: number; dy: number }> = []
            for (const p of raw.positions) {
                const cur = at.get(p.nodeId)
                if (!cur) continue
                moves.push({ nodeId: p.nodeId, dx: p.x - cur.x, dy: p.y - cur.y })
                at.set(p.nodeId, { x: p.x, y: p.y })
            }
            if (moves.length === 0) return { ok: false, error: "No matching nodes (check positions[].nodeId against the graph resource)" }
            return {
                ok: true,
                actions: moves.map((m, i) => ({ type: "moveNodes", nodeIds: [m.nodeId], dx: m.dx, dy: m.dy, interim: i < moves.length - 1 })),
            }
        }
        case "setParams": {
            const node = graph.nodes.find(n => n.id === raw.nodeId)
            if (!node) return { ok: false, error: `Node not found: ${raw.nodeId}` }
            // A write that would report success but cannot work is refused
            // whole, before any key lands.
            const write = agentParamWrite(node, raw.params)
            if (!write.ok) return { ok: false, error: write.error }
            // A growing count (Multi-Blend's layerCount, Switch's
            // inputCount: dropdowns before port review B6) follows the
            // wires: a write to it is ignored, and the rest of the call lands.
            const counts = growingInputSpecs(getNodeRegistry().get(node.type)?.capabilities?.growingInputs).filter(s => s.param in write.params)
            const countNote = counts.map(growingCountIgnored)
            if (countNote.length > 0) {
                const rest = { ...write.params }
                for (const s of counts) delete rest[s.param]
                if (Object.keys(rest).length === 0) return { ok: true, actions: [], warnings: countNote }
                write.params = rest
            }
            // Param KEYS are not validated: directive-driven nodes carry
            // params no schema declares. interim on all but the last key
            // collapses the write into one undo step.
            const entries = Object.entries(write.params)
            const hasCode = "code" in write.params
            return {
                ok: true,
                actions: [
                    ...entries.map(([key, value], i): NodeGraphAction => ({ type: "paramChange", nodeId: raw.nodeId, paramKey: key, value, interim: i < entries.length - 1 })),
                    ...(hasCode && isCodeSourceNode(node.type) ? [syncPress(raw.nodeId, node.type)] : []),
                ],
                ...(hasCode ? { codeNodeId: raw.nodeId } : {}),
                ...(countNote.length > 0 ? { warnings: countNote } : {}),
            }
        }
        case "addConnection": {
            // Port ids resolve tolerantly: the node's own id (node-prefixed,
            // "n1-out-image") or the catalog short form ("out-image"), like
            // the engine's Pipeline::GetNodeOutput. An id a renamed port had
            // (PortDefinition.formerIds) reaches it. The wire stores the
            // resolved ids.
            const fromNode = graph.nodes.find(n => n.id === raw.fromNode)
            const toNode = graph.nodes.find(n => n.id === raw.toNode)
            const fromPortId = fromNode ? nodePortId(fromNode, raw.fromPort) : raw.fromPort
            const toPortId = toNode ? nodePortId(toNode, raw.toPort) : raw.toPort
            const fromPort = fromNode?.outputs.find(p => p.id === fromPortId || p.id === `${raw.fromNode}-${fromPortId}`)
            const toPort = toNode?.inputs.find(p => p.id === toPortId || p.id === `${raw.toNode}-${toPortId}`)
            if (toNode && !toPort) {
                const beyond = growingInputsRefusal(toNode.type, raw.toPort)
                if (beyond) return { ok: false, error: beyond }
            }
            if (fromNode && !fromPort && raw.fromNode !== raw.toNode) return { ok: false, error: noSuchPort(fromNode, "output", raw.fromPort) }
            if (toNode && !toPort && raw.fromNode !== raw.toNode) return { ok: false, error: noSuchPort(toNode, "input", raw.toPort) }
            if (!fromNode || !toNode || !fromPort || !toPort || raw.fromNode === raw.toNode) {
                return { ok: false, error: CONNECTION_FAILED }
            }
            // Growing inputs (capabilities.growingInputs): the board shows one
            // spare and a drag reaches only that, but a script or an agent
            // may name any input up to the most. The reducer grows the count
            // in the wire's own step (applyGraphAction), on both paths.
            const grown = growingInputsChangeOf(toNode, [...graph.connections, { toNodeId: toNode.id, toPortId: toPort.id }])
            const wiredTo = grown.length > 0 ? { ...toNode, params: { ...toNode.params, ...Object.fromEntries(grown.map(g => [g.param, g.value])) } } : toNode
            // Types as the wires resolve them: a filter fed a video carries
            // video on, and must not reach a consumer that takes only images (#1060).
            const ends = { fromNodeId: raw.fromNode, fromPortId: fromPort.id, toNodeId: raw.toNode, toPortId: toPort.id }
            const typeError = wireTypeError(graph.nodes, graph.connections, ends, wireRules)
                ?? compositeWireCheck(graph.nodes, graph.connections, followsInput)(ends)
            if (typeError) return { ok: false, error: `${CONNECTION_FAILED}: ${typeError}` }
            // The board's rules the native validator does not model, as a
            // wire drag applies them (useConnectionDrag).
            if (!isWirablePort(fromNode, fromPort, true, graph.connections) || !isWirablePort(wiredTo, toPort, false, graph.connections)) {
                return {
                    ok: false,
                    error: "Connection refused: the board does not wire that port (an instance's input, a port hidden by its node's settings, " +
                        "a Video Timeline media port, which takes clips dropped on the timeline, or an input held by a managed wire)",
                }
            }
            const validation = canConnect(
                { nodeId: raw.fromNode, portId: fromPort.id, isOutput: true },
                { nodeId: raw.toNode, portId: toPort.id, isOutput: false },
                graph.connections,
            )
            const cycle = opts.wouldCreateCycle ?? ((f: string, t: string) => wouldCreateCycle(f, t, graph.connections))
            if (!validation.valid || cycle(raw.fromNode, raw.toNode)) return { ok: false, error: CONNECTION_FAILED }
            const connection = {
                id: opts.connectionId(raw.fromNode, fromPort.id, raw.toNode, toPort.id),
                fromNodeId: raw.fromNode, fromPortId: fromPort.id,
                toNodeId: raw.toNode, toPortId: toPort.id,
            }
            // A Mesh wears one Skeleton: a wire into a second moves it, as a board drop does.
            const moved = skeletonWiresMoved(graph.connections, connection).map(c => c.id)
            // A wire into an occupied input replaces the old one atomically
            // (one undo step, no transient missing-input state).
            return {
                ok: true,
                actions: [
                    ...(moved.length > 0 ? [{ type: "removeConnections", connectionIds: moved } as NodeGraphAction] : []),
                    validation.replacesConnectionId
                        ? { type: "replaceConnection", removeConnectionId: validation.replacesConnectionId, connection }
                        : { type: "addConnection", connection },
                ],
                id: connection.id,
            }
        }
        case "removeConnections": {
            const known = knownIds(raw.connectionIds, graph.connections)
            if (known.length === 0) return { ok: false, error: NO_MATCHING_CONNECTIONS }
            // Managed wires are the app's, as on the board; a managed
            // in-video wire into a Video Timeline takes its clips with it.
            const { connectionIds, clipStrips } = removableConnections(graph.nodes, graph.connections, raw.connectionIds)
            const kept = known.filter(id => !connectionIds.includes(id))
            const note = kept.length > 0
                ? `Managed wires belong to the app (subgraph boundaries, timeline clips) and stay: ${kept.map(id => JSON.stringify(id)).join(", ")}`
                : ""
            if (connectionIds.length === 0) return { ok: false, error: note }
            return {
                ok: true,
                actions: [
                    ...clipStrips.map((s): NodeGraphAction => ({ type: "paramChange", nodeId: s.timelineId, paramKey: "tracks", value: s.tracks, previousValue: s.previousTracks, interim: false })),
                    { type: "removeConnections", connectionIds },
                ],
                ...(note ? { warnings: [`${note} (skipped)`] } : {}),
            }
        }
        case "setHidden": {
            if (knownIds(raw.nodeIds, graph.nodes).length === 0) return { ok: false, error: NO_MATCHING_NODES }
            return { ok: true, actions: [{ type: "setNodeHidden", nodeIds: raw.nodeIds, hidden: raw.hidden }] }
        }
        case "setExported": {
            // The badge on a node's title: on, its document's library lists
            // it (brushes in the picker, subgraphs and images under Library),
            // and a saved file in the user library shows it in every project.
            const ids = knownIds(raw.nodeIds, graph.nodes)
            if (ids.length === 0) return { ok: false, error: NO_MATCHING_NODES }
            const without = graph.nodes.filter(n => ids.includes(n.id) && !hasExportBadge(n.type))
            if (without.length > 0) {
                return { ok: false, error: `${without.map(n => `${n.id} (${n.type})`).join(", ")} has no export badge. Images, text, numbers, colors, brushes, subgraphs and code nodes have one. Nothing was changed.` }
            }
            return { ok: true, actions: [{ type: "setNodeExported", nodeIds: ids, exported: raw.exported }] }
        }
        case "renameNode": {
            // A missing or empty label must fail, not write `label: undefined`
            // (which wipes the node's label).
            const node = graph.nodes.find(n => n.id === raw.nodeId)
            if (!node || typeof raw.label !== "string" || raw.label.length === 0) {
                return { ok: false, error: "Node not found, or `label` missing/empty" }
            }
            return { ok: true, actions: [{ type: "renameNode", nodeId: raw.nodeId, label: raw.label, previousLabel: node.label }] }
        }
        case "resizeNode": {
            // Only userSized nodes grow resize handles on the board; sizes
            // clamp to the content minimum. NaN would dispatch NaN geometry.
            const node = graph.nodes.find(n => n.id === raw.nodeId)
            const def = node ? registry.get(node.type) : undefined
            if (!node || !Number.isFinite(raw.width) || !Number.isFinite(raw.height) || !def?.capabilities?.userSized) {
                return { ok: false, error: "Node not found, not user-sizable, or width/height not numbers" }
            }
            const min = calculateNodeMinSize(node.type, node.params, node.minimal === true)
            return {
                ok: true,
                actions: [{
                    type: "resizeNode", nodeId: raw.nodeId, interim: false,
                    width: Math.max(min.width, Math.round(raw.width)),
                    height: Math.max(min.height, Math.round(raw.height)),
                }],
            }
        }
        case "convertToSubgraph":
        case "exportOpenPorts": {
            // The pure function behind Cmd+G / Cmd+Shift+G. The live level runs
            // the board's own command instead (the bridge), which also keeps
            // annotations and selects the wrapper.
            const { graph: next, result } = applySubgraphVerb(graph, raw.action, raw.nodeIds)
            if (!result.ok) return { ok: false, error: result.error }
            return {
                ok: true,
                actions: [{ type: "setGraph", graph: next, label: raw.action === "convertToSubgraph" ? "Convert to Subgraph" : "Export Open Ports" }],
                ...(raw.action === "convertToSubgraph" ? { id: result.ids[0] } : { ids: result.ids }),
                ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
            }
        }
    }
}

/** Apply a plan's actions to a level: the board's reducer, plus the code
 *  sync the app runs for a syncManifest press (useGraphPipelineSync). */
function applyPlan(graph: Graph, actions: readonly NodeGraphAction[]): Graph {
    let g = graph
    for (const a of actions) {
        if (a.type === "nodeButtonPress" && a.buttonKey === "syncManifest") {
            const r = syncCodeSourceNode(g.nodes, g.connections, a.nodeId)
            if (r.changed) g = { ...g, nodes: r.nodes, connections: r.connections }
        } else {
            g = applyGraphAction(g, a)
        }
    }
    return g
}

/** After a `code` write on a script node: the compile/directive error (null
 *  = clean) and the rebuilt directive ports. Undefined for any other node. */
function codeSyncOf(graph: Graph, nodeId: string): StoredActionRow["codeSync"] {
    const node = graph.nodes.find(n => n.id === nodeId)
    if (!node || !isCodeSourceNode(node.type)) return undefined
    const err = (node.params as Record<string, unknown> | undefined)?._error
    return {
        error: typeof err === "string" && err.length > 0 ? err : null,
        inputs: node.inputs.map(p => ({ id: p.id, name: p.name, type: String(p.type) })),
        outputs: node.outputs.map(p => ({ id: p.id, name: p.name, type: String(p.type) })),
    }
}

/** A successful plan's row, read against the level after it applied. */
export function planRow(action: string, plan: Extract<VerbPlan, { ok: true }>, after: Graph): GraphVerbRow {
    const codeSync = plan.codeNodeId ? codeSyncOf(after, plan.codeNodeId) : undefined
    return {
        action, success: true,
        ...(plan.id !== undefined ? { id: plan.id } : {}),
        ...(plan.ids ? { ids: plan.ids } : {}),
        ...(plan.warnings ? { warnings: plan.warnings } : {}),
        ...(plan.rect ? { rect: plan.rect } : {}),
        ...(codeSync ? { codeSync } : {}),
    }
}

/** True when a verb's created id is what a later `$N` names: a node. */
export function createsReferable(action: string): boolean {
    return action === "addNode" || action === "convertToSubgraph"
}

/**
 * Resolve forward references in a batch action: "$N" names the id the Nth
 * action created. Shared by the live graph_action loop (tools.ts) and the
 * stored-graph batch applier below.
 */
export function resolveBatchRefs(value: unknown, createdIds: Map<number, string>): unknown {
    if (typeof value === "string" && value.startsWith("$")) {
        const index = parseInt(value.slice(1), 10)
        if (!isNaN(index)) {
            const resolved = createdIds.get(index)
            if (resolved) return resolved
            throw new Error(`Forward reference ${value} has not been created yet`)
        }
    }
    if (Array.isArray(value)) {
        return value.map(v => resolveBatchRefs(v, createdIds))
    }
    if (value !== null && typeof value === "object") {
        const result: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            result[k] = resolveBatchRefs(v, createdIds)
        }
        return result
    }
    return value
}

/** Apply `actions` in order to a stored interior: per-action rows, the
 *  edited interior, and whether anything changed (nothing to commit
 *  otherwise). */
export function applyActionsToInterior(
    graph: Graph,
    actions: readonly GraphMutationAction[],
): { interior: Graph; rows: StoredActionRow[]; mutated: boolean } {
    let interior = graph
    const createdIds = new Map<number, string>()
    const rows: StoredActionRow[] = []
    let mutated = false
    // Deterministic endpoint ids, matching resolveStoredInterior.
    const opts: PlanOptions = { connectionId: (f, fp, t, tp) => `sconn-${f}:${fp}->${t}:${tp}` }
    for (let i = 0; i < actions.length; i++) {
        try {
            const raw = resolveBatchRefs(actions[i], createdIds) as GraphMutationAction
            const shapeError = validateActionShape(raw as unknown as Record<string, unknown>)
            if (shapeError) {
                rows.push({ index: i, action: (raw as { action?: string }).action ?? "unknown", success: false, error: shapeError })
                continue
            }
            if (!isGraphVerb(raw)) {
                rows.push({
                    index: i, action: raw.action, success: false,
                    error: "Not supported in a stored (non-live) graph. View/async actions (triggerButton, zoomToFit, setSelection, duplicateNodes) and layerAction need the user's current level.",
                })
                continue
            }
            const plan = planGraphVerb(interior, raw, opts)
            if (!plan.ok) {
                rows.push({ index: i, action: raw.action, success: false, error: plan.error })
                continue
            }
            interior = applyPlan(interior, plan.actions)
            mutated = mutated || plan.actions.length > 0
            if (plan.id !== undefined && createsReferable(raw.action)) createdIds.set(i, plan.id)
            rows.push({ index: i, ...planRow(raw.action, plan, interior) })
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            rows.push({ index: i, action: (actions[i] as { action?: string })?.action ?? "unknown", success: false, error: msg })
        }
    }
    return { interior, rows, mutated }
}
