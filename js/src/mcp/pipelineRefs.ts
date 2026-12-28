// The native/GPU-backed half of MCPAppRefs.pipeline: keeps the magerie.gpu +
// NativePipelineEngine coupling out of app/App.tsx and the transport-agnostic
// createContext.

import type { NativePipelineEngine } from "../pipeline"
import { createGPUContext } from "../pipeline"
import { renderRenderableToTexture } from "../nodes"
import { composeImageArraySheet } from "../image-array"
// Not `magerie.crypto.base64Encode`: that would add `crypto` to this file's
// local `declare const magerie`, and check-binding-decls ratchets those down.
import { base64Encode } from "../document"
import type { MCPAppRefs } from "./types"

// Native GPU + video surfaces used for image export, thumbnail encoding,
// and read_output video frame capture.
declare const magerie: {
    gpu?: {
        exportTexture(textureId: string, path: string, format: string, quality: number): boolean
        resizeTexture(textureId: string, width: number, height: number): string
        releaseTexture(textureId: string): void
        encodeTextureToPng(textureId: string): Uint8Array | undefined
        encodeTextureToBytes(textureId: string, format: string, quality?: number): Uint8Array | undefined
    }
    video?: {
        isAvailable(): boolean
        thumbnail(
            path: string,
            timeSec: number,
            maxDim: number,
            callback: (result: { textureId: string; width: number; height: number } | null) => void
        ): void
    }
}

/** JPEG quality for read_output thumbnails — a preview, not an asset, so a low
 *  factor keeps high-entropy (noise/photo) content well under the client's
 *  tool-output token budget where PNG would overrun it. */
const THUMBNAIL_JPEG_QUALITY = 70

/**
 * Downscale a GPU texture to fit `maxSize` (longest edge, never upscaling)
 * and encode it as base64: JPEG by default (THUMBNAIL_JPEG_QUALITY says why
 * not PNG), PNG for the picture tool, which wants exact colours and edges.
 * Undefined when the platform has no encoder or the texture is gone.
 */
function encodeThumbnail(textureId: string, width: number, height: number, maxSize: number, format: "jpeg" | "png" = "jpeg"): { base64: string; mime: string } | undefined {
    const gpu = magerie.gpu
    if (!gpu) return undefined

    let tw = width
    let th = height
    const longest = Math.max(width, height)
    if (longest > maxSize && longest > 0) {
        const scale = maxSize / longest
        tw = Math.max(1, Math.round(width * scale))
        th = Math.max(1, Math.round(height * scale))
    }

    let encodeId = textureId
    let temp: string | undefined
    if (tw !== width || th !== height) {
        temp = gpu.resizeTexture(textureId, tw, th)
        if (temp) encodeId = temp
    }

    const bytes = gpu.encodeTextureToBytes(encodeId, format, THUMBNAIL_JPEG_QUALITY)
    if (temp) gpu.releaseTexture(temp)
    if (!bytes || bytes.length === 0) return undefined
    return { base64: base64Encode(bytes), mime: format === "png" ? "image/png" : "image/jpeg" }
}

/** The native-backed `pipeline` portion of MCPAppRefs. */
export function createMCPPipelineRefs(
    engine: NativePipelineEngine,
    getNodeOutput: (nodeId: string, portId: string) => unknown,
    execute: () => void,
    /** The open document's assets: a frame with no live canvas (its board
     *  not shown since the open) resolves from its saved asset. */
    readAsset: (ref: string) => ArrayBuffer | null = () => null,
): MCPAppRefs["pipeline"] {
    return {
        getNodeOutput: (nodeId, portId) => getNodeOutput(nodeId, portId ?? "out-image"),
        getInteriorOutput: (path, nodeId, portId) => engine.getInteriorOutput(path, nodeId, portId ?? "out-image"),
        execute: () => execute(),
        setBlockingAssetLoads: on => engine.setBlockingAssetLoads(on),
        getWorkingScale: () => engine.getWorkingScale(),
        setWorkingScale: scale => engine.setWorkingScale(scale),
        exportTexture: (textureId, filePath, format, quality) =>
            magerie.gpu ? magerie.gpu.exportTexture(textureId, filePath, format, quality) : false,
        encodeThumbnail,
        // renderer2d readback: render the recipe through the same primitive
        // the Renderer 2D node's executor uses. The caller (createContext's
        // renderer2d case) releases the returned texture after thumbnailing.
        renderRecipe: (renderable, metadata, time) => {
            const gpu = createGPUContext()
            if (!gpu) return undefined
            return renderRenderableToTexture(renderable, metadata, gpu, time) ?? undefined
        },
        releaseTexture: (textureId) => { magerie.gpu?.releaseTexture(textureId) },
        // read_output on an imageArray port (a Flipbook's frames): one grid
        // texture of every frame, resolved as the board resolves them: the
        // live canvas, else the saved asset. A frame with neither stays
        // blank paper.
        composeFrameSheet: (desc, cell) => {
            const gpu = createGPUContext()
            if (!gpu) return null
            return composeImageArraySheet(desc, { readAsset, gpu }, cell)
        },
        // Video frame capture: decode one source frame at timeSec via the
        // native video engine (async worker decode, callback on the main
        // thread). The caller owns the returned texture reference.
        decodeVideoFrame: (sourcePath, timeSec, maxDim) => new Promise(resolve => {
            const video = magerie.video
            if (!video || !video.isAvailable()) {
                resolve(undefined)
                return
            }
            video.thumbnail(sourcePath, timeSec, maxDim, result => resolve(result ?? undefined))
        }),
        getState: () => engine.getState(),
        getActivity: () => engine.getActivity(),
        getRetryingNodes: () => engine.getRetryingNodes(),
        getWaiting: () => engine.getWaiting(),
        onStateChange: (cb) => {
            const offChange = engine.on("stateChange", cb)
            const offError = engine.on("error", cb)
            return () => { offChange(); offError() }
        },
    }
}
