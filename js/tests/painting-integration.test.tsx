// Painting Integration Tests
// End-to-end tests for image node's mutable canvas behavior within the pipeline.
// Tests the paint canvas, snapshot, and upstream change detection logic.

import { describe, test, expect, beforeEach } from "./framework"
import { createMockContext, createMockTextureGPU, mockGetState, mockSetState } from "./test-helpers"

import { imageNode } from "../src/nodes/io/image"
import { NativePipelineEngine } from "../src/pipeline"

import type { NodeOutput, GPUContext, ExecutableNode } from "../src/pipeline/types"
import type { Connection } from "../src/graph-model"

function createUpstreamImageOutput(textureId: string): NodeOutput {
    return {
        type: "image",
        handle: {
            id: "upstream-handle",
            width: 64,
            height: 64,
            textureId,
            refCount: 1,
            isGPU: true,
        },
    }
}

// NativePipelineEngine Test Helpers

function createImageNode(id: string): ExecutableNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: id,
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { assetRef: "" },
    } as ExecutableNode
}

function createSourceNode(id: string): ExecutableNode {
    return {
        id,
        type: "noise",
        x: 0,
        y: 0,
        label: id,
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { type: "perlin", scale: 1, seed: 0, octaves: 4, persistence: 0.5 },
    } as ExecutableNode
}

function createOutputNode(id: string): ExecutableNode {
    return {
        id,
        type: "export",
        x: 0,
        y: 0,
        label: id,
        inputs: [{ id: "in-image", name: "Input", type: "image" }],
        outputs: [],
        params: { format: "png", quality: 100 },
    } as ExecutableNode
}

function createConnection(fromId: string, toId: string): Connection {
    return {
        id: `${fromId}->${toId}`,
        fromNodeId: fromId,
        fromPortId: "out-image",
        toNodeId: toId,
        toPortId: "in-image",
    }
}

// Direct image node execute() Tests (Mock Context)

describe("image execute - mutable canvas", () => {

    test("no upstream, no paint, no snapshot - returns blank white canvas for empty assetRef", async () => {
        const context = createMockContext()
        const params = { assetRef: "" }
        const result = await imageNode.execute(params, context)

        expect(result.length).toBe(1)
        expect(result[0].portId).toBe("out-image")
        // No assetRef creates a blank white canvas (CPU fallback)
        expect(result[0].output.type).toBe("image")
    })

    test("cancelled context returns empty", async () => {
        const context = createMockContext({ isCancelled: () => true })
        const params = { assetRef: "" }
        const result = await imageNode.execute(params, context)

        expect(result[0].output.type).toBe("empty")
    })

    test("paint canvas returned when upstream unchanged", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("paint-tex", 64, 64)
        mockGpu.addTexture("upstream-1", 64, 64)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId", "paint-tex")
        stateMap.set("lastUpstreamTextureId", "upstream-1")

        const upstream = createUpstreamImageOutput("upstream-1")

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") return upstream
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        const result = await imageNode.execute({ assetRef: "" }, context)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBe("paint-tex")
            expect(result[0].output.handle.width).toBe(64)
            expect(result[0].output.handle.height).toBe(64)
        }
    })

    test("retainTexture called for paint canvas output", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("paint-tex", 64, 64)
        mockGpu.addTexture("upstream-1", 64, 64)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId", "paint-tex")
        stateMap.set("lastUpstreamTextureId", "upstream-1")

        const upstream = createUpstreamImageOutput("upstream-1")

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") return upstream
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        await imageNode.execute({ assetRef: "" }, context)

        expect(mockGpu.retainCalls).toContain("paint-tex")
    })

    test("upstream change clears paint canvas", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("new-upstream", 64, 64)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId", "paint-tex")
        stateMap.set("lastUpstreamTextureId", "old-upstream")

        const upstream = createUpstreamImageOutput("new-upstream")

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") return upstream
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        const result = await imageNode.execute({ assetRef: "" }, context)

        // Paint canvas should be cleared
        expect(stateMap.has("paintCanvasTextureId")).toBe(false)
        // Output is the retained upstream texture — our cache entry holds its own
        // refcount so eviction on either side is safe.
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBe("new-upstream")
        }
        expect(mockGpu.retainCalls).toContain("new-upstream")
    })

    test("snapshot created on upstream change", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("upstream-1", 64, 64)

        const stateMap = new Map<string, unknown>()

        const upstream = createUpstreamImageOutput("upstream-1")

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") return upstream
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        await imageNode.execute({ assetRef: "" }, context)

        // retainTexture should have been called on upstream for the snapshot —
        // upstream textures are not mutated in place, so a refcounted reference
        // is equivalent to a content copy and avoids an unnecessary GPU blit.
        expect(mockGpu.retainCalls).toContain("upstream-1")
        // snapshotTextureId should point at the upstream texture itself
        const snapshotId = stateMap.get("snapshotTextureId") as string
        expect(snapshotId).toBe("upstream-1")
    })

    test("old snapshot released when new snapshot created", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("old-snap", 64, 64)
        mockGpu.addTexture("upstream-1", 64, 64)

        const stateMap = new Map<string, unknown>()
        stateMap.set("snapshotTextureId", "old-snap")

        const upstream = createUpstreamImageOutput("upstream-1")

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") return upstream
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        await imageNode.execute({ assetRef: "" }, context)

        // Old snapshot should have been released
        expect(mockGpu.releaseCalls).toContain("old-snap")
        // New snapshot should be stored
        const snapshotId = stateMap.get("snapshotTextureId") as string
        expect(snapshotId).not.toBe("old-snap")
    })

    test("upstream output uses retained refcount not clone", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("upstream-1", 64, 64)

        const stateMap = new Map<string, unknown>()

        const upstream = createUpstreamImageOutput("upstream-1")

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") return upstream
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        const result = await imageNode.execute({ assetRef: "" }, context)

        // No blendTextures clone should be created for the upstream pass-through.
        // retainTexture gives our cache entry its own refcount on the shared
        // upstream texture, so cache eviction is safe on either side.
        const upstreamBlends = mockGpu.blendCalls.filter(c => c.baseId === "upstream-1")
        expect(upstreamBlends.length).toBe(0)

        // Two retains: one for the snapshot held in instance state, one for the
        // returned output handle that the cache entry will own.
        const upstreamRetains = mockGpu.retainCalls.filter(id => id === "upstream-1")
        expect(upstreamRetains.length).toBe(2)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBe("upstream-1")
        }
    })

    test("snapshot returned when no upstream and no paint", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("snap-tex", 128, 128)

        const stateMap = new Map<string, unknown>()
        stateMap.set("snapshotTextureId", "snap-tex")

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        const result = await imageNode.execute({ assetRef: "" }, context)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBe("snap-tex")
            expect(result[0].output.handle.width).toBe(128)
            expect(result[0].output.handle.height).toBe(128)
        }
    })

    test("paint canvas takes priority over snapshot when no upstream", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("paint-tex", 64, 64)
        mockGpu.addTexture("snap-tex", 64, 64)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId", "paint-tex")
        stateMap.set("snapshotTextureId", "snap-tex")

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        const result = await imageNode.execute({ assetRef: "" }, context)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            // Should return paint canvas, not snapshot
            expect(result[0].output.handle.textureId).toBe("paint-tex")
        }
    })

    test("retainTexture called for snapshot output", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("snap-tex", 64, 64)

        const stateMap = new Map<string, unknown>()
        stateMap.set("snapshotTextureId", "snap-tex")

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        await imageNode.execute({ assetRef: "" }, context)

        expect(mockGpu.retainCalls).toContain("snap-tex")
    })

    test("retainTexture called for paint canvas output with no upstream", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("paint-tex", 64, 64)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId", "paint-tex")

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        await imageNode.execute({ assetRef: "" }, context)

        expect(mockGpu.retainCalls).toContain("paint-tex")
    })

    test("lastUpstreamTextureId updated on upstream change", async () => {
        const mockGpu = createMockTextureGPU()
        mockGpu.addTexture("upstream-1", 64, 64)

        const stateMap = new Map<string, unknown>()

        const upstream = createUpstreamImageOutput("upstream-1")

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") return upstream
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: mockGpu as unknown as GPUContext,
        })

        await imageNode.execute({ assetRef: "" }, context)

        expect(stateMap.get("lastUpstreamTextureId")).toBe("upstream-1")
    })
})

// NativePipelineEngine Integration Tests

describe("NativePipelineEngine - image node integration", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({
            autoExecute: false,
            debounceMs: 0,
        })
    })

    test("setNodeInstanceState stores paint canvas for image node", () => {
        const nodes = [createImageNode("img1")]
        engine.setGraph(nodes, [])

        engine.setNodeInstanceState("img1", "paintCanvasTextureId", "some-tex")

        const value = engine.getNodeInstanceState<string>("img1", "paintCanvasTextureId")
        expect(value).toBe("some-tex")
    })

    test("getNodeInstanceState returns undefined for missing key", () => {
        const nodes = [createImageNode("img1")]
        engine.setGraph(nodes, [])

        const value = engine.getNodeInstanceState<string>("img1", "nonexistent")
        expect(value).toBe(undefined)
    })

    test("setNodeInstanceState with undefined deletes the key", () => {
        const nodes = [createImageNode("img1")]
        engine.setGraph(nodes, [])

        engine.setNodeInstanceState("img1", "paintCanvasTextureId", "some-tex")
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", undefined)

        const value = engine.getNodeInstanceState<string>("img1", "paintCanvasTextureId")
        expect(value).toBe(undefined)
    })

    test("removeNode clears instance state", () => {
        const imgNode = createImageNode("img1")
        const outNode = createOutputNode("out1")
        engine.setGraph([imgNode, outNode], [createConnection("img1", "out1")])

        engine.setNodeInstanceState("img1", "snapshotTextureId", "snap-tex")
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", "paint-tex")

        engine.removeNode("img1")

        // Instance state should be cleaned up
        const value = engine.getNodeInstanceState<string>("img1", "snapshotTextureId")
        expect(value).toBe(undefined)
    })

    test("dispose clears all instance state", () => {
        const img1 = createImageNode("img1")
        const img2 = createImageNode("img2")
        engine.setGraph([img1, img2], [])

        engine.setNodeInstanceState("img1", "snapshotTextureId", "snap-1")
        engine.setNodeInstanceState("img2", "snapshotTextureId", "snap-2")

        engine.dispose()

        expect(engine.getNodeInstanceState<string>("img1", "snapshotTextureId")).toBe(undefined)
        expect(engine.getNodeInstanceState<string>("img2", "snapshotTextureId")).toBe(undefined)
    })

    test("image node returns blank canvas when no asset and no paint", async () => {
        const nodes = [createImageNode("img1")]
        engine.setGraph(nodes, [])

        await engine.execute()

        const output = engine.getNodeOutput("img1", "out-image")
        expect(output).not.toBe(null)
        if (output) {
            expect(output.type).toBe("image")
        }
    })

    test("image node passes through upstream when connected", async () => {
        const source = createSourceNode("source1")
        const img = createImageNode("img1")
        const conn = createConnection("source1", "img1")

        engine.setGraph([source, img], [conn])
        await engine.execute()

        const output = engine.getNodeOutput("img1", "out-image")
        expect(output).not.toBe(null)
        if (output) {
            expect(output.type).toBe("image")
        }
    })

    test("execution order: source before image", () => {
        const source = createSourceNode("source1")
        const img = createImageNode("img1")
        const conn = createConnection("source1", "img1")

        engine.setGraph([source, img], [conn])
        const order = engine.getExecutionOrder()

        expect(order.indexOf("source1")).toBeLessThan(order.indexOf("img1"))
    })

    test("paint canvas overrides output after setNodeInstanceState", async () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        // First execution: no paint, no upstream, returns blank canvas
        await engine.execute()
        const output1 = engine.getNodeOutput("img1", "out-image")
        expect(output1).not.toBe(null)
        if (output1) {
            expect(output1.type).toBe("image")
        }

        // Register paint canvas via instance state
        // Create a real GPU texture since tests run in native app
        const texId = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        expect(texId).not.toBe("")

        engine.setNodeInstanceState("img1", "paintCanvasTextureId", texId)

        // Invalidate and re-execute
        engine.clearCache()
        await engine.execute()

        const output2 = engine.getNodeOutput("img1", "out-image")
        expect(output2).not.toBe(null)
        if (output2) {
            expect(output2.type).toBe("image")
            if (output2.type === "image") {
                expect(output2.handle.textureId).toBe(texId)
            }
        }

        // Clean up GPU texture
        magerie.gpu.releaseTexture(texId)
    })
})
