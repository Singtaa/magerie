// Per-image-node lasso clip mask cache for the painting surface: the GPU clip
// mask a stroke must respect under the current selection. Prefers the native
// registry-owned `maskForCanvas`, falling back to the JS rasterizer for rotated
// nodes. Owns the cache and its release discipline.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { computeContainTransform } from "../imageContainTransform"
import { nodePaintableSize } from "../flipbookLayout"
import { buildBrushClipMask, hasSelection, type Selection } from "../../lasso"
import type { NativeSessionEntry } from "./usePainting"
import type { UsePaintingLassoMaskOptions, UsePaintingLassoMaskResult } from "./types"

export function usePaintingLassoMask(options: UsePaintingLassoMaskOptions): UsePaintingLassoMaskResult {
    const { nativeSessionsRef } = options

    // Per-image-node lasso clip mask cache (when LassoState's native cache
    // can't be used — e.g. rotated nodes).
    interface LassoMaskCacheEntry {
        maskId: string
        selectionVersion: number
        transformHash: string
        canvasW: number
        canvasH: number
    }
    const lassoMaskCacheRef = useRef(new Map<string, LassoMaskCacheEntry>())

    // Hash of the node + canvas-dim state that affects buildBrushClipMask's
    // world->canvas transform; compared with ===.
    const computeNodeTransformHash = useCallback((node: GraphNode, canvasW: number, canvasH: number): string => {
        return `${node.x}|${node.y}|${node.width ?? 0}|${node.height ?? 0}|${node.rotation ?? 0}|${canvasW}|${canvasH}`
    }, [])

    /**
     * Lasso clip mask for an image node under the current selection:
     *   - mask texture id: pass to `session.setSelectionMask`
     *   - "": no selection, no clip
     *   - null: a selection that misses this node; skip painting
     * The JS fallback is for rotated nodes: the native rasterizer assumes
     * axis-aligned mask grids.
     */
    const getOrBuildLassoMask = useCallback((
        node: GraphNode,
        selection: Selection | null,
        canvasW: number,
        canvasH: number,
    ): string | null | "" => {
        const cache = lassoMaskCacheRef.current
        const cached = cache.get(node.id)

        if (!selection || !hasSelection(selection)) {
            if (cached) {
                magerie.gpu?.releaseTexture(cached.maskId)
                cache.delete(node.id)
            }
            return ""
        }

        const hash = computeNodeTransformHash(node, canvasW, canvasH)

        // Native maskForCanvas path: registry-owned mask texture (borrowed
        // by the caller — do NOT release). Requires a live native session
        // and an axis-aligned node (rotation 0).
        if ((node.rotation ?? 0) === 0
            && !node.instanceOf
            && typeof magerie !== "undefined"
            && magerie.lasso?.state) {
            const sessionEntry = nativeSessionsRef.current.get(node.id)
            if (sessionEntry) {
                const nodeW = node.width ?? NODE_WIDTH
                const nodeH = node.height ?? NODE_HEIGHT
                // Contain box = the node's paintable area (minus flipbook chrome):
                // must match buildBrushClipMask's makeNodeTransform or the native and
                // JS mask paths drift.
                const area = nodePaintableSize(node.type, nodeW, nodeH)
                const tx = computeContainTransform(area.w, area.h, canvasW, canvasH)
                const pxPerUnit = tx.scale > 0 ? 1 / tx.scale : 1
                const originX = node.x + tx.offsetX
                const originY = node.y + tx.offsetY
                const texId = magerie.lasso.state.maskForCanvas(
                    sessionEntry.session.canvasId,
                    originX, originY,
                    pxPerUnit,
                    hash,
                )
                if (texId) {
                    if (cached) {
                        magerie.gpu?.releaseTexture(cached.maskId)
                        cache.delete(node.id)
                    }
                    return texId
                }
                return null
            }
            // No session yet (first dab): fall through to JS rasterizer.
        }

        if (cached
            && cached.selectionVersion === selection.version
            && cached.transformHash === hash
            && cached.canvasW === canvasW
            && cached.canvasH === canvasH) {
            return cached.maskId
        }

        if (cached) {
            magerie.gpu?.releaseTexture(cached.maskId)
            cache.delete(node.id)
        }

        const mask = buildBrushClipMask(selection, node, { w: canvasW, h: canvasH })
        if (!mask) return null

        const maskId = magerie.gpu?.createMaskTexture(mask, canvasW, canvasH)
        if (!maskId) return null

        cache.set(node.id, {
            maskId,
            selectionVersion: selection.version,
            transformHash: hash,
            canvasW,
            canvasH,
        })
        return maskId
    }, [computeNodeTransformHash, nativeSessionsRef])

    const clearLassoMaskCache = useCallback((): void => {
        const cache = lassoMaskCacheRef.current
        for (const entry of cache.values()) {
            magerie.gpu?.releaseTexture(entry.maskId)
        }
        cache.clear()
    }, [])

    return { getOrBuildLassoMask, clearLassoMaskCache }
}
