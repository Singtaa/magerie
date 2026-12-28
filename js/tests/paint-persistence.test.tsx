// Paint Persistence Tests
// Tests for saving/loading painted canvas textures and pipeline disposal cleanup.

import { describe, test, expect, beforeEach } from "./framework"
import { createMockContext, createMockTextureGPU, mockGetState, mockSetState, type MockTextureGPU } from "./test-helpers"

import { imageNode } from "../src/nodes/io/image"
import { NativePipelineEngine } from "../src/pipeline"

import type { NodeOutput, GPUContext, ExecutableNode } from "../src/pipeline/types"
import type { Connection } from "../src/graph-model"

// Pipeline Helpers

function createImageNode(id: string): ExecutableNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: id,
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
        ],
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
        ],
        params: { assetRef: "" },
    } as ExecutableNode
}

// Paint Persistence: Save Tests
//
// The standalone `bakePaintedTextures` in `app/paintPersistence.ts`
// is the production save path; engine-level coverage of the GPU-missing /
// non-image-node / no-paint-canvas guards lives in
// `autosave-bake-pixels.test.tsx`. The engine-method variant was removed
// alongside the JS PipelineEngine in #141 P5c.

// Paint Persistence: Load Tests (Image Node Execute)

describe("paint persistence: load", () => {
    let gpu: MockTextureGPU

    beforeEach(() => {
        gpu = createMockTextureGPU()
    })

    test("image node loads canvasData from BlobStore via readAsset on first execute", async () => {
        const stateMap = new Map<string, unknown>()
        stateMap.set("canvasDataAssetId", "assets/canvas-img-1.png")
        const fakeBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer

        const context = createMockContext({
            gpu: gpu as unknown as GPUContext,
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            readAsset: (ref: string) => ref === "assets/canvas-img-1.png" ? fakeBytes : null,
        })

        const outputs = await imageNode.execute({ assetRef: "" }, context)

        // Should have called loadImageFromBytes once with the asset bytes
        expect(gpu.loadCalls.length).toBe(1)
        expect(gpu.loadCalls[0]).toBe(`bytes:${fakeBytes.byteLength}`)

        // Should return the loaded texture as output
        expect(outputs.length).toBe(1)
        expect(outputs[0].output.type).toBe("image")
        expect((outputs[0].output as any).handle.textureId).toBeDefined()
        expect((outputs[0].output as any).handle.width).toBe(512)
        expect((outputs[0].output as any).handle.height).toBe(512)

        // Should have stored the loaded texture as paintCanvasTextureId
        expect(stateMap.get("paintCanvasTextureId")).toBeDefined()

        // Should have cleared the canvasDataAssetId (one-time restore)
        expect(stateMap.has("canvasDataAssetId")).toBe(false)
    })

    test("image node retains canvas texture loaded from canvasData", async () => {
        const stateMap = new Map<string, unknown>()
        stateMap.set("canvasDataAssetId", "assets/canvas-restored.png")
        const fakeBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer

        const context = createMockContext({
            gpu: gpu as unknown as GPUContext,
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            readAsset: () => fakeBytes,
        })

        await imageNode.execute({ assetRef: "" }, context)

        // Texture should be retained (so cache eviction won't free it)
        expect(gpu.retainCalls.length).toBe(1)
    })

    test("subsequent executes use stored paintCanvasTextureId, not canvasDataAssetId", async () => {
        const stateMap = new Map<string, unknown>()

        // Simulate first execute already set the paint canvas
        const canvasId = "restored-canvas-tex"
        gpu.addTexture(canvasId, 512, 512)
        stateMap.set("paintCanvasTextureId", canvasId)

        const context = createMockContext({
            gpu: gpu as unknown as GPUContext,
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
        })

        const outputs = await imageNode.execute({ assetRef: "" }, context)

        // Should NOT have called any load (existing paint canvas wins)
        expect(gpu.loadCalls.length).toBe(0)

        // Should return the existing paint canvas
        expect(outputs[0].output.type).toBe("image")
        expect((outputs[0].output as any).handle.textureId).toBe(canvasId)
    })

    test("a failed read keeps canvasDataAssetId and fails the run (#935)", async () => {
        const stateMap = new Map<string, unknown>()
        stateMap.set("canvasDataAssetId", "assets/missing.png")

        const context = createMockContext({
            gpu: gpu as unknown as GPUContext,
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            readAsset: () => null,  // the document's read failed
        })

        let error = ""
        try { await imageNode.execute({ assetRef: "" }, context) } catch (e) { error = String(e) }

        // Cleared, the next save baked a blank over the saved canvas. Thrown,
        // the run is not cached: an Errored node runs again only when dirtied.
        expect(error).toContain("Could not read the saved canvas")
        expect(stateMap.get("canvasDataAssetId")).toBe("assets/missing.png")
        expect(stateMap.has("paintCanvasTextureId")).toBe(false)
    })
})

// Pipeline Dispose: Release All Textures

describe("pipeline dispose", () => {
    test("dispose releases both snapshot and paint canvas textures", () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const imgNode1 = createImageNode("img-1")
        const imgNode2 = createImageNode("img-2")
        engine.setGraph([imgNode1, imgNode2], [])

        engine.setNodeInstanceState("img-1", "snapshotTextureId", "snap-tex-1")
        engine.setNodeInstanceState("img-1", "paintCanvasTextureId", "paint-tex-1")
        engine.setNodeInstanceState("img-2", "snapshotTextureId", "snap-tex-2")

        // Verify state exists before dispose
        expect(engine.getNodeInstanceState("img-1", "snapshotTextureId")).toBe("snap-tex-1")
        expect(engine.getNodeInstanceState("img-1", "paintCanvasTextureId")).toBe("paint-tex-1")
        expect(engine.getNodeInstanceState("img-2", "snapshotTextureId")).toBe("snap-tex-2")

        engine.dispose()

        // All instance state should be cleared
        expect(engine.getNodeInstanceState("img-1", "snapshotTextureId")).toBe(undefined)
        expect(engine.getNodeInstanceState("img-1", "paintCanvasTextureId")).toBe(undefined)
        expect(engine.getNodeInstanceState("img-2", "snapshotTextureId")).toBe(undefined)
    })

    test("dispose clears the output cache", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        // Use a noise node that will actually produce output and populate cache
        const noiseNode: ExecutableNode = {
            id: "noise-1",
            type: "noise",
            x: 0, y: 0,
            label: "noise-1",
            inputs: [],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params: { type: "perlin", scale: 1, seed: 0, octaves: 4, persistence: 0.5 },
        } as ExecutableNode
        engine.setGraph([noiseNode], [])

        // Execute to populate cache
        await engine.execute()
        const statsBefore = engine.getCacheStats()
        expect(statsBefore.entries).toBeGreaterThan(0)

        engine.dispose()

        // Cache stats should show empty after dispose
        const statsAfter = engine.getCacheStats()
        expect(statsAfter.size).toBe(0)
        expect(statsAfter.entries).toBe(0)
    })

    test("removeNode moves paint canvas to tombstone (not active instance state)", () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const imgNode = createImageNode("img-1")
        engine.setGraph([imgNode], [])

        engine.setNodeInstanceState("img-1", "paintCanvasTextureId", "paint-tex-1")

        // Verify state exists
        expect(engine.getNodeInstanceState("img-1", "paintCanvasTextureId")).toBe("paint-tex-1")

        engine.removeNode("img-1")

        // Active instance state is empty (node is removed), but paint state is tombstoned
        // so delete→undo can restore it. See tombstone restoration tests for restoration.
        expect(engine.getNodeInstanceState("img-1", "paintCanvasTextureId")).toBe(undefined)
    })
})

// Integration: Save + Load Round-Trip

describe("paint persistence: round-trip", () => {
    let gpu: MockTextureGPU

    beforeEach(() => {
        gpu = createMockTextureGPU()
    })

    test("painted canvas survives save-then-load cycle via instance state", async () => {
        // Phase 1: Simulate painting — set paintCanvasTextureId in state
        const stateMap = new Map<string, unknown>()
        const canvasTexId = "user-painted-tex"
        gpu.addTexture(canvasTexId, 256, 256)
        stateMap.set("paintCanvasTextureId", canvasTexId)

        // Phase 2: Simulate load — set canvasDataAssetId (what restoreCanvasData does)
        // Clear old paint state, simulate fresh load
        const loadStateMap = new Map<string, unknown>()
        loadStateMap.set("canvasDataAssetId", "assets/canvas-img-1.png")
        const fakeBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer

        const context = createMockContext({
            gpu: gpu as unknown as GPUContext,
            getState: mockGetState(loadStateMap),
            setState: mockSetState(loadStateMap),
            readAsset: () => fakeBytes,
        })

        const outputs = await imageNode.execute({ assetRef: "" }, context)

        // Loaded successfully from BlobStore bytes
        expect(outputs[0].output.type).toBe("image")
        expect(loadStateMap.get("paintCanvasTextureId")).toBeDefined()
        expect(loadStateMap.has("canvasDataAssetId")).toBe(false)

        // Phase 3: Second execute should use the restored paint canvas
        const outputs2 = await imageNode.execute({ assetRef: "" }, context)
        expect(outputs2[0].output.type).toBe("image")
        // Should use the previously loaded texture (already stored)
        expect((outputs2[0].output as any).handle.textureId).toBe(loadStateMap.get("paintCanvasTextureId"))
    })
})
