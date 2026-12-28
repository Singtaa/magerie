// Channel Split & Channel Merge Node Tests
// Tests for GPU-only channel separation and recombination

import { describe, test, expect } from "./framework"
import type { GPUContext } from "../src/pipeline"
import { channelSplitNode } from "../src/nodes/filters/channelSplit"
import { channelMergeNode } from "../src/nodes/filters/channelMerge"
import { createMockContext, createMockGPU, createGPUImageInput, createCPUImageInput } from "./test-helpers"
import { isWaiting } from "./test-helpers"

// Channel Split - Structure

describe("channelSplit - structure", () => {
    test("has correct type and category", () => {
        expect(channelSplitNode.type).toBe("channelSplit")
        expect(channelSplitNode.displayName).toBe("Channel Split")
        expect(channelSplitNode.category).toBe("FILTERS")
    })

    test("has one image input and four image outputs", () => {
        expect(channelSplitNode.ports.inputs.length).toBe(1)
        expect(channelSplitNode.ports.inputs[0].id).toBe("in-image")
        expect(channelSplitNode.ports.inputs[0].type).toBe("image")

        expect(channelSplitNode.ports.outputs.length).toBe(4)
        const outputIds = channelSplitNode.ports.outputs.map(p => p.id)
        expect(outputIds).toContain("out-r")
        expect(outputIds).toContain("out-g")
        expect(outputIds).toContain("out-b")
        expect(outputIds).toContain("out-a")
        for (const port of channelSplitNode.ports.outputs) {
            expect(port.type).toBe("image")
        }
    })

    test("has no parameters", () => {
        expect(Object.keys(channelSplitNode.parameters).length).toBe(0)
        const defaults = channelSplitNode.getDefaultParams()
        expect(Object.keys(defaults).length).toBe(0)
    })
})

// Channel Split - Execution

describe("channelSplit - execution", () => {
    test("missing input waits on all four outputs", async () => {
        const ctx = createMockContext()
        const result = await channelSplitNode.execute({}, ctx)

        expect(result.length).toBe(4)
        for (const output of result) {
            expect(isWaiting(output.output)).toBe(true)
        }
        // Verify correct port IDs
        expect(result[0].portId).toBe("out-r")
        expect(result[1].portId).toBe("out-g")
        expect(result[2].portId).toBe("out-b")
        expect(result[3].portId).toBe("out-a")
    })

    test("cancellation returns empty on all four outputs", async () => {
        const { gpu } = createMockGPU()
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
            isCancelled: () => true,
        })
        const result = await channelSplitNode.execute({}, ctx)

        expect(result.length).toBe(4)
        for (const output of result) {
            expect(output.output.type).toBe("empty")
        }
    })

    test("CPU input without GPU context returns error", async () => {
        const input = createCPUImageInput(32, 32)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await channelSplitNode.execute({}, ctx)

        expect(result.length).toBe(4)
        for (const output of result) {
            expect(output.output.type).toBe("error")
        }
    })

    test("GPU path calls splitChannels with correct texture ID", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("my-input-tex", 128, 96)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        const result = await channelSplitNode.execute({}, ctx)

        // Verify splitChannels was called with correct input
        expect(calls.length).toBe(1)
        expect(calls[0].method).toBe("splitChannels")
        expect(calls[0].args[0]).toBe("my-input-tex")

        // All 4 outputs should be images
        expect(result.length).toBe(4)
        for (const output of result) {
            expect(output.output.type).toBe("image")
        }
    })

    test("each output has unique texture ID and correct dimensions", async () => {
        const { gpu } = createMockGPU()
        const input = createGPUImageInput("tex-1", 200, 150)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        const result = await channelSplitNode.execute({}, ctx)

        const textureIds = new Set<string>()
        for (const output of result) {
            expect(output.output.type).toBe("image")
            if (output.output.type === "image") {
                expect(output.output.handle.width).toBe(200)
                expect(output.output.handle.height).toBe(150)
                expect(output.output.handle.isGPU).toBe(true)
                expect(output.output.handle.textureId).toBeDefined()
                textureIds.add(output.output.handle.textureId!)
            }
        }
        // All 4 channel textures should be distinct
        expect(textureIds.size).toBe(4)
    })

    test("GPU splitChannels failure returns error on all outputs", async () => {
        const { gpu } = createMockGPU({
            splitChannels: () => undefined,
        } as unknown as Partial<GPUContext>)
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        const result = await channelSplitNode.execute({}, ctx)

        expect(result.length).toBe(4)
        for (const output of result) {
            expect(output.output.type).toBe("error")
        }
    })
})

// Channel Merge - Structure

describe("channelMerge - structure", () => {
    test("has correct type and category", () => {
        expect(channelMergeNode.type).toBe("channelMerge")
        expect(channelMergeNode.displayName).toBe("Channel Merge")
        expect(channelMergeNode.category).toBe("FILTERS")
    })

    test("has four image inputs and one image output", () => {
        expect(channelMergeNode.ports.inputs.length).toBe(4)
        const inputIds = channelMergeNode.ports.inputs.map(p => p.id)
        expect(inputIds).toContain("in-r")
        expect(inputIds).toContain("in-g")
        expect(inputIds).toContain("in-b")
        expect(inputIds).toContain("in-a")
        for (const port of channelMergeNode.ports.inputs) {
            expect(port.type).toBe("image")
        }

        expect(channelMergeNode.ports.outputs.length).toBe(1)
        expect(channelMergeNode.ports.outputs[0].id).toBe("out-image")
        expect(channelMergeNode.ports.outputs[0].type).toBe("image")
    })

    test("has no parameters", () => {
        expect(Object.keys(channelMergeNode.parameters).length).toBe(0)
    })
})

// Channel Merge - Execution

describe("channelMerge - execution", () => {
    test("cancellation returns empty", async () => {
        const { gpu } = createMockGPU()
        const ctx = createMockContext({
            gpu,
            isCancelled: () => true,
        })
        const result = await channelMergeNode.execute({}, ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("no GPU context returns error", async () => {
        const ctx = createMockContext()
        const result = await channelMergeNode.execute({}, ctx)
        expect(result[0].output.type).toBe("error")
    })

    test("GPU with no inputs waits for any of the four channels", async () => {
        const { gpu } = createMockGPU()
        const ctx = createMockContext({ gpu })
        const result = await channelMergeNode.execute({}, ctx)
        const out = result[0].output
        expect(out.type === "empty" ? out.waitingFor : undefined).toEqual(["in-r", "in-g", "in-b", "in-a"])
    })

    test("single channel connected produces output via mergeChannels", async () => {
        const { gpu, calls } = createMockGPU()
        const rInput = createGPUImageInput("r-tex", 64, 48)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-r" ? rInput : null,
            gpu,
        })
        const result = await channelMergeNode.execute({}, ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(64)
            expect(result[0].output.handle.height).toBe(48)
            expect(result[0].output.handle.isGPU).toBe(true)
        }

        // mergeChannels should be called with R channel and empty strings for others
        const mergeCall = calls.find(c => c.method === "mergeChannels")
        expect(mergeCall).toBeDefined()
        expect(mergeCall!.args[0]).toBe("r-tex")  // R
        expect(mergeCall!.args[1]).toBe("")        // G (not connected)
        expect(mergeCall!.args[2]).toBe("")        // B (not connected)
        expect(mergeCall!.args[3]).toBe("")        // A (not connected)
        expect(mergeCall!.args[4]).toBe(64)        // width
        expect(mergeCall!.args[5]).toBe(48)        // height
    })

    test("all four channels connected passes all texture IDs", async () => {
        const { gpu, calls } = createMockGPU()
        const inputs: Record<string, NodeOutput> = {
            "in-r": createGPUImageInput("r-tex", 64, 64),
            "in-g": createGPUImageInput("g-tex", 64, 64),
            "in-b": createGPUImageInput("b-tex", 64, 64),
            "in-a": createGPUImageInput("a-tex", 64, 64),
        }
        const ctx = createMockContext({
            getInput: (id: string) => inputs[id] ?? null,
            gpu,
        })
        const result = await channelMergeNode.execute({}, ctx)

        expect(result[0].output.type).toBe("image")

        const mergeCall = calls.find(c => c.method === "mergeChannels")
        expect(mergeCall).toBeDefined()
        expect(mergeCall!.args[0]).toBe("r-tex")
        expect(mergeCall!.args[1]).toBe("g-tex")
        expect(mergeCall!.args[2]).toBe("b-tex")
        expect(mergeCall!.args[3]).toBe("a-tex")
    })

    test("CPU inputs are uploaded on demand and released after merge (#504)", async () => {
        // Formerly a connected CPU-handle channel was silently merged as 0
        // (getTexId returned "" while the dimension probe still picked it).
        const { gpu, calls } = createMockGPU()
        const cpuInput = createCPUImageInput(64, 64)
        const gpuInput = createGPUImageInput("g-tex", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => {
                if (id === "in-r") return cpuInput
                if (id === "in-g") return gpuInput
                return null
            },
            gpu,
        })
        const result = await channelMergeNode.execute({}, ctx)

        expect(result[0].output.type).toBe("image")

        const upload = calls.find(c => c.method === "createTextureFromRGBA")
        expect(upload).toBeDefined()
        const uploadedId = `rgba-1`

        const mergeCall = calls.find(c => c.method === "mergeChannels")
        expect(mergeCall).toBeDefined()
        expect(mergeCall!.args[0]).toBe(uploadedId) // CPU input → uploaded temp
        expect(mergeCall!.args[1]).toBe("g-tex")    // GPU input → texture ID

        // The temp upload is released once the merge is done.
        const release = calls.find(c => c.method === "releaseTexture" && c.args[0] === uploadedId)
        expect(release).toBeDefined()
    })

    test("dimensions from first connected input (priority: R, G, B, A)", async () => {
        const { gpu } = createMockGPU()
        // Only B channel connected
        const bInput = createGPUImageInput("b-tex", 256, 128)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-b" ? bInput : null,
            gpu,
        })
        const result = await channelMergeNode.execute({}, ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(256)
            expect(result[0].output.handle.height).toBe(128)
        }
    })

    test("mergeChannels failure returns error", async () => {
        const { gpu } = createMockGPU({
            mergeChannels: () => "",
        } as unknown as Partial<GPUContext>)
        const rInput = createGPUImageInput("r-tex", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-r" ? rInput : null,
            gpu,
        })
        const result = await channelMergeNode.execute({}, ctx)
        expect(result[0].output.type).toBe("error")
    })
})
