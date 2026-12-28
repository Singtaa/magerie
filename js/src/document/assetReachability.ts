// Which asset blobs the save-time GC (gcOrphanAssets) keeps. Nothing else
// removes a deleted node's bytes, and `incremental_vacuum` can't reclaim live
// rows, so without it the file never shrinks.
//
//   1. Any `assets/<id>` string anywhere in `node.params` pins its asset. A
//      deep walk, not an allow-list, so a new param can't silently lose one.
//   2. canvasData assets (`canvas-<nodeId>[-layer-<layerId>].png`) are
//      referenced by no param; they live while their node does. So do a
//      Spreadsheet's workbooks (`sheet-<nodeId>.ironcalc`, #1088).
//   3. Subgraph sidecars walk with the same rules.
//   4. Action Bar slots pin assets: the Main Board's bar is in
//      `workspace.actionBar`, each subgraph's in its sidecar, each editor's
//      in `workspace.viewBars`.
//   5. What undo or redo can bring back is live: the graphs the history still
//      holds (`Action.retainedGraphs`) walk by the same rules. Once no entry
//      holds a node (a document switch clears the history; navigation keeps
//      it), its assets go with the next save.
//
// `mal:<id>` and external paths are not in the document's store.

import type { DocumentGraph, AnyDocumentNode, AssetReference, DocumentWorkspace, CanvasAssetIdParts, SceneAssetPart } from "./types"
import { assetIdFromRef } from "../assets"
import type { ActionBarData } from "./types"
import { forEachNodeDeep } from "../graph-model"
import { parseFlipbookAssetId } from "../canvas"
import { mapAssetRefStrings } from "./assetRefWalk"

/** Bare ids. Successive history snapshots share most node objects, so each
 *  object is walked once however many graphs hold it. */
function collectReachableAssetIds(
    graph: DocumentGraph,
    assets: readonly AssetReference[],
    workspace?: DocumentWorkspace,
    retainedGraphs: Iterable<unknown> = [],
): Set<string> {
    const refs = new Set<string>()
    const liveNodeIds = new Set<string>()
    // Flipbook nodeId -> frame ids still in its params: a frame asset lives
    // only while both the node and the frame do.
    const liveFlipbookFrames = new Map<string, Set<string>>()
    const seen = new WeakSet<object>()

    const visitNode = (node: AnyDocumentNode): void | false => {
        if (node === null || typeof node !== "object" || seen.has(node)) return false
        seen.add(node)
        const id = (node as { id?: string }).id
        if (typeof id === "string") liveNodeIds.add(id)

        const params = (node as { params?: unknown }).params
        if (params !== undefined) collectStringsWithPrefix(params, refs)

        if (typeof id === "string" && (node as { type?: string }).type === "flipbook") {
            const frames = (params as { frames?: Array<{ id?: string }> } | undefined)?.frames
            if (Array.isArray(frames)) {
                const set = liveFlipbookFrames.get(id) ?? new Set<string>()
                for (const f of frames) {
                    if (typeof f?.id === "string") set.add(f.id)
                }
                liveFlipbookFrames.set(id, set)
            }
        }

        const sidecar = (node as { subgraph?: { actionBar?: ActionBarData } }).subgraph
        if (sidecar?.actionBar) collectActionBarRefs(sidecar.actionBar, refs)
    }

    const visitGraph = (g: unknown): void => {
        if (g === null || typeof g !== "object") return
        const { nodes, annotations } = g as { nodes?: unknown; annotations?: unknown }
        if (Array.isArray(nodes)) forEachNodeDeep(nodes as AnyDocumentNode[], visitNode)
        // Frame image members carry `assets/<id>` refs outside node params;
        // the whole block is walked, per rule 1. Sidecars have no annotations.
        if (annotations && typeof annotations === "object" && !seen.has(annotations)) {
            seen.add(annotations)
            collectStringsWithPrefix(annotations, refs)
        }
    }

    visitGraph(graph)
    for (const retained of retainedGraphs) visitGraph(retained)

    if (workspace?.actionBar) collectActionBarRefs(workspace.actionBar, refs)
    for (const bar of Object.values(workspace?.viewBars ?? {})) collectActionBarRefs(bar, refs)

    // Assets found by name, not by any param string, live with their node;
    // without these pins the GC would sweep them on the save that wrote them.
    for (const asset of assets) {
        if (asset.type === "canvasData" || asset.type === "canvasDataRef") {
            const parts = parseCanvasAssetId(asset.id)
            if (parts && liveNodeIds.has(parts.nodeId)) refs.add(asset.id)
            if (!parts) {
                const fb = parseFlipbookAssetId(asset.id)
                if (fb && liveFlipbookFrames.get(fb.nodeId)?.has(fb.frameId)) refs.add(asset.id)
            }
        } else if (asset.type === "timelapse" && asset.id.startsWith("timelapse-")) {
            if (liveNodeIds.has(asset.id.slice("timelapse-".length))) refs.add(asset.id)
        } else if (asset.type === "spreadsheet") {
            const nodeId = parseSheetAssetId(asset.id)
            if (nodeId !== null && liveNodeIds.has(nodeId)) refs.add(asset.id)
        } else if (asset.type === "mesh") {
            const nodeId = parseMeshAssetId(asset.id)
            if (nodeId !== null && liveNodeIds.has(nodeId)) refs.add(asset.id)
        } else if (asset.type === "scene") {
            const part = parseSceneAssetId(asset.id)
            if (part !== null && liveNodeIds.has(part.nodeId)) refs.add(asset.id)
        } else if (asset.type === "effect") {
            const nodeId = parseEffectAssetId(asset.id)
            if (nodeId !== null && liveNodeIds.has(nodeId)) refs.add(asset.id)
        } else if (asset.type === "timelapseSegment") {
            // Segments a manifest stopped naming are deleted by the native save.
            const nodeId = parseTimelapseSegmentAssetId(asset.id)
            if (nodeId !== null && liveNodeIds.has(nodeId)) refs.add(asset.id)
        }
    }

    return refs
}

/** An `embedded` brush-slot ref names a blob in THIS document's store; other
 *  ref kinds live elsewhere. The deep string walk also catches any path-style
 *  ref a slot embeds. */
function collectActionBarRefs(bar: ActionBarData | null | undefined, out: Set<string>): void {
    const slots = bar?.slots
    if (!Array.isArray(slots)) return
    for (const slot of slots) {
        if (!slot) continue
        collectStringsWithPrefix(slot, out)
        const brushRef = slot.kind === "brush" ? slot.assetRef : slot.kind === "tool" ? slot.brush?.assetRef : undefined
        if (brushRef?.kind === "embedded") out.add(brushRef.id)
    }
}

function collectStringsWithPrefix(value: unknown, out: Set<string>): void {
    if (typeof value === "string") {
        const id = assetIdFromRef(value)
        if (id) out.add(id)
        return
    }
    // The walk cross-document moves use, so what pins a blob here is what
    // travels with a copied node.
    mapAssetRefStrings(value, "param", ref => {
        const id = assetIdFromRef(ref)
        if (id) out.add(id)
        return ref
    })
}

export function parseCanvasAssetId(assetId: string): CanvasAssetIdParts | null {
    const withLayer = assetId.match(/^canvas-(.+)-(layer-.+)\.png$/)
    if (withLayer) return { nodeId: withLayer[1], layerId: withLayer[2] }
    const single = assetId.match(/^canvas-(.+)\.png$/)
    if (single) return { nodeId: single[1], layerId: null }
    return null
}

// Lives in canvas/ (importing it from document/ would close a module cycle);
// re-exported for document consumers.
export { parseFlipbookAssetId, flipbookAssetId } from "../canvas"

/** The node id from `tlseg-<nodeId>-<sha256>` (native
 *  CanvasRecorder::SegmentAssetId); the hash is the last 64 hex characters. */
export function parseTimelapseSegmentAssetId(id: string): string | null {
    const m = /^tlseg-(.+)-([0-9a-f]{64})$/.exec(id)
    return m ? m[1] : null
}
export type { FlipbookAssetIdParts } from "../canvas"

/** A Spreadsheet node's saved workbook (#1088): `sheet-<nodeId>.ironcalc`. */
export function sheetAssetId(nodeId: string): string {
    return `sheet-${nodeId}.ironcalc`
}

/** The node id from `sheet-<nodeId>.ironcalc`, or null for another asset. */
export function parseSheetAssetId(id: string): string | null {
    const m = /^sheet-(.+)\.ironcalc$/.exec(id)
    return m ? m[1] : null
}

/** A Mesh node's saved mesh (docs/design/3d-mesh.md section 5):
 *  `mesh-<nodeId>.mmesh`. */
export function meshAssetId(nodeId: string): string {
    return `mesh-${nodeId}.mmesh`
}

/** The node id from `mesh-<nodeId>.mmesh`, or null for another asset. */
export function parseMeshAssetId(id: string): string | null {
    const m = /^mesh-(.+)\.mmesh$/.exec(id)
    return m ? m[1] : null
}

/** A Scene node's saved tables (docs/design/3d-scene-node.md 10.1):
 *  `scene-<nodeId>.mscene`. */
export function sceneAssetId(nodeId: string): string {
    return `scene-${nodeId}.mscene`
}

/** One of a Scene node's held meshes: `scene-<nodeId>.s<sourceId>.mmesh`. */
export function sceneSourceAssetId(nodeId: string, sourceId: number): string {
    return `scene-${nodeId}.s${sourceId}.mmesh`
}

/** One of a Scene node's pictures: `scene-<nodeId>.p<index>.<png|jpg>`. */
export function scenePictureAssetId(nodeId: string, index: number, extension: string): string {
    return `scene-${nodeId}.p${index}.${extension}`
}

/** An Effect node's saved effect: `effect-<nodeId>.json`. */
export function effectAssetId(nodeId: string): string {
    return `effect-${nodeId}.json`
}

/** The node id from `effect-<nodeId>.json`, or null for another asset. */
export function parseEffectAssetId(id: string): string | null {
    const m = /^effect-(.+)\.json$/.exec(id)
    return m ? m[1] : null
}

/** Which part of which Scene node an asset id names, or null for another asset. */
export function parseSceneAssetId(id: string): SceneAssetPart | null {
    let m = /^scene-(.+)\.mscene$/.exec(id)
    if (m) return { nodeId: m[1], kind: "scene" }
    m = /^scene-(.+)\.s(\d+)\.mmesh$/.exec(id)
    if (m) return { nodeId: m[1], kind: "source", sourceId: Number(m[2]) }
    m = /^scene-(.+)\.p(\d+)\.(png|jpg)$/.exec(id)
    if (m) return { nodeId: m[1], kind: "picture", index: Number(m[2]) }
    return null
}

export function findOrphanAssets(
    graph: DocumentGraph,
    assets: readonly AssetReference[],
    workspace?: DocumentWorkspace,
    retainedGraphs?: Iterable<unknown>,
): string[] {
    const reachable = collectReachableAssetIds(graph, assets, workspace, retainedGraphs)
    const orphans: string[] = []
    for (const a of assets) {
        if (!reachable.has(a.id)) orphans.push(a.id)
    }
    return orphans
}
