// A node's `migrateParams` rewrites SAVED values when a param's meaning
// changes (Shape's Angle became the sweep; Tile's offsets changed
// direction). A wired param ignores its saved value (the aligned input port,
// declared or the synthesized `in-param-<key>`, feeds it), so an old board
// with a wired Rotation would silently come out turned.
//
// As Blender's versioning does, the loader inserts visible, labelled Math
// nodes on each such wire (360 - x, x + 180, -x). The definition decides what
// to convert (`migrateWiredParams`); this finds the wires and inserts the
// nodes, for three stored graph shapes:
//   - "document": top-level document nodes (x, y on the node; wires with ids)
//   - "stored":   subgraph sidecars (geometry in the sidecar's `layout` map)
//   - "package":  node packages (paste, library drops)

import type { NodeRegistryReader, WireConverterStep } from "../node-types"
import { generateNodeId, generateConnectionId, toLocalPortId } from "../graph-model"

export interface WiredMigrationLevel {
    nodes: Array<Record<string, unknown>>
    connections: Array<Record<string, unknown>>
    /** Stored sidecars keep node geometry here instead of on the node. */
    layout?: Record<string, { x: number; y: number }>
}

export type WiredMigrationShape = "document" | "stored" | "package"

/** Collected while params migrate; inserted once the whole level is visited. */
export interface PendingWireConverters {
    nodeId: string
    convert: Record<string, WireConverterStep[]>
}

type Definition = NonNullable<ReturnType<NodeRegistryReader["get"]>>

/** Board units: DX between converters, DY between wires on one node. */
const CONVERTER_DX = 200
const CONVERTER_DY = 120

function portToParam(def: Definition): Map<string, string> {
    const map = new Map<string, string>()
    for (const p of def.ports?.inputs ?? []) {
        if (p.alignWithParam) map.set(p.id, p.alignWithParam)
    }
    return map
}

function wiredParamKeys(def: Definition, nodeId: string, connections: ReadonlyArray<Record<string, unknown>>): Set<string> {
    const params = portToParam(def)
    const wired = new Set<string>()
    for (const c of connections) {
        if (c.toNodeId !== nodeId) continue
        const key = params.get(toLocalPortId(nodeId, String(c.toPortId)))
        if (key) wired.add(key)
    }
    return wired
}

/** Call after `migrateParams` with its result. Returns the params to keep and
 *  queues this node's converters on `pending`. */
export function migrateWiredNode(
    def: Definition,
    fromVersion: number,
    nodeId: string,
    oldParams: Record<string, unknown>,
    migratedParams: Record<string, unknown>,
    connections: ReadonlyArray<Record<string, unknown>>,
    pending: PendingWireConverters[],
): Record<string, unknown> {
    if (!def.migrateWiredParams) return migratedParams
    const wired = wiredParamKeys(def, nodeId, connections)
    if (wired.size === 0) return migratedParams
    const res = def.migrateWiredParams(fromVersion, oldParams, migratedParams, wired)
    const convert: Record<string, WireConverterStep[]> = {}
    for (const [key, steps] of Object.entries(res.convert)) {
        if (wired.has(key) && steps.length > 0) convert[key] = steps
    }
    if (Object.keys(convert).length > 0) pending.push({ nodeId, convert })
    return res.params
}

function positionOf(level: WiredMigrationLevel, node: Record<string, unknown>, shape: WiredMigrationShape): { x: number; y: number } {
    if (shape === "stored") return level.layout?.[String(node.id)] ?? { x: 0, y: 0 }
    return { x: typeof node.x === "number" ? node.x : 0, y: typeof node.y === "number" ? node.y : 0 }
}

/** One Math node per step, left of the node. The original connection keeps
 *  its id and target; only its source moves to the last converter. Returns
 *  the Math node count. */
export function insertWireConverters(
    level: WiredMigrationLevel,
    pending: ReadonlyArray<PendingWireConverters>,
    registry: NodeRegistryReader,
    shape: WiredMigrationShape,
): number {
    const math = registry.get("math")
    if (!math) return 0
    const mathVersion = math.paramsVersion ?? 1
    const mathDefaults = math.getDefaultParams() as Record<string, unknown>
    let inserted = 0
    for (const { nodeId, convert } of pending) {
        const target = level.nodes.find(n => n.id === nodeId)
        const def = target ? registry.get(String(target.type)) : undefined
        if (!target || !def) continue
        const params = portToParam(def)
        const at = positionOf(level, target, shape)
        let row = 0
        for (const [key, steps] of Object.entries(convert)) {
            const wire = level.connections.find(c =>
                c.toNodeId === nodeId && params.get(toLocalPortId(nodeId, String(c.toPortId))) === key)
            if (!wire) continue
            // Keep the wire's own port-id form (runtime ids are prefixed).
            const prefixed = toLocalPortId(nodeId, String(wire.toPortId)) !== String(wire.toPortId)
            const portId = (id: string, port: string) => (prefixed ? `${id}-${port}` : port)
            let fromNodeId = String(wire.fromNodeId)
            let fromPortId = String(wire.fromPortId)
            steps.forEach((step, i) => {
                const id = generateNodeId()
                const x = at.x - CONVERTER_DX * (steps.length - i)
                const y = at.y + CONVERTER_DY * row
                const mathParams = {
                    ...mathDefaults,
                    operation: step.operation,
                    a: step.wireInto === "a" ? 0 : step.constant,
                    b: step.wireInto === "b" ? 0 : step.constant,
                }
                const node: Record<string, unknown> = { id, type: "math", label: step.label, params: mathParams, paramsVersion: mathVersion }
                if (shape === "stored") {
                    if (level.layout) level.layout[id] = { x, y }
                } else {
                    node.x = x
                    node.y = y
                }
                if (shape === "document") {
                    // The document form carries port ids; instantiation
                    // rebuilds the ports.
                    node.inputs = (math.ports?.inputs ?? []).map(p => ({ id: `${id}-${p.id}` }))
                    node.outputs = [{ id: `${id}-out-result` }]
                }
                level.nodes.push(node)
                const conn: Record<string, unknown> = {
                    fromNodeId, fromPortId,
                    toNodeId: id, toPortId: portId(id, step.wireInto === "a" ? "in-param-a" : "in-param-b"),
                }
                if (shape !== "stored" || "id" in wire) conn.id = generateConnectionId()
                level.connections.push(conn)
                fromNodeId = id
                fromPortId = portId(id, "out-result")
                inserted++
            })
            wire.fromNodeId = fromNodeId
            wire.fromPortId = fromPortId
            row++
        }
    }
    return inserted
}
