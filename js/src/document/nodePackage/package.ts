// Runtime graph <-> portable NodePackage, with useClipboard's rules for
// instance, managed and subgraph nodes.

import type { GraphNode, Connection } from "../../graph-model"
import { runtimeGraphToSubgraph } from "../subgraphSidecar"
import type { ActionBarData } from "../types"
import { generateNodeId, generateConnectionId, retargetPortId } from "../../graph-model"
import type { NodeType } from "../nodeParams"
import { getNodeRegistry, keepsRotation } from "../../nodes"
import { generateLayerId } from "../../nodes"
import type { NodePackage, PackagedNode, PackagedConnection, PackagedSubgraph, PackagedAssetRef, ImportPackageOptions, ImportResult, PackageFromNodesOptions } from "./types"
import { NODE_PACKAGE_VERSION, MAX_FRAGMENT_NODES } from "./types"
import { walkNodeMarkers, remapNodeIdValues } from "./walk"
import { migrateWiredNode, insertWireConverters } from "../wiredParamMigration"
import { renameFormerPortIds } from "../formerPortIds"
import { foldFormerNodeTypes } from "../formerNodeTypes"
import { setGrowingInputCounts } from "../growingInputCounts"
import type { PendingWireConverters } from "../wiredParamMigration"

/**
 * Like useClipboard: only connections internal to the selection;
 * managedBy/instanceOf kept only when the referent is selected too; subgraph
 * sidecars deep-cloned. Throws past MAX_FRAGMENT_NODES.
 */
export function packageFromNodes(options: PackageFromNodesOptions): NodePackage {
    const { nodes, connections, selectedNodeIds, label } = options

    const selectedSet = selectedNodeIds instanceof Set
        ? selectedNodeIds
        : new Set(selectedNodeIds)

    const selectedNodes = nodes.filter(n => selectedSet.has(n.id))

    if (selectedNodes.length > MAX_FRAGMENT_NODES) {
        throw new Error(`NodePackage: too many nodes (${selectedNodes.length} > ${MAX_FRAGMENT_NODES})`)
    }

    const selectedIdSet = new Set(selectedNodes.map(n => n.id))

    const internalConnections = connections.filter(
        c => selectedIdSet.has(c.fromNodeId) && selectedIdSet.has(c.toNodeId)
    )

    const packagedNodes = selectedNodes.map(n => packageNode(n, selectedIdSet))
    const packagedConnections = internalConnections.map(packageConnection)

    const computedLabel = label ?? deriveLabel(selectedNodes)

    const assets = collectPackageAssets(packagedNodes, options.assetsByHash)

    return {
        version: NODE_PACKAGE_VERSION,
        kind: "fragment",
        label: computedLabel,
        nodeCount: selectedNodes.length,
        nodes: packagedNodes,
        connections: packagedConnections,
        assets,
    }
}

/** A marker whose hash is not in `assetsByHash` gets a stub entry, so the
 *  package stays self-describing. */
function collectPackageAssets(
    packagedNodes: PackagedNode[],
    assetsByHash: Map<string, PackagedAssetRef> | undefined,
): PackagedAssetRef[] {
    const seen = new Set<string>()
    const result: PackagedAssetRef[] = []

    for (const node of packagedNodes) {
        walkNodeMarkers(node, (marker) => {
            if (seen.has(marker.$asset)) return
            seen.add(marker.$asset)
            const ref = assetsByHash?.get(marker.$asset)
            if (ref) {
                result.push(ref)
            } else {
                result.push({
                    hash: marker.$asset,
                    mimeType: "application/octet-stream",
                    size: 0,
                })
            }
        })
    }

    return result
}

function deriveLabel(nodes: GraphNode[]): string {
    if (nodes.length === 1) {
        return nodes[0].label || nodes[0].type
    }
    return `${nodes.length} nodes`
}

function packageNode(node: GraphNode, selectedIdSet: Set<string>): PackagedNode {
    const def = getNodeRegistry().get(node.type)
    // Stored sidecar interiors carry the version they were saved at, so
    // importNode migrates from the right base; runtime nodes are current.
    const paramsVersion = (node as { paramsVersion?: number }).paramsVersion ?? def?.paramsVersion ?? 1

    const managedBy = node.managedBy && selectedIdSet.has(node.managedBy) ? node.managedBy : undefined
    const instanceOf = node.instanceOf && selectedIdSet.has(node.instanceOf) ? node.instanceOf : undefined

    const params = node.params ? structuredCloneOrJson(node.params) : {}

    let subgraph: PackagedSubgraph | undefined
    if (node.subgraph !== undefined) {
        const sg = structuredCloneOrJson(node.subgraph) as {
            nodes?: unknown
            connections?: unknown
            layout?: Record<string, { x: number; y: number; width?: number; height?: number; rotation?: number }>
            actionBar?: unknown
        }
        // The sidecar is the STORED form: interior geometry lives in the
        // `layout` map, so graft it on, or positions import as NaN and the
        // layout is lost. Runtime-shaped (legacy corrupted) sidecars keep their
        // own finite x/y; non-finite values clamp to 0.
        if (Array.isArray(sg.nodes) && Array.isArray(sg.connections)) {
            const layout = sg.layout ?? {}
            const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
            const sgNodes = (sg.nodes as GraphNode[]).map(n => {
                const pos = layout[n.id]
                return {
                    ...n,
                    x: finite(n.x) ? n.x : finite(pos?.x) ? pos!.x : 0,
                    y: finite(n.y) ? n.y : finite(pos?.y) ? pos!.y : 0,
                    width: n.width ?? pos?.width,
                    height: n.height ?? pos?.height,
                    rotation: n.rotation ?? pos?.rotation,
                } as GraphNode
            })
            const sgIdSet = new Set(sgNodes.map(n => n.id))
            subgraph = {
                nodes: sgNodes.map(n => packageNode(n, sgIdSet)),
                connections: (sg.connections as Connection[]).map(packageConnection),
                ...(sg.actionBar !== undefined ? { actionBar: sg.actionBar } : {}),
            }
        }
    }

    // A self-describing one-liner for consumers that don't know per-type
    // schemas. The definition's `getInlineSummary` wins.
    const summary = computeInlineSummary(node, params)

    const packaged: PackagedNode = {
        id: node.id,
        type: node.type as NodeType,
        label: node.label,
        x: node.x,
        y: node.y,
        params,
        paramsVersion,
    }

    if (node.width !== undefined) packaged.width = node.width
    if (node.height !== undefined) packaged.height = node.height
    if (node.rotation !== undefined && node.rotation !== 0) packaged.rotation = node.rotation
    if (node.hidden) packaged.hidden = true
    if (node.minimal) packaged.minimal = true
    if (node.exported) packaged.exported = true
    if (managedBy) packaged.managedBy = managedBy
    if (instanceOf) packaged.instanceOf = instanceOf
    if (subgraph) packaged.subgraph = subgraph
    if (summary) packaged.summary = summary

    return packaged
}

/** Cap on inlined text fields, so a multi-MB code paste can't blow a
 *  consumer's budget. */
const SUMMARY_TEXT_FIELD_CAP = 4096

/** Non-text values are noise when long. */
const SUMMARY_VALUE_CAP = 200

/** Shown only as a count or placeholder: huge or internal. */
const SUMMARY_BULKY_KEYS = new Set(["subgraph", "layers", "portManifest", "appearance"])

function computeInlineSummary(node: GraphNode, params: Record<string, unknown>): string {
    const def = getNodeRegistry().get(node.type)
    if (def?.getInlineSummary) {
        try {
            return def.getInlineSummary(node, params)
        } catch (err) {
            // A buggy override must not break packaging.
            console.warn(`[packageNode] getInlineSummary threw for type=${node.type}: ${(err as Error)?.message ?? err}`)
        }
    }
    return genericInlineSummary(params)
}

/** Prose and source: quoted whole (up to the cap), not cut mid-sentence at
 *  SUMMARY_VALUE_CAP. */
const SUMMARY_TEXT_KEYS = ["text", "code"] as const

/** One line. Text fields verbatim, scalars and short strings as `key=value`,
 *  large or structural values as placeholders. `_`-prefixed keys are runtime
 *  state riding on params and are skipped. */
function genericInlineSummary(params: Record<string, unknown>): string {
    const parts: string[] = []

    const isTextKey = (k: string) => (SUMMARY_TEXT_KEYS as readonly string[]).includes(k)

    for (const key of SUMMARY_TEXT_KEYS) {
        const v = params[key]
        if (typeof v !== "string") continue
        const truncated = v.length > SUMMARY_TEXT_FIELD_CAP
        const slice = v.slice(0, SUMMARY_TEXT_FIELD_CAP)
        const suffix = truncated ? " (truncated)" : ""
        parts.push(`${key}="${escapeSummaryString(slice)}"${suffix}`)
    }

    for (const [key, value] of Object.entries(params)) {
        if (isTextKey(key)) continue
        if (key.startsWith("_")) continue
        const formatted = formatSummaryValue(key, value)
        if (formatted !== null) parts.push(`${key}=${formatted}`)
    }

    return parts.length > 0 ? parts.join(", ") : "(empty)"
}

function formatSummaryValue(key: string, v: unknown): string | null {
    if (v === undefined) return null
    if (v === null) return "null"
    if (typeof v === "number" || typeof v === "boolean") return String(v)
    if (typeof v === "string") {
        if (v.length <= SUMMARY_VALUE_CAP) return JSON.stringify(v)
        const slice = v.slice(0, SUMMARY_VALUE_CAP)
        return `"${escapeSummaryString(slice)}…" (${v.length} chars)`
    }
    if (typeof v !== "object") return null
    const obj = v as Record<string, unknown>
    if ("$asset" in obj) {
        const hash = obj.$asset
        return typeof hash === "string"
            ? `<asset:${hash.slice(0, 12)}>`
            : "<asset:?>"
    }
    if (Array.isArray(v)) {
        if (v.length === 0) return "[]"
        if (SUMMARY_BULKY_KEYS.has(key)) return `[${v.length} items]`
        if (v.length <= 4 && v.every(item =>
            typeof item === "number" || typeof item === "boolean" || typeof item === "string",
        )) {
            return JSON.stringify(v)
        }
        return `[${v.length} items]`
    }
    if (SUMMARY_BULKY_KEYS.has(key)) return "{...}"
    const entries = Object.entries(obj)
    if (entries.length <= 4 && entries.every(([, val]) =>
        typeof val === "number" || typeof val === "boolean" || typeof val === "string",
    )) {
        return JSON.stringify(obj)
    }
    return "{...}"
}

/** Keeps the summary on one line inside its `key="..."`. */
function escapeSummaryString(s: string): string {
    return s
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
}

function packageConnection(c: Connection): PackagedConnection {
    const packaged: PackagedConnection = {
        id: c.id,
        fromNodeId: c.fromNodeId,
        fromPortId: c.fromPortId,
        toNodeId: c.toNodeId,
        toPortId: c.toPortId,
    }
    if (c.managed) packaged.managed = true
    return packaged
}

/** New node and layer ids, ports rebuilt from the definitions, managedBy /
 *  instanceOf remapped, params migrated. Throws on an unsupported version. */
export function importPackage(pkg: NodePackage, options: ImportPackageOptions = {}): ImportResult {
    if (pkg.version !== NODE_PACKAGE_VERSION) {
        throw new Error(`NodePackage: unsupported version ${pkg.version} (expected ${NODE_PACKAGE_VERSION})`)
    }
    pkg = migrateWiredPackageParams(withCurrentPortIds(withCurrentTypes(pkg)))

    const idMap = new Map<string, string>()
    for (const n of pkg.nodes) {
        idMap.set(n.id, generateNodeId())
    }

    let offsetX = 0
    let offsetY = 0
    if (options.dropPosition && pkg.nodes.length > 0) {
        const minX = Math.min(...pkg.nodes.map(n => n.x))
        const minY = Math.min(...pkg.nodes.map(n => n.y))
        offsetX = options.dropPosition.x - minX
        offsetY = options.dropPosition.y - minY
    }

    const layerIdMaps = new Map<string, Map<string, string>>()
    const cloneIdMap = new Map(idMap)
    const frameIds = new Map<string, string[]>()

    const newNodes: GraphNode[] = pkg.nodes.map(p => {
        const newId = idMap.get(p.id)!
        return importNode(p, newId, idMap, offsetX, offsetY, { layerIdMaps, cloneIdMap, frameIds })
    })

    const newConnections: Connection[] = pkg.connections.map(c => {
        const newFromNodeId = idMap.get(c.fromNodeId)!
        const newToNodeId = idMap.get(c.toNodeId)!
        const conn: Connection = {
            id: generateConnectionId(),
            fromNodeId: newFromNodeId,
            fromPortId: retargetPortId(c.fromPortId, c.fromNodeId, newFromNodeId),
            toNodeId: newToNodeId,
            toPortId: retargetPortId(c.toPortId, c.toNodeId, newToNodeId),
        }
        if (c.managed) conn.managed = true
        return conn
    })
    // After the param migration (importNode): counts follow the wires that came.
    setGrowingInputCounts(
        newNodes as unknown as Array<Record<string, unknown>>,
        newConnections as unknown as Array<Record<string, unknown>>,
        getNodeRegistry(),
    )

    return { nodes: newNodes, connections: newConnections, idMap, cloneIdMap, layerIdMaps, frameIds }
}

/** Nodes of a type folded into another (NodeDefinition.formerTypes) become
 *  that node, their wires and params mapped, before anything reads a type.
 *  `pkg` is not modified. */
function withCurrentTypes(pkg: NodePackage): NodePackage {
    const registry = getNodeRegistry()
    if (!pkg.nodes.some(n => !registry.has(n.type) && registry.formerType(n.type))) return pkg
    const nodes = pkg.nodes.map(n => ({ ...n }))
    const connections = pkg.connections.map(c => ({ ...c }))
    foldFormerNodeTypes(
        nodes as unknown as Array<Record<string, unknown>>,
        connections as unknown as Array<Record<string, unknown>>,
        registry,
    )
    return { ...pkg, nodes, connections }
}

/** Wires that name a renamed port by an old id (PortDefinition.formerIds)
 *  move to its id now, before the wired param migration looks them up.
 *  `pkg` is not modified. */
function withCurrentPortIds(pkg: NodePackage): NodePackage {
    const connections = pkg.connections.map(c => ({ ...c }))
    const moved = renameFormerPortIds(
        pkg.nodes as unknown as Array<Record<string, unknown>>,
        connections as unknown as Array<Record<string, unknown>>,
        getNodeRegistry(),
    )
    return moved > 0 ? { ...pkg, connections } : pkg
}

/**
 * Wires into params whose meaning a migration changed: migrate wire-aware
 * definitions HERE, with the package's wires in view, and insert the Math
 * converters before ids are regenerated (so they are remapped like any node).
 * Their params come back current, so importNode skips them. `pkg` is not
 * modified.
 */
function migrateWiredPackageParams(pkg: NodePackage): NodePackage {
    const registry = getNodeRegistry()
    const stale = pkg.nodes.some(n => {
        const def = registry.get(n.type)
        return !!def?.migrateWiredParams && n.paramsVersion < (def.paramsVersion ?? 1)
    })
    if (!stale) return pkg
    const nodes = pkg.nodes.map(n => ({ ...n }))
    const connections = pkg.connections.map(c => ({ ...c }))
    const pending: PendingWireConverters[] = []
    for (const n of nodes) {
        const def = registry.get(n.type)
        const current = def?.paramsVersion ?? 1
        if (!def?.migrateWiredParams || !def.migrateParams || n.paramsVersion >= current) continue
        const old = structuredCloneOrJson(n.params) as Record<string, unknown>
        n.params = migrateWiredNode(
            def, n.paramsVersion, n.id, old, def.migrateParams(n.paramsVersion, { ...old }),
            connections as unknown as Array<Record<string, unknown>>, pending,
        )
        n.paramsVersion = current
    }
    const level = {
        nodes: nodes as unknown as Array<Record<string, unknown>>,
        connections: connections as unknown as Array<Record<string, unknown>>,
    }
    insertWireConverters(level, pending, registry, "package")
    return { ...pkg, nodes: level.nodes as unknown as PackagedNode[], connections: level.connections as unknown as PackagedConnection[], nodeCount: level.nodes.length }
}

function importNode(
    p: PackagedNode,
    newId: string,
    idMap: Map<string, string>,
    offsetX: number,
    offsetY: number,
    clone: Pick<ImportResult, "layerIdMaps" | "cloneIdMap" | "frameIds">,
): GraphNode {
    const { layerIdMaps, cloneIdMap, frameIds } = clone
    const def = getNodeRegistry().get(p.type)

    let params: Record<string, unknown> = structuredCloneOrJson(p.params) as Record<string, unknown>
    if (def && def.migrateParams) {
        const currentVersion = def.paramsVersion ?? 1
        if (p.paramsVersion < currentVersion) {
            params = def.migrateParams(p.paramsVersion, params)
        }
    }

    if (Array.isArray(params.layers)) {
        const layerIdMap = new Map<string, string>()
        const newLayers = params.layers.map((layer: { id: string }) => {
            const newLayerId = generateLayerId()
            layerIdMap.set(layer.id, newLayerId)
            return { ...layer, id: newLayerId }
        })
        const oldActiveId = params.activeLayerId as string | undefined
        const newActiveLayerId = oldActiveId ? layerIdMap.get(oldActiveId) ?? oldActiveId : undefined
        params = { ...params, layers: newLayers, activeLayerId: newActiveLayerId }
        if (layerIdMap.size > 0) {
            layerIdMaps.set(p.id, layerIdMap)
        }
    }

    // References to other nodes of this level follow their copies.
    params = remapNodeIdValues(params, idMap)

    const frames = p.type === "flipbook" ? (params as { frames?: Array<{ id: string }> }).frames : undefined
    if (Array.isArray(frames) && frames.length > 0) frameIds.set(p.id, frames.map(fr => fr.id))

    // From the definition, not the package: ports follow the type.
    const ports = def
        ? buildPortsFromDefinition(def, newId, params)
        : { inputs: [], outputs: [] }

    const managedBy = p.managedBy ? idMap.get(p.managedBy) : undefined
    const instanceOf = p.instanceOf ? idMap.get(p.instanceOf) : undefined

    let subgraph: unknown
    if (p.subgraph) {
        const sgPkg: NodePackage = {
            version: NODE_PACKAGE_VERSION,
            kind: "fragment",
            label: "",
            nodeCount: p.subgraph.nodes.length,
            nodes: p.subgraph.nodes,
            connections: p.subgraph.connections,
            assets: [],
        }
        const sgResult = importPackage(sgPkg)
        // The inside's own renames, for the paint clone.
        for (const [from, to] of sgResult.cloneIdMap) cloneIdMap.set(from, to)
        for (const [from, layers] of sgResult.layerIdMaps) layerIdMaps.set(from, layers)
        for (const [from, frames] of sgResult.frameIds) frameIds.set(from, frames)
        // Back to the STORED form (geometry in `layout`, the Action Bar
        // reattached): runtime-shaped interiors broke entering the subgraph.
        // The bar's groups name inside nodes, which have new ids now.
        subgraph = runtimeGraphToSubgraph(
            { nodes: sgResult.nodes, connections: sgResult.connections },
            remapNodeIdValues(p.subgraph.actionBar as ActionBarData | undefined, sgResult.idMap),
        )
    }

    const node: GraphNode = {
        id: newId,
        type: p.type,
        label: p.label,
        x: p.x + offsetX,
        y: p.y + offsetY,
        inputs: ports.inputs,
        outputs: ports.outputs,
        params,
    }

    if (p.width !== undefined) node.width = p.width
    if (p.height !== undefined) node.height = p.height
    if (p.rotation !== undefined && keepsRotation(node.type)) node.rotation = p.rotation
    if (managedBy) node.managedBy = managedBy
    if (instanceOf) node.instanceOf = instanceOf
    if (p.exported) node.exported = true
    if (p.minimal) node.minimal = true
    if (subgraph !== undefined) node.subgraph = subgraph
    // `hidden` is not restored: pasted nodes are visible.
    // A type this build cannot resolve keeps its packaged version (as the
    // `.mage` load bridge does), or a later save downgrades it to 1.
    if (!def) node.paramsVersion = p.paramsVersion

    return node
}

/** Mirrors nodeFactory.ts: port ids are `${nodeId}-${portName}`. */
function buildPortsFromDefinition(
    def: { ports: { inputs: ReadonlyArray<{ id: string; name: string; type: string; alignWithParam?: string; side?: string; visibleWhen?: unknown }>; outputs: ReadonlyArray<{ id: string; name: string; type: string; alignWithParam?: string; side?: string; visibleWhen?: unknown }> } },
    nodeId: string,
    _params: Record<string, unknown>,
) {
    return {
        inputs: def.ports.inputs.map(p => ({
            id: `${nodeId}-${p.id}`,
            name: p.name,
            type: p.type as import("../../graph-model").PortType,
            ...(p.alignWithParam ? { alignWithParam: p.alignWithParam } : {}),
            ...(p.side ? { side: p.side as import("../../graph-model").PortSide } : {}),
            ...(p.visibleWhen ? { visibleWhen: p.visibleWhen as import("../../graph-model").Port["visibleWhen"] } : {}),
        })),
        outputs: def.ports.outputs.map(p => ({
            id: `${nodeId}-${p.id}`,
            name: p.name,
            type: p.type as import("../../graph-model").PortType,
            ...(p.alignWithParam ? { alignWithParam: p.alignWithParam } : {}),
            ...(p.side ? { side: p.side as import("../../graph-model").PortSide } : {}),
            ...(p.visibleWhen ? { visibleWhen: p.visibleWhen as import("../../graph-model").Port["visibleWhen"] } : {}),
        })),
    }
}

/** QuickJS has no structuredClone; payloads are pure JSON anyway. */
function structuredCloneOrJson<T>(value: T): T {
    return JSON.parse(JSON.stringify(value))
}
