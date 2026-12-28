// The node types the Omni menu lists for an Alt-released wire: one VISIBLE
// port at default params type-compatible in the wire's direction. The same
// test the spawn picks its port with (useDefaultNodeSpawn), so a listed node
// always wires.

import { createGraphNode } from "./nodeFactory"
import { isPortVisibleForParams, portTakesType, portTakerOf } from "../graph-model"
import type { PortType } from "../graph-model"
import { getNodeRegistry, wireRules } from "../nodes"

export interface WireEnd {
    portType: PortType
    /** The new node's input takes it. */
    sourceIsOutput: boolean
    /** The type of the node the wire was dragged from: for a drag back from
     *  an input, what that input lets in (a Scene's object takes a Character). */
    nodeType?: string
}

export function nodeTypesCompatibleWithWire(wire: WireEnd): Set<string> {
    const out = new Set<string>()
    for (const def of getNodeRegistry().getAll()) {
        if (def.internal || def.placeholder) continue
        const node = createGraphNode({ type: def.type, x: 0, y: 0 })
        const params = node.params as Record<string, unknown> | undefined
        const ports = wire.sourceIsOutput ? node.inputs : node.outputs
        const fits = ports.some(p =>
            isPortVisibleForParams(p, params) &&
            (wire.sourceIsOutput
                ? portTakesType(wire.portType, p.type, portTakerOf(wireRules, def.type))
                : portTakesType(p.type, wire.portType, portTakerOf(wireRules, wire.nodeType ?? ""))))
        if (fits) out.add(def.type)
    }
    return out
}
