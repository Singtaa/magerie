// A node type is exportable as a primitive port when its definition provides
// `getExportablePortInfo(params)`. This classifies each exported node as
// board INPUT / OUTPUT / ignored from its connection state, for the subgraph
// executor and the port-manifest builder. Capability-driven, not a type list,
// so new domains register their own primitives without touching board code.
//
// Lives in nodes/ (it reads definitions via the registry); board/ re-exports
// it, avoiding a nodes→board value import.

import type { ExportablePortInfo, ExportClassification } from "./types"
import { getNodeRegistry } from "./registry"

export type { ExportablePortInfo as PrimitivePortInfo }

interface NodeShape {
    id: string
    type: string
    params?: Record<string, unknown>
}

interface ConnectionShape {
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
}

export function isExportablePrimitive(nodeType: string): boolean {
    const def = getNodeRegistry().get(nodeType)
    return !!def?.getExportablePortInfo
}

/** Null when not exportable or the definition declines for these params. */
export function getPrimitivePortInfo(node: NodeShape): ExportablePortInfo | null {
    const def = getNodeRegistry().get(node.type)
    if (!def?.getExportablePortInfo) return null
    return def.getExportablePortInfo((node.params ?? {}) as never) ?? null
}

/**
 * - input port disconnected + output port connected → "input" (external value flows in, overrides param)
 * - input port connected + output port disconnected → "output" (internal value flows out)
 * - both connected OR neither connected → "ignored" (treat as a normal internal node)
 */
export function classifyExportedPrimitive(
    node: NodeShape & { exported?: boolean },
    connections: readonly ConnectionShape[],
): ExportClassification {
    if (!node.exported) return "ignored"

    const portInfo = getPrimitivePortInfo(node)
    if (!portInfo) return "ignored"

    const fullInputPortId = `${node.id}-${portInfo.inputPortId}`
    const fullOutputPortId = `${node.id}-${portInfo.outputPortId}`

    const hasInputConnection = connections.some(c =>
        c.toNodeId === node.id &&
        (c.toPortId === portInfo.inputPortId || c.toPortId === fullInputPortId)
    )

    const hasOutputConnection = connections.some(c =>
        c.fromNodeId === node.id &&
        (c.fromPortId === portInfo.outputPortId || c.fromPortId === fullOutputPortId)
    )

    // A locked Image ignores upstream (its canvas is frozen), so a board INPUT
    // would be silently discarded. Exposing it as an OUTPUT is still allowed.
    if (node.type === "image" && (node.params?.locked as boolean | undefined)) {
        if (!hasInputConnection && hasOutputConnection) return "ignored"
    }

    if (!hasInputConnection && hasOutputConnection) return "input"
    if (hasInputConnection && !hasOutputConnection) return "output"
    return "ignored"
}
