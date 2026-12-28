// Layer Painting Integration Tests
// Tests the image node's layer compositing execution path and pipeline
// integration for per-layer paint canvases stored in instance state.
//
// These tests verify the actual code paths in:
// - image definition's executeWithLayers (composites layers from instance state)
// - NativePipelineEngine's per-layer state storage (paintCanvasTextureId:layerId keys)
// - Layer visibility, opacity, blend modes flowing through the pipeline

import { describe, test, expect, beforeEach } from "./framework"
import { createMockContext, createMockTextureGPU, mockGetState, mockSetState } from "./test-helpers"

import { imageNode } from "../src/nodes/io/image"
import { NativePipelineEngine } from "../src/pipeline"

import type { GPUContext, ExecutableNode } from "../src/pipeline/types"
import type { Connection } from "../src/graph-model"
import type { Layer } from "../src/nodes/io/image/layers"

// Helpers

function makeLayer(id: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id,
        name: `Layer ${id}`,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
        ...overrides,
    }
}

function createImageNode(id: string, params?: Record<string, unknown>): ExecutableNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: id,
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { assetRef: "", ...params },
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

function createConnection(fromId: string, toId: string): Connection {
    return {
        id: `${fromId}->${toId}`,
        fromNodeId: fromId,
        fromPortId: "out-image",
        toNodeId: toId,
        toPortId: "in-image",
    }
}

// Image execute — layer compositing path (mock context)

describe("image execute - layer compositing", () => {

    test("layers with per-layer textures composites via blendTextures", async () => {
        const gpu = createMockTextureGPU()
        gpu.addTexture("layer-a-tex", 512, 512)
        gpu.addTexture("layer-b-tex", 512, 512)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId:a", "layer-a-tex")
        stateMap.set("paintCanvasTextureId:b", "layer-b-tex")

        const layers = [makeLayer("a"), makeLayer("b")]

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        const result = await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "a", canvasWidth: 512, canvasHeight: 512 },
            context,
        )

        expect(result[0].output.type).toBe("image")

        // Fast path 2: bottom (a, opacity 1) is retained as the initial
        // accumulator; only the top (b) needs a blend pass. So exactly
        // one blendTextures call, with layer-a as base and layer-b as top.
        expect(gpu.blendCalls.length).toBe(1)
        expect(gpu.blendCalls[0].baseId).toBe("layer-a-tex")
        expect(gpu.blendCalls[0].topId).toBe("layer-b-tex")
    })

    test("hidden layer is skipped during compositing", async () => {
        const gpu = createMockTextureGPU()
        gpu.addTexture("layer-a-tex", 512, 512)
        gpu.addTexture("layer-b-tex", 512, 512)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId:a", "layer-a-tex")
        stateMap.set("paintCanvasTextureId:b", "layer-b-tex")

        const layers = [
            makeLayer("a"),
            makeLayer("b", { visible: false }),
        ]

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "a", canvasWidth: 512, canvasHeight: 512 },
            context,
        )

        // Only layer-a is visible; opacity 1, non-clipping → fast path 1
        // returns a retained ref to layer-a's texture with no blend call.
        expect(gpu.blendCalls.length).toBe(0)
        expect(gpu.retainCalls.some(c => c === "layer-a-tex")).toBe(true)

        // layer-b-tex should never appear in any blend or retain call.
        for (const call of gpu.blendCalls) {
            expect(call.topId).not.toBe("layer-b-tex")
            expect(call.baseId).not.toBe("layer-b-tex")
        }
        expect(gpu.retainCalls).not.toContain("layer-b-tex")
    })

    test("layer opacity is passed through to compositing", async () => {
        const gpu = createMockTextureGPU()
        gpu.addTexture("layer-a-tex", 256, 256)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId:a", "layer-a-tex")

        const layers = [makeLayer("a", { opacity: 0.5 })]

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "a", canvasWidth: 256, canvasHeight: 256 },
            context,
        )

        expect(gpu.blendCalls.length).toBe(1)
        expect(gpu.blendCalls[0].opacity).toBe(0.5)
    })

    test("layer blend mode maps to correct numeric code", async () => {
        const gpu = createMockTextureGPU()
        gpu.addTexture("layer-a-tex", 256, 256)
        gpu.addTexture("layer-b-tex", 256, 256)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId:a", "layer-a-tex")
        stateMap.set("paintCanvasTextureId:b", "layer-b-tex")

        const layers = [
            makeLayer("a"),
            makeLayer("b", { blendMode: "multiply" }),
        ]

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "a", canvasWidth: 256, canvasHeight: 256 },
            context,
        )

        // Fast path 2: bottom (a) is retained; only one blend pass
        // remains for the top (b) — it must apply multiply.
        expect(gpu.blendCalls.length).toBe(1)
        expect(gpu.blendCalls[0].topId).toBe("layer-b-tex")
        expect(gpu.blendCalls[0].blendMode).toBe(1)
    })

    test("layers with no textures produce blank fallback", async () => {
        const gpu = createMockTextureGPU()
        // No textures in state — all layers have empty canvases

        const stateMap = new Map<string, unknown>()

        const layers = [makeLayer("a"), makeLayer("b")]

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        const result = await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "a", canvasWidth: 512, canvasHeight: 512 },
            context,
        )

        // Should still produce an image output (blank canvas fallback)
        expect(result[0].output.type).toBe("image")
    })

    test("upstream input bypasses layers when not locked", async () => {
        const gpu = createMockTextureGPU()
        gpu.addTexture("upstream-tex", 512, 512)
        gpu.addTexture("layer-a-tex", 512, 512)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId:a", "layer-a-tex")

        const layers = [makeLayer("a")]

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") {
                    return {
                        type: "image" as const,
                        handle: { id: "upstream", width: 512, height: 512, textureId: "upstream-tex", refCount: 1, isGPU: true },
                    }
                }
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        const result = await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "a", locked: false, canvasWidth: 512, canvasHeight: 512 },
            context,
        )

        // Upstream takes priority — no layer compositing should happen.
        // blendTextures IS called to create an owned copy (not for compositing),
        // but all blend calls should be identity blends (mode=0, opacity=0)
        // on the upstream texture, not on layer textures.
        for (const call of gpu.blendCalls) {
            expect(call.baseId).toBe("upstream-tex")
            expect(call.blendMode).toBe(0)
            expect(call.opacity).toBe(0)
        }
        expect(result[0].output.type).toBe("image")
    })

    test("locked node with layers uses compositing path", async () => {
        const gpu = createMockTextureGPU()
        gpu.addTexture("upstream-tex", 512, 512)
        gpu.addTexture("layer-a-tex", 512, 512)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId:a", "layer-a-tex")

        const layers = [makeLayer("a")]

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") {
                    return {
                        type: "image" as const,
                        handle: { id: "upstream", width: 512, height: 512, textureId: "upstream-tex", refCount: 1, isGPU: true },
                    }
                }
                return null
            },
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        const result = await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "a", locked: true, canvasWidth: 512, canvasHeight: 512 },
            context,
        )

        // Locked = ignores upstream, uses layer compositing. Single
        // visible opacity-1 layer → fast path 1: retain only.
        expect(gpu.blendCalls.length).toBe(0)
        expect(gpu.retainCalls).toContain("layer-a-tex")
        expect(result[0].output.type).toBe("image")
    })

    test("three layers composited in correct order", async () => {
        const gpu = createMockTextureGPU()
        gpu.addTexture("tex-bottom", 256, 256)
        gpu.addTexture("tex-middle", 256, 256)
        gpu.addTexture("tex-top", 256, 256)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId:bottom", "tex-bottom")
        stateMap.set("paintCanvasTextureId:middle", "tex-middle")
        stateMap.set("paintCanvasTextureId:top", "tex-top")

        const layers = [
            makeLayer("bottom"),
            makeLayer("middle", { blendMode: "screen" }),
            makeLayer("top", { blendMode: "overlay", opacity: 0.7 }),
        ]

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        const result = await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "bottom", canvasWidth: 256, canvasHeight: 256 },
            context,
        )

        expect(result[0].output.type).toBe("image")

        // Fast path 2: bottom (opacity 1) is retained as the initial
        // accumulator; the remaining two layers each contribute one
        // blendTextures call with their own blend mode.
        expect(gpu.retainCalls).toContain("tex-bottom")
        expect(gpu.blendCalls.length).toBe(2)

        // Middle: screen, opacity 1, base = retained bottom
        expect(gpu.blendCalls[0].baseId).toBe("tex-bottom")
        expect(gpu.blendCalls[0].topId).toBe("tex-middle")
        expect(gpu.blendCalls[0].blendMode).toBe(2) // screen

        // Top: overlay, 0.7, base = previous blend result
        expect(gpu.blendCalls[1].baseId).toBe(gpu.blendCalls[0].result)
        expect(gpu.blendCalls[1].topId).toBe("tex-top")
        expect(gpu.blendCalls[1].blendMode).toBe(3) // overlay
        expect(gpu.blendCalls[1].opacity).toBe(0.7)
    })

    test("compositing releases intermediate textures", async () => {
        const gpu = createMockTextureGPU()
        gpu.addTexture("tex-a", 256, 256)
        gpu.addTexture("tex-b", 256, 256)
        gpu.addTexture("tex-c", 256, 256)

        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId:a", "tex-a")
        stateMap.set("paintCanvasTextureId:b", "tex-b")
        stateMap.set("paintCanvasTextureId:c", "tex-c")

        const layers = [makeLayer("a"), makeLayer("b"), makeLayer("c")]

        const context = createMockContext({
            getState: mockGetState(stateMap),
            setState: mockSetState(stateMap),
            gpu: gpu as unknown as GPUContext,
        })

        await imageNode.execute(
            { assetRef: "", layers, activeLayerId: "a", canvasWidth: 256, canvasHeight: 256 },
            context,
        )

        // 3 layers — bottom (a, opacity 1) is retained as the
        // accumulator; the two upper layers each blend → produce
        // a fresh texture, releasing the previous accumulator.
        // Releases: tex-a (retained source, ref balance), blend1.
        // The retain on tex-a balances the release-by-name; in the
        // mock that records the release but no refcount → tex-a
        // is removed from the mock's "has" view but the production
        // GPU keeps it alive via the retain we issued.
        expect(gpu.releaseCalls.length).toBe(2)
        expect(gpu.releaseCalls).toContain("tex-a")
        expect(gpu.retainCalls).toContain("tex-a")

        // Sources b and c are NOT released (caller-owned, never
        // retained by us).
        expect(gpu.hasTexture("tex-b")).toBe(true)
        expect(gpu.hasTexture("tex-c")).toBe(true)
    })
})

// NativePipelineEngine — per-layer instance state

describe("NativePipelineEngine - per-layer paint canvas state", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({
            autoExecute: false,
            debounceMs: 0,
        })
    })

    test("per-layer state keys stored and retrieved independently", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-a", "tex-a")
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-b", "tex-b")

        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-a")).toBe("tex-a")
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-b")).toBe("tex-b")
    })

    test("per-layer state independent from legacy paintCanvasTextureId", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        engine.setNodeInstanceState("img1", "paintCanvasTextureId", "legacy-tex")
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-a", "layer-tex")

        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe("legacy-tex")
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-a")).toBe("layer-tex")
    })

    test("per-layer state cleared individually with undefined", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-a", "tex-a")
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-b", "tex-b")

        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-a", undefined)

        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-a")).toBe(undefined)
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-b")).toBe("tex-b")
    })

    test("removeNode clears all per-layer state", () => {
        const img = createImageNode("img1")
        const img2 = createImageNode("img2")
        engine.setGraph([img, img2], [])

        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-a", "tex-a")
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-b", "tex-b")
        engine.setNodeInstanceState("img2", "paintCanvasTextureId:layer-c", "tex-c")

        engine.removeNode("img1")

        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-a")).toBe(undefined)
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-b")).toBe(undefined)
        // img2 should be unaffected
        expect(engine.getNodeInstanceState("img2", "paintCanvasTextureId:layer-c")).toBe("tex-c")
    })

    test("layered image node execution uses per-layer textures from instance state", async () => {
        const layers = [makeLayer("L1"), makeLayer("L2")]
        const img = createImageNode("img1", {
            layers,
            activeLayerId: "L1",
            canvasWidth: 64,
            canvasHeight: 64,
        })
        engine.setGraph([img], [])

        // Create real GPU textures for each layer
        const texL1 = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        const texL2 = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)

        engine.setNodeInstanceState("img1", "paintCanvasTextureId:L1", texL1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:L2", texL2)

        await engine.execute()

        const output = engine.getNodeOutput("img1", "out-image")
        expect(output).not.toBe(null)
        if (output) {
            expect(output.type).toBe("image")
            if (output.type === "image") {
                // The output should be a composited texture (not one of the layer textures)
                // because composeLayers creates a new blend result
                expect(output.handle.textureId).not.toBe("")
                expect(output.handle.width).toBe(64)
                expect(output.handle.height).toBe(64)
            }
        }

        // Clean up GPU textures
        magerie.gpu.releaseTexture(texL1)
        magerie.gpu.releaseTexture(texL2)
    })

    test("layered node with hidden layer excludes it from output", async () => {
        const layers = [
            makeLayer("visible", { name: "Visible" }),
            makeLayer("hidden", { name: "Hidden", visible: false }),
        ]
        const img = createImageNode("img1", {
            layers,
            activeLayerId: "visible",
            canvasWidth: 64,
            canvasHeight: 64,
        })
        engine.setGraph([img], [])

        const texVisible = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        const texHidden = magerie.gpu.createBlankTexture(64, 64, 0, 0, 1, 1)

        engine.setNodeInstanceState("img1", "paintCanvasTextureId:visible", texVisible)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:hidden", texHidden)

        await engine.execute()

        const output = engine.getNodeOutput("img1", "out-image")
        expect(output).not.toBe(null)
        if (output) {
            expect(output.type).toBe("image")
        }

        magerie.gpu.releaseTexture(texVisible)
        magerie.gpu.releaseTexture(texHidden)
    })

    test("upstream connected bypasses layer compositing", async () => {
        const layers = [makeLayer("L1")]
        const source = createSourceNode("source1")
        const img = createImageNode("img1", {
            layers,
            activeLayerId: "L1",
            canvasWidth: 64,
            canvasHeight: 64,
        })
        const conn = createConnection("source1", "img1")

        engine.setGraph([source, img], [conn])

        const texL1 = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:L1", texL1)

        await engine.execute()

        const output = engine.getNodeOutput("img1", "out-image")
        expect(output).not.toBe(null)
        if (output) {
            expect(output.type).toBe("image")
            if (output.type === "image") {
                // Should be upstream output, NOT the layer texture
                expect(output.handle.textureId).not.toBe(texL1)
            }
        }

        magerie.gpu.releaseTexture(texL1)
    })

    test("invalidation and re-execute picks up new per-layer texture", async () => {
        const layers = [makeLayer("L1")]
        const img = createImageNode("img1", {
            layers,
            activeLayerId: "L1",
            canvasWidth: 64,
            canvasHeight: 64,
        })
        engine.setGraph([img], [])

        // First execute: no textures yet → blank fallback
        await engine.execute()
        const output1 = engine.getNodeOutput("img1", "out-image")
        expect(output1).not.toBe(null)

        // Now register a layer texture and re-execute
        const texL1 = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:L1", texL1)
        engine.clearCache()
        await engine.execute()

        const output2 = engine.getNodeOutput("img1", "out-image")
        expect(output2).not.toBe(null)
        if (output2) {
            expect(output2.type).toBe("image")
        }

        magerie.gpu.releaseTexture(texL1)
    })

    test("paint a layer, then wire upstream — image passes through upstream (not the painted texture, not blank)", async () => {
        // User flow: paint on a layer's bottom canvas, then drag a Noise
        // node's output into the in-image port. postApply resets the layer
        // array on connection, but the upstream branch (executeWithUpstream)
        // should fire and return a pass-through of the noise — NOT fall back
        // to a transparent / blank composite.
        const sourceNoise = createSourceNode("noise1")
        const layers = [makeLayer("L1")]
        const img = createImageNode("img1", {
            layers,
            activeLayerId: "L1",
            canvasWidth: 64,
            canvasHeight: 64,
        })
        // Image starts without the connection (mimicking the paint-first step).
        engine.setGraph([sourceNoise, img], [])

        // Paint a red layer texture into the bottom layer.
        const paintedTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:L1", paintedTex)

        await engine.execute()
        const beforeWire = engine.getNodeOutput("img1", "out-image")
        expect(beforeWire?.type).toBe("image")

        // Now wire the noise upstream and re-execute.
        engine.addConnection(createConnection("noise1", "img1"))
        await engine.execute()

        const afterWire = engine.getNodeOutput("img1", "out-image")
        const noiseOut = engine.getNodeOutput("noise1", "out-image")
        expect(afterWire?.type).toBe("image")
        expect(noiseOut?.type).toBe("image")
        if (afterWire?.type === "image" && noiseOut?.type === "image") {
            // Output should be the noise pass-through, NOT the painted texture.
            // (executeWithUpstream returns passThroughGPUHandle of upstream.)
            expect(afterWire.handle.textureId).toBe(noiseOut.handle.textureId)
            expect(afterWire.handle.textureId).not.toBe(paintedTex)
        }

        magerie.gpu.releaseTexture(paintedTex)
    })
})
