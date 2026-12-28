// Copies a brush and its shape / grain Image deps into a graph: new records
// with fresh ids, for the caller to add. The Brush node itself is ALWAYS a
// clone with no `instanceOf`, so the user can edit and rewire it. The deps
// vary:
//
//   - CLONE (default): the Image deps are duplicated with embedded asset
//     bytes, surfaced via `assetTransfers` for the caller to copy between
//     blobstores, so the saved .mage depends on no per-machine file.
//   - INSTANCE DEPS (`options.instanceRef` set): the Image deps keep
//     `instanceOf` back-refs into the source library and point their texture
//     refs at the library blobs (`mal:<id>`), so no bytes are copied. For MAL
//     drops: docs stay small and follow MAL texture updates, and MAL ships
//     with every install. The brush's own previewThumbnail is still cloned,
//     so it can appear in `assetTransfers`.
//
// Pure: no DocumentHandle, no GPU.

import type { GraphNode, Connection } from "../graph-model"
import { retargetPortId } from "../graph-model"
import { generateNodeId, generateConnectionId } from "../document"
import type { BrushNodeParams, ImageParams } from "../document"
import { deepCloneJson } from "./deepClone"
import { refToString, parseAssetRefString } from "../assets"
import type { AssetRef } from "../assets"
import { processPortableAssetRef } from "./portable"
import type { AssetTransfer, BrushCloneOptions, BrushCloneResult } from "./types"

/** The source may be a live graph or a library interior: only the structure
 *  matters. See the module header. */
export function cloneBrushWithDeps(
    brush: GraphNode,
    sourceNodes: readonly GraphNode[],
    sourceConnections: readonly Connection[],
    options: BrushCloneOptions = {},
): BrushCloneResult {
    if (brush.type !== "brush") {
        throw new Error(`cloneBrushWithDeps: expected brush node, got "${brush.type}"`)
    }

    const dropX = options.position?.x ?? brush.x + 320
    const dropY = options.position?.y ?? brush.y
    const newBrushId = generateNodeId()
    const instanceRef = options.instanceRef

    // Brush ports are static (`in-shape`, `in-grain`), so the prefix swaps
    // mechanically.
    const newBrush: GraphNode = {
        ...deepCloneNode(brush),
        id: newBrushId,
        x: dropX,
        y: dropY,
        inputs: brush.inputs.map(p => ({ ...p, id: clonePortId(p.id, brush.id, newBrushId) })),
        outputs: brush.outputs.map(p => ({ ...p, id: clonePortId(p.id, brush.id, newBrushId) })),
        // Always a clone: none of the source's linkage.
        instanceOf: undefined,
        exported: undefined,
        managedBy: undefined,
    }

    const assetTransfers: AssetTransfer[] = []
    const dependencyNodes: GraphNode[] = []
    const dependencyConnections: Connection[] = []

    // The brush is a clone, so its previewThumbnail is re-keyed even in
    // instance-deps mode.
    const brushParams = newBrush.params as BrushNodeParams | undefined
    if (brushParams?.previewThumbnail) {
        const r = processPortableAssetRef(brushParams.previewThumbnail, "thumbnail")
        if (r.newRef !== brushParams.previewThumbnail) brushParams.previewThumbnail = r.newRef
        if (r.transfer) assetTransfers.push(r.transfer)
    }

    // A new brush input port has to be added here.
    const dependencyPortIds = ["in-shape", "in-grain"]
    let dependencyOffsetY = 0
    for (const bareInputId of dependencyPortIds) {
        const targetPortIds = new Set([bareInputId, `${brush.id}-${bareInputId}`])
        const conn = sourceConnections.find(
            c => c.toNodeId === brush.id && targetPortIds.has(c.toPortId),
        )
        if (!conn) continue
        const upstream = sourceNodes.find(n => n.id === conn.fromNodeId)
        if (!upstream) continue

        // Anything but an Image on a brush input is out of contract.
        if (upstream.type !== "image") continue

        const newUpstreamId = generateNodeId()
        const upstreamClone: GraphNode = {
            ...deepCloneNode(upstream),
            id: newUpstreamId,
            x: dropX - 360,
            y: dropY + dependencyOffsetY,
            inputs: upstream.inputs.map(p => ({ ...p, id: clonePortId(p.id, upstream.id, newUpstreamId) })),
            outputs: upstream.outputs.map(p => ({ ...p, id: clonePortId(p.id, upstream.id, newUpstreamId) })),
            instanceOf: instanceRef ? refToString(siblingLibraryRef(instanceRef, upstream.id)) : undefined,
            exported: undefined,
            managedBy: undefined,
        }

        // Instance: the library blob, which the asset resolver loads lazily.
        // Clone: a fresh key and a queued byte transfer.
        const upstreamParams = upstreamClone.params as ImageParams | undefined
        if (upstreamParams?.assetRef) {
            if (instanceRef) {
                const blobId = bareBlobId(upstreamParams.assetRef)
                upstreamParams.assetRef = blobId ? refToString(siblingLibraryRef(instanceRef, blobId)) : ""
            } else {
                const r = processPortableAssetRef(upstreamParams.assetRef, "importedImage")
                if (r.newRef !== upstreamParams.assetRef) upstreamParams.assetRef = r.newRef
                if (r.transfer) assetTransfers.push(r.transfer)
            }
        }

        dependencyNodes.push(upstreamClone)
        dependencyConnections.push({
            id: generateConnectionId(),
            fromNodeId: newUpstreamId,
            // Always the prefixed form, whatever the source used, as are
            // the clones' ports (clonePortId).
            fromPortId: `${newUpstreamId}-out-image`,
            toNodeId: newBrushId,
            toPortId: `${newBrushId}-${bareInputId}`,
        })

        dependencyOffsetY += 280
    }

    return {
        nodes: [newBrush, ...dependencyNodes],
        connections: dependencyConnections,
        assetTransfers,
    }
}

// Helpers

/** Always prefixed, even from a bare source port: the dependency wire is
 *  written prefixed and must name the clone's real ports. */
function clonePortId(portId: string, oldNodeId: string, newNodeId: string): string {
    const swapped = retargetPortId(portId, oldNodeId, newNodeId)
    return swapped === portId ? `${newNodeId}-${portId}` : swapped
}

/** The blob id inside an `assets/`, `mal:` or `userLib:` ref (the forms a dep
 *  takes inside a library `.mage`); null for an external path or junk. */
function bareBlobId(refStr: string | undefined): string | null {
    const parsed = parseAssetRefString(refStr ?? "")
    if (!parsed) return null
    return parsed.kind === "embedded" || parsed.kind === "mal" || parsed.kind === "userLib"
        ? parsed.id
        : null
}

/** A ref to a blob or node id in the same library as `instanceRef`. */
function siblingLibraryRef(instanceRef: AssetRef, id: string): AssetRef {
    return instanceRef.kind === "userLib"
        ? { kind: "userLib", libId: instanceRef.libId, id }
        : { kind: "mal", id }
}

/** Deep-copies params and the subgraph sidecar: a spread alone would let
 *  the clone's edits mutate the source. */
function deepCloneNode(n: GraphNode): GraphNode {
    return {
        ...n,
        params: n.params ? deepCloneJson(n.params) : n.params,
        // A sidecar the GraphNode type does not declare.
        ...((n as GraphNode & { subgraph?: unknown }).subgraph !== undefined
            ? { subgraph: deepCloneJson((n as GraphNode & { subgraph?: unknown }).subgraph) }
            : {}),
    }
}

