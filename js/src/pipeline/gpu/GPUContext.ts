import type { GPUContext, GPUContextAdapters } from "../types"

export function isGPUAvailable(): boolean {
    return typeof magerie !== "undefined" && typeof magerie.gpu !== "undefined"
}

export function createGPUContext(): GPUContext | undefined {
    const gpu = isGPUAvailable() ? magerie.gpu : undefined
    if (!gpu) {
        return undefined
    }

    const adapters: Required<GPUContextAdapters> = {
        createNoiseTexture(width, height, noiseType, scale, seed, octaves, persistence,
            offsetX, offsetY, scaleY, voronoiMode, shaping) {
            // Shaping defaults are the old kernel constants: omitting the object
            // reproduces the unshaped noise byte for byte.
            return gpu.createNoiseTexture(
                width, height, noiseType, scale, seed, octaves, persistence,
                offsetX ?? 0, offsetY ?? 0, scaleY ?? scale, voronoiMode ?? 0,
                shaping?.lacunarity ?? 2, shaping?.warp ?? 0, shaping?.fractal ?? 0,
                shaping?.tile ?? false, shaping?.float32 ?? false,
            )
        },

        drawCanvas2D(destId, width, height, pixelRatio, ops, textureIds) {
            // ops.buffer is exactly opCount*8 bytes: finish() returns a sized slice.
            gpu.drawCanvas2D(destId, width, height, pixelRatio, ops.buffer as ArrayBuffer, ops.length, textureIds)
        },

        loadImageFromBytesAsync(bytes, cacheKey) {
            return new Promise((resolve) => {
                gpu.loadImageFromBytesAsync(bytes, cacheKey, (result) => resolve(result))
            })
        },

        loadImageFromDocumentAsync(location) {
            return new Promise((resolve) => {
                gpu.loadImageFromDocumentAsync(location.path, location.id, location.hash, (result) => resolve(result))
            })
        },

        applyTransform(textureId, translateX, translateY, scale, rotation, flipX, flipY) {
            return gpu.applyTransform(
                textureId, translateX, translateY, scale, rotation,
                flipX ? 1 : 0, flipY ? 1 : 0
            )
        },

        applyMask(textureId, maskId, invert) {
            return gpu.applyMask(textureId, maskId, invert ? 1 : 0)
        },

        applyTile(textureId, repeatX, repeatY, offsetX, offsetY, mirror) {
            return gpu.applyTile(textureId, repeatX, repeatY, offsetX, offsetY, mirror ? 1 : 0)
        },

        rotateTexture90(textureId, clockwise) {
            return gpu.rotateTexture90(textureId, clockwise ? 1 : 0)
        },

        extractColorPalette(textureId, downsampleSize, k, sortMode, ignoreTransparent) {
            return gpu.extractColorPalette(textureId, downsampleSize, k, sortMode, ignoreTransparent ? 1 : 0)
        },

        extractColorPaletteAsync(textureId, downsampleSize, k, sortMode, ignoreTransparent) {
            return new Promise(resolve => {
                gpu.extractColorPaletteAsync(textureId, downsampleSize, k, sortMode, ignoreTransparent ? 1 : 0,
                    palette => resolve(palette ?? undefined))
            })
        },

        applyKeyRegionsAsync(textureId, mode, gradientSeed) {
            return new Promise(resolve => {
                gpu.applyKeyRegionsAsync(textureId, mode, gradientSeed, result => resolve(result))
            })
        },

        computeDrainageAsync(textureId, seaLevel, edgesDrain) {
            return new Promise(resolve => {
                gpu.computeDrainageAsync(textureId, seaLevel, edgesDrain, result => resolve(result || null))
            })
        },

        computeRouteAsync(textureId, start, end, base, block, smooth) {
            return new Promise(resolve => {
                gpu.computeRouteAsync(textureId, start[0], start[1], end[0], end[1], base, block, smooth,
                    points => resolve(points || null))
            })
        },

        applyParticles(outW, outH, particles, shapeType, color, bg, blendMode) {
            return gpu.applyParticles(
                outW, outH, particles, shapeType,
                color.r, color.g, color.b, bg.r, bg.g, bg.b, bg.a, blendMode ?? 0,
            )
        },

        compileAndRunShader(source, inputTextureId, width, height, paramsX, paramsY, paramsZ, paramsW,
            additionalTextureIds, userUniforms, outputFormat) {
            return gpu.compileAndRunShader(
                source, inputTextureId, width, height,
                paramsX, paramsY, paramsZ, paramsW,
                additionalTextureIds ?? [],
                userUniforms ?? [],
                // MatchInput, not the binding's RGBA8: an RGBA8 default
                // re-quantized a 16F chain at every JS-shader hop. An 8-bit
                // chain stays byte-identical and a generator (no input) gets
                // RGBA8 natively; the cost is 16F intermediates in a 16F chain.
                outputFormat ?? 2,   // 2 = ShaderOutputFormat.MatchInput
            )
        },
    }
    // The binding's functions ignore `this`, so copying them is enough.
    return { ...gpu, ...adapters }
}

export function getGPUTextureCount(): number {
    return isGPUAvailable() ? magerie.gpu!.getTextureCount() : 0
}
