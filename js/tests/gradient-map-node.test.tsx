// Gradient Map Node Tests
// Tests for luminance-to-color gradient remapping (GPU-only)

import { describe, test, expect } from "./framework"
import type { NodeOutput, GPUContext } from "../src/pipeline"
import { gradientMapNode } from "../src/nodes/filters/gradientMap"
import { createMockContext, createMockGPU, createGPUImageInput } from "./test-helpers"
import { isWaiting } from "./test-helpers"

// Structure

describe("gradientMap - structure", () => {
    test("has correct type and category", () => {
        expect(gradientMapNode.type).toBe("gradientMap")
        expect(gradientMapNode.displayName).toBe("Gradient Map")
        expect(gradientMapNode.category).toBe("FILTERS")
    })

    test("has one image input and one image output", () => {
        expect(gradientMapNode.ports.inputs.length).toBe(1)
        expect(gradientMapNode.ports.inputs[0].id).toBe("in-image")
        expect(gradientMapNode.ports.inputs[0].type).toBe("image")

        expect(gradientMapNode.ports.outputs.length).toBe(1)
        expect(gradientMapNode.ports.outputs[0].id).toBe("out-image")
        expect(gradientMapNode.ports.outputs[0].type).toBe("image")
    })

    test("default params have black-to-white gradient", () => {
        const defaults = gradientMapNode.getDefaultParams()
        expect(defaults.colors.length).toBe(2)
        expect(defaults.colors[0].position).toBe(0)
        expect(defaults.colors[0].color).toBe("#000000")
        expect(defaults.colors[1].position).toBe(1)
        expect(defaults.colors[1].color).toBe("#ffffff")
    })
})

// Execution

describe("gradientMap - execution", () => {
    test("missing input waits", async () => {
        const ctx = createMockContext()
        const result = await gradientMapNode.execute(gradientMapNode.getDefaultParams(), ctx)
        expect(result[0].portId).toBe("out-image")
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("cancellation returns empty", async () => {
        const { gpu } = createMockGPU()
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
            isCancelled: () => true,
        })
        const result = await gradientMapNode.execute(gradientMapNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("CPU input without GPU returns error", async () => {
        const cpuInput: NodeOutput = {
            type: "image",
            handle: { id: "cpu", width: 64, height: 64, refCount: 1, data: new Uint8Array(64 * 64 * 4), isGPU: false },
        }
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? cpuInput : null,
        })
        const result = await gradientMapNode.execute(gradientMapNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("error")
    })

    test("default stops produce correct flat array for GPU", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        await gradientMapNode.execute(gradientMapNode.getDefaultParams(), ctx)

        const call = calls.find(c => c.method === "applyGradientMap")
        expect(call).toBeDefined()
        expect(call!.args[0]).toBe("tex-1")

        // Default: black@0 → white@1
        // Flat array: [pos, r, g, b, pos, r, g, b]
        const stops = call!.args[1] as number[]
        expect(stops.length).toBe(8)
        // Black: position=0, r=0, g=0, b=0
        expect(stops[0]).toBe(0)    // position
        expect(stops[1]).toBe(0)    // r
        expect(stops[2]).toBe(0)    // g
        expect(stops[3]).toBe(0)    // b
        // White: position=1, r=1, g=1, b=1
        expect(stops[4]).toBe(1)    // position
        expect(stops[5]).toBe(1)    // r
        expect(stops[6]).toBe(1)    // g
        expect(stops[7]).toBe(1)    // b
    })

    test("custom multi-stop gradient passes sorted stops", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })

        // Deliberately unsorted stops — node should sort by position
        const params = {
            colors: [
                { position: 1, color: "#0000ff" },   // blue at end
                { position: 0, color: "#ff0000" },   // red at start
                { position: 0.5, color: "#00ff00" }, // green in middle
            ],
        }
        await gradientMapNode.execute(params, ctx)

        const call = calls.find(c => c.method === "applyGradientMap")
        expect(call).toBeDefined()

        const stops = call!.args[1] as number[]
        expect(stops.length).toBe(12) // 3 stops × 4 values

        // Sorted order: red@0, green@0.5, blue@1
        expect(stops[0]).toBe(0)     // red position
        expect(stops[1]).toBe(1)     // red r (0xff/255)
        expect(stops[2]).toBe(0)     // red g
        expect(stops[3]).toBe(0)     // red b

        expect(stops[4]).toBe(0.5)   // green position
        expect(stops[5]).toBe(0)     // green r
        expect(stops[6]).toBe(1)     // green g (0xff/255)
        expect(stops[7]).toBe(0)     // green b

        expect(stops[8]).toBe(1)     // blue position
        expect(stops[9]).toBe(0)     // blue r
        expect(stops[10]).toBe(0)    // blue g
        expect(stops[11]).toBe(1)    // blue b (0xff/255)
    })

    test("empty colors array falls back to black-white default", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        await gradientMapNode.execute({ colors: [] }, ctx)

        const call = calls.find(c => c.method === "applyGradientMap")
        expect(call).toBeDefined()
        const stops = call!.args[1] as number[]
        expect(stops.length).toBe(8) // 2 default stops
    })

    test("output dimensions match input", async () => {
        const { gpu } = createMockGPU()
        const input = createGPUImageInput("tex-1", 200, 150)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        const result = await gradientMapNode.execute(gradientMapNode.getDefaultParams(), ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(200)
            expect(result[0].output.handle.height).toBe(150)
            expect(result[0].output.handle.isGPU).toBe(true)
        }
    })

    test("GPU failure returns error", async () => {
        const { gpu } = createMockGPU({
            applyGradientMap: () => "",
        } as unknown as Partial<GPUContext>)
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        const result = await gradientMapNode.execute(gradientMapNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("error")
    })

    test("hex color parsing handles uppercase and lowercase", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })

        // Mixed case hex
        await gradientMapNode.execute({
            colors: [
                { position: 0, color: "#FF8040" },
                { position: 1, color: "#00ff80" },
            ],
        }, ctx)

        const call = calls.find(c => c.method === "applyGradientMap")
        const stops = call!.args[1] as number[]

        // #FF8040: r=255/255=1, g=128/255≈0.502, b=64/255≈0.251
        expect(stops[1]).toBe(1)
        expect(stops[2]).toBeGreaterThan(0.5)
        expect(stops[2]).toBeLessThan(0.51)
        expect(stops[3]).toBeGreaterThan(0.24)
        expect(stops[3]).toBeLessThan(0.26)
    })
})
