// A self-contained copy of a subgraph. User Library subgraphs drop as a clone,
// not an instance: a saved `.mage` must be self-contained except for `mal:`
// refs (MAL is on every install). So:
//
//   1. Deep-clone the wrapper's `subgraph` sidecar.
//   2. Regenerate every interior node id, port id, and connection id
//      so the clone has no shared identity with the source library.
//   3. Walk every asset ref the interior carries (node params at any
//      depth, nested sidecars, and each level's Action Bar, through the
//      shared walker `mapNodeAssetRefs`, #707) and translate it:
//        - `assets/<id>`              → `assets/<freshId>` + queue a
//                                       byte-copy from the source
//                                       registry.
//        - `userLib:<libId>|<id>`     → `assets/<freshId>` + queue a
//                                       byte-copy from
//                                       `getUserLibrarySingletonByLibId(libId)`
//                                       so the dest doc never carries
//                                       a cross-library ref. Only under
//                                       `assetRef` / `previewThumbnail`:
//                                       elsewhere (an Action Bar slot's
//                                       presetId) a `userLib:` string
//                                       names a brush, not a blob.
//        - `mal:<id>`                 → pass through (allowed).
//        - external / proxy           → pass through (until the planned
//                                       Proxy mechanism).
//   4. Rewrite interior `instanceOf`: local references are remapped
//      to the regenerated id; `userLib:` is dropped (rule); `mal:` is
//      kept verbatim.
//
// Pure: the host runs the byte copies from `assetTransfers`. Per-ref
// translation: portable.ts.

import { generateConnectionId, generateNodeId, mapNodeAssetRefs, remapNodeIdValues } from "../document"
import { isEmbeddedAssetRef } from "../assets"
import type { AssetRefSite } from "../document"
import { deepCloneJson } from "./deepClone"
import type { Connection, GraphNode } from "../graph-model"
import { retargetPortId } from "../graph-model"
import type { AssetType } from "../document"
import { processPortableAssetRef } from "./portable"
import { remapPortIdViaMap } from "./ids"
import type { AssetTransfer, SubgraphPortableCloneOptions, SubgraphPortableCloneResult, SubgraphSidecar } from "./types"

/** Throws if `sourceNode` is not a subgraph. */
export function cloneSubgraphPortable(
    sourceNode: GraphNode,
    options: SubgraphPortableCloneOptions,
): SubgraphPortableCloneResult {
    if (sourceNode.type !== "subgraph") {
        throw new Error(`cloneSubgraphPortable: expected subgraph node, got "${sourceNode.type}"`)
    }
    const sourceParams = sourceNode.params as Record<string, unknown> | undefined
    const dropX = options.position?.x ?? sourceNode.x
    const dropY = options.position?.y ?? sourceNode.y

    const wrapper = options.createNode({
        type: "subgraph",
        x: dropX,
        y: dropY,
        label: sourceNode.label,
        params: sourceParams ? deepCloneJson(sourceParams) : undefined,
        width: sourceNode.width,
        height: sourceNode.height,
    })
    wrapper.instanceOf = undefined
    wrapper.exported = undefined

    const transfers: AssetTransfer[] = []

    const sourceSidecar = (sourceNode as GraphNode & { subgraph?: SubgraphSidecar }).subgraph
    if (sourceSidecar) {
        const cloned = deepCloneJson(sourceSidecar) as SubgraphSidecar
        regenerateInteriorIds(cloned)
        if (options.assets !== "keep") rewritePortableRefs(cloned, transfers)
        ;(wrapper as GraphNode & { subgraph?: SubgraphSidecar }).subgraph = cloned
    }

    return { node: wrapper, assetTransfers: transfers }
}

// Helpers (recursive over nested sidecars)

/** Fresh node, port and connection ids, level by level: each level's id
 *  map is its own namespace. */
function regenerateInteriorIds(sidecar: SubgraphSidecar): void {
    if (!sidecar.nodes) return

    const idMap = new Map<string, string>()
    for (const node of sidecar.nodes) {
        idMap.set(node.id, generateNodeId())
    }

    for (const node of sidecar.nodes) {
        const oldId = node.id
        const newId = idMap.get(oldId)!
        node.id = newId
        // Ports are OPTIONAL in the stored form: `runtimeGraphToSubgraph`
        // writes none and `subgraphToRuntimeGraph` rebuilds them from the
        // registry, so every subgraph built in code has none.
        if (node.inputs) {
            node.inputs = node.inputs.map(p => ({
                ...p,
                id: retargetPortId(p.id, oldId, newId),
            }))
        }
        if (node.outputs) {
            node.outputs = node.outputs.map(p => ({
                ...p,
                id: retargetPortId(p.id, oldId, newId),
            }))
        }

        if (node.instanceOf !== undefined) {
            const remapped = idMap.get(node.instanceOf)
            if (remapped) {
                node.instanceOf = remapped
            } else if (node.instanceOf.startsWith("userLib:")) {
                // No userLib refs in user docs: the link is dropped.
                node.instanceOf = undefined
            }
            // A `mal:` ref is allowed; an unknown form is not ours to change.
        }

        const nested = (node as GraphNode & { subgraph?: SubgraphSidecar }).subgraph
        if (nested) regenerateInteriorIds(nested)
    }

    // References between this level's nodes follow the new ids (#894).
    for (const node of sidecar.nodes) {
        if (node.params) node.params = remapNodeIdValues(node.params, idMap)
    }
    if (sidecar.actionBar) sidecar.actionBar = remapNodeIdValues(sidecar.actionBar, idMap)

    if (sidecar.connections) {
        sidecar.connections = sidecar.connections.map(c => ({
            id: generateConnectionId(),
            fromNodeId: idMap.get(c.fromNodeId) ?? c.fromNodeId,
            fromPortId: remapPortIdViaMap(c.fromPortId, idMap),
            toNodeId: idMap.get(c.toNodeId) ?? c.toNodeId,
            toPortId: remapPortIdViaMap(c.toPortId, idMap),
            ...(c.managed ? { managed: c.managed } : {}),
        }))
    }
}

/** Param keys whose `userLib:` value names a blob, and the AssetType it lands as. */
const PORTABLE_REF_KEYS: ReadonlyMap<string, AssetType> = new Map([
    ["assetRef", "importedImage"],
    ["previewThumbnail", "thumbnail"],
])

/**
 * Translate every asset ref in the sidecar (interior params at any depth,
 * nested sidecars, each level's Action Bar) into the destination
 * document's namespace, queueing one byte copy per distinct source ref.
 */
function rewritePortableRefs(sidecar: SubgraphSidecar, queue: AssetTransfer[]): void {
    const done = new Map<string, string>()
    mapNodeAssetRefs([{ subgraph: sidecar }], (ref: string, site: AssetRefSite, key: string) => {
        const keyType = site === "param" ? PORTABLE_REF_KEYS.get(key) : undefined
        if (!isEmbeddedAssetRef(ref) && !keyType) return ref
        const seen = done.get(ref)
        if (seen) return seen
        const result = processPortableAssetRef(ref, keyType ?? "importedImage")
        if (result.transfer) queue.push(result.transfer)
        done.set(ref, result.newRef)
        return result.newRef
    })
}
