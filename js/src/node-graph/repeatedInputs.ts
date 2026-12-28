// A node's repeated inputs (NodeCapabilities.repeatedInputs: the Mesh's 32
// Materials): hover and selection bring out the first `shown`; a later one is
// QUIET, drawn only while a wire on show ends at it or one that fits is dragged.
// Which ports draw (NodePortCircles), where they stand (usePortPositions,
// nodeFactory) and which take a release (useNodeGraphPointerHandlers) all ask here.

import { isSamePortId, toLocalPortId } from "../graph-model"
import type { Port } from "../graph-model"
import { nodeRegistry } from "../nodes"

type WireEnd = { toNodeId: string; toPortId: string }

/** Past its family's `shown`: hover and selection alone do not draw it. */
export function isQuietInput(node: { id: string; type: string }, portId: string): boolean {
    const family = nodeRegistry.get(node.type)?.capabilities?.repeatedInputs
    return !!family && family.ids.indexOf(toLocalPortId(node.id, portId)) >= family.shown
}

/** One side's ports split for layout: `placed` are centred on the edge, and
 *  the quiet unwired ones stand below them, so a wire drag that brings those
 *  out moves no port and no wire. `connections`: the wires the board draws. */
export function splitQuietPorts(
    node: { id: string; type: string },
    ports: Port[],
    connections: ReadonlyArray<WireEnd>,
): { placed: Port[]; quiet: Port[] } {
    if (!nodeRegistry.get(node.type)?.capabilities?.repeatedInputs) return { placed: ports, quiet: [] }
    const wires = connections.filter(c => c.toNodeId === node.id)
    const placed: Port[] = []
    const quiet: Port[] = []
    for (const p of ports) {
        const unwired = isQuietInput(node, p.id) && !wires.some(c => isSamePortId(node.id, c.toPortId, p.id))
        ;(unwired ? quiet : placed).push(p)
    }
    return { placed, quiet }
}
