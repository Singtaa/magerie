// Tests for new channel/color nodes:
// Channel Shuffle, Color Space Decompose/Compose, Premultiply Alpha,
// Channel Mix, Luminance, Channel Clamp, Channel Math

import { describe, test, expect } from "./framework"
import { createMockContext, createCPUImageInput } from "./test-helpers"
import { channelShuffleNode } from "../src/nodes/filters/channelShuffle"
import { colorSpaceDecomposeNode } from "../src/nodes/filters/colorSpaceDecompose"
import { colorSpaceComposeNode } from "../src/nodes/filters/colorSpaceCompose"
import { premultiplyAlphaNode } from "../src/nodes/filters/premultiplyAlpha"
import { channelMixNode } from "../src/nodes/filters/channelMix"
import { luminanceNode } from "../src/nodes/filters/luminance"
import { channelClampNode } from "../src/nodes/filters/channelClamp"
import { channelMathNode } from "../src/nodes/filters/channelMath"
import type { NodeOutput } from "../src/pipeline"
import { isWaiting } from "./test-helpers"

function createFilledCPUInput(w: number, h: number, r: number, g: number, b: number, a = 255): NodeOutput {
    const input = createCPUImageInput(w, h)
    const data = input.handle.data!
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a
    }
    return input
}

// Channel Shuffle

describe("channelShuffle - structure", () => {
    test("has correct type, category, and ports", () => {
        expect(channelShuffleNode.type).toBe("channelShuffle")
        expect(channelShuffleNode.category).toBe("FILTERS")
        expect(channelShuffleNode.ports.inputs.length).toBe(1)
        expect(channelShuffleNode.ports.outputs.length).toBe(1)
    })

    test("default params are identity", () => {
        const p = channelShuffleNode.getDefaultParams()
        expect(p.outR).toBe("r")
        expect(p.outG).toBe("g")
        expect(p.outB).toBe("b")
        expect(p.outA).toBe("a")
    })
})

describe("channelShuffle - execution", () => {
    test("identity shuffle preserves pixel data", async () => {
        const input = createFilledCPUInput(2, 2, 100, 150, 200, 250)
        const ctx = createMockContext({ getInput: () => input })
        const result = await channelShuffleNode.execute({ outR: "r", outG: "g", outB: "b", outA: "a" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(100)
        expect(data[1]).toBe(150)
        expect(data[2]).toBe(200)
        expect(data[3]).toBe(250)
    })

    test("swap R and B", async () => {
        const input = createFilledCPUInput(2, 2, 100, 150, 200, 255)
        const ctx = createMockContext({ getInput: () => input })
        const result = await channelShuffleNode.execute({ outR: "b", outG: "g", outB: "r", outA: "a" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(200)  // R from B
        expect(data[1]).toBe(150)  // G unchanged
        expect(data[2]).toBe(100)  // B from R
    })

    test("set channels to constant 0 and 1", async () => {
        const input = createFilledCPUInput(2, 2, 100, 150, 200, 128)
        const ctx = createMockContext({ getInput: () => input })
        const result = await channelShuffleNode.execute({ outR: "0", outG: "1", outB: "a", outA: "1" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(0)
        expect(data[1]).toBe(255)
        expect(data[2]).toBe(128)  // B from A
        expect(data[3]).toBe(255)  // A = 1
    })

    test("missing input waits", async () => {
        const ctx = createMockContext()
        const result = await channelShuffleNode.execute({ outR: "r", outG: "g", outB: "b", outA: "a" }, ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })
})

// Color Space Decompose

describe("colorSpaceDecompose - structure", () => {
    test("has correct type and ports", () => {
        expect(colorSpaceDecomposeNode.type).toBe("colorSpaceDecompose")
        expect(colorSpaceDecomposeNode.category).toBe("FILTERS")
        expect(colorSpaceDecomposeNode.ports.inputs.length).toBe(1)
        expect(colorSpaceDecomposeNode.ports.outputs.length).toBe(4)
    })
})

describe("colorSpaceDecompose - execution", () => {
    test("HSL decompose of pure red", async () => {
        const input = createFilledCPUInput(2, 2, 255, 0, 0, 255)
        const ctx = createMockContext({ getInput: () => input })
        const result = await colorSpaceDecomposeNode.execute({ colorSpace: "hsl" }, ctx)
        // Pure red: H=0, S=1, L=0.5
        const h = result[0].output.handle.data![0]
        const s = result[1].output.handle.data![0]
        const l = result[2].output.handle.data![0]
        expect(h).toBe(0)  // Hue = 0
        expect(s).toBe(255) // Saturation = 1
        expect(Math.abs(l - 128)).toBeLessThan(2) // Lightness ≈ 0.5
    })

    test("alpha channel is passed through", async () => {
        const input = createFilledCPUInput(2, 2, 100, 100, 100, 180)
        const ctx = createMockContext({ getInput: () => input })
        const result = await colorSpaceDecomposeNode.execute({ colorSpace: "hsl" }, ctx)
        const a = result[3].output.handle.data![0]
        expect(a).toBe(180)
    })

    test("missing input waits", async () => {
        const ctx = createMockContext()
        const result = await colorSpaceDecomposeNode.execute({ colorSpace: "hsl" }, ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })
})

// Color Space Compose

describe("colorSpaceCompose - structure", () => {
    test("has correct type and ports", () => {
        expect(colorSpaceComposeNode.type).toBe("colorSpaceCompose")
        expect(colorSpaceComposeNode.category).toBe("FILTERS")
        expect(colorSpaceComposeNode.ports.inputs.length).toBe(4)
        expect(colorSpaceComposeNode.ports.outputs.length).toBe(1)
    })
})

describe("colorSpaceCompose - execution", () => {
    test("HSL compose of H=0 S=255 L=128 gives red", async () => {
        const ch1 = createFilledCPUInput(2, 2, 0, 0, 0, 255)     // H = 0
        const ch2 = createFilledCPUInput(2, 2, 255, 255, 255, 255) // S = 1
        const ch3 = createFilledCPUInput(2, 2, 128, 128, 128, 255) // L ≈ 0.5
        const alpha = createFilledCPUInput(2, 2, 255, 255, 255, 255)

        const ctx = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-c1") return ch1
                if (portId === "in-c2") return ch2
                if (portId === "in-c3") return ch3
                if (portId === "in-a") return alpha
                return null
            },
        })
        const result = await colorSpaceComposeNode.execute({ colorSpace: "hsl" }, ctx)
        const data = result[0].output.handle.data!
        // Should be approximately red
        expect(data[0]).toBeGreaterThan(240) // R close to 255
        expect(data[1]).toBeLessThan(15)     // G close to 0
        expect(data[2]).toBeLessThan(15)     // B close to 0
    })

    test("no inputs waits", async () => {
        const ctx = createMockContext()
        const result = await colorSpaceComposeNode.execute({ colorSpace: "hsl" }, ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })
})

// Premultiply Alpha

describe("premultiplyAlpha - structure", () => {
    test("has correct type and ports", () => {
        expect(premultiplyAlphaNode.type).toBe("premultiplyAlpha")
        expect(premultiplyAlphaNode.category).toBe("FILTERS")
        expect(premultiplyAlphaNode.ports.inputs.length).toBe(1)
        expect(premultiplyAlphaNode.ports.outputs.length).toBe(1)
    })
})

describe("premultiplyAlpha - execution", () => {
    test("premultiply scales RGB by alpha", async () => {
        const input = createFilledCPUInput(2, 2, 200, 100, 50, 128) // alpha ~0.5
        const ctx = createMockContext({ getInput: () => input })
        const result = await premultiplyAlphaNode.execute({ mode: "premultiply" }, ctx)
        const data = result[0].output.handle.data!
        // 200 * 128/255 ≈ 100
        expect(Math.abs(data[0] - 100)).toBeLessThan(2)
        expect(Math.abs(data[1] - 50)).toBeLessThan(2)
        expect(Math.abs(data[2] - 25)).toBeLessThan(2)
        expect(data[3]).toBe(128) // Alpha preserved
    })

    test("unpremultiply divides RGB by alpha", async () => {
        // Premultiplied: r=100 a=128 → straight: r = 100 * 255/128 ≈ 199
        const input = createFilledCPUInput(2, 2, 100, 50, 25, 128)
        const ctx = createMockContext({ getInput: () => input })
        const result = await premultiplyAlphaNode.execute({ mode: "unpremultiply" }, ctx)
        const data = result[0].output.handle.data!
        expect(Math.abs(data[0] - 199)).toBeLessThan(2)
        expect(Math.abs(data[1] - 100)).toBeLessThan(2)
        expect(data[3]).toBe(128)
    })

    test("unpremultiply with zero alpha gives zero RGB", async () => {
        const input = createFilledCPUInput(2, 2, 0, 0, 0, 0)
        const ctx = createMockContext({ getInput: () => input })
        const result = await premultiplyAlphaNode.execute({ mode: "unpremultiply" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(0)
        expect(data[1]).toBe(0)
        expect(data[2]).toBe(0)
        expect(data[3]).toBe(0)
    })
})

// Channel Mix

describe("channelMix - structure", () => {
    test("has correct type and ports", () => {
        expect(channelMixNode.type).toBe("channelMix")
        expect(channelMixNode.category).toBe("FILTERS")
        expect(channelMixNode.ports.inputs.length).toBe(1)
        expect(channelMixNode.ports.outputs.length).toBe(1)
    })

    test("default params are identity matrix", () => {
        const p = channelMixNode.getDefaultParams()
        expect(p.rr).toBe(1); expect(p.rg).toBe(0); expect(p.rb).toBe(0)
        expect(p.gr).toBe(0); expect(p.gg).toBe(1); expect(p.gb).toBe(0)
        expect(p.br).toBe(0); expect(p.bg).toBe(0); expect(p.bb).toBe(1)
    })
})

describe("channelMix - execution", () => {
    test("identity preset preserves pixels", async () => {
        const input = createFilledCPUInput(2, 2, 100, 150, 200, 255)
        const ctx = createMockContext({ getInput: () => input })
        const p = channelMixNode.getDefaultParams()
        const result = await channelMixNode.execute(p, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(100)
        expect(data[1]).toBe(150)
        expect(data[2]).toBe(200)
    })

    test("luminance709 preset converts to grayscale", async () => {
        const input = createFilledCPUInput(2, 2, 255, 0, 0, 255) // pure red
        const ctx = createMockContext({ getInput: () => input })
        const result = await channelMixNode.execute({ ...channelMixNode.getDefaultParams(), preset: "luminance709" }, ctx)
        const data = result[0].output.handle.data!
        // Rec.709: 0.2126*255 = 54.2 → all channels should be ~54
        expect(Math.abs(data[0] - 54)).toBeLessThan(2)
        expect(data[0]).toBe(data[1])
        expect(data[1]).toBe(data[2])
    })

    test("swapRB preset swaps red and blue", async () => {
        const input = createFilledCPUInput(2, 2, 100, 150, 200, 255)
        const ctx = createMockContext({ getInput: () => input })
        const result = await channelMixNode.execute({ ...channelMixNode.getDefaultParams(), preset: "swapRB" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(200) // R from B
        expect(data[1]).toBe(150) // G unchanged
        expect(data[2]).toBe(100) // B from R
    })
})

// Luminance

describe("luminance - structure", () => {
    test("has correct type and ports", () => {
        expect(luminanceNode.type).toBe("luminance")
        expect(luminanceNode.category).toBe("FILTERS")
        expect(luminanceNode.ports.inputs.length).toBe(1)
        expect(luminanceNode.ports.outputs.length).toBe(1)
    })
})

describe("luminance - execution", () => {
    test("rec709 converts pure green", async () => {
        const input = createFilledCPUInput(2, 2, 0, 255, 0, 255)
        const ctx = createMockContext({ getInput: () => input })
        const result = await luminanceNode.execute({ method: "rec709" }, ctx)
        const data = result[0].output.handle.data!
        // 0.7152 * 255 ≈ 182
        expect(Math.abs(data[0] - 182)).toBeLessThan(2)
        expect(data[0]).toBe(data[1])
        expect(data[1]).toBe(data[2])
    })

    test("average method gives equal weight", async () => {
        const input = createFilledCPUInput(2, 2, 60, 120, 180, 255)
        const ctx = createMockContext({ getInput: () => input })
        const result = await luminanceNode.execute({ method: "average" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(120) // (60+120+180)/3
    })

    test("max method picks brightest channel", async () => {
        const input = createFilledCPUInput(2, 2, 50, 200, 100, 255)
        const ctx = createMockContext({ getInput: () => input })
        const result = await luminanceNode.execute({ method: "max" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(200)
    })

    test("min method picks darkest channel", async () => {
        const input = createFilledCPUInput(2, 2, 50, 200, 100, 255)
        const ctx = createMockContext({ getInput: () => input })
        const result = await luminanceNode.execute({ method: "min" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(50)
    })

    test("alpha is preserved", async () => {
        const input = createFilledCPUInput(2, 2, 100, 100, 100, 180)
        const ctx = createMockContext({ getInput: () => input })
        const result = await luminanceNode.execute({ method: "rec709" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[3]).toBe(180)
    })
})

// Channel Clamp

describe("channelClamp - structure", () => {
    test("has correct type and ports", () => {
        expect(channelClampNode.type).toBe("channelClamp")
        expect(channelClampNode.category).toBe("FILTERS")
        expect(channelClampNode.ports.inputs.length).toBe(1)
        expect(channelClampNode.ports.outputs.length).toBe(1)
    })
})

describe("channelClamp - execution", () => {
    test("default params (0-1) are pass-through", async () => {
        const input = createFilledCPUInput(2, 2, 100, 150, 200, 255)
        const ctx = createMockContext({ getInput: () => input })
        const result = await channelClampNode.execute(channelClampNode.getDefaultParams(), ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(100)
        expect(data[1]).toBe(150)
        expect(data[2]).toBe(200)
    })

    test("clamp red to 0.5-1.0 range", async () => {
        const input = createFilledCPUInput(2, 2, 50, 150, 200, 255) // R=50 is below 128
        const ctx = createMockContext({ getInput: () => input })
        const result = await channelClampNode.execute({
            rMin: 0.5, rMax: 1, gMin: 0, gMax: 1, bMin: 0, bMax: 1, aMin: 0, aMax: 1,
        }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(128) // Clamped to min 0.5 * 255 = 128
        expect(data[1]).toBe(150) // Unchanged
    })

    test("clamp alpha channel", async () => {
        const input = createFilledCPUInput(2, 2, 100, 100, 100, 250)
        const ctx = createMockContext({ getInput: () => input })
        const result = await channelClampNode.execute({
            rMin: 0, rMax: 1, gMin: 0, gMax: 1, bMin: 0, bMax: 1, aMin: 0, aMax: 0.5,
        }, ctx)
        const data = result[0].output.handle.data!
        expect(data[3]).toBe(128) // 250 clamped to 0.5*255=128
    })
})

// Channel Math

describe("channelMath - structure", () => {
    test("has correct type and ports", () => {
        expect(channelMathNode.type).toBe("channelMath")
        expect(channelMathNode.category).toBe("FILTERS")
        expect(channelMathNode.ports.inputs.length).toBe(2)
        expect(channelMathNode.ports.outputs.length).toBe(1)
    })
})

describe("channelMath - execution", () => {
    test("add operation", async () => {
        const a = createFilledCPUInput(2, 2, 100, 100, 100, 255)
        const b = createFilledCPUInput(2, 2, 50, 50, 50, 255)
        const ctx = createMockContext({
            getInput: (portId: string) => portId === "in-a" ? a : portId === "in-b" ? b : null,
        })
        const result = await channelMathNode.execute({ operation: "add", channels: "rgb" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(150)
    })

    test("add clamps to 255", async () => {
        const a = createFilledCPUInput(2, 2, 200, 200, 200, 255)
        const b = createFilledCPUInput(2, 2, 200, 200, 200, 255)
        const ctx = createMockContext({
            getInput: (portId: string) => portId === "in-a" ? a : portId === "in-b" ? b : null,
        })
        const result = await channelMathNode.execute({ operation: "add", channels: "rgb" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(255)
    })

    test("subtract operation", async () => {
        const a = createFilledCPUInput(2, 2, 200, 200, 200, 255)
        const b = createFilledCPUInput(2, 2, 50, 50, 50, 255)
        const ctx = createMockContext({
            getInput: (portId: string) => portId === "in-a" ? a : portId === "in-b" ? b : null,
        })
        const result = await channelMathNode.execute({ operation: "subtract", channels: "rgb" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(150)
    })

    test("multiply operation", async () => {
        const a = createFilledCPUInput(2, 2, 200, 200, 200, 255)
        const b = createFilledCPUInput(2, 2, 128, 128, 128, 255) // ~0.5
        const ctx = createMockContext({
            getInput: (portId: string) => portId === "in-a" ? a : portId === "in-b" ? b : null,
        })
        const result = await channelMathNode.execute({ operation: "multiply", channels: "rgb" }, ctx)
        const data = result[0].output.handle.data!
        // 200 * 128 / 255 ≈ 100
        expect(Math.abs(data[0] - 100)).toBeLessThan(2)
    })

    test("difference operation", async () => {
        const a = createFilledCPUInput(2, 2, 200, 50, 100, 255)
        const b = createFilledCPUInput(2, 2, 50, 200, 100, 255)
        const ctx = createMockContext({
            getInput: (portId: string) => portId === "in-a" ? a : portId === "in-b" ? b : null,
        })
        const result = await channelMathNode.execute({ operation: "difference", channels: "rgb" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(150) // |200-50|
        expect(data[1]).toBe(150) // |50-200|
        expect(data[2]).toBe(0)   // |100-100|
    })

    test("channel selection: only red", async () => {
        const a = createFilledCPUInput(2, 2, 100, 100, 100, 100)
        const b = createFilledCPUInput(2, 2, 50, 50, 50, 50)
        const ctx = createMockContext({
            getInput: (portId: string) => portId === "in-a" ? a : portId === "in-b" ? b : null,
        })
        const result = await channelMathNode.execute({ operation: "add", channels: "r" }, ctx)
        const data = result[0].output.handle.data!
        expect(data[0]).toBe(150) // R processed
        expect(data[1]).toBe(100) // G unchanged (from A)
        expect(data[2]).toBe(100) // B unchanged (from A)
        expect(data[3]).toBe(100) // A unchanged
    })

    test("missing inputs waits for both", async () => {
        const ctx = createMockContext()
        const result = await channelMathNode.execute({ operation: "add", channels: "rgb" }, ctx)
        const out = result[0].output
        expect(out.type === "empty" ? out.waitingFor : out.type).toEqual(["in-a", "in-b"])
    })

    test("with A alone it waits for B only: it needs both", async () => {
        const a = createFilledCPUInput(2, 2, 200, 50, 100, 255)
        const ctx = createMockContext({ getInput: (portId: string) => portId === "in-a" ? a : null })
        const result = await channelMathNode.execute({ operation: "add", channels: "rgb" }, ctx)
        const out = result[0].output
        expect(out.type === "empty" ? out.waitingFor : out.type).toEqual(["in-b"])
    })
})
