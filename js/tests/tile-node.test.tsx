// Tile Node Tests
// Tests for image tiling/repetition with offset and mirroring (GPU-only)

import { describe, test, expect } from "./framework"
import type { NodeOutput, GPUContext } from "../src/pipeline"
import { tileNode } from "../src/nodes/filters/tile"
import { createMockContext, createMockGPU, createGPUImageInput } from "./test-helpers"
import { isWaiting } from "./test-helpers"

// Structure

describe("tile - structure", () => {
    test("has correct type and category", () => {
        expect(tileNode.type).toBe("tile")
        expect(tileNode.displayName).toBe("Tile")
        expect(tileNode.category).toBe("FILTERS")
    })

    test("has one image input and one image output", () => {
        expect(tileNode.ports.inputs.length).toBe(1)
        expect(tileNode.ports.inputs[0].id).toBe("in-image")
        expect(tileNode.ports.inputs[0].type).toBe("image")

        expect(tileNode.ports.outputs.length).toBe(1)
        expect(tileNode.ports.outputs[0].id).toBe("out-image")
        expect(tileNode.ports.outputs[0].type).toBe("image")
    })

    test("has correct parameter defaults", () => {
        const defaults = tileNode.getDefaultParams()
        expect(defaults.repeatX).toBe(2)
        expect(defaults.repeatY).toBe(2)
        expect(defaults.offsetX).toBe(0)
        expect(defaults.offsetY).toBe(0)
        expect(defaults.mirror).toBe(false)
    })

    test("repeat sliders have correct ranges", () => {
        expect(tileNode.parameters.repeatX.min).toBe(1)
        expect(tileNode.parameters.repeatX.max).toBe(16)
        expect(tileNode.parameters.repeatX.step).toBe(1)
        expect(tileNode.parameters.repeatY.min).toBe(1)
        expect(tileNode.parameters.repeatY.max).toBe(16)
    })

    test("offset sliders are -1..1 range (#718: migrated v1 offsets are negative)", () => {
        expect(tileNode.parameters.offsetX.min).toBe(-1)
        expect(tileNode.parameters.offsetX.max).toBe(1)
        expect(tileNode.parameters.offsetY.min).toBe(-1)
        expect(tileNode.parameters.offsetY.max).toBe(1)
    })
})

// Execution

describe("tile - execution", () => {
    test("missing input waits", async () => {
        const ctx = createMockContext()
        const result = await tileNode.execute(tileNode.getDefaultParams(), ctx)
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
        const result = await tileNode.execute(tileNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("no GPU context returns error", async () => {
        const cpuInput: NodeOutput = {
            type: "image",
            handle: { id: "cpu", width: 64, height: 64, refCount: 1, data: new Uint8Array(64 * 64 * 4), isGPU: false },
        }
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? cpuInput : null,
        })
        const result = await tileNode.execute(tileNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("error")
    })

    test("default params pass correct values to applyTile", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("my-tex", 128, 128)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        await tileNode.execute(tileNode.getDefaultParams(), ctx)

        expect(calls.length).toBe(1)
        expect(calls[0].method).toBe("applyTile")
        expect(calls[0].args[0]).toBe("my-tex")  // textureId
        expect(calls[0].args[1]).toBe(2)          // repeatX
        expect(calls[0].args[2]).toBe(2)          // repeatY
        expect(calls[0].args[3]).toBe(0)          // offsetX
        expect(calls[0].args[4]).toBe(0)          // offsetY
        expect(calls[0].args[5]).toBe(false)      // mirror
    })

    test("custom params with mirror pass correctly", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        await tileNode.execute({
            repeatX: 4,
            repeatY: 8,
            offsetX: 0.25,
            offsetY: 0.5,
            mirror: true,
        }, ctx)

        expect(calls[0].args[1]).toBe(4)     // repeatX
        expect(calls[0].args[2]).toBe(8)     // repeatY
        expect(calls[0].args[3]).toBe(0.25)  // offsetX
        expect(calls[0].args[4]).toBe(0.5)   // offsetY
        expect(calls[0].args[5]).toBe(true)  // mirror
    })

    test("output dimensions match input (not scaled by repeat count)", async () => {
        const { gpu } = createMockGPU()
        const input = createGPUImageInput("tex-1", 200, 150)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        const result = await tileNode.execute(tileNode.getDefaultParams(), ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(200)
            expect(result[0].output.handle.height).toBe(150)
            expect(result[0].output.handle.isGPU).toBe(true)
        }
    })

    test("GPU failure returns error", async () => {
        const { gpu } = createMockGPU({
            applyTile: () => "",
        } as unknown as Partial<GPUContext>)
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        const result = await tileNode.execute(tileNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("error")
    })

    test("nullish params fall back to defaults", async () => {
        const { gpu, calls } = createMockGPU()
        const input = createGPUImageInput("tex-1", 64, 64)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? input : null,
            gpu,
        })
        // Pass empty object — node should use ?? defaults
        await tileNode.execute({} as any, ctx)

        expect(calls[0].args[1]).toBe(2)      // repeatX default
        expect(calls[0].args[2]).toBe(2)      // repeatY default
        expect(calls[0].args[3]).toBe(0)      // offsetX default
        expect(calls[0].args[4]).toBe(0)      // offsetY default
        expect(calls[0].args[5]).toBe(false)  // mirror default
    })
})
