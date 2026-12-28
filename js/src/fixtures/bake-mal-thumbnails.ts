// The Library panel prefers a brush's baked `previewThumbnail` blob and
// falls back to live stroke replay (~1 s cold, ~300 ms per re-entry) without
// one. For every exported brush in assets/mal/library.mage this renders the
// same preview the fallback would (renderRegistryBrushPreview), embeds it as
// `malthumb-<nodeId>.png`, and points `previewThumbnail` at it.
//
// Asset ids are stable and every run overwrites in place, so re-run after any
// brush tuning. A thumbnail under a DIFFERENT id (e.g. an in-app BrushNode
// capture) is deleted.
//
// Run after `git checkout assets/mal/library.mage` to drop in-app paint
// drift. To re-bake only the brushes a branch changed, set
// MAGERIE_MAL_BAKE_ONLY to their node ids, comma-separated
// (`MAGERIE_MAL_BAKE_ONLY=mal-pencil-brush ./make-fixture.sh
// bake-mal-thumbnails`): every other thumbnail keeps its bytes, so two
// branches that tune different brushes never both rewrite all of them
// (the engine's rendering drifts between bakes). An id that is not an
// exported MAL brush fails the run. The ratchet is js/tests/omni-library-preview-cache.test.tsx ("every
// MAL brush ships a previewThumbnail blob").

import { openDocumentForEdit, type DocumentHandle, type DocumentGraph } from "../document"
import { assetIdFromRef, assetRefFor } from "../assets"
import type { AnyDocumentNode } from "../document"
import { getNodeRegistry } from "../nodes"
import { buildMalRegistry } from "../mal"
import { renderRegistryBrushPreview } from "../node-graph"

const MAL_PATH = "assets/mal/library.mage"
const PREFIX = "malthumb-"
// PNGs stay ~10-30 KB each.
const THUMB_SIZE = 256

declare const magerie: {
    gpu?: {
        encodeTextureToPng?: (textureId: string) => Uint8Array | undefined
        releaseTexture: (textureId: string) => void
    }
    canvas?: unknown
    getenv?(name: string): string
    exitApp(code: number): void
}

/** MAGERIE_MAL_BAKE_ONLY's node ids; null when unset (bake every brush). */
function bakeOnly(): Set<string> | null {
    const raw = magerie.getenv?.("MAGERIE_MAL_BAKE_ONLY") ?? ""
    const ids = raw.split(",").map(s => s.trim()).filter(s => s !== "")
    return ids.length > 0 ? new Set(ids) : null
}

export function bakeMalThumbnails(): void {
    // Populators dispatch at bundle-eval time; the renderer may finish
    // initializing a tick later.
    const started = Date.now()
    const tryRun = (): void => {
        if (!magerie.gpu?.encodeTextureToPng || !magerie.canvas) {
            if (Date.now() - started > 10000) {
                console.error("[bake-mal-thumbnails] GPU / canvas bindings not available (headless boot without renderer?)")
                magerie.exitApp(1)
                return
            }
            setTimeout(tryRun, 50)
            return
        }
        run()
    }
    tryRun()
}

function run(): void {
    const opened = openDocumentForEdit(MAL_PATH, getNodeRegistry())
    if (!opened.ok) {
        console.error(`[bake-mal-thumbnails] openDocumentForEdit failed: ${opened.error.message}`)
        magerie.exitApp(1)
        return
    }
    const handle: DocumentHandle = opened.value

    try {
        // Over the SAME handle, so shape/grain resolve through the Library
        // tab's seam. Never call registry.close(): it closes the edit handle.
        const registry = buildMalRegistry(handle, MAL_PATH)

        const paramPatch = new Map<string, string>() // brushId → previewThumbnail ref
        let baked = 0
        const failed: string[] = []

        const only = bakeOnly()
        const brushes = registry.list().filter(m => m.type === "brush")
        const unknown = only ? [...only].filter(id => !brushes.some(m => m.id === id)) : []
        if (unknown.length > 0) {
            console.error(`[bake-mal-thumbnails] MAGERIE_MAL_BAKE_ONLY names no MAL brush: ${unknown.join(", ")}`)
            handle.close()
            magerie.exitApp(1)
            return
        }

        for (const meta of brushes) {
            if (only && !only.has(meta.id)) continue
            const texId = renderRegistryBrushPreview(meta.id, registry, THUMB_SIZE)
            if (!texId) { failed.push(`${meta.label} (render)`); continue }
            const png = magerie.gpu!.encodeTextureToPng!(texId)
            magerie.gpu!.releaseTexture(texId)
            if (!png || png.byteLength === 0) { failed.push(`${meta.label} (encode)`); continue }

            const assetId = `${PREFIX}${meta.id}.png`
            const node = registry.getNode(meta.id)
            const oldRef = (node?.params as { previewThumbnail?: string } | undefined)?.previewThumbnail
            const oldId = oldRef ? assetIdFromRef(oldRef) : null
            if (oldId && oldId !== assetId) {
                try { handle.deleteAsset(oldId) } catch { /* absent */ }
            }
            try { handle.deleteAsset(assetId) } catch { /* absent */ }
            const buf = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
            handle.writeAsset(assetId, "thumbnail", buf)
            paramPatch.set(meta.id, assetRefFor(assetId))
            baked++
        }

        if (failed.length > 0) {
            console.error(`[bake-mal-thumbnails] failed for: ${failed.join(", ")}`)
            handle.close()
            magerie.exitApp(1)
            return
        }

        if (baked > 0) {
            const graph: DocumentGraph = handle.document.graph
            const mergedNodes = graph.nodes.map(n => {
                const ref = paramPatch.get(n.id)
                if (!ref) return n
                // A plain record: spreading the typed params made TypeScript
                // compare every node type pairwise (TS2859, too complex).
                const params: Record<string, unknown> = { ...(n.params ?? {}), previewThumbnail: ref }
                return { ...n, params } as AnyDocumentNode
            })
            handle.updateGraph({ nodes: mergedNodes, connections: graph.connections })
            const saved = handle.save()
            handle.close()
            if (!saved.ok) {
                console.error(`[bake-mal-thumbnails] save failed: ${saved.error.message}`)
                magerie.exitApp(1)
                return
            }
        } else {
            handle.close()
        }

        console.log(`[bake-mal-thumbnails] baked ${baked} brush thumbnail(s)`)
        magerie.exitApp(0)
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`[bake-mal-thumbnails] ${msg}`)
        try { handle.close() } catch { /* ignore */ }
        magerie.exitApp(1)
    }
}
