// Saving assets/mal/library.mage from the app rasterizes every shape/grain
// Image node's `assetRef` into a paint layer and writes it out as a
// `canvas-<nodeId>-<layerId>` canvasData blob (~11 MB). The picker resolves
// shape/grain from the `assetRef` blob via the in-shape / in-grain walk, never
// from the layer, so that is dead weight.
//
// Drops `layers` / `activeLayerId` / `historyEpoch` from each Image node (it
// re-rasterizes from `assetRef` on load) and deletes the canvasData blobs,
// leaving brush nodes, and any in-app tuning, untouched. Then compacts the
// file. A second run is a no-op.

import { openDocumentForEdit, type DocumentHandle, type DocumentGraph } from "../document"
import type { AnyDocumentNode } from "../document"
import { getNodeRegistry } from "../nodes"

const MAL_PATH = "assets/mal/library.mage"

declare const magerie: { exitApp(code: number): void }

export function slimMal(): void {
    const opened = openDocumentForEdit(MAL_PATH, getNodeRegistry())
    if (!opened.ok) {
        console.error(`[slim-mal] open failed: ${opened.error.message}`)
        magerie.exitApp(1)
        return
    }
    const handle: DocumentHandle = opened.value

    try {
        const graph: DocumentGraph = handle.document.graph

        let strippedNodes = 0
        const newNodes: AnyDocumentNode[] = graph.nodes.map(n => {
            if ((n as { type?: string }).type !== "image") return n
            const p = { ...(n as { params?: Record<string, unknown> }).params } as Record<string, unknown>
            if (!("layers" in p) && !("activeLayerId" in p) && !("historyEpoch" in p)) return n
            delete p.layers
            delete p.activeLayerId
            delete p.historyEpoch
            strippedNodes++
            return { ...n, params: p } as AnyDocumentNode
        })
        handle.updateGraph({ ...graph, nodes: newNodes })

        // canvasData is pinned by node id (assetReachability rule 2), so
        // gcOrphanAssets keeps it while the Image node lives.
        const canvasAssetIds = handle.document.assets
            .filter(a => a.type === "canvasData" && a.id.startsWith("canvas-"))
            .map(a => a.id)
        let deleted = 0
        for (const id of canvasAssetIds) {
            try { handle.deleteAsset(id); deleted++ } catch { /* already gone */ }
        }

        const freed = handle.gcOrphanAssets()
        const saved = handle.save()
        if (!saved.ok) {
            handle.close()
            console.error(`[slim-mal] save failed: ${saved.error.message}`)
            magerie.exitApp(1)
            return
        }
        // Full VACUUM (save() only ran incremental_vacuum); must follow the
        // save transaction.
        const compacted = handle.compact()
        handle.close()
        console.log(`[slim-mal] stripped layers on ${strippedNodes} image node(s); deleted ${deleted} canvasData blob(s); gc freed ${freed.length} more; compact=${compacted}`)
        magerie.exitApp(0)
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`[slim-mal] ${msg}`)
        try { handle.close() } catch { /* ignore */ }
        magerie.exitApp(1)
    }
}
