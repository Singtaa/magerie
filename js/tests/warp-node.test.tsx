// Warp Node Tests
// Tests for pixel displacement using a displacement map

import { describe, test, expect } from "./framework"
import type { NodeOutput } from "../src/pipeline"
import { warpNode } from "../src/nodes/filters/warp"
import { createMockContext } from "./test-helpers"
import { isWaiting } from "./test-helpers"

function createImageInput(width: number, height: number, fillR = 128, fillG = 128, fillB = 128, fillA = 255): NodeOutput {
    const data = new Uint8Array(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
        data[i] = fillR
        data[i + 1] = fillG
        data[i + 2] = fillB
        data[i + 3] = fillA
    }
    return {
        type: "image",
        handle: { id: "test-input", width, height, refCount: 1, data, isGPU: false },
    }
}

function createDisplacementMap(width: number, height: number, r: number, g: number): NodeOutput {
    const data = new Uint8Array(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r
        data[i + 1] = g
        data[i + 2] = 0
        data[i + 3] = 255
    }
    return {
        type: "image",
        handle: { id: "test-displacement", width, height, refCount: 1, data, isGPU: false },
    }
}

function getPixelData(result: { portId: string; output: NodeOutput }[]): Uint8Array | null {
    const out = result[0]?.output
    if (out.type === "image" && out.handle.data) {
        return out.handle.data
    }
    return null
}

describe("Warp Node", () => {

    describe("structure", () => {
        test("has correct type and display name", () => {
            expect(warpNode.type).toBe("warp")
            expect(warpNode.displayName).toBe("Warp")
            expect(warpNode.category).toBe("FILTERS")
        })

        test("has two image inputs and one image output", () => {
            expect(warpNode.ports.inputs.length).toBe(2)
            expect(warpNode.ports.inputs[0].id).toBe("in-image")
            expect(warpNode.ports.inputs[0].type).toBe("image")
            expect(warpNode.ports.inputs[0].name).toBe("Image")
            expect(warpNode.ports.inputs[1].id).toBe("in-displacement")
            expect(warpNode.ports.inputs[1].type).toBe("image")
            expect(warpNode.ports.inputs[1].name).toBe("Displacement")
            expect(warpNode.ports.outputs.length).toBe(1)
            expect(warpNode.ports.outputs[0].id).toBe("out-image")
            expect(warpNode.ports.outputs[0].type).toBe("image")
        })

        test("has strength parameter with correct defaults", () => {
            expect(warpNode.parameters.strength).toBeDefined()
            expect(warpNode.parameters.strength.type).toBe("slider")
            expect(warpNode.parameters.strength.default).toBe(10)

            const defaults = warpNode.getDefaultParams()
            expect(defaults.strength).toBe(10)
        })
    })

    describe("error handling", () => {
        test("waits when both inputs missing", async () => {
            const context = createMockContext()
            const result = await warpNode.execute({ strength: 10 }, context)
            expect(isWaiting(result[0].output)).toBe(true)
        })

        test("waits when only displacement connected (no source)", async () => {
            const disp = createDisplacementMap(8, 8, 128, 128)
            const context = createMockContext({
                getInput: (id: string) => id === "in-displacement" ? disp : null,
            })
            const result = await warpNode.execute({ strength: 10 }, context)
            expect(isWaiting(result[0].output)).toBe(true)
        })

        test("passes through clone when only source connected (no displacement)", async () => {
            const src = createImageInput(8, 8, 100, 150, 200, 255)
            const context = createMockContext({
                getInput: (id: string) => id === "in-image" ? src : null,
            })
            const result = await warpNode.execute({ strength: 10 }, context)
            expect(result[0].output.type).toBe("image")

            const outData = getPixelData(result)
            expect(outData).toBeDefined()
            expect(outData![0]).toBe(100)
            expect(outData![1]).toBe(150)
            expect(outData![2]).toBe(200)
            expect(outData![3]).toBe(255)

            // Should NOT be the same buffer (must be a clone)
            const srcHandle = (src as { type: "image"; handle: { data: Uint8Array } }).handle
            expect(outData).not.toBe(srcHandle.data)
        })

        test("output port id is correct", async () => {
            const src = createImageInput(4, 4)
            const context = createMockContext({
                getInput: (id: string) => id === "in-image" ? src : null,
            })
            const result = await warpNode.execute({ strength: 10 }, context)
            expect(result[0].portId).toBe("out-image")
        })
    })
})
