// HSL Adjust Node Tests
// Tests for hue, saturation, lightness adjustment with per-hue targeting

import { describe, test, expect } from "./framework"
import type { NodeOutput } from "../src/pipeline"
import { hslAdjustNode } from "../src/nodes/filters/hslAdjust"
import { createMockContext } from "./test-helpers"
import { isWaiting } from "./test-helpers"

function createImageInput(width: number, height: number, r: number, g: number, b: number, a = 255): NodeOutput {
    const data = new Uint8Array(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r
        data[i + 1] = g
        data[i + 2] = b
        data[i + 3] = a
    }
    return {
        type: "image",
        handle: { id: "test-input", width, height, refCount: 1, data, isGPU: false },
    }
}

function getPixelData(result: { portId: string; output: NodeOutput }[]): Uint8Array | null {
    const out = result[0]?.output
    if (out.type === "image" && out.handle.data) {
        return out.handle.data
    }
    return null
}

describe("hslAdjust - structure", () => {
    test("has correct parameter ranges", () => {
        const params = hslAdjustNode.parameters
        expect(params.hue.type).toBe("slider")
        expect(params.hue.min).toBe(-180)
        expect(params.hue.max).toBe(180)

        expect(params.saturation.type).toBe("slider")
        expect(params.saturation.min).toBe(-1)
        expect(params.saturation.max).toBe(1)
    })
})

describe("hslAdjust - execution", () => {
    test("missing input waits", async () => {
        const ctx = createMockContext()
        const result = await hslAdjustNode.execute(hslAdjustNode.getDefaultParams(), ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("zero adjustments preserve image via identity shortcut", async () => {
        const image = createImageInput(4, 4, 200, 100, 50)
        const ctx = createMockContext({
            getInput: (id: string) => id === "in-image" ? image : null,
        })
        const result = await hslAdjustNode.execute(hslAdjustNode.getDefaultParams(), ctx)
        const data = getPixelData(result)

        expect(data).toBeDefined()
        // Identity shortcut uses cloneHandle — exact pixel match
        expect(data![0]).toBe(200)
        expect(data![1]).toBe(100)
        expect(data![2]).toBe(50)
        expect(data![3]).toBe(255)
    })
})
