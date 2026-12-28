// Falls back to a disk round-trip when `gpu.encodeTextureToPng` is missing or
// fails; the temp file is deleted before return.

import type { EncodeTexturePngFs, EncodeTexturePngGpu } from "./types"

export function encodeTexturePng(
    gpu: EncodeTexturePngGpu,
    fs: EncodeTexturePngFs,
    textureId: string,
    debugTag: string,
): ArrayBuffer | null {
    const encoded = gpu.encodeTextureToPng?.(textureId)
    if (encoded) {
        // The binding hands over its own copy: its buffer when the view spans
        // all of it (#922 M7), else one copy of the view.
        return encoded.byteOffset === 0 && encoded.byteLength === encoded.buffer.byteLength
            ? encoded.buffer as ArrayBuffer
            : encoded.slice().buffer
    }
    const tempPath = `${fs.tempDir}/magerie-${debugTag}-${Date.now()}.png`
    const ok = gpu.exportTexture(textureId, tempPath, "png", 100)
    if (!ok) return null
    const readResult = fs.readFileBuffer(tempPath)
    try { fs.delete(tempPath) } catch { /* ignore */ }
    return readResult.ok && readResult.value ? readResult.value : null
}
