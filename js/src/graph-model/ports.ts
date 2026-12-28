// Runtime port id: "{nodeId}-{localPortId}" ("node-123-in-image"). Definitions,
// params and some stored wires use the bare local id. The one place that
// strips or re-homes the prefix. Also whether a port shows for its node's params.

import type { Connection, Port } from "./types"

/** Bare ids pass through: stored connections hold either form. */
export function toLocalPortId(nodeId: string, portId: string): string {
    const prefix = `${nodeId}-`
    return portId.startsWith(prefix) ? portId.slice(prefix.length) : portId
}

/** The board's one form of a wire end, "{nodeId}-{localPortId}", whichever
 *  form it came in: what the board's own drag stores. */
export function boardPortId(nodeId: string, portId: string): string {
    return `${nodeId}-${toLocalPortId(nodeId, portId)}`
}

/** A wire with both ends in the board's one form: the same object when they
 *  already are. A loaded document's wires are left as they were saved. */
export function inBoardForm(c: Connection): Connection {
    const fromPortId = boardPortId(c.fromNodeId, c.fromPortId)
    const toPortId = boardPortId(c.toNodeId, c.toPortId)
    return fromPortId === c.fromPortId && toPortId === c.toPortId ? c : { ...c, fromPortId, toPortId }
}

/** Either id may be prefixed or bare. */
export function isSamePortId(nodeId: string, a: string, b: string): boolean {
    return toLocalPortId(nodeId, a) === toLocalPortId(nodeId, b)
}

/** An id without the old prefix passes through. */
export function retargetPortId(portId: string, oldNodeId: string, newNodeId: string): string {
    const prefix = `${oldNodeId}-`
    return portId.startsWith(prefix) ? `${newNodeId}-${portId.slice(prefix.length)}` : portId
}

/** The id a renamed port has now, for an id a wire or a call names: `ports`
 *  are the node's definition ports, each with the `formerIds` it had. An id
 *  a port has now wins, and an id no port had passes through. Bare in, bare
 *  out; node-prefixed in, node-prefixed out. */
export function currentPortId(
    nodeId: string,
    portId: string,
    ports: ReadonlyArray<{ id: string; formerIds?: readonly string[] }>,
): string {
    const local = toLocalPortId(nodeId, portId)
    if (ports.some(p => p.id === local)) return portId
    const renamed = ports.find(p => p.formerIds?.includes(local))
    if (!renamed) return portId
    return local === portId ? renamed.id : `${nodeId}-${renamed.id}`
}

/** The id a stored hash signs a port by: its first id, the oldest of its
 *  `formerIds`, else its id now. Every id a port has had signs the same, so
 *  a rename is not an edit and a bake saved before it stays fresh
 *  (video/graphHash). An id no port has had passes through. Bare in, bare
 *  out; node-prefixed in, node-prefixed out. */
export function firstPortId(
    nodeId: string,
    portId: string,
    ports: ReadonlyArray<{ id: string; formerIds?: readonly string[] }>,
): string {
    const local = toLocalPortId(nodeId, portId)
    const first = ports.find(p => p.id === local || p.formerIds?.includes(local))?.formerIds?.[0]
    if (!first || first === local) return portId
    return local === portId ? first : `${nodeId}-${first}`
}

/** Whether `port` shows for these params (its `visibleWhen`). */
export function isPortVisibleForParams(port: Port, params: Record<string, unknown> | undefined): boolean {
    if (!port.visibleWhen) return true
    const value = params?.[port.visibleWhen.param]
    if (port.visibleWhen.min !== undefined) {
        // Select params store values as strings.
        const numValue = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
        return !isNaN(numValue) && numValue >= port.visibleWhen.min
    }
    if (port.visibleWhen.values) {
        return port.visibleWhen.values.includes(value)
    }
    return true
}
