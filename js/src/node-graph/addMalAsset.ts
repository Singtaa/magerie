// What an Omni Assets click adds, as data. The host applies the nodes and
// connections and performs `assetWrites`. Pure, so it is unit-testable.

import { createGraphNode } from "./nodeFactory"
import {
    cloneBrushWithDeps,
    cloneSubgraphPortable,
    processPortableAssetRef,
} from "../cloning"
import type { AssetTransfer } from "../cloning"
import { refToString, parseAssetRefString, assetRefFor } from "../assets"
import type { AssetRef } from "../assets"
import type { GraphNode, Connection } from "../graph-model"
import type { LibraryRegistry } from "../library"
import { NODE_WIDTH, NODE_HEIGHT } from "./types"

export type AddAssetType = "brush" | "image" | "subgraph"

export interface AddMalAssetAction {
    type: "addAsset"
    assetType: AddAssetType
    ref: AssetRef
}

export interface AddMalAssetOptions {
    /** Centred on. */
    world: { x: number; y: number }
    hasDocHandle: boolean
    /** `resolveLibraryRef(action.ref)`. */
    registry: LibraryRegistry
}

export interface AddMalAssetPayload {
    /** Primary first. */
    nodes: GraphNode[]
    connections: Connection[]
    /** Empty without a doc handle: refs then point at the source library. */
    assetWrites: AssetTransfer[]
    /** A brush clone also adds Image deps; the brush stays selected. */
    primarySelectionId: string
}

/** Null for an unaddable ref, a missing source, or a type mismatch. */
export function buildAddMalAssetPayload(
    action: AddMalAssetAction,
    options: AddMalAssetOptions,
): AddMalAssetPayload | null {
    const sourceId =
        action.ref.kind === "mal" || action.ref.kind === "userLib" || action.ref.kind === "embedded"
            ? action.ref.id
            : null
    if (!sourceId) return null
    const sourceNode = options.registry.getNode(sourceId)
    if (!sourceNode) return null
    if (sourceNode.type !== action.assetType) return null

    const { world, hasDocHandle, registry } = options

    if (action.assetType === "brush") {
        return buildBrushPayload(action, sourceNode, registry, world, hasDocHandle)
    }
    if (action.assetType === "image") {
        return buildImagePayload(action, sourceNode, world)
    }
    if (action.assetType === "subgraph") {
        return buildSubgraphPayload(sourceNode, world)
    }
    return null
}

// Clone rather than instance:
//   - userLib: per machine, so a saved board with `userLib:` refs breaks when
//     shared (MAL ships everywhere).
//   - embedded: "add" means an independent duplicate, not a reference into
//     the same document.
function shouldCloneOnDrop(ref: AssetRef): boolean {
    return ref.kind === "userLib" || ref.kind === "embedded"
}

function buildBrushPayload(
    action: AddMalAssetAction,
    sourceNode: GraphNode,
    registry: LibraryRegistry,
    world: { x: number; y: number },
    hasDocHandle: boolean,
): AddMalAssetPayload {
    // The Brush is always cloned. From MAL its Shape/Grain deps are instanced
    // (`mal:<id>`); other sources clone them too. The thumbnail is cloned
    // either way, so the transfer logic below still applies.
    const instanceDeps = !shouldCloneOnDrop(action.ref)
    const clone = cloneBrushWithDeps(
        sourceNode,
        registry.getAllNodes(),
        registry.getAllConnections(),
        {
            position: { x: world.x, y: world.y },
            instanceRef: instanceDeps ? action.ref : undefined,
        },
    )

    const newBrush = clone.nodes[0]
    const cloneW = newBrush.width ?? NODE_WIDTH
    const cloneH = newBrush.height ?? NODE_HEIGHT
    // cloneBrushWithDeps takes a top-left; Omni drops centre.
    const dx = cloneW / 2
    const dy = cloneH / 2
    let nodes = clone.nodes.map(n => ({ ...n, x: n.x - dx, y: n.y - dy }))

    let assetWrites: AssetTransfer[]
    if (hasDocHandle) {
        // The cloned refs already point at the dest blobstore.
        assetWrites = clone.assetTransfers.slice()
    } else {
        // Point the refs at the source library; nothing to copy.
        assetWrites = []
        const rewrites = new Map<string, string>()
        for (const t of clone.assetTransfers) {
            const libraryRef: AssetRef = action.ref.kind === "userLib"
                ? { kind: "userLib", libId: action.ref.libId, id: t.sourceAssetId }
                : { kind: "mal", id: t.sourceAssetId }
            rewrites.set(assetRefFor(t.destAssetId), refToString(libraryRef))
        }
        nodes = nodes.map(n => {
            const p = n.params as Record<string, unknown> | undefined
            if (!p) return n
            let mutated: Record<string, unknown> | null = null
            for (const [key, val] of Object.entries(p)) {
                if (typeof val === "string" && rewrites.has(val)) {
                    if (!mutated) mutated = { ...p }
                    mutated[key] = rewrites.get(val)!
                }
            }
            return mutated ? { ...n, params: mutated } : n
        })
    }

    return {
        nodes,
        connections: clone.connections.slice(),
        assetWrites,
        primarySelectionId: nodes[0].id,
    }
}

function buildImagePayload(
    action: AddMalAssetAction,
    sourceNode: GraphNode,
    world: { x: number; y: number },
): AddMalAssetPayload {
    const sourceParams = sourceNode.params as { assetRef?: string; canvasWidth?: number; canvasHeight?: number } | undefined
    const cw = sourceParams?.canvasWidth ?? 1024
    const ch = sourceParams?.canvasHeight ?? 1024

    let assetRef = ""
    const assetWrites: AssetTransfer[] = []

    if (shouldCloneOnDrop(action.ref)) {
        // mal: refs and external paths pass through unchanged.
        const r = processPortableAssetRef(sourceParams?.assetRef, "importedImage")
        assetRef = r.newRef
        if (r.transfer) assetWrites.push(r.transfer)
    } else {
        // From MAL: an instance; bytes load lazily.
        const sourceRef = parseAssetRefString(sourceParams?.assetRef ?? "")
        const blobId = sourceRef?.kind === "embedded" ? sourceRef.id
            : sourceRef?.kind === "mal" ? sourceRef.id
                : sourceRef?.kind === "userLib" ? sourceRef.id
                    : null
        if (blobId) {
            const blobAssetRef: AssetRef = action.ref.kind === "userLib"
                ? { kind: "userLib", libId: action.ref.libId, id: blobId }
                : { kind: "mal", id: blobId }
            assetRef = refToString(blobAssetRef)
        }
    }

    const instance = createGraphNode({
        type: "image",
        x: world.x,
        y: world.y,
        label: sourceNode.label,
        params: { assetRef, canvasWidth: cw, canvasHeight: ch },
    })
    if (!shouldCloneOnDrop(action.ref)) {
        instance.instanceOf = refToString(action.ref)
    }
    const w = instance.width ?? NODE_WIDTH
    const h = instance.height ?? NODE_HEIGHT
    instance.x -= w / 2
    instance.y -= h / 2

    return {
        nodes: [instance],
        connections: [],
        assetWrites,
        primarySelectionId: instance.id,
    }
}

function buildSubgraphPayload(
    sourceNode: GraphNode,
    world: { x: number; y: number },
): AddMalAssetPayload {
    // Every kind clones, `mal:` too: a Subgraph instance of another
    // document's Subgraph has no inside to run (only a source on the same
    // board lends its child graph, #880), so it would output nothing. The
    // result carries no `userLib:` refs anywhere: saved docs depend only on
    // themselves and MAL.
    const result = cloneSubgraphPortable(sourceNode, {
        position: { x: world.x, y: world.y },
        // Injected so cloning/ stays below node-graph in the DAG.
        createNode: createGraphNode,
    })
    const node = result.node
    const w = node.width ?? NODE_WIDTH
    const h = node.height ?? NODE_HEIGHT
    node.x -= w / 2
    node.y -= h / 2
    return {
        nodes: [node],
        connections: [],
        assetWrites: result.assetTransfers,
        primarySelectionId: node.id,
    }
}
