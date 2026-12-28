// PBR Node Tests
// Tests for Normal Map, Edge Detect, Curvature, and Ambient Occlusion nodes

import { describe, test, expect } from "./framework"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"

import { normalMapNode } from "../src/nodes/filters/normalMap"
import { edgeDetectNode } from "../src/nodes/filters/edgeDetect"
import { curvatureNode } from "../src/nodes/filters/curvature"
import { ambientOcclusionNode } from "../src/nodes/filters/ambientOcclusion"
import { createMockContext } from "./test-helpers"
import { isWaiting } from "./test-helpers"

// Helpers

function contextWithImage(input: NodeOutput, overrides?: Partial<ExecutionContext>): ExecutionContext {
    return createMockContext({
        getInput: (portId: string) => portId === "in-image" ? input : null,
        ...overrides,
    })
}

/** Create a CPU image with specific pixel data */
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

/** Create a height map with a bump in the center */
function createHeightMapInput(width: number, height: number): NodeOutput {
    const data = new Uint8Array(width * height * 4)
    const cx = width / 2, cy = height / 2
    const maxR = Math.min(width, height) / 3

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const dx = x - cx, dy = y - cy
            const dist = Math.sqrt(dx * dx + dy * dy)
            const h = Math.max(0, 1 - dist / maxR)
            const v = Math.round(h * 255)
            const i = (y * width + x) * 4
            data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255
        }
    }

    return {
        type: "image",
        handle: { id: "heightmap-input", width, height, refCount: 1, data, isGPU: false },
    }
}

/** Get pixel RGBA from output handle */
function getPixel(output: NodeOutput, x: number, y: number): [number, number, number, number] {
    if (output.type !== "image" || !output.handle.data) return [0, 0, 0, 0]
    const i = (y * output.handle.width + x) * 4
    const d = output.handle.data
    return [d[i], d[i + 1], d[i + 2], d[i + 3]]
}

// Normal Map Node

describe("normalMap node", () => {
    test("waits when no input connected", async () => {
        const ctx = createMockContext()
        const result = await normalMapNode.execute(normalMapNode.getDefaultParams(), ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("respects cancellation", async () => {
        const input = createHeightMapInput(16, 16)
        const ctx = contextWithImage(input, { isCancelled: () => true })
        const result = await normalMapNode.execute(normalMapNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("produces output from CPU height map", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const result = await normalMapNode.execute(normalMapNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return
        expect(out.handle.width).toBe(32)
        expect(out.handle.height).toBe(32)
        expect(out.handle.data).toBeDefined()
    })

    test("flat surface produces (0.5, 0.5, 1.0) normals", async () => {
        const input = createImageInput(16, 16, 128, 128, 128)
        const ctx = contextWithImage(input)
        const result = await normalMapNode.execute({ strength: 1.0, flipY: false }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return

        const [r, g, b, a] = getPixel(out, 8, 8)
        expect(Math.abs(r - 128)).toBeLessThan(2)
        expect(Math.abs(g - 128)).toBeLessThan(2)
        expect(Math.abs(b - 255)).toBeLessThan(2)
        expect(a).toBe(255)
    })

    test("bump produces directional normals", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const result = await normalMapNode.execute({ strength: 5.0, flipY: false }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return

        // Left of center: Sobel detects slope going up-right → normal X < 0 → red < 128
        const [rLeft] = getPixel(out, 10, 16)
        // Right of center: slope going up-left → normal X > 0 → red > 128
        const [rRight] = getPixel(out, 22, 16)
        expect(rLeft).toBeLessThan(128)
        expect(rRight).toBeGreaterThan(128)
    })

    test("flipY inverts green channel", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const resultGL = await normalMapNode.execute({ strength: 5.0, flipY: false }, ctx)
        const resultDX = await normalMapNode.execute({ strength: 5.0, flipY: true }, ctx)
        expect(resultGL[0].output.type).toBe("image")
        expect(resultDX[0].output.type).toBe("image")
        if (resultGL[0].output.type !== "image" || resultDX[0].output.type !== "image") return

        // Pixel above center of bump — should have non-neutral Y component
        const [, gGL] = getPixel(resultGL[0].output, 16, 8)
        const [, gDX] = getPixel(resultDX[0].output, 16, 8)
        // At least one must differ from neutral (128) — the bump has slope here
        expect(gGL !== 128 || gDX !== 128).toBe(true)
        // They should be mirrored around 128
        expect(gGL).not.toBe(gDX)
    })

    test("strength controls normal intensity", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const resultLow = await normalMapNode.execute({ strength: 0.5, flipY: false }, ctx)
        const resultHigh = await normalMapNode.execute({ strength: 10.0, flipY: false }, ctx)
        expect(resultLow[0].output.type).toBe("image")
        expect(resultHigh[0].output.type).toBe("image")
        if (resultLow[0].output.type !== "image" || resultHigh[0].output.type !== "image") return

        // Blue channel encodes Z — low strength = more Z (closer to 255)
        const [, , bLow] = getPixel(resultLow[0].output, 10, 16)
        const [, , bHigh] = getPixel(resultHigh[0].output, 10, 16)
        expect(bLow).toBeGreaterThan(bHigh)
    })

    test("getDefaultParams returns expected defaults", () => {
        const defaults = normalMapNode.getDefaultParams()
        expect(defaults.strength).toBe(1.0)
        expect(defaults.flipY).toBe(false)
    })
})

// Edge Detect Node

describe("edgeDetect node", () => {
    test("waits when no input connected", async () => {
        const ctx = createMockContext()
        const result = await edgeDetectNode.execute(edgeDetectNode.getDefaultParams(), ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("respects cancellation", async () => {
        const input = createHeightMapInput(16, 16)
        const ctx = contextWithImage(input, { isCancelled: () => true })
        const result = await edgeDetectNode.execute(edgeDetectNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("uniform image produces no edges", async () => {
        const input = createImageInput(16, 16, 100, 100, 100)
        const ctx = contextWithImage(input)
        const result = await edgeDetectNode.execute({ method: "sobel", threshold: 0, overlay: false }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return
        const [r] = getPixel(out, 8, 8)
        expect(r).toBeLessThan(5)
    })

    test("height map produces edges at boundary", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const result = await edgeDetectNode.execute({ method: "sobel", threshold: 0, overlay: false }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return

        const [rCenter] = getPixel(out, 16, 16)
        const [rCorner] = getPixel(out, 0, 0)
        const [rSlope] = getPixel(out, 16, 22)
        expect(rSlope).toBeGreaterThan(rCenter)
        expect(rSlope).toBeGreaterThan(rCorner)
    })

    test("threshold suppresses weak edges", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const resultLow = await edgeDetectNode.execute({ method: "sobel", threshold: 0, overlay: false }, ctx)
        const resultHigh = await edgeDetectNode.execute({ method: "sobel", threshold: 0.5, overlay: false }, ctx)
        expect(resultLow[0].output.type).toBe("image")
        expect(resultHigh[0].output.type).toBe("image")
        if (resultLow[0].output.type !== "image" || resultHigh[0].output.type !== "image") return

        let countLow = 0, countHigh = 0
        const dLow = resultLow[0].output.handle.data!
        const dHigh = resultHigh[0].output.handle.data!
        for (let i = 0; i < dLow.length; i += 4) {
            if (dLow[i] > 0) countLow++
            if (dHigh[i] > 0) countHigh++
        }
        expect(countLow).toBeGreaterThanOrEqual(countHigh)
    })

    test("all three methods produce output", async () => {
        const input = createHeightMapInput(16, 16)
        const ctx = contextWithImage(input)
        for (const method of ["sobel", "prewitt", "laplacian"] as const) {
            const result = await edgeDetectNode.execute({ method, threshold: 0, overlay: false }, ctx)
            expect(result[0].output.type).toBe("image")
        }
    })

    test("overlay mode preserves original colors", async () => {
        const input = createImageInput(16, 16, 200, 50, 50)
        const ctx = contextWithImage(input)
        const result = await edgeDetectNode.execute({ method: "sobel", threshold: 0, overlay: true }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return

        const [r, g, b] = getPixel(out, 8, 8)
        expect(Math.abs(r - 200)).toBeLessThan(5)
        expect(Math.abs(g - 50)).toBeLessThan(5)
        expect(Math.abs(b - 50)).toBeLessThan(5)
    })

    test("getDefaultParams returns expected defaults", () => {
        const defaults = edgeDetectNode.getDefaultParams()
        expect(defaults.method).toBe("sobel")
        expect(defaults.threshold).toBe(0)
        expect(defaults.overlay).toBe(false)
    })
})

// Curvature Node

describe("curvature node", () => {
    test("waits when no input connected", async () => {
        const ctx = createMockContext()
        const result = await curvatureNode.execute(curvatureNode.getDefaultParams(), ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("respects cancellation", async () => {
        const input = createHeightMapInput(16, 16)
        const ctx = contextWithImage(input, { isCancelled: () => true })
        const result = await curvatureNode.execute(curvatureNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("flat surface produces neutral curvature", async () => {
        const input = createImageInput(16, 16, 128, 128, 128)
        const ctx = contextWithImage(input)
        const result = await curvatureNode.execute({ intensity: 1.0, mode: "both" }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return

        const [r] = getPixel(out, 8, 8)
        expect(Math.abs(r - 128)).toBeLessThan(5)
    })

    test("bump center is convex", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const result = await curvatureNode.execute({ intensity: 2.0, mode: "convex" }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return

        const [rPeak] = getPixel(out, 16, 16)
        const [rFlat] = getPixel(out, 0, 0)
        expect(rPeak).toBeGreaterThan(rFlat)
        expect(rPeak).toBeGreaterThan(0)
    })

    test("concave mode shows valleys, not peaks", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)

        const resultConvex = await curvatureNode.execute({ intensity: 2.0, mode: "convex" }, ctx)
        const resultConcave = await curvatureNode.execute({ intensity: 2.0, mode: "concave" }, ctx)
        expect(resultConvex[0].output.type).toBe("image")
        expect(resultConcave[0].output.type).toBe("image")
        if (resultConvex[0].output.type !== "image" || resultConcave[0].output.type !== "image") return

        // The bump peak is convex — it should be bright in convex mode, dark in concave mode
        const [rConvexPeak] = getPixel(resultConvex[0].output, 16, 16)
        const [rConcavePeak] = getPixel(resultConcave[0].output, 16, 16)
        expect(rConvexPeak).toBeGreaterThan(rConcavePeak)
    })

    test("intensity scales the effect", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const resultLow = await curvatureNode.execute({ intensity: 0.5, mode: "convex" }, ctx)
        const resultHigh = await curvatureNode.execute({ intensity: 5.0, mode: "convex" }, ctx)
        expect(resultLow[0].output.type).toBe("image")
        expect(resultHigh[0].output.type).toBe("image")
        if (resultLow[0].output.type !== "image" || resultHigh[0].output.type !== "image") return

        const [rLow] = getPixel(resultLow[0].output, 16, 16)
        const [rHigh] = getPixel(resultHigh[0].output, 16, 16)
        expect(rHigh).toBeGreaterThanOrEqual(rLow)
    })

    test("getDefaultParams returns expected defaults", () => {
        const defaults = curvatureNode.getDefaultParams()
        expect(defaults.intensity).toBe(1.0)
        expect(defaults.mode).toBe("both")
    })
})

// Ambient Occlusion Node

describe("ambientOcclusion node", () => {
    test("waits when no input connected", async () => {
        const ctx = createMockContext()
        const result = await ambientOcclusionNode.execute(ambientOcclusionNode.getDefaultParams(), ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("respects cancellation", async () => {
        const input = createHeightMapInput(16, 16)
        const ctx = contextWithImage(input, { isCancelled: () => true })
        const result = await ambientOcclusionNode.execute(ambientOcclusionNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("flat surface produces no occlusion (white)", async () => {
        const input = createImageInput(16, 16, 128, 128, 128)
        const ctx = contextWithImage(input)
        const result = await ambientOcclusionNode.execute({ radius: 4, intensity: 1.0, samples: 8 }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return

        const [r] = getPixel(out, 8, 8)
        expect(r).toBeGreaterThan(200)
    })

    test("bump base is darker than flat area", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const result = await ambientOcclusionNode.execute({ radius: 8, intensity: 2.0, samples: 8 }, ctx)
        expect(result[0].output.type).toBe("image")
        const out = result[0].output
        if (out.type !== "image") return

        // Far corner: flat, no nearby height → no occlusion → near white
        const [rFar] = getPixel(out, 0, 0)
        expect(rFar).toBeGreaterThan(200)

        // Near the bump base where slope meets flat ground, there should be some occlusion
        // Sample just outside the bump radius — the bump casts a "shadow" onto nearby flat ground
        const [rBase] = getPixel(out, 16, 27)
        // Base should be darker than the far corner (occluded by the bump above)
        expect(rFar).toBeGreaterThan(rBase)
    })

    test("higher intensity produces darker occlusion", async () => {
        const input = createHeightMapInput(32, 32)
        const ctx = contextWithImage(input)
        const resultLow = await ambientOcclusionNode.execute({ radius: 8, intensity: 0.5, samples: 8 }, ctx)
        const resultHigh = await ambientOcclusionNode.execute({ radius: 8, intensity: 3.0, samples: 8 }, ctx)
        expect(resultLow[0].output.type).toBe("image")
        expect(resultHigh[0].output.type).toBe("image")
        if (resultLow[0].output.type !== "image" || resultHigh[0].output.type !== "image") return

        let sumLow = 0, sumHigh = 0
        const dLow = resultLow[0].output.handle.data!
        const dHigh = resultHigh[0].output.handle.data!
        for (let i = 0; i < dLow.length; i += 4) {
            sumLow += dLow[i]
            sumHigh += dHigh[i]
        }
        expect(sumLow).toBeGreaterThanOrEqual(sumHigh)
    })

    test("getDefaultParams returns expected defaults", () => {
        const defaults = ambientOcclusionNode.getDefaultParams()
        expect(defaults.radius).toBe(16)
        expect(defaults.intensity).toBe(1.0)
        expect(defaults.samples).toBe(16)
    })
})
