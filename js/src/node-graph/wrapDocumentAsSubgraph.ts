// A dropped .mage becomes a Subgraph whose interior is a SNAPSHOT of its
// graph (no link back to the file). Source blobs move into the current
// document, so the result is self-contained.
//
// Every imported node gets a new id and the assets named after it (painted
// layers, flipbook frames, timelapse recordings) move with it; any other asset
// whose id this document already holds is copied under a new id. Otherwise a
// Save As copy imported into its own board overwrites the board's layer
// assets.

import type { DocumentHandle, DocumentGraph, DocumentResult, NodeType, SubgraphParams, AssetSlot, PortSlot, AssetType } from "../document"
import { assetIdFromRef, assetRefFor } from "../assets"
import {
    openDocumentForEdit, generateConnectionId, generateNodeId, generateAssetId,
    parseCanvasAssetId, parseFlipbookAssetId, flipbookAssetId, parseTimelapseSegmentAssetId,
} from "../document"
import type { NodeRegistryReader } from "../nodes"
import type { Graph, GraphNode, Connection } from "../graph-model"
import { reconcileSubgraphSlots, scanAssets } from "../board"
import { createGraphNode, rebuildSubgraphPorts, calculateNodeMinSize } from "./nodeFactory"
import { runtimeGraphToSubgraph } from "./graph-container"

export interface WrapDocumentOptions {
    x?: number
    y?: number
    registry?: NodeRegistryReader
    /** Default: the source doc's meta.name. */
    label?: string
}

export interface WrappedSubgraph {
    node: GraphNode
    assetCount: number
    warnings: string[]
    /** For the caller's setNodeInstanceState, mirroring restoreCanvasData, so
     *  painted Image nodes inside render now, not after a save and reload.
     *  Empty without `currentHandle`. */
    canvasStateRestores: Array<{ nodeId: string; key: string; value: string }>
}

/** Without `currentHandle` no blobs are copied. */
export function wrapDocumentAsSubgraph(
    sourcePath: string,
    currentHandle: DocumentHandle | null,
    options: WrapDocumentOptions = {},
): DocumentResult<WrappedSubgraph> {
    const openResult = openDocumentForEdit(sourcePath, options.registry)
    if (!openResult.ok) return openResult as DocumentResult<WrappedSubgraph>
    const sourceHandle = openResult.value
    const warnings: string[] = []

    try {
        const label = options.label ?? sourceHandle.document.meta.name ?? "Imported"
        const ids = importIds(sourceHandle.document.graph, sourceHandle.document.assets, currentHandle)
        const node = buildSubgraphNodeFromGraph(remapImported(sourceHandle.document.graph, ids), {
            x: options.x ?? 0,
            y: options.y ?? 0,
            label,
        })

        let assetCount = 0
        const canvasStateRestores: Array<{ nodeId: string; key: string; value: string }> = []
        if (currentHandle) {
            for (const asset of sourceHandle.document.assets) {
                const data = sourceHandle.readAsset(asset.id)
                if (!data) {
                    warnings.push(`Asset ${asset.id} missing from source - skipping`)
                    continue
                }
                const destId = ids.assets.get(asset.id) ?? asset.id
                // Staged like a drop (#1081), except recordings: native readers
                // take those from the document's own store.
                if (asset.type === "timelapse" || asset.type === "timelapseSegment") currentHandle.writeAsset(destId, asset.type, data, asset.originalPath)
                else currentHandle.stageAsset(destId, asset.type, data, asset.originalPath)
                assetCount++

                // canvasData asset ids follow parseCanvasAssetId's convention.
                if (asset.type !== "canvasData") continue
                const parts = parseCanvasAssetId(destId)
                if (!parts) continue
                canvasStateRestores.push({
                    nodeId: parts.nodeId,
                    key: parts.layerId ? `canvasDataAssetId:${parts.layerId}` : "canvasDataAssetId",
                    value: assetRefFor(destId),
                })
            }
        } else if (sourceHandle.document.assets.length > 0) {
            warnings.push(
                `${sourceHandle.document.assets.length} asset(s) not transferred - ` +
                `no current document handle provided`,
            )
        }

        return { ok: true, value: { node, assetCount, warnings, canvasStateRestores } }
    } finally {
        sourceHandle.close()
    }
}

/** Old id -> new id for an import: every node, and the assets that move. */
interface ImportIds {
    nodes: Map<string, string>
    assets: Map<string, string>
}

function importIds(
    graph: DocumentGraph,
    assets: readonly { id: string; type: AssetType }[],
    currentHandle: DocumentHandle | null,
): ImportIds {
    const nodes = new Map<string, string>()
    const walk = (list: readonly { id?: unknown; subgraph?: unknown }[] | undefined) => {
        for (const n of list ?? []) {
            if (typeof n.id === "string" && !nodes.has(n.id)) nodes.set(n.id, generateNodeId())
            walk((n.subgraph as { nodes?: { id?: unknown; subgraph?: unknown }[] } | undefined)?.nodes)
        }
    }
    walk(graph.nodes as unknown as { id?: unknown; subgraph?: unknown }[])

    const moved = new Map<string, string>()
    for (const asset of assets) {
        const next = renamedWithNode(asset.id, nodes)
            ?? (currentHandle?.hasAsset(asset.id) ? freshAssetId(asset.id, asset.type) : null)
        if (next) moved.set(asset.id, next)
    }
    return { nodes, assets: moved }
}

/** The new id of an asset named after a node, or null for any other. */
function renamedWithNode(id: string, nodes: ReadonlyMap<string, string>): string | null {
    const canvas = parseCanvasAssetId(id)
    if (canvas) {
        const n = nodes.get(canvas.nodeId)
        return n ? `canvas-${n}${canvas.layerId ? `-${canvas.layerId}` : ""}.png` : null
    }
    const frame = parseFlipbookAssetId(id)
    if (frame) {
        const n = nodes.get(frame.nodeId)
        return n ? flipbookAssetId(n, frame.frameId) : null
    }
    const segmentNode = parseTimelapseSegmentAssetId(id)
    if (segmentNode !== null) {
        const n = nodes.get(segmentNode)
        return n ? `tlseg-${n}-${id.slice(-64)}` : null
    }
    if (id.startsWith("timelapse-")) {
        const n = nodes.get(id.slice("timelapse-".length))
        return n ? `timelapse-${n}` : null
    }
    return null
}

/** A new id for an asset that is not named after a node. Not `canvas-…`:
 *  that prefix would name a node that does not exist. */
function freshAssetId(id: string, type: AssetType): string {
    const dot = id.lastIndexOf(".")
    const ext = dot > 0 ? id.slice(dot + 1) : "bin"
    return generateAssetId(type === "canvasData" || type === "timelapse" ? "importedImage" : type, ext)
}

/**
 * Rewrites, deep, any string that IS an old node id, a port id
 * `<oldNodeId>-<key>`, or a moved asset id (bare or `assets/<id>`). Node ids
 * are UUIDs, so nothing else matches; walking every value keeps a field added
 * later from carrying an old id.
 */
function remapImported(graph: DocumentGraph, ids: ImportIds): DocumentGraph {
    const rewrite = (v: string): string => {
        const node = ids.nodes.get(v)
        if (node) return node
        // A bare id is an Action Bar slot's embedded ref.
        const bare = ids.assets.get(v)
        if (bare) return bare
        const embedded = assetIdFromRef(v)
        if (embedded) {
            const asset = ids.assets.get(embedded)
            if (asset) return assetRefFor(asset)
        }
        // Node ids hold dashes: try the prefix ending at each (a handful,
        // unlike scanning the id map per string).
        for (let i = v.indexOf("-"); i > 0; i = v.indexOf("-", i + 1)) {
            const node = ids.nodes.get(v.slice(0, i))
            if (node) return `${node}${v.slice(i)}`
        }
        return v
    }
    const walk = (value: unknown): unknown => {
        if (typeof value === "string") return rewrite(value)
        if (Array.isArray(value)) return value.map(walk)
        if (value !== null && typeof value === "object") {
            const out: Record<string, unknown> = {}
            for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walk(v)
            return out
        }
        return value
    }
    return walk(graph) as DocumentGraph
}

/** Pure, so it tests without the filesystem. */
export function buildSubgraphNodeFromGraph(
    graph: DocumentGraph,
    options: { x: number; y: number; label: string },
): GraphNode {
    const runtime = documentGraphToRuntimeGraph(graph)
    const baseSlots = reconcileSubgraphSlots(runtime, { portSlots: [], assetSlots: [] })
    const stored = runtimeGraphToSubgraph(runtime)

    // Assets visible at the source's top level start re-exported, so they
    // carry through without re-toggling each.
    const exposed = scanAssets(runtime)
    const exposedById = new Map(exposed.map(a => [a.id, a]))

    // Nested re-exports the top-level walk missed get fresh entries.
    const assetSlotsByNodeId = new Map(baseSlots.assetSlots.map(s => [s.nodeId, s]))
    const finalAssetSlots: AssetSlot[] = baseSlots.assetSlots.map(s =>
        exposedById.has(s.nodeId) ? { ...s, reExported: true } : s,
    )
    for (const a of exposed) {
        if (assetSlotsByNodeId.has(a.id)) continue
        const isImagePort = baseSlots.portSlots.some(
            p => p.nodeId === a.id && p.type === "image" && p.direction === "output",
        )
        if (isImagePort) continue
        finalAssetSlots.push({
            nodeId: a.id,
            label: a.label,
            type: a.type,
            reExported: true,
        })
    }

    const finalPortSlots: PortSlot[] = baseSlots.portSlots.map(p =>
        p.type === "image" && p.direction === "output" && exposedById.has(p.nodeId)
            ? { ...p, reExported: true }
            : p,
    )

    const params: SubgraphParams = {
        portSlots: finalPortSlots,
        assetSlots: finalAssetSlots,
    }
    const node = createGraphNode({
        type: "subgraph",
        x: options.x,
        y: options.y,
        label: options.label,
        params: params as unknown as Record<string, unknown>,
    })
    node.subgraph = stored
    rebuildSubgraphPorts(node)

    const minSize = calculateNodeMinSize("subgraph", params as unknown as Record<string, unknown>)
    node.width = Math.max(node.width ?? 0, minSize.width)
    node.height = minSize.height
    return node
}

/** Connection ids are regenerated: stored ones may not be stable. */
function documentGraphToRuntimeGraph(graph: DocumentGraph): Graph {
    const nodes: GraphNode[] = graph.nodes.map(dn => {
        const node = createGraphNode({
            type: dn.type,
            x: dn.x,
            y: dn.y,
            id: dn.id,
            label: dn.label,
            params: dn.params as unknown as Record<string, unknown>,
            width: dn.width,
            height: dn.height,
            restoring: true,
        })
        if (dn.exported) node.exported = true
        if (dn.subgraph) node.subgraph = dn.subgraph
        // As graph-container's subgraphToRuntimeGraph: instance links, hidden
        // flags and the rest of the MageGraphNode shape.
        if (dn.hidden) node.hidden = true
        if (dn.minimal) node.minimal = true
        if (dn.managedBy) node.managedBy = dn.managedBy
        if (dn.instanceOf) node.instanceOf = dn.instanceOf
        return node
    })
    const connections: Connection[] = graph.connections.map(c => ({
        id: generateConnectionId(),
        fromNodeId: c.fromNodeId,
        fromPortId: c.fromPortId,
        toNodeId: c.toNodeId,
        toPortId: c.toPortId,
        ...(c.managed ? { managed: true } : {}),
    }))
    return { nodes, connections }
}
