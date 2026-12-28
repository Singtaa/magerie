// SDF Shape Node Tests
// Tests for CPU SDF functions and node execution

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"

import {
    sdCircle, sdBox, sdRoundedBox, sdEllipse,
    sdRhombus, sdEquilateralTriangle, sdIsoscelesTriangle,
    sdPentagon, sdHexagon, sdOctagon,
    sdPie, sdArc, sdRing, sdHeart,
    sdCross, sdMoon, sdEgg, sdVesica,
    evaluateSDF, packShapeParams,
    SHAPE_TYPES, SHAPE_TYPE_MAP,
} from "../src/nodes/generators/sdfShape/sdf"

import { hexToRgba } from "../src/utils"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"

// Helper to create a mock execution context

function mockContext(opts?: { width?: number; height?: number; gpu?: unknown }): ExecutionContext {
    return createMockContext({ outputSize: { width: opts?.width ?? 64, height: opts?.height ?? 64 }, gpu: opts?.gpu as ExecutionContext["gpu"] })
}

// Basic SDF Function Tests

describe("sdCircle", () => {
    test("center is inside (negative distance)", () => {
        expect(sdCircle(0, 0, 0.5)).toBeLessThan(0)
    })

    test("on boundary is approximately zero", () => {
        expect(Math.abs(sdCircle(0.5, 0, 0.5))).toBeLessThan(0.001)
    })

    test("outside is positive", () => {
        expect(sdCircle(1, 0, 0.5)).toBeGreaterThan(0)
    })
})

describe("sdBox", () => {
    test("center is inside", () => {
        expect(sdBox(0, 0, 0.5, 0.5)).toBeLessThan(0)
    })

    test("corner is approximately on boundary", () => {
        // At (0.5, 0) for a box of half-size 0.5
        expect(Math.abs(sdBox(0.5, 0, 0.5, 0.5))).toBeLessThan(0.001)
    })

    test("outside is positive", () => {
        expect(sdBox(1, 0, 0.5, 0.5)).toBeGreaterThan(0)
    })
})

describe("sdRoundedBox", () => {
    test("center is inside", () => {
        expect(sdRoundedBox(0, 0, 0.5, 0.5, 0.1)).toBeLessThan(0)
    })

    test("with zero radius matches box", () => {
        const box = sdBox(0.3, 0.2, 0.5, 0.5)
        const rounded = sdRoundedBox(0.3, 0.2, 0.5, 0.5, 0)
        expect(Math.abs(box - rounded)).toBeLessThan(0.01)
    })
})

describe("sdEllipse", () => {
    test("center is inside", () => {
        expect(sdEllipse(0, 0, 0.5, 0.3)).toBeLessThan(0)
    })

    test("outside is positive", () => {
        expect(sdEllipse(1, 0, 0.5, 0.3)).toBeGreaterThan(0)
    })
})

describe("sdEquilateralTriangle", () => {
    test("center is inside", () => {
        expect(sdEquilateralTriangle(0, 0, 0.5)).toBeLessThan(0)
    })

    test("far point is outside", () => {
        expect(sdEquilateralTriangle(1, 1, 0.5)).toBeGreaterThan(0)
    })
})

describe("Regular polygons", () => {
    test("pentagon center is inside", () => {
        expect(sdPentagon(0, 0, 0.5)).toBeLessThan(0)
    })

    test("hexagon center is inside", () => {
        expect(sdHexagon(0, 0, 0.5)).toBeLessThan(0)
    })

    test("octagon center is inside", () => {
        expect(sdOctagon(0, 0, 0.5)).toBeLessThan(0)
    })
})

describe("sdCross", () => {
    test("center is inside", () => {
        expect(sdCross(0, 0, 0.5, 0.15, 0)).toBeLessThan(0)
    })
})

describe("sdMoon", () => {
    test("produces valid SDF", () => {
        const center = sdMoon(0, 0, 0.3, 0.5, 0.4)
        // Center should be inside the outer circle minus the inner cutout
        expect(typeof center).toBe("number")
        expect(isNaN(center)).toBe(false)
    })
})

// A vesica taller than wide is the lens stood on end. IQ's formula puts the
// tips on x; with height > width its arcs passed a half-circle and drew two
// round lobes with a hole between them, the node's own default (0.5 by 0.8)
// among them (found in a leaf study).
describe("sdVesica", () => {
    test("a wide one: inside at the centre, the tips on x", () => {
        expect(sdVesica(0, 0, 0.8, 0.5)).toBeLessThan(0)
        expect(Math.abs(sdVesica(0.8, 0, 0.8, 0.5))).toBeLessThan(1e-6)
        expect(Math.abs(sdVesica(0, 0.5, 0.8, 0.5))).toBeLessThan(1e-6)
    })
    test("a tall one is the wide one turned: inside at the centre, the tips on y", () => {
        expect(sdVesica(0, 0, 0.5, 0.8)).toBeLessThan(0)
        expect(Math.abs(sdVesica(0, 0.8, 0.5, 0.8))).toBeLessThan(1e-6)
        expect(Math.abs(sdVesica(0.5, 0, 0.5, 0.8))).toBeLessThan(1e-6)
        for (const [x, y] of [[0.1, 0.3], [0.4, 0.05], [0.3, 0.6], [0.6, 0.1]]) {
            expect(sdVesica(x, y, 0.5, 0.8)).toBeCloseTo(sdVesica(y, x, 0.8, 0.5), 6)
        }
    })
})

describeIf(isGPUAvailable(), "GPU pixel: a tall vesica", () => {
    test("the node's default vesica (0.5 by 0.8) is one lens, filled at its centre and pointed at its ends", async () => {
        const gpu = createGPUContext()!
        const params = { ...sdfShapeNode.getDefaultParams(), shape: "vesica", size: 1, width: 64, height: 64, fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#000000", transparentBackground: false }
        expect(params.vesicaWidth).toBe(0.5)
        expect(params.vesicaHeight).toBe(0.8)
        const out = await sdfShapeNode.execute(params, mockContext({ gpu }))
        const img = out.find(o => o.portId === "out-image")!.output
        if (img.type !== "image" || !img.handle.isGPU) throw new Error("expected an image output on the GPU")
        const pixels = readTexture(img.handle.textureId)
        // The canvas spans -1..1, 32 px a unit from the centre.
        const at = (x: number, y: number) => pixels.at(Math.round(32 + x * 32), Math.round(32 + y * 32)).r
        expect(at(0, 0)).toBeGreaterThan(200)      // the centre: the hole before
        expect(at(0, 0.7)).toBeGreaterThan(200)    // near a tip, on its axis
        expect(at(0, -0.7)).toBeGreaterThan(200)
        expect(at(0.42, 0)).toBeGreaterThan(200)   // the waist, half-width 0.5
        expect(at(0.62, 0)).toBeLessThan(55)
        expect(at(0.42, 0.6)).toBeLessThan(55)     // a lens narrows to its tips; the lobes were round there
        for (const o of out) if (o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
    })
})

// evaluateSDF dispatch

describe("evaluateSDF", () => {
    test("dispatches all shape types without errors", () => {
        for (let i = 0; i < SHAPE_TYPES.length; i++) {
            const d = evaluateSDF(i, 0, 0, 0.5, 0.5, 0.1, 5)
            expect(typeof d).toBe("number")
            expect(isNaN(d)).toBe(false)
        }
    })

    test("all shapes have negative distance at origin with reasonable params", () => {
        // Most shapes centered at origin should have negative (inside) distance
        // Indices: circle=0, box=1, roundedBox=2, ellipse=3, capsule=4,
        // trapezoid=5, parallelogram=6, equilateralTriangle=7,
        // pentagon=8, hexagon=9, octagon=10, pie=11, arc=12, ring=13,
        // heart=14, cross=15, moon=16, egg=17, vesica=18
        const insideShapes = [0, 1, 2, 3, 7, 8, 9, 10, 14, 15]
        for (const i of insideShapes) {
            const d = evaluateSDF(i, 0, 0, 0.5, 0.5, 0.1, 5)
            expect(d).toBeLessThan(0)
        }
    })
})

// packShapeParams

describe("packShapeParams", () => {
    test("returns 4-element array for circle", () => {
        const packed = packShapeParams("circle", {
            shapeWidth: 0.5, shapeHeight: 0.5, cornerRadius: 0, innerRadius: 0.4,
            points: 5, angle: 270, thickness: 0.05, size: 0.5,
        })
        expect(packed.length).toBe(4)
        expect(packed[0]).toBe(0.25) // r = size * 0.5
    })

    test("returns correct values for box", () => {
        const packed = packShapeParams("box", {
            shapeWidth: 0.6, shapeHeight: 0.4, cornerRadius: 0, innerRadius: 0.4,
            points: 5, angle: 270, thickness: 0.05, size: 1.0,
        })
        expect(packed[0]).toBe(0.3) // w * 0.5
        expect(packed[1]).toBe(0.2) // h * 0.5
    })
})

// hexToRgba

describe("hexToRgba (the sdfShape colour parser)", () => {
    test("parses 6-digit hex", () => {
        const c = hexToRgba("#ff0000")
        expect(c.r).toBe(1)
        expect(c.g).toBe(0)
        expect(c.b).toBe(0)
        expect(c.a).toBe(1)
    })

    test("parses 8-digit hex with alpha", () => {
        const c = hexToRgba("#ff000080")
        expect(c.r).toBe(1)
        expect(Math.abs(c.a - 128 / 255)).toBeLessThan(0.01)
    })

    test("works without # prefix", () => {
        const c = hexToRgba("00ff00")
        expect(c.g).toBe(1)
    })
})

// SHAPE_TYPE_MAP

describe("SHAPE_TYPE_MAP", () => {
    test("has all shape types", () => {
        expect(Object.keys(SHAPE_TYPE_MAP).length).toBe(SHAPE_TYPES.length)
    })

    test("circle is 0", () => {
        expect(SHAPE_TYPE_MAP["circle"]).toBe(0)
    })

    test("vesica is 18", () => {
        expect(SHAPE_TYPE_MAP["vesica"]).toBe(18)
    })
})

// Node Definition

describe("sdfShapeNode", () => {
    test("has correct type and category", () => {
        expect(sdfShapeNode.type).toBe("sdfShape")
        expect(sdfShapeNode.category).toBe("GENERATORS")
    })

    test("has image + distance output ports (#430 Part 3)", () => {
        expect(sdfShapeNode.ports.outputs.length).toBe(2)
        expect(sdfShapeNode.ports.outputs[0].id).toBe("out-image")
        expect(sdfShapeNode.ports.outputs[1].id).toBe("out-distance")
    })

    test("has input ports for drivable params", () => {
        expect(sdfShapeNode.ports.inputs.length).toBe(4)
    })

    test("getDefaultParams returns valid params", () => {
        const p = sdfShapeNode.getDefaultParams()
        expect(p.shape).toBe("circle")
        expect(p.size).toBe(1.5)
        expect(p.fillColor).toBe("#ffffff")
    })

    test("CPU fallback emits out-image plus explicit empty out-distance (#504)", async () => {
        const params = sdfShapeNode.getDefaultParams()
        const ctx = mockContext({ width: 16, height: 16 })
        const outputs = await sdfShapeNode.execute(params, ctx)

        expect(outputs.length).toBe(2)
        expect(outputs[0].portId).toBe("out-image")
        expect(outputs[0].output.type).toBe("image")
        expect(outputs[1].portId).toBe("out-distance")
        expect(outputs[1].output.type).toBe("empty")
    })

    test("image output has white center for circle with white fill", async () => {
        const params = sdfShapeNode.getDefaultParams()
        const ctx = mockContext({ width: 16, height: 16 })
        const outputs = await sdfShapeNode.execute(params, ctx)

        const imgOutput1 = outputs[0].output
        expect(imgOutput1.type).toBe("image")
        expect((imgOutput1 as any).handle.data).toBeDefined()
        // Center pixel (8, 8) should be white (inside circle with white fill)
        const centerIdx = (8 * 16 + 8) * 4
        expect((imgOutput1 as any).handle.data[centerIdx]).toBeGreaterThan(200)
    })

    test("image output has black corners for circle with black bg", async () => {
        const params = sdfShapeNode.getDefaultParams()
        const ctx = mockContext({ width: 16, height: 16 })
        const outputs = await sdfShapeNode.execute(params, ctx)

        const imgOutput2 = outputs[0].output
        expect(imgOutput2.type).toBe("image")
        expect((imgOutput2 as any).handle.data).toBeDefined()
        // Corner pixel (0, 0) should be black (outside circle with black bg)
        expect((imgOutput2 as any).handle.data[0]).toBeLessThan(50)
    })

    test("execute with different shapes produces valid outputs", async () => {
        const shapes = ["circle", "box", "roundedBox", "star5", "hexagon", "cross"]
        const ctx = mockContext({ width: 8, height: 8 })

        for (const shape of shapes) {
            const params = { ...sdfShapeNode.getDefaultParams(), shape }
            const outputs = await sdfShapeNode.execute(params, ctx)
            expect(outputs.length).toBe(2)
            expect(outputs[0].output.type).toBe("image")
            expect(outputs[1].portId).toBe("out-distance")
        }
    })

    test("transparent background produces alpha < 255 in CPU path", async () => {
        const params = {
            ...sdfShapeNode.getDefaultParams(),
            backgroundColor: "#00000000", // fully transparent background
            fillColor: "#ffffff",         // opaque white fill
        }
        const ctx = mockContext({ width: 16, height: 16 })
        const outputs = await sdfShapeNode.execute(params, ctx)

        const imgOutput3 = outputs[0].output
        expect(imgOutput3.type).toBe("image")
        expect((imgOutput3 as any).handle.data).toBeDefined()
        // Corner pixel (0, 0) is outside the circle — should use bgColor alpha (0)
        const cornerAlpha = (imgOutput3 as any).handle.data[(0 * 16 + 0) * 4 + 3]
        expect(cornerAlpha).toBeLessThan(50)

        // Center pixel (8, 8) is inside the circle — should use fillColor alpha (255)
        const centerAlpha = (imgOutput3 as any).handle.data[(8 * 16 + 8) * 4 + 3]
        expect(centerAlpha).toBeGreaterThan(200)
    })

    test("GPU path emits the SDF channel as out-distance (#430 Part 3; no leak, no double-release)", async () => {
        const releaseCalls: string[] = []
        const gpu = {
            createSDFShapeTexture: () => ({ sdfTextureId: "raw-sdf", imageTextureId: "colored-img" }),
            releaseTexture: (id: string) => { releaseCalls.push(id) },
        }
        const params = sdfShapeNode.getDefaultParams()
        const outputs = await sdfShapeNode.execute(params, mockContext({ width: 16, height: 16, gpu }))

        const image = outputs.find(o => o.portId === "out-image")?.output
        const distance = outputs.find(o => o.portId === "out-distance")?.output
        expect(image?.type).toBe("image")
        expect((image as any).handle.textureId).toBe("colored-img")
        // #430 Part 3: the raw SDF channel (formerly released unused, #300) is now the
        // out-distance port. The handle owns its refcount-1 texture and the pipeline
        // releases it on eviction, so the node must NOT release it (no double-release)
        // and must not drop it (no leak).
        expect(distance?.type).toBe("image")
        expect((distance as any).handle.textureId).toBe("raw-sdf")
        expect(releaseCalls).toEqual([])
    })

    test("semi-transparent fill produces intermediate alpha in CPU path", async () => {
        const params = {
            ...sdfShapeNode.getDefaultParams(),
            backgroundColor: "#00000000", // fully transparent
            fillColor: "#ffffff80",       // 50% transparent white
        }
        const ctx = mockContext({ width: 16, height: 16 })
        const outputs = await sdfShapeNode.execute(params, ctx)

        const imgOutput4 = outputs[0].output
        expect(imgOutput4.type).toBe("image")
        expect((imgOutput4 as any).handle.data).toBeDefined()
        // Center pixel alpha should be approximately 128 (50%)
        const centerAlpha = (imgOutput4 as any).handle.data[(8 * 16 + 8) * 4 + 3]
        expect(centerAlpha).toBeGreaterThan(100)
        expect(centerAlpha).toBeLessThan(160)
    })

    test("default colors (no alpha byte) produce fully opaque output", async () => {
        const params = sdfShapeNode.getDefaultParams() // all 6-digit hex
        const ctx = mockContext({ width: 16, height: 16 })
        const outputs = await sdfShapeNode.execute(params, ctx)

        const imgOutput5 = outputs[0].output
        expect(imgOutput5.type).toBe("image")
        expect((imgOutput5 as any).handle.data).toBeDefined()
        // All pixels should be fully opaque (alpha = 255)
        for (let px = 0; px < 16 * 16; px++) {
            expect((imgOutput5 as any).handle.data[px * 4 + 3]).toBe(255)
        }
    })

    test("cancellation returns empty outputs", async () => {
        const params = sdfShapeNode.getDefaultParams()
        const ctx = mockContext()
        ctx.isCancelled = () => true

        const outputs = await sdfShapeNode.execute(params, ctx)
        expect(outputs.length).toBe(2)
        expect(outputs[0].output.type).toBe("empty")
        expect(outputs[1].portId).toBe("out-distance")
        expect(outputs[1].output.type).toBe("empty")
    })
})
