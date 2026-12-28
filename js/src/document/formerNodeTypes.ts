// Nodes saved under a type that was folded into another
// (NodeDefinition.formerTypes) load as the survivor, on each load path: a
// document level and the sidecars inside it (mage-format/convert.ts), and a
// package (nodePackage/package.ts: the clipboard, a dropped or library
// package). Their wires move to the survivor's port ids and their params map
// to the survivor's, so the node draws what it drew. Runs first: every later
// step (former port ids, the param migration, the growing-input counts)
// reads the type a node has now.

import type { NodeRegistryReader } from "../node-types"
import { toLocalPortId } from "../graph-model"

/** Rewrites, in place, each node at this level saved under a former type,
 *  and the wire ends on it (a wire keeps the form it was saved in, bare or
 *  node-prefixed). Returns the folds made, old type and new, one per node. */
export function foldFormerNodeTypes(
    nodes: ReadonlyArray<Record<string, unknown>>,
    connections: ReadonlyArray<Record<string, unknown>>,
    registry: NodeRegistryReader,
): Array<{ id: string; from: string; to: string }> {
    const folded: Array<{ id: string; from: string; to: string }> = []
    const portMaps = new Map<string, Readonly<Record<string, string>>>()
    for (const node of nodes) {
        const from = String(node.type)
        const former = registry.has(from) ? undefined : registry.formerType?.(from)
        if (!former) continue
        const def = registry.get(former.type)
        const saved = (node.params ?? {}) as Record<string, unknown>
        node.type = former.type
        node.params = { ...(def?.getDefaultParams() as Record<string, unknown> | undefined), ...former.fold.params({ ...saved }) }
        // The params are the survivor's, current: no migration runs on them.
        node.paramsVersion = def?.paramsVersion ?? 1
        // A form that carries port ids (the document's) gets the
        // survivor's, as wiredParamMigration writes a node it makes; every
        // load path rebuilds them from the definition after.
        const id = String(node.id)
        if (Array.isArray(node.inputs)) node.inputs = (def?.ports?.inputs ?? []).map(p => ({ id: `${id}-${p.id}` }))
        if (Array.isArray(node.outputs)) node.outputs = (def?.ports?.outputs ?? []).map(p => ({ id: `${id}-${p.id}` }))
        if (former.fold.ports) portMaps.set(id, former.fold.ports)
        folded.push({ id, from, to: former.type })
    }
    if (portMaps.size === 0) return folded
    const moved = (nodeId: unknown, portId: unknown): string | undefined => {
        const map = portMaps.get(String(nodeId))
        if (!map || typeof portId !== "string") return undefined
        const local = toLocalPortId(String(nodeId), portId)
        const now = map[local]
        if (now === undefined) return undefined
        return local === portId ? now : `${String(nodeId)}-${now}`
    }
    for (const c of connections) {
        const from = moved(c.fromNodeId, c.fromPortId)
        if (from !== undefined) c.fromPortId = from
        const to = moved(c.toNodeId, c.toPortId)
        if (to !== undefined) c.toPortId = to
    }
    return folded
}
