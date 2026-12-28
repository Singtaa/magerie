// Saved wires that name a port by an id it had before a rename
// (PortDefinition.formerIds) move to its id now, on each load path: a
// document level and the sidecars inside it (mage-format/convert.ts), and a
// package (nodePackage/package.ts: the clipboard, a dropped or library
// package). It runs before the wire-aware param migration, which finds wires
// by the ports' ids now.

import type { NodeRegistryReader } from "../node-types"
import { currentPortId } from "../graph-model"

type Ports = ReadonlyArray<{ id: string; formerIds?: readonly string[] }>

/** Rewrites, in place, each wire end at this level that names a port by a
 *  former id. A wire keeps the form it was saved in (bare or node-prefixed).
 *  Returns how many ends moved. */
export function renameFormerPortIds(
    nodes: ReadonlyArray<Record<string, unknown>>,
    connections: Array<Record<string, unknown>>,
    registry: NodeRegistryReader,
): number {
    // Only nodes whose type renamed a port: most loads touch no wire.
    const renamedPorts = new Map<string, { inputs: Ports; outputs: Ports }>()
    for (const node of nodes) {
        const ports = registry.get(String(node.type))?.ports
        const inputs = ports?.inputs ?? []
        const outputs = ports?.outputs ?? []
        if (inputs.some(p => p.formerIds?.length) || outputs.some(p => p.formerIds?.length)) {
            renamedPorts.set(String(node.id), { inputs, outputs })
        }
    }
    if (renamedPorts.size === 0) return 0
    let moved = 0
    for (const c of connections) {
        const from = renamedPorts.get(String(c.fromNodeId))
        if (from && typeof c.fromPortId === "string") {
            const now = currentPortId(String(c.fromNodeId), c.fromPortId, from.outputs)
            if (now !== c.fromPortId) { c.fromPortId = now; moved++ }
        }
        const to = renamedPorts.get(String(c.toNodeId))
        if (to && typeof c.toPortId === "string") {
            const now = currentPortId(String(c.toNodeId), c.toPortId, to.inputs)
            if (now !== c.toPortId) { c.toPortId = now; moved++ }
        }
    }
    return moved
}
