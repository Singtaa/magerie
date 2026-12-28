// The only disk-touching part of the pixel clipboard: the native clipboard
// image API is file-path based on both platforms, so every round trip with
// another app goes through a temp PNG. Alpha survives (macOS adds
// NSPasteboardTypePNG beside TIFF, Windows writes CF_DIBV5 with bV5AlphaMask).

import { encodeTexturePng } from "../pipeline"

/**
 * Best-effort: false on any failure, and internal paste never depends on it.
 * Synchronous full encode on purpose: the OS clipboard must hold the bytes
 * the instant the user switches apps, so there is no later moment.
 */
export function publishTextureToOSClipboard(textureId: string): boolean {
    const gpu = magerie.gpu
    if (!gpu) return false
    if (typeof magerie.copyImageToClipboard !== "function") return false
    const tempDir = typeof magerie.fs !== "undefined" ? magerie.fs.tempDir : "/tmp"
    const tempPath = `${tempDir}/magerie-pixel-copy-${Date.now()}.png`
    try {
        if (!gpu.exportTexture(textureId, tempPath, "png", 100)) return false
        return magerie.copyImageToClipboard(tempPath)
    } finally {
        try { magerie.fs?.delete(tempPath) } catch { /* temp sweep handles it */ }
    }
}

/** For paste-as-new-Image-node (bytes go to embedBuffer). Not
 *  gpu.encodeTextureToPng: that is macOS-only, and the helper falls back to
 *  a disk round trip on Windows. */
export function encodePixelBufferPng(textureId: string): ArrayBuffer | null {
    const gpu = magerie.gpu
    if (!gpu || typeof magerie.fs === "undefined") return null
    return encodeTexturePng(gpu, magerie.fs, textureId, "pixel-paste")
}
