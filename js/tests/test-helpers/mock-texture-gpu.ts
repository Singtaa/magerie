// Stateful mock GPU for tests that need real texture lifecycle tracking.
//
// Differs from `createMockGPU` (mock-context.ts): that one is a call recorder
// — `hasTexture()` always returns false and methods don't track which IDs
// "exist". Useful for parameter-checking tests, useless for image/paint
// tests that depend on "create -> use -> release" flows being consistent.
//
// This factory returns a mock that maintains a real texture-id -> size map
// plus typed instrumentation arrays. Reset clears everything.

import type { GPUContext } from "../../src/pipeline"

export interface BlendCall {
    baseId: string
    topId: string
    blendMode: number
    opacity: number
    result: string
}

export interface BlankCall {
    w: number
    h: number
    r: number
    g: number
    b: number
    a: number
    result: string
}

export interface ExportCall {
    textureId: string
    path: string
    format: string
    quality: number
}

export interface MockTextureGPU extends Partial<GPUContext> {
    /** Pre-register a texture id with a size. Used to seed inputs. */
    addTexture(id: string, w: number, h: number): void
    /** Clear all instrumentation arrays (textures stay registered). */
    reset(): void

    retainCalls: string[]
    releaseCalls: string[]
    copyCalls: string[]
    blendCalls: BlendCall[]
    blankCalls: BlankCall[]
    exportCalls: ExportCall[]
    loadCalls: string[]
}

export function createMockTextureGPU(): MockTextureGPU {
    const textures = new Map<string, { width: number; height: number }>()
    let nextId = 1

    const mock: MockTextureGPU = {
        retainCalls: [],
        releaseCalls: [],
        copyCalls: [],
        blendCalls: [],
        blankCalls: [],
        exportCalls: [],
        loadCalls: [],

        hasTexture(id: string): boolean {
            return textures.has(id)
        },

        getTextureSize(id: string): { width: number; height: number } | undefined {
            return textures.get(id)
        },

        retainTexture(id: string): void {
            mock.retainCalls.push(id)
        },

        // Returns "" to signal "primitive unavailable" so callers fall
        // back to the per-pass blendTextures loop — the path that the
        // existing call-sequence-pinning tests in layers-painting and
        // friends were written against. The new primitive itself is
        // covered by compositor-blend-parity.test.tsx using a real GPU.
        compositeLayers(_layers: unknown, _w: number, _h: number): string {
            return ""
        },

        releaseTexture(id: string): void {
            mock.releaseCalls.push(id)
            textures.delete(id)
        },

        copyTexture(id: string): string {
            mock.copyCalls.push(id)
            const src = textures.get(id)
            const newId = `mock-copy-${nextId++}`
            if (src) textures.set(newId, { ...src })
            return newId
        },

        loadImageFromFile(path: string): { textureId: string; width: number; height: number } | undefined {
            mock.loadCalls.push(path)
            const newId = `mock-loaded-${nextId++}`
            textures.set(newId, { width: 512, height: 512 })
            return { textureId: newId, width: 512, height: 512 }
        },

        loadImageFromBytes(bytes: ArrayBuffer): { textureId: string; width: number; height: number } | undefined {
            mock.loadCalls.push(`bytes:${bytes.byteLength}`)
            const newId = `mock-loaded-${nextId++}`
            textures.set(newId, { width: 512, height: 512 })
            return { textureId: newId, width: 512, height: 512 }
        },

        createBlankTexture(w: number, h: number, r: number, g: number, b: number, a: number): string {
            const id = `mock-blank-${nextId++}`
            textures.set(id, { width: w, height: h })
            mock.blankCalls.push({ w, h, r, g, b, a, result: id })
            return id
        },

        blendTextures(baseId: string, topId: string, blendMode: number, opacity: number): string {
            const id = `mock-blend-${nextId++}`
            const baseSize = textures.get(baseId) ?? { width: 64, height: 64 }
            textures.set(id, { ...baseSize })
            mock.blendCalls.push({ baseId, topId, blendMode, opacity, result: id })
            return id
        },

        exportTexture(textureId: string, path: string, format: string, quality: number): boolean {
            mock.exportCalls.push({ textureId, path, format, quality })
            return textures.has(textureId)
        },

        addTexture(id: string, w: number, h: number): void {
            textures.set(id, { width: w, height: h })
        },

        reset(): void {
            mock.retainCalls.length = 0
            mock.releaseCalls.length = 0
            mock.copyCalls.length = 0
            mock.blendCalls.length = 0
            mock.blankCalls.length = 0
            mock.exportCalls.length = 0
            mock.loadCalls.length = 0
        },
    }

    return mock
}
