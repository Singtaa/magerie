// Drop Shadow Node Tests
// Tests for colored, blurred shadow generation behind images

import { describe, test, expect } from "./framework"
import type { NodeOutput } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import { dropShadowNode } from "../src/nodes/filters/dropShadow"
import { createMockContext, createMockGPU, createGPUImageInput } from "./test-helpers"
import { isWaiting } from "./test-helpers"

// Structure Tests

describe("dropShadow - structure", () => {
    test("is registered in nodeRegistry", () => {
        const registry = getNodeRegistry()
        expect(registry.has("dropShadow")).toBe(true)
        const registered = registry.get("dropShadow")
        expect(registered).toBeDefined()
        expect(registered!.type).toBe("dropShadow")
    })

    test("has correct type, display name, and category", () => {
        expect(dropShadowNode.type).toBe("dropShadow")
        expect(dropShadowNode.displayName).toBe("Drop Shadow")
        expect(dropShadowNode.category).toBe("FILTERS")
    })

    test("has correct port definitions", () => {
        expect(dropShadowNode.ports.inputs.length).toBe(1)
        expect(dropShadowNode.ports.inputs[0].id).toBe("in-image")
        expect(dropShadowNode.ports.inputs[0].type).toBe("image")

        expect(dropShadowNode.ports.outputs.length).toBe(1)
        expect(dropShadowNode.ports.outputs[0].id).toBe("out-image")
        expect(dropShadowNode.ports.outputs[0].type).toBe("image")
    })

    test("getDefaultParams returns correct defaults", () => {
        const defaults = dropShadowNode.getDefaultParams()
        expect(defaults.offsetX).toBe(5)
        expect(defaults.offsetY).toBe(5)
        expect(defaults.blur).toBe(10)
        expect(defaults.color).toBe("#000000")
        expect(defaults.opacity).toBe(0.5)
        expect(defaults.shadowOnly).toBe(false)
    })

    test("has correct parameter definitions", () => {
        const params = dropShadowNode.parameters
        expect(params.offsetX.type).toBe("slider")
        expect(params.offsetX.default).toBe(5)
        expect(params.offsetY.type).toBe("slider")
        expect(params.offsetY.default).toBe(5)
        expect(params.blur.type).toBe("slider")
        expect(params.blur.default).toBe(10)
        expect(params.color.type).toBe("color")
        expect(params.color.default).toBe("#000000")
        expect(params.opacity.type).toBe("slider")
        expect(params.opacity.default).toBe(0.5)
        expect(params.shadowOnly.type).toBe("checkbox")
        expect(params.shadowOnly.default).toBe(false)
    })
})

// Execution Tests

describe("dropShadow - execution", () => {
    test("missing input waits", async () => {
        const ctx = createMockContext()
        const result = await dropShadowNode.execute(dropShadowNode.getDefaultParams(), ctx)
        expect(result[0].portId).toBe("out-image")
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("non-GPU input returns error", async () => {
        const cpuImage: NodeOutput = {
            type: "image",
            handle: {
                id: "cpu-input",
                width: 64,
                height: 64,
                refCount: 1,
                data: new Uint8Array(64 * 64 * 4),
                isGPU: false,
            },
        }
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? cpuImage : null,
        })
        const result = await dropShadowNode.execute(dropShadowNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("error")
    })

    test("executes the fused 3-dispatch sequence with default params (#507)", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("input-tex", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })

        const result = await dropShadowNode.execute(dropShadowNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("image")

        // Fused shape: pass A (offset + alpha + opacity), native blur,
        // pass B (tint + composite). Replaces the old 7-op chain.
        const methodSequence = calls
            .filter(c => c.method !== "releaseTexture")
            .map(c => c.method)
        expect(methodSequence.length).toBe(3)
        expect(methodSequence[0]).toBe("compileAndRunShader")
        expect(methodSequence[1]).toBe("applyBlur")
        expect(methodSequence[2]).toBe("compileAndRunShader")
    })

    test("passes correct parameters to the fused passes", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("input-tex", 100, 80)
        const params = {
            offsetX: 10,
            offsetY: -15,
            blur: 20,
            color: "#ff8000",
            opacity: 0.75,
            shadowOnly: false,
        }
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })

        await dropShadowNode.execute(params, ctx)

        const shaderCalls = calls.filter(c => c.method === "compileAndRunShader")
        expect(shaderCalls.length).toBe(2)

        // Pass A: input texture, full size, params = offsetX, offsetY, opacity.
        expect(shaderCalls[0].args[1]).toBe("input-tex")
        expect(shaderCalls[0].args[2]).toBe(100)
        expect(shaderCalls[0].args[3]).toBe(80)
        expect(shaderCalls[0].args[4]).toBe(10)
        expect(shaderCalls[0].args[5]).toBe(-15)
        expect(shaderCalls[0].args[6]).toBe(0.75)

        // Blur: radius=20, quality=2.
        const blurCall = calls.find(c => c.method === "applyBlur")
        expect(blurCall!.args[1]).toBe(20)
        expect(blurCall!.args[2]).toBe(2)

        // Pass B: original input at texture 0, params = color rgb + flag,
        // blurred map via additionalTextureIds.
        expect(shaderCalls[1].args[1]).toBe("input-tex")
        expect(shaderCalls[1].args[4]).toBe(1)                       // r = 0xff/255
        expect((shaderCalls[1].args[5] as number) > 0.5).toBe(true)  // g ~= 0.502
        expect((shaderCalls[1].args[5] as number) < 0.51).toBe(true)
        expect(shaderCalls[1].args[6]).toBe(0)                       // b
        expect(shaderCalls[1].args[7]).toBe(0)                       // shadowOnly off
        expect(Array.isArray(shaderCalls[1].args[8])).toBe(true)
    })

    test("shadow only mode flags pass B instead of compositing", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("input-tex", 64, 64)
        const params = {
            ...dropShadowNode.getDefaultParams(),
            shadowOnly: true,
        }
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })

        const result = await dropShadowNode.execute(params, ctx)
        expect(result[0].output.type).toBe("image")

        // Same 3-dispatch shape; the flag rides pass B's params.w.
        const shaderCalls = calls.filter(c => c.method === "compileAndRunShader")
        expect(shaderCalls.length).toBe(2)
        expect(shaderCalls[1].args[7]).toBe(1)
    })

    test("intermediate textures are released", async () => {
        const { gpu, releasedTextures } = createMockGPU()
        const input = createGPUImageInput("input-tex", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })

        await dropShadowNode.execute(dropShadowNode.getDefaultParams(), ctx)

        // Released: pass A alpha map + blurred map. The pass B output is
        // the node output and stays alive.
        expect(releasedTextures.length).toBe(2)
        expect(releasedTextures.includes("input-tex")).toBe(false)
    })

    test("blur 0 skips the blur dispatch and reuses the alpha map", async () => {
        const { gpu, calls, releasedTextures } = createMockGPU()
        const input = createGPUImageInput("input-tex", 64, 64)
        const params = { ...dropShadowNode.getDefaultParams(), blur: 0 }
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })

        const result = await dropShadowNode.execute(params, ctx)
        expect(result[0].output.type).toBe("image")
        expect(calls.some(c => c.method === "applyBlur")).toBe(false)
        // Only the alpha map is released (it doubled as the blur result).
        expect(releasedTextures.length).toBe(1)
    })

    test("cancellation before channel split returns empty", async () => {
        const { gpu } = createMockGPU()
        const input = createGPUImageInput("input-tex", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
            isCancelled: () => true,
        })

        const result = await dropShadowNode.execute(dropShadowNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("cancellation after pass A cleans up and returns empty", async () => {
        let callCount = 0
        const { gpu, releasedTextures } = createMockGPU()
        const input = createGPUImageInput("input-tex", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
            // Cancel at the second check (after pass A produced the alpha map)
            isCancelled: () => {
                callCount++
                return callCount > 1
            },
        })

        const result = await dropShadowNode.execute(dropShadowNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")

        // The pass A alpha map must be cleaned up on the cancel exit.
        expect(releasedTextures.length).toBeGreaterThan(0)
    })

    test("output has correct image handle properties", async () => {
        const { gpu } = createMockGPU()
        const input = createGPUImageInput("input-tex", 128, 96)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })

        const result = await dropShadowNode.execute(dropShadowNode.getDefaultParams(), ctx)
        expect(result[0].portId).toBe("out-image")
        expect(result[0].output.type).toBe("image")

        const output = result[0].output as { type: "image"; handle: { width: number; height: number; isGPU: boolean; textureId?: string } }
        expect(output.handle.width).toBe(128)
        expect(output.handle.height).toBe(96)
        expect(output.handle.isGPU).toBe(true)
        expect(output.handle.textureId).toBeDefined()
    })
})
