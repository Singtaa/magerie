// pipeline/gpu: the module's public types (#926 A8).

// encodeTexturePng's gpu/fs params are structural, so both GPUContext and the
// raw `magerie.gpu` / `magerie.fs` satisfy them.

export interface EncodeTexturePngGpu {
    encodeTextureToPng?(textureId: string): Uint8Array | undefined
    exportTexture(textureId: string, path: string, format: string, quality: number): boolean
}

export interface EncodeTexturePngFs {
    readonly tempDir: string
    readFileBuffer(path: string): { ok: boolean; value?: ArrayBuffer }
    delete(path: string): unknown
}
