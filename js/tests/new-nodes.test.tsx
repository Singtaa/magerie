// Tests for nodes added without execution coverage:
// Generators: pattern, scatter, switch
// Filters: colorBalance, curves, pixelate, posterize, resize
// Blend: multiBlend
// IO: text, markdown

import { describe, test, expect } from "./framework"
import { createMockContext, createMockGPU, createCPUImageInput } from "./test-helpers"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"

// Node definitions
import { patternNode } from "../src/nodes/generators/pattern"
import { scatterNode } from "../src/nodes/generators/scatter"
import { switchNode } from "../src/nodes/generators/switch"
import { colorBalanceNode } from "../src/nodes/filters/colorBalance"
import { curvesNode } from "../src/nodes/filters/curves"
import { pixelateNode } from "../src/nodes/filters/pixelate"
import { posterizeNode } from "../src/nodes/filters/posterize"
import { resizeNode } from "../src/nodes/filters/resize"
import { multiBlendNode } from "../src/nodes/blend/multiBlend"
import { textNode } from "../src/nodes/io/text"
import { markdownNode } from "../src/nodes/io/markdown"
import { isWaiting } from "./test-helpers"

// Helpers

function createImageInput(width: number, height: number, r = 128, g = 128, b = 128, a = 255): NodeOutput {
    const data = new Uint8Array(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r
        data[i + 1] = g
        data[i + 2] = b
        data[i + 3] = a
    }
    return {
        type: "image",
        handle: { id: "test-img", width, height, refCount: 1, data, isGPU: false },
    }
}

/** Create an image with a gradient: left=black, right=white */
function createGradientImage(width: number, height: number): NodeOutput {
    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4
            const v = Math.round((x / (width - 1)) * 255)
            data[i] = v
            data[i + 1] = v
            data[i + 2] = v
            data[i + 3] = 255
        }
    }
    return {
        type: "image",
        handle: { id: "gradient-img", width, height, refCount: 1, data, isGPU: false },
    }
}

function contextWithInput(portId: string, input: NodeOutput): ExecutionContext {
    return createMockContext({
        getInput: (id: string) => id === portId ? input : null,
    })
}

function contextWithInputs(inputs: Record<string, NodeOutput>): ExecutionContext {
    return createMockContext({
        getInput: (id: string) => inputs[id] ?? null,
    })
}

function getPixelData(result: { portId: string; output: NodeOutput }[]): Uint8Array | null {
    const out = result[0]?.output
    if (out.type === "image" && out.handle.data) return out.handle.data
    return null
}

function getPixel(data: Uint8Array, width: number, x: number, y: number) {
    const i = (y * width + x) * 4
    return { r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] }
}

// Pattern Node

describe("pattern node", () => {
    test("checkerboard alternates between two colors", async () => {
        const ctx = createMockContext({ outputSize: { width: 16, height: 16 } })
        const result = await patternNode.execute(
            { ...patternNode.getDefaultParams(), scale: 2, colorA: "#ffffff", colorB: "#000000" },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()

        // With scale=2 on 16px, each cell is 8px wide.
        // Top-left cell (0,0) should be colorA (white), next cell (8,0) should be colorB (black)
        const topLeft = getPixel(data!, 16, 0, 0)
        const topRight = getPixel(data!, 16, 8, 0)
        expect(topLeft.r).toBe(255)
        expect(topRight.r).toBe(0)
    })

    test("stripes pattern produces both colors", async () => {
        const ctx = createMockContext({ outputSize: { width: 32, height: 32 } })
        const result = await patternNode.execute(
            { ...patternNode.getDefaultParams(), type: "stripes", scale: 4, thickness: 0.5, angle: 0 },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()

        // Scan a row — should find both white and black pixels
        let foundWhite = false
        let foundBlack = false
        for (let x = 0; x < 32; x++) {
            const p = getPixel(data!, 32, x, 0)
            if (p.r === 255) foundWhite = true
            if (p.r === 0) foundBlack = true
        }
        expect(foundWhite).toBe(true)
        expect(foundBlack).toBe(true)
    })

    test("respects explicit width/height", async () => {
        const ctx = createMockContext({ outputSize: { width: 64, height: 64 } })
        const result = await patternNode.execute(
            { ...patternNode.getDefaultParams(), width: 32, height: 16 },
            ctx
        )
        const out = result[0].output
        expect(out.type).toBe("image")
        if (out.type === "image") {
            expect(out.handle.width).toBe(32)
            expect(out.handle.height).toBe(16)
        }
    })

    test("dots pattern has circular features", async () => {
        const ctx = createMockContext({ outputSize: { width: 64, height: 64 } })
        const result = await patternNode.execute(
            { ...patternNode.getDefaultParams(), type: "dots", scale: 4, thickness: 0.5 },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()

        // Center of a cell should be colorA (dot), edge should be colorB
        // With scale=4 on 64px, each cell is 16px. Cell center is at (8,8)
        const center = getPixel(data!, 64, 8, 8)
        expect(center.r).toBe(255) // colorA = white
    })
})

// Scatter Node

describe("scatter node", () => {
    test("no stamp connected returns background only", async () => {
        const ctx = createMockContext({ outputSize: { width: 16, height: 16 } })
        const result = await scatterNode.execute(
            { ...scatterNode.getDefaultParams(), bgColor: "#ff0000ff" },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()
        // Every pixel should be red background
        expect(data![0]).toBe(255) // R
        expect(data![1]).toBe(0)   // G
        expect(data![2]).toBe(0)   // B
    })

    test("deterministic output with same seed", async () => {
        const stamp = createImageInput(4, 4, 255, 0, 0, 255)
        const ctx1 = contextWithInput("in-image", stamp)
        const ctx2 = contextWithInput("in-image", stamp)

        const params = { ...scatterNode.getDefaultParams(), seed: 123, count: 5 }
        const result1 = await scatterNode.execute(params, ctx1)
        const result2 = await scatterNode.execute(params, ctx2)

        const data1 = getPixelData(result1)
        const data2 = getPixelData(result2)
        expect(data1).toBeDefined()
        expect(data2).toBeDefined()

        // Byte-identical outputs with same seed
        let identical = true
        for (let i = 0; i < data1!.length; i++) {
            if (data1![i] !== data2![i]) { identical = false; break }
        }
        expect(identical).toBe(true)
    })

    test("different seed produces different output", async () => {
        const stamp = createImageInput(4, 4, 255, 0, 0, 255)
        const params1 = { ...scatterNode.getDefaultParams(), seed: 1, count: 10 }
        const params2 = { ...scatterNode.getDefaultParams(), seed: 999, count: 10 }

        const result1 = await scatterNode.execute(params1, contextWithInput("in-image", stamp))
        const result2 = await scatterNode.execute(params2, contextWithInput("in-image", stamp))

        const data1 = getPixelData(result1)
        const data2 = getPixelData(result2)

        let diffs = 0
        for (let i = 0; i < data1!.length; i++) {
            if (data1![i] !== data2![i]) diffs++
        }
        expect(diffs).toBeGreaterThan(0)
    })

    test("stamps are composited onto background", async () => {
        const stamp = createImageInput(4, 4, 0, 255, 0, 255) // green stamp
        const ctx = createMockContext({
            outputSize: { width: 32, height: 32 },
            getInput: (id: string) => id === "in-image" ? stamp : null,
        })
        const result = await scatterNode.execute(
            { ...scatterNode.getDefaultParams(), count: 50, opacityMin: 1, opacityMax: 1, seed: 42, bgColor: "#000000ff" },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()

        // Should have some green pixels from stamps
        let greenPixels = 0
        for (let i = 0; i < data!.length; i += 4) {
            if (data![i + 1] > 200 && data![i] < 50) greenPixels++
        }
        expect(greenPixels).toBeGreaterThan(0)
    })
})

// Switch Node

describe("switch node", () => {
    test("routes selected input to output", async () => {
        const imgA = createImageInput(8, 8, 255, 0, 0)
        const imgB = createImageInput(8, 8, 0, 255, 0)

        const ctx = contextWithInputs({ "in-a": imgA, "in-b": imgB })
        const result = await switchNode.execute(
            { selection: 2 },
            ctx
        )

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            // Selected input B (green) — cloned, so check pixel color
            expect(result[0].output.handle.data![1]).toBe(255) // G channel
        }
    })

    test("falls back to first connected input if selected is empty", async () => {
        const imgB = createImageInput(8, 8, 0, 0, 255) // blue

        // Selection=1 but only input B is connected
        const ctx = contextWithInputs({ "in-b": imgB })
        const result = await switchNode.execute(
            { selection: 1 },
            ctx
        )

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.data![2]).toBe(255) // B channel
        }
    })

    test("waits when no inputs connected", async () => {
        const ctx = createMockContext()
        const result = await switchNode.execute(
            { selection: 1 },
            ctx
        )
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("creates owned copy, not pass-through", async () => {
        const imgA = createImageInput(4, 4, 100, 100, 100)
        const ctx = contextWithInputs({ "in-a": imgA })
        const result = await switchNode.execute(
            { selection: 1 },
            ctx
        )

        if (!(result[0].output.type === "image")) throw new Error("expected an image output")
        // Data should be a different array (cloned), not the same reference
        expect(result[0].output.handle.data).not.toBe(imgA.handle.data)
        expect(result[0].output.handle.data![0]).toBe(100)
    })
})

// Color Balance Node

describe("colorBalance node", () => {
    test("waits without input", async () => {
        const ctx = createMockContext()
        const result = await colorBalanceNode.execute(colorBalanceNode.getDefaultParams(), ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("zero adjustments preserve original pixels", async () => {
        const img = createImageInput(4, 4, 100, 150, 200)
        const ctx = contextWithInput("in-image", img)
        const result = await colorBalanceNode.execute(colorBalanceNode.getDefaultParams(), ctx)
        const data = getPixelData(result)
        expect(data).toBeDefined()
        expect(data![0]).toBe(100)
        expect(data![1]).toBe(150)
        expect(data![2]).toBe(200)
    })

    test("positive midtone red pushes mid-gray pixels toward red", async () => {
        // Mid-gray (128,128,128) sits squarely in midtones
        const img = createImageInput(4, 4, 128, 128, 128)
        const ctx = contextWithInput("in-image", img)
        const result = await colorBalanceNode.execute(
            { ...colorBalanceNode.getDefaultParams(), midtoneR: 0.5, preserveLuminosity: false },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()
        expect(data![0]).toBeGreaterThan(128) // R increased
    })

    test("shadow adjustment affects dark pixels more than bright", async () => {
        // Dark pixel (30,30,30) — high shadow weight
        const dark = createImageInput(4, 4, 30, 30, 30)
        // Bright pixel (220,220,220) — low shadow weight
        const bright = createImageInput(4, 4, 220, 220, 220)

        const params = { ...colorBalanceNode.getDefaultParams(), shadowB: 0.5, preserveLuminosity: false }

        const darkResult = await colorBalanceNode.execute(params, contextWithInput("in-image", dark))
        const brightResult = await colorBalanceNode.execute(params, contextWithInput("in-image", bright))

        const darkData = getPixelData(darkResult)
        const brightData = getPixelData(brightResult)

        const darkBlueShift = darkData![2] - 30
        const brightBlueShift = brightData![2] - 220

        // Dark pixel should get a bigger blue shift from shadow adjustment
        expect(darkBlueShift).toBeGreaterThan(brightBlueShift)
    })

    test("preserve luminosity keeps overall brightness stable", async () => {
        const img = createImageInput(4, 4, 128, 128, 128)
        const params = { ...colorBalanceNode.getDefaultParams(), midtoneR: 0.8, preserveLuminosity: true }
        const result = await colorBalanceNode.execute(params, contextWithInput("in-image", img))
        const data = getPixelData(result)

        // Compute luminance of output — should be close to original
        const origLum = 0.2126 * 128 + 0.7152 * 128 + 0.0722 * 128
        const newLum = 0.2126 * data![0] + 0.7152 * data![1] + 0.0722 * data![2]
        expect(Math.abs(newLum - origLum)).toBeLessThan(5)
    })
})

// Curves Node

describe("curves node", () => {
    test("linear preset is identity", async () => {
        const img = createGradientImage(16, 1)
        const ctx = contextWithInput("in-image", img)
        const result = await curvesNode.execute(
            { channel: "rgb", preset: "linear", points: [[0, 0], [1, 1]] },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()
        // First pixel should be ~0, last pixel should be ~255
        expect(data![0]).toBeLessThan(5)
        expect(data![(16 - 1) * 4]).toBeGreaterThan(250)
    })

    test("inverse preset flips values", async () => {
        const img = createImageInput(4, 4, 200, 200, 200)
        const ctx = contextWithInput("in-image", img)
        const result = await curvesNode.execute(
            { channel: "rgb", preset: "inverse", points: [[0, 1], [1, 0]] },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()
        // 200/255 -> inverted should be around 55/255
        expect(data![0]).toBeLessThan(100)
    })

    test("brighten preset increases pixel values", async () => {
        const img = createImageInput(4, 4, 128, 128, 128)
        const ctx = contextWithInput("in-image", img)
        const result = await curvesNode.execute(
            { channel: "rgb", preset: "brighten", points: [] },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()
        expect(data![0]).toBeGreaterThan(128)
    })

    test("per-channel mode only affects selected channel", async () => {
        const img = createImageInput(4, 4, 128, 128, 128)
        const ctx = contextWithInput("in-image", img)
        const result = await curvesNode.execute(
            { channel: "red", preset: "brighten", points: [] },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()
        expect(data![0]).toBeGreaterThan(128) // R changed
        expect(data![1]).toBe(128)             // G unchanged
        expect(data![2]).toBe(128)             // B unchanged
    })

    test("s-curve increases contrast", async () => {
        const img = createGradientImage(256, 1)
        const ctx = contextWithInput("in-image", img)
        const result = await curvesNode.execute(
            { channel: "rgb", preset: "s-curve", points: [] },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()

        // S-curve: darks get darker, lights get lighter
        // Pixel at x=64 (value ~64) should decrease
        const darkPixel = data![64 * 4]
        expect(darkPixel).toBeLessThan(64)

        // Pixel at x=192 (value ~192) should increase
        const lightPixel = data![192 * 4]
        expect(lightPixel).toBeGreaterThan(192)
    })

    test("waits without input", async () => {
        const result = await curvesNode.execute(curvesNode.getDefaultParams(), createMockContext())
        expect(isWaiting(result[0].output)).toBe(true)
    })
})

// Pixelate Node

describe("pixelate node", () => {
    test("block averaging produces uniform blocks", async () => {
        // Create a 16x16 image with a gradient
        const img = createGradientImage(16, 16)
        const ctx = contextWithInput("in-image", img)
        const result = await pixelateNode.execute({ blockSize: 4 }, ctx)
        const data = getPixelData(result)
        expect(data).toBeDefined()

        // All pixels within a 4x4 block should be identical
        const blockVal = getPixel(data!, 16, 0, 0)
        expect(getPixel(data!, 16, 1, 0).r).toBe(blockVal.r)
        expect(getPixel(data!, 16, 0, 1).r).toBe(blockVal.r)
        expect(getPixel(data!, 16, 3, 3).r).toBe(blockVal.r)
    })

    test("block value is the average of source pixels", async () => {
        // 4x4 image, all pixels 100 except bottom-right which is 200
        const data = new Uint8Array(4 * 4 * 4)
        for (let i = 0; i < data.length; i += 4) {
            data[i] = 100; data[i + 1] = 100; data[i + 2] = 100; data[i + 3] = 255
        }
        // Set pixel (3,3) to 200
        const idx = (3 * 4 + 3) * 4
        data[idx] = 200; data[idx + 1] = 200; data[idx + 2] = 200

        const img: NodeOutput = {
            type: "image",
            handle: { id: "test", width: 4, height: 4, refCount: 1, data, isGPU: false },
        }
        const ctx = contextWithInput("in-image", img)
        const result = await pixelateNode.execute({ blockSize: 4 }, ctx)
        const outData = getPixelData(result)

        // Average of 15 pixels at 100 and 1 pixel at 200 = (15*100 + 200) / 16 = 106.25 -> 106
        expect(outData![0]).toBe(106)
    })

    test("larger block size creates more uniform output", async () => {
        const img = createGradientImage(32, 32)
        const ctx = contextWithInput("in-image", img)

        const result4 = await pixelateNode.execute({ blockSize: 4 }, ctx)
        const result16 = await pixelateNode.execute({ blockSize: 16 }, ctx)

        // Count unique R values in each output
        const unique4 = new Set<number>()
        const unique16 = new Set<number>()
        const data4 = getPixelData(result4)!
        const data16 = getPixelData(result16)!

        for (let i = 0; i < data4.length; i += 4) unique4.add(data4[i])
        for (let i = 0; i < data16.length; i += 4) unique16.add(data16[i])

        expect(unique16.size).toBeLessThan(unique4.size)
    })

    test("waits without input", async () => {
        const result = await pixelateNode.execute({ blockSize: 8 }, createMockContext())
        expect(isWaiting(result[0].output)).toBe(true)
    })
})

// Posterize Node

describe("posterize node", () => {
    test("2 levels produces pure black and white", async () => {
        const img = createGradientImage(256, 1)
        const ctx = contextWithInput("in-image", img)
        const result = await posterizeNode.execute({ levels: 2 }, ctx)
        const data = getPixelData(result)
        expect(data).toBeDefined()

        // With 2 levels, every pixel should be either 0 or 255
        const uniqueValues = new Set<number>()
        for (let i = 0; i < data!.length; i += 4) uniqueValues.add(data![i])
        expect(uniqueValues.size).toBe(2)
        expect(uniqueValues.has(0)).toBe(true)
        expect(uniqueValues.has(255)).toBe(true)
    })

    test("4 levels quantizes to 4 distinct values", async () => {
        const img = createGradientImage(256, 1)
        const ctx = contextWithInput("in-image", img)
        const result = await posterizeNode.execute({ levels: 4 }, ctx)
        const data = getPixelData(result)

        const uniqueValues = new Set<number>()
        for (let i = 0; i < data!.length; i += 4) uniqueValues.add(data![i])
        expect(uniqueValues.size).toBe(4)
    })

    test("preserves alpha channel", async () => {
        const img = createImageInput(4, 4, 128, 128, 128, 200)
        const ctx = contextWithInput("in-image", img)
        const result = await posterizeNode.execute({ levels: 2 }, ctx)
        const data = getPixelData(result)
        expect(data![3]).toBe(200) // alpha unchanged
    })

    test("waits without input", async () => {
        const result = await posterizeNode.execute({ levels: 4 }, createMockContext())
        expect(isWaiting(result[0].output)).toBe(true)
    })
})

// Resize Node

describe("resize node", () => {
    test("resizes to target dimensions", async () => {
        const img = createImageInput(16, 16, 128, 128, 128)
        const ctx = contextWithInput("in-image", img)
        const result = await resizeNode.execute(
            { ...resizeNode.getDefaultParams(), width: 8, height: 8, lockAspect: false },
            ctx
        )
        const out = result[0].output
        expect(out.type).toBe("image")
        if (out.type === "image") {
            expect(out.handle.width).toBe(8)
            expect(out.handle.height).toBe(8)
        }
    })

    test("lock aspect ratio computes height from width", async () => {
        const img = createImageInput(20, 10) // 2:1 aspect
        const ctx = contextWithInput("in-image", img)
        const result = await resizeNode.execute(
            { ...resizeNode.getDefaultParams(), width: 40, height: 512, lockAspect: true },
            ctx
        )
        if (!(result[0].output.type === "image")) throw new Error("expected an image output")
        expect(result[0].output.handle.width).toBe(40)
        expect(result[0].output.handle.height).toBe(20) // 40 * (10/20)
    })

    test("percentage mode scales proportionally", async () => {
        const img = createImageInput(100, 50)
        const ctx = contextWithInput("in-image", img)
        const result = await resizeNode.execute(
            { ...resizeNode.getDefaultParams(), mode: "percentage", percentage: 50 },
            ctx
        )
        if (!(result[0].output.type === "image")) throw new Error("expected an image output")
        expect(result[0].output.handle.width).toBe(50)
        expect(result[0].output.handle.height).toBe(25)
    })

    test("same-size input returns clone without resampling", async () => {
        const img = createImageInput(32, 32, 100, 100, 100)
        const ctx = contextWithInput("in-image", img)
        const result = await resizeNode.execute(
            { ...resizeNode.getDefaultParams(), width: 32, height: 32, lockAspect: false },
            ctx
        )
        if (!(result[0].output.type === "image")) throw new Error("expected an image output")
        expect(result[0].output.handle.width).toBe(32)
        // Should be a clone, not the same reference
        expect(result[0].output.handle.data).not.toBe(img.handle.data)
        expect(result[0].output.handle.data![0]).toBe(100)
    })

    test("nearest filter preserves hard edges", async () => {
        // 2x2 image: TL=black, TR=white, BL=white, BR=black
        const data = new Uint8Array([
            0, 0, 0, 255,    255, 255, 255, 255,
            255, 255, 255, 255,    0, 0, 0, 255,
        ])
        const img: NodeOutput = {
            type: "image",
            handle: { id: "t", width: 2, height: 2, refCount: 1, data, isGPU: false },
        }
        const ctx = contextWithInput("in-image", img)
        const result = await resizeNode.execute(
            { ...resizeNode.getDefaultParams(), width: 4, height: 4, lockAspect: false, filter: "nearest" },
            ctx
        )
        if (!(result[0].output.type === "image")) throw new Error("expected an image output")
        const out = result[0].output.handle.data!
        // Each original pixel should map to a 2x2 block — all values should be 0 or 255
        for (let i = 0; i < out.length; i += 4) {
            expect(out[i] === 0 || out[i] === 255).toBe(true)
        }
    })

    test("waits without input", async () => {
        const result = await resizeNode.execute(resizeNode.getDefaultParams(), createMockContext())
        expect(isWaiting(result[0].output)).toBe(true)
    })
})

// Multi-Blend Node

describe("multiBlend node", () => {
    test("single layer returns clone of that layer", async () => {
        const img = createImageInput(8, 8, 100, 150, 200)
        const ctx = contextWithInputs({ "in-layer1": img })
        const result = await multiBlendNode.execute(
            { ...multiBlendNode.getDefaultParams() },
            ctx
        )
        const data = getPixelData(result)
        expect(data).toBeDefined()
        expect(data![0]).toBe(100)
        expect(data![1]).toBe(150)
        expect(data![2]).toBe(200)
        // Must be a clone, not the same array
        expect(data).not.toBe(img.handle.data)
    })

    test("normal blend at full opacity replaces base", async () => {
        const base = createImageInput(4, 4, 100, 100, 100)
        const overlay = createImageInput(4, 4, 200, 200, 200)
        const ctx = contextWithInputs({ "in-layer1": base, "in-layer2": overlay })
        const result = await multiBlendNode.execute(
            { ...multiBlendNode.getDefaultParams(), mode1: "normal", mode2: "normal", opacity2: 1 },
            ctx
        )
        const data = getPixelData(result)
        expect(data![0]).toBe(200) // fully replaced by overlay
    })

    test("normal blend at half opacity lerps", async () => {
        const base = createImageInput(4, 4, 0, 0, 0)
        const overlay = createImageInput(4, 4, 200, 200, 200)
        const ctx = contextWithInputs({ "in-layer1": base, "in-layer2": overlay })
        const result = await multiBlendNode.execute(
            { ...multiBlendNode.getDefaultParams(), mode2: "normal", opacity2: 0.5 },
            ctx
        )
        const data = getPixelData(result)
        // 0 + (200 - 0) * 0.5 = 100
        expect(data![0]).toBe(100)
    })

    test("multiply blend mode darkens", async () => {
        const base = createImageInput(4, 4, 200, 200, 200)
        const overlay = createImageInput(4, 4, 128, 128, 128)
        const ctx = contextWithInputs({ "in-layer1": base, "in-layer2": overlay })
        const result = await multiBlendNode.execute(
            { ...multiBlendNode.getDefaultParams(), mode2: "multiply", opacity2: 1 },
            ctx
        )
        const data = getPixelData(result)
        // multiply: (200/255) * (128/255) * 255 = ~100
        expect(data![0]).toBeLessThan(130)
        expect(data![0]).toBeGreaterThan(90)
    })

    test("screen blend mode lightens", async () => {
        const base = createImageInput(4, 4, 100, 100, 100)
        const overlay = createImageInput(4, 4, 100, 100, 100)
        const ctx = contextWithInputs({ "in-layer1": base, "in-layer2": overlay })
        const result = await multiBlendNode.execute(
            { ...multiBlendNode.getDefaultParams(), mode2: "screen", opacity2: 1 },
            ctx
        )
        const data = getPixelData(result)
        // screen: 1 - (1 - 100/255) * (1 - 100/255) = 0.845.. -> ~215
        expect(data![0]).toBeGreaterThan(100)
    })

    test("three layers compose correctly", async () => {
        const layer1 = createImageInput(4, 4, 100, 0, 0)
        const layer2 = createImageInput(4, 4, 0, 100, 0)
        const layer3 = createImageInput(4, 4, 0, 0, 100)
        const ctx = contextWithInputs({
            "in-layer1": layer1,
            "in-layer2": layer2,
            "in-layer3": layer3,
        })
        const result = await multiBlendNode.execute(
            { ...multiBlendNode.getDefaultParams(), mode2: "add", opacity2: 1, mode3: "add", opacity3: 1 },
            ctx
        )
        const data = getPixelData(result)
        // add: R=100, G=100, B=100
        expect(data![0]).toBe(100)
        expect(data![1]).toBe(100)
        expect(data![2]).toBe(100)
    })

    test("waits with no inputs", async () => {
        const ctx = createMockContext()
        const result = await multiBlendNode.execute(multiBlendNode.getDefaultParams(), ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })
})

// Text Node

describe("text node", () => {
    test("outputs text value from params", async () => {
        const ctx = createMockContext()
        const result = await textNode.execute({ text: "hello world" }, ctx)
        expect(result[0].portId).toBe("out-text")
        expect(result[0].output.type).toBe("text")
        if (result[0].output.type === "text") {
            expect(result[0].output.value).toBe("hello world")
        }
    })

    test("empty text outputs empty string", async () => {
        const result = await textNode.execute({ text: "" }, createMockContext())
        expect(result[0].output.type).toBe("text")
        if (result[0].output.type === "text") {
            expect(result[0].output.value).toBe("")
        }
    })

    test("preserves multiline text", async () => {
        const multiline = "line 1\nline 2\nline 3"
        const result = await textNode.execute({ text: multiline }, createMockContext())
        expect(result[0].output.type).toBe("text")
        if (result[0].output.type === "text") {
            expect(result[0].output.value).toBe(multiline)
        }
    })
})

// Markdown Renderer Node

describe("markdown renderer node", () => {
    test("declares one text input port and no outputs", () => {
        expect(markdownNode.ports.inputs).toHaveLength(1)
        expect(markdownNode.ports.inputs[0].id).toBe("in-text")
        expect(markdownNode.ports.inputs[0].type).toBe("text")
        expect(markdownNode.ports.outputs).toHaveLength(0)
    })

    test("default params is empty (no user-facing knobs)", () => {
        const params = markdownNode.getDefaultParams()
        expect(Object.keys(params).length).toBe(0)
    })
})

