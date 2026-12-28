// Shared mock helpers for node execution tests.
// Eliminates duplication of createMockContext, createMockGPU,
// createGPUImageInput, and createCPUImageInput across 20+ test files.

import type { ExecutionContext, NodeOutput, GPUContext } from "../../src/pipeline"

// Mock Execution Context

/** Writes as the engine does (NativePipelineEngine.writeInstanceState):
 *  undefined or null clears the key, it is never stored. */
function writeState(stateMap: Map<string, unknown>, key: string, value: unknown): void {
    if (value === undefined || value === null) stateMap.delete(key)
    else stateMap.set(key, value)
}

/**
 * Creates a getState function backed by the given stateMap.
 * Use when you need to share state across multiple context creations
 * or pre-populate state before execution.
 */
export function mockGetState(stateMap: Map<string, unknown>) {
    return function getState<T>(key: string): T | undefined {
        return stateMap.get(key) as T | undefined
    }
}

/**
 * Creates a setState function backed by the given stateMap.
 * Use when you need to share state across multiple context creations
 * or pre-populate state before execution.
 */
export function mockSetState(stateMap: Map<string, unknown>) {
    return function setState<T>(key: string, value: T): void {
        writeState(stateMap, key, value)
    }
}

/**
 * Creates a mock ExecutionContext with sensible defaults.
 * All fields can be overridden via the `overrides` parameter.
 *
 * Default nodeId is "test-node" and outputSize is 64x64.
 */
export function createMockContext(overrides?: Partial<ExecutionContext>): ExecutionContext {
    const stateMap = new Map<string, unknown>()
    // Cross-node state map: nodeId -> (key -> value), backs getNodeState /
    // setNodeState for tests that exercise subgraph inner-node scoping.
    const crossNodeState = new Map<string, Map<string, unknown>>()
    return {
        nodeId: "test-node",
        getInput: (_portId: string) => null,
        reportProgress: (_progress: number) => {},
        isCancelled: () => false,
        readAsset: (_assetRef: string) => null,
        outputSize: { width: 64, height: 64 },
        time: 0,
        isPlaying: false,
        getState: function<T>(key: string): T | undefined { return stateMap.get(key) as T | undefined },
        setState: function<T>(key: string, value: T): void { writeState(stateMap, key, value) },
        getNodeState: function<T>(otherId: string, key: string): T | undefined {
            return crossNodeState.get(otherId)?.get(key) as T | undefined
        },
        setNodeState: function<T>(otherId: string, key: string, value: T): void {
            let m = crossNodeState.get(otherId)
            if (!m) { m = new Map(); crossNodeState.set(otherId, m) }
            writeState(m, key, value)
        },
        ...overrides,
    }
}

// Mock GPU Context

export type GPUCall = { method: string; args: unknown[] }

/**
 * Creates a mock GPUContext that records all method calls.
 * Returns auto-incrementing texture IDs (e.g. "chan-r-1", "blurred-2").
 *
 * GPU methods are stubbed with reasonable defaults. Pass `overrides`
 * to replace specific methods (e.g. to simulate failure).
 *
 * Returns `{ gpu, calls, releasedTextures }` where:
 * - `gpu` is the mock GPUContext
 * - `calls` records every GPU method invocation
 * - `releasedTextures` tracks textures passed to releaseTexture
 */
export function createMockGPU(overrides?: Partial<GPUContext>) {
    let nextId = 1
    const calls: GPUCall[] = []
    const releasedTextures: string[] = []

    const gpu: Partial<GPUContext> = {
        splitChannels(textureId: string) {
            calls.push({ method: "splitChannels", args: [textureId] })
            return {
                r: `chan-r-${nextId++}`,
                g: `chan-g-${nextId++}`,
                b: `chan-b-${nextId++}`,
                a: `chan-a-${nextId++}`,
            }
        },
        mergeChannels(rId: string, gId: string, bId: string, aId: string, w: number, h: number) {
            calls.push({ method: "mergeChannels", args: [rId, gId, bId, aId, w, h] })
            return `merged-${nextId++}`
        },
        createBlankTexture(w: number, h: number, r: number, g: number, b: number, a: number) {
            calls.push({ method: "createBlankTexture", args: [w, h, r, g, b, a] })
            return `blank-${nextId++}`
        },
        createTextureFromRGBA(bytes: Uint8Array, w: number, h: number) {
            calls.push({ method: "createTextureFromRGBA", args: [bytes, w, h] })
            return `rgba-${nextId++}`
        },
        createGradientTexture(w: number, h: number, gradientType: number, angle: number, centerX: number, centerY: number, stops: number[], geometry?: number[]) {
            calls.push({ method: "createGradientTexture", args: [w, h, gradientType, angle, centerX, centerY, stops, geometry] })
            return `grad-${nextId++}`
        },
        clearTexture(id: string, r: number, g: number, b: number, a: number) {
            calls.push({ method: "clearTexture", args: [id, r, g, b, a] })
        },
        blendTexturesRegion(destId: string, baseId: string, topId: string, blendMode: number, opacity: number, x: number, y: number, w: number, h: number) {
            calls.push({ method: "blendTexturesRegion", args: [destId, baseId, topId, blendMode, opacity, x, y, w, h] })
        },
        blitTexture(destId: string, srcId: string, dstX: number, dstY: number, srcX: number, srcY: number, w: number, h: number, blendMode: number, opacity: number) {
            calls.push({ method: "blitTexture", args: [destId, srcId, dstX, dstY, srcX, srcY, w, h, blendMode, opacity] })
        },
        blitTextureAffine(destId: string, srcId: string, dstX: number, dstY: number, dstW: number, dstH: number, scaleX: number, scaleY: number, rotation: number, blendMode: number, opacity: number) {
            calls.push({ method: "blitTextureAffine", args: [destId, srcId, dstX, dstY, dstW, dstH, scaleX, scaleY, rotation, blendMode, opacity] })
        },
        // False, as a renderer with no compute path: callers take their fallback.
        blitTextureAffineClipped(destId: string, srcId: string, clipId: string, dstX: number, dstY: number, dstW: number, dstH: number, scaleX: number, scaleY: number, rotation: number, blendMode: number, opacity: number) {
            calls.push({ method: "blitTextureAffineClipped", args: [destId, srcId, clipId, dstX, dstY, dstW, dstH, scaleX, scaleY, rotation, blendMode, opacity] })
            return false
        },
        createMaskTexture(alphaBytes: Uint8Array, w: number, h: number) {
            calls.push({ method: "createMaskTexture", args: [alphaBytes, w, h] })
            return `mask-${nextId++}`
        },
        blendTexturesMasked(baseId: string, topId: string, maskId: string, blendMode: number, opacity: number, maskMode?: number) {
            calls.push({ method: "blendTexturesMasked", args: [baseId, topId, maskId, blendMode, opacity, maskMode] })
            return `mblend-${nextId++}`
        },
        // No in-place path in the mock: callers take blendTexturesMasked.
        blendTexturesMaskedRegion(destId: string, topId: string, maskId: string, blendMode: number, opacity: number, maskMode: number, x: number, y: number) {
            calls.push({ method: "blendTexturesMaskedRegion", args: [destId, topId, maskId, blendMode, opacity, maskMode, x, y] })
            return false
        },
        applyCrop(textureId: string, left: number, top: number, right: number, bottom: number) {
            calls.push({ method: "applyCrop", args: [textureId, left, top, right, bottom] })
            return { textureId: `crop-${nextId++}`, width: 50, height: 50 }
        },
        readbackTexture(textureId: string) {
            calls.push({ method: "readbackTexture", args: [textureId] })
            return { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }
        },
        applyMask(textureId: string, maskId: string, invert: boolean) {
            calls.push({ method: "applyMask", args: [textureId, maskId, invert] })
            return `masked-${nextId++}`
        },
        compileAndRunShader(source: string, inputTextureId: string, w: number, h: number,
            px: number, py: number, pz: number, pw: number,
            additionalTextureIds?: string[], userUniforms?: number[]) {
            calls.push({ method: "compileAndRunShader", args: [source, inputTextureId, w, h, px, py, pz, pw, additionalTextureIds, userUniforms] })
            return { textureId: `shader-${nextId++}`, error: "" }
        },
        applyBlur(textureId: string, radius: number, quality: number) {
            calls.push({ method: "applyBlur", args: [textureId, radius, quality] })
            return `blurred-${nextId++}`
        },
        blendTextures(baseId: string, topId: string, blendMode: number, opacity: number) {
            calls.push({ method: "blendTextures", args: [baseId, topId, blendMode, opacity] })
            return `blended-${nextId++}`
        },
        applyTransform(textureId: string, tx: number, ty: number, scale: number, rotation: number, flipH: boolean, flipV: boolean) {
            calls.push({ method: "applyTransform", args: [textureId, tx, ty, scale, rotation, flipH, flipV] })
            return `transformed-${nextId++}`
        },
        resizeTexture(textureId: string, width: number, height: number) {
            calls.push({ method: "resizeTexture", args: [textureId, width, height] })
            return `resized-${nextId++}`
        },
        applyComposite(baseId: string, overlayId: string) {
            calls.push({ method: "applyComposite", args: [baseId, overlayId] })
            return `composited-${nextId++}`
        },
        applyTile(textureId: string, repeatX: number, repeatY: number, offsetX: number, offsetY: number, mirror: boolean) {
            calls.push({ method: "applyTile", args: [textureId, repeatX, repeatY, offsetX, offsetY, mirror] })
            return `tiled-${nextId++}`
        },
        applyGradientMap(textureId: string, stops: number[], alphas?: number[]) {
            calls.push({ method: "applyGradientMap", args: [textureId, stops, alphas] })
            return `gradmap-${nextId++}`
        },
        hasTexture(textureId: string) {
            calls.push({ method: "hasTexture", args: [textureId] })
            return false
        },
        retainTexture(textureId: string) {
            calls.push({ method: "retainTexture", args: [textureId] })
        },
        getTextureSize(textureId: string) {
            calls.push({ method: "getTextureSize", args: [textureId] })
            return undefined
        },
        releaseTexture(textureId: string) {
            calls.push({ method: "releaseTexture", args: [textureId] })
            releasedTextures.push(textureId)
        },
        ...overrides,
    }

    return { gpu: gpu as GPUContext, calls, releasedTextures }
}

// Mock Image Inputs

/**
 * Creates a GPU-backed image NodeOutput with the given texture ID and dimensions.
 */
export function createGPUImageInput(textureId: string, width: number, height: number): NodeOutput {
    return {
        type: "image",
        handle: {
            id: "gpu-test-input",
            width,
            height,
            refCount: 1,
            textureId,
            isGPU: true,
        },
    }
}

/**
 * Creates a CPU-backed image NodeOutput with zeroed pixel data.
 */
export function createCPUImageInput(width: number, height: number): NodeOutput {
    return {
        type: "image",
        handle: {
            id: "cpu-test-input",
            width,
            height,
            refCount: 1,
            data: new Uint8Array(width * height * 4),
            isGPU: false,
        },
    }
}
