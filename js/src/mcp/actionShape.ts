// graph_action's per-action shape contract: the keys each action takes, the
// fields it requires, and the "did you mean" for a common wrong name. Runs
// before any handler reads a field, so a malformed action fails with the shape
// to send rather than a TypeError from deep in the context. Shared by the live
// loop (tools.ts) and the stored-graph applier (createContext.ts).

/** Allowed keys per action type. Agents are untyped JSON callers, and a
 *  misplaced key can HALF-succeed silently: `{ action: "addNode", type:
 *  "javascript", position, code }` creates the node with DEFAULT code and drops
 *  the top-level `code` (it belongs in `params.code`). Unknown keys must fail. */
const ACTION_KEYS: Record<string, readonly string[]> = {
    addNode: ["type", "position", "params", "label"],
    removeNodes: ["nodeIds"],
    moveNodes: ["positions"],
    setParams: ["nodeId", "params"],
    addConnection: ["fromNode", "fromPort", "toNode", "toPort"],
    removeConnections: ["connectionIds"],
    setHidden: ["nodeIds", "hidden"],
    setExported: ["nodeIds", "exported"],
    triggerButton: ["nodeId", "buttonKey", "awaitCompletion", "timeoutSec", "args"],
    zoomToFit: ["nodeIds"],
    renameNode: ["nodeId", "label"],
    resizeNode: ["nodeId", "width", "height"],
    duplicateNodes: ["nodeIds", "offset"],
    setSelection: ["nodeIds"],
    convertToSubgraph: ["nodeIds"],
    exportOpenPorts: ["nodeIds"],
    layerAction: ["nodeId", "op"],
}

/** Names agents reach for instead of the real field (`nodeType` for addNode's
 *  `type`), per real field. A suggestion fires only when the real field is one
 *  this action takes, so `name` points at `label` on renameNode and nowhere
 *  else. */
const FIELD_ALIASES: Record<string, readonly string[]> = {
    type: ["nodeType", "node_type", "kind"],
    position: ["pos", "location"],
    nodeId: ["id", "node", "node_id", "nodeID"],
    nodeIds: ["ids", "nodes", "node_ids"],
    params: ["parameters", "values", "settings"],
    fromNode: ["from", "source", "sourceNode", "from_node"],
    toNode: ["to", "target", "targetNode", "to_node"],
    fromPort: ["sourcePort", "outPort", "from_port"],
    toPort: ["targetPort", "inPort", "to_port"],
    label: ["name", "title"],
}

/** The shape a numeric position must have, quoted verbatim in the error. */
const POSITION_SHAPE = '"position": { "x": <number>, "y": <number> }'
/** moveNodes' positions, likewise. A coordinate that is not a finite number
 *  moved the node to NaN, and every render then threw (#913). */
const POSITIONS_SHAPE = '"positions": [{ "nodeId": "<id>", "x": <number>, "y": <number> }]'

function isPoint(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false
    const p = value as { x?: unknown; y?: unknown }
    return typeof p.x === "number" && Number.isFinite(p.x) && typeof p.y === "number" && Number.isFinite(p.y)
}

/** An error message when the action carries keys its type doesn't accept (or
 *  is an unknown type), an addNode lacks its required fields, or a coordinate
 *  is not a finite number; else null. */
export function validateActionShape(action: Record<string, unknown>): string | null {
    const type = action.action as string | undefined
    const allowed = type !== undefined ? ACTION_KEYS[type] : undefined
    if (!allowed) return `Unknown action type "${String(type)}"`
    const unknown = Object.keys(action).filter(k => k !== "action" && !allowed.includes(k))
    if (unknown.length > 0) {
        const suggestions = unknown
            .map(k => {
                const real = allowed.find(a => FIELD_ALIASES[a]?.includes(k))
                return real ? `"${k}": did you mean "${real}"?` : null
            })
            .filter((x): x is string => x !== null)
        const hint = type === "addNode" && unknown.includes("code")
            ? ' (node params like "code" belong inside `params`: { action: "addNode", ..., params: { code } })'
            : type === "addNode" && (unknown.includes("x") || unknown.includes("y"))
                ? ` (coordinates belong inside \`position\`: { ${POSITION_SHAPE} })`
                : suggestions.length > 0 ? ` (${suggestions.join("; ")})` : ""
        return `Unknown key(s) [${unknown.join(", ")}] on "${type}" - allowed: [${allowed.join(", ")}]${hint}`
    }
    if (type === "triggerButton" && action.args !== undefined &&
        (action.args === null || typeof action.args !== "object" || Array.isArray(action.args))) {
        return 'triggerButton "args" must be an object, e.g. "args": { "path": "/Users/me/out.json" }'
    }
    if ((type === "convertToSubgraph" || type === "exportOpenPorts") &&
        (!Array.isArray(action.nodeIds) || action.nodeIds.length === 0 || action.nodeIds.some(id => typeof id !== "string"))) {
        return `${type} needs "nodeIds": a non-empty array of node ids, e.g. "nodeIds": ["$0", "$1"]`
    }
    if (type === "layerAction" && (typeof action.nodeId !== "string" || !action.op || typeof action.op !== "object" || Array.isArray(action.op))) {
        return 'layerAction needs "nodeId" (an Image node) and "op": the board\'s own layer action, e.g. { "type": "setBlendMode", "layerId": "<id>", "blendMode": "multiply" }'
    }
    if (type === "setExported" && (typeof action.exported !== "boolean" || !Array.isArray(action.nodeIds))) {
        return 'setExported needs "nodeIds": [<ids>] and "exported": true or false'
    }
    if (type === "moveNodes") {
        const positions = action.positions
        if (!Array.isArray(positions) || positions.length === 0) return `moveNodes needs ${POSITIONS_SHAPE} (absolute board coordinates)`
        const bad = positions.findIndex(p => !isPoint(p) || typeof (p as { nodeId?: unknown }).nodeId !== "string")
        if (bad >= 0) return `moveNodes needs ${POSITIONS_SHAPE}: positions[${bad}] is ${JSON.stringify(positions[bad])?.slice(0, 120)}`
    }
    if (type === "duplicateNodes" && action.offset !== undefined && !isPoint(action.offset)) {
        return 'duplicateNodes "offset" must be { "x": <number>, "y": <number> } (board units), or left out for the default'
    }
    if (type === "addNode") {
        if (typeof action.type !== "string" || action.type === "") {
            return 'addNode needs "type": a node type id from search_nodes, e.g. "noise"'
        }
        if (action.position !== undefined && !isPoint(action.position)) {
            return `addNode takes ${POSITION_SHAPE} (board coordinates), or omit position for automatic placement`
        }
    }
    return null
}
