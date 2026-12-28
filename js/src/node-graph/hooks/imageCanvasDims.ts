// The one place that decides how big a node's native paint session (and
// every layer added to it) is.
//
// An Image node's `canvasWidth`/`canvasHeight` can be a STALE SQUARE (the
// 1024 default) after paths that never restamp them (asset picker, MAL add,
// omni, docs saved by those). Sizing a session from them collapses a
// non-square image to its top-left square, so a REAL texture's measured size
// always wins.

import type { GraphNode } from "../types"
import { assetIdFromRef, isEmbeddedAssetRef } from "../../assets"
import { NODE_WIDTH, NODE_HEIGHT, BRUSH_PREVIEW_HEIGHT } from "../types"
import { NODE_PREVIEW_PADDING_H } from "../nodePreviewLayout"

/** The true canvas size, or null before the pipeline outputs a texture. */
export function nodeOutputSize(
    nodeId: string,
    nodeOutputTextures?: Map<string, string>,
): { width: number; height: number } | null {
    const outTex = nodeOutputTextures?.get(nodeId)
    if (outTex && magerie.gpu?.hasTexture(outTex)) {
        const s = magerie.gpu.getTextureSize(outTex)
        if (s && s.width > 0 && s.height > 0) return { width: s.width, height: s.height }
    }
    return null
}

/** A canvas's size without loading anything, for a per-move read (the Pixel
 *  brush ring): its paint session's canvas, else its output, else its
 *  params. */
export function quickCanvasSize(
    node: GraphNode,
    sessionCanvasId: string | undefined,
    nodeOutputTextures?: Map<string, string>,
): { w: number; h: number } {
    const handle = sessionCanvasId ? magerie.canvas?.get(sessionCanvasId) : undefined
    if (handle) return { w: handle.width, h: handle.height }
    const out = nodeOutputSize(node.id, nodeOutputTextures)
    if (out) return { w: out.width, h: out.height }
    const p = node.params as Record<string, unknown> | undefined
    return { w: (p?.canvasWidth as number) || 1024, h: (p?.canvasHeight as number) || 1024 }
}

/** The real output size over the caller's fallback (non-paint callers pass
 *  the stale-square params). Brush nodes have no output and keep it. */
export function imageSessionDims(
    node: GraphNode | undefined,
    fallbackW: number,
    fallbackH: number,
    nodeOutputTextures?: Map<string, string>,
): { w: number; h: number } {
    if (node?.type === "image") {
        const out = nodeOutputSize(node.id, nodeOutputTextures)
        if (out) return { w: out.width, h: out.height }
    }
    return { w: fallbackW, h: fallbackH }
}

/** The FULL bootstrap, not the possibly stale-square fallback, clamped to
 *  the native layer when that is > 0. */
export function bootstrapBlitExtent(
    bootstrapId: string,
    fallbackW: number,
    fallbackH: number,
    layerW: number,
    layerH: number,
): { w: number; h: number } {
    const bsize = magerie.gpu?.getTextureSize?.(bootstrapId)
    let w = bsize?.width || fallbackW
    let h = bsize?.height || fallbackH
    if (layerW > 0) w = Math.min(w, layerW)
    if (layerH > 0) h = Math.min(h, layerH)
    return { w, h }
}

export { letterboxThumbnail } from "../../pipeline"

export interface ResolveNodeTextureDeps {
    /** Holds `paintCanvasTextureId:<layer>`. */
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    nodeOutputTextures?: Map<string, string>
    readAsset?: (ref: string) => ArrayBuffer | null
}

/**
 * Dimension priority, so a non-square image keeps its aspect:
 *   1. the layer's own paint texture (`paintCanvasTextureId:<layer>`)
 *   2. the node's composited output
 *   3. the params, which may be a stale square
 * Sessions are created at these dims: the chokepoint for paint, erase,
 * duplicate and lasso.
 */
export function resolveNodeTexture(
    node: GraphNode,
    layerId: string | undefined,
    deps: ResolveNodeTextureDeps,
): { texId: string | undefined; texW: number; texH: number } {
    if (node.type === "brush") {
        const previewPad = node.minimal ? 0 : NODE_PREVIEW_PADDING_H
        const previewW = (node.width ?? NODE_WIDTH) - previewPad * 2
        const previewH = BRUSH_PREVIEW_HEIGHT
        const scale = 1024 / Math.max(previewW, previewH)
        return { texId: undefined, texW: Math.round(previewW * scale), texH: Math.round(previewH * scale) }
    }

    const nodeW = node.width ?? NODE_WIDTH
    const nodeH = node.height ?? NODE_HEIGHT
    const nodeParams = node.params as Record<string, unknown> | undefined
    let texW = layerId ? ((nodeParams?.canvasWidth as number) || 1024) : nodeW
    let texH = layerId ? ((nodeParams?.canvasHeight as number) || 1024) : nodeH

    let texId: string | undefined
    if (layerId) {
        const getState = deps.getNodeInstanceState
        const layerTex = getState?.<string>(node.id, `paintCanvasTextureId:${layerId}`)
        if (layerTex && magerie.gpu?.hasTexture(layerTex)) {
            texId = layerTex
            const texSize = magerie.gpu.getTextureSize(layerTex)
            if (texSize) {
                texW = texSize.width
                texH = texSize.height
            }
        } else {
            // A new, duplicated or upper layer has no texture yet: without this
            // it becomes an empty square.
            const outSize = nodeOutputSize(node.id, deps.nodeOutputTextures)
            if (outSize) {
                texW = outSize.width
                texH = outSize.height
            }
        }
    } else {
        texId = deps.nodeOutputTextures?.get(node.id)
        if (texId) {
            const texSize = magerie.gpu?.getTextureSize(texId)
            if (texSize) {
                texW = texSize.width
                texH = texSize.height
            } else {
                texId = undefined
            }
        }
    }

    // Loaded eagerly so syncNativeLayersForNode's bootstrap has something to
    // seed from.
    if (!texId && node.type === "image" && !layerId) {
        const assetRef = nodeParams?.assetRef as string | undefined
        if (assetRef) {
            let result: { textureId: string; width: number; height: number } | null | undefined
            if (isEmbeddedAssetRef(assetRef) && deps.readAsset) {
                const bytes = deps.readAsset(assetRef)
                if (bytes) result = magerie.gpu?.loadImageFromBytes(bytes)
            } else {
                result = magerie.gpu?.loadImageFromFile(assetRef)
            }
            if (result) {
                texId = result.textureId
                texW = result.width
                texH = result.height
                // The caller releases it after the bootstrap blit.
            }
        }
    }
    return { texId, texW, texH }
}

/** The document asset ids of the pictures an Image node's new paint session
 *  can start out showing exactly: the embedded import its bottom layer
 *  started from, and that layer's saved file. The timelapse records a first
 *  frame equal to one of them as a reference to it (offerTimelapseSources). */
export function timelapseSourceIds(node: GraphNode | undefined): string[] {
    if (!node || node.type !== "image") return []
    const params = node.params as { assetRef?: unknown; layers?: ReadonlyArray<{ id: string }> } | undefined
    const ids: string[] = []
    const imported = typeof params?.assetRef === "string" ? assetIdFromRef(params.assetRef) : null
    if (imported) ids.push(imported)
    const bottom = params?.layers?.[0]?.id
    if (bottom) ids.push(`canvas-${node.id}-${bottom}.png`)
    return ids
}

/**
 * Priority: per-layer paint state -> bottom-layer `snapshotTextureId` -> a
 * synchronous `params.assetRef` decode, which closes the late-decode race
 * for an import (settleStagedLayers in unloadedArt closes it for saved
 * layers). `mal:` refs need the async resolver.
 */
export function seedNativeLayerBootstrap(opts: {
    nodeId: string
    layerId: string
    isBottomLayer: boolean
    nativeLayerId: string
    handle: { layerTextureId(nid: string): string; width: number; height: number } | null
    canvasW: number
    canvasH: number
    assetRef?: string
    getState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    readAsset: (ref: string) => ArrayBuffer | null
}): void {
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    if (!gpu?.blitTexture) return
    let bootstrapId = opts.getState?.<string>(opts.nodeId, `paintCanvasTextureId:${opts.layerId}`)
    if (!bootstrapId && opts.isBottomLayer) {
        bootstrapId = opts.getState?.<string>(opts.nodeId, "snapshotTextureId")
    }
    // Synchronous decodes are owned (released below); state textures never.
    let owned: string | undefined
    if (!bootstrapId && opts.isBottomLayer && opts.assetRef && !opts.assetRef.startsWith("mal:")) {
        if (isEmbeddedAssetRef(opts.assetRef)) {
            const bytes = opts.readAsset(opts.assetRef)
            owned = bytes ? gpu.loadImageFromBytes(bytes)?.textureId : undefined
        } else {
            owned = gpu.loadImageFromFile(opts.assetRef)?.textureId
        }
        if (owned) bootstrapId = owned
    }
    if (bootstrapId && gpu.hasTexture(bootstrapId)) {
        const nativeTex = opts.handle?.layerTextureId(opts.nativeLayerId) ?? ""
        if (nativeTex && gpu.hasTexture(nativeTex)) {
            const { w, h } = bootstrapBlitExtent(
                bootstrapId, opts.canvasW, opts.canvasH, opts.handle?.width ?? 0, opts.handle?.height ?? 0)
            gpu.blitTexture(nativeTex, bootstrapId, 0, 0, 0, 0, w, h, 0, 1.0)
        }
    }
    if (owned) gpu.releaseTexture(owned)
}
