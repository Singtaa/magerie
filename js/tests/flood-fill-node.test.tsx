// Flood Fill chain tests (#173 Phase 2).
//
// Covers FloodFill + the three "Flood Fill to X" consumers
// (RandomGrayscale, Position, BBoxSize) end-to-end. Tests are at the
// node-execute level using a mock ExecutionContext + handcrafted
// CPU-handle inputs, so they cover algorithmic correctness without
// touching the GPU stack.
//
// What we pin:
//   - Registration: each node is in the registry, port shape correct,
//     defaults sane.
//   - FloodFill algorithm: connected components are correctly
//     labelled; same-key contract (same colour = same component);
//     8-conn vs 4-conn behaviour diverges where expected;
//     threshold gates foreground correctly; deterministic across
//     re-executes with same seed; different seeds produce different
//     colours.
//   - Consumers: each filter respects the FloodFill same-key contract
//     and produces the right per-component output.
//   - Background contract: alpha = 0 in -> alpha = 0 out across all
//     four nodes.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { floodFillNode } from "../src/nodes/filters/floodFill"
import { floodFillToRandomGrayscaleNode } from "../src/nodes/filters/floodFillToRandomGrayscale"
import { floodFillToPositionNode } from "../src/nodes/filters/floodFillToPosition"
import { floodFillToBBoxSizeNode } from "../src/nodes/filters/floodFillToBBoxSize"
import { floodFillToRandomColorNode } from "../src/nodes/filters/floodFillToRandomColor"
import { floodFillToGradientNode } from "../src/nodes/filters/floodFillToGradient"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

// Helpers

function makeContext(inputs: Record<string, NodeOutput>): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "test-node",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 8, height: 8 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu: undefined,
    } as unknown as ExecutionContext
}

/** Build a CPU image handle with pixel data. */
function makeCPUHandle(data: Uint8Array, width: number, height: number): ImageHandle {
    return {
        id: `cpu-${Math.random()}`,
        width,
        height,
        refCount: 1,
        data,
        isGPU: false,
    } as unknown as ImageHandle
}

/** Convenience: build a binary mask from a 0/1 grid. 1 = white (255), 0 = black. */
function maskFromGrid(grid: number[][]): { handle: ImageHandle; w: number; h: number } {
    const h = grid.length
    const w = grid[0].length
    const data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = grid[y][x] ? 255 : 0
            const i = (y * w + x) * 4
            data[i] = v
            data[i + 1] = v
            data[i + 2] = v
            data[i + 3] = 255
        }
    }
    return { handle: makeCPUHandle(data, w, h), w, h }
}

function getImageOutput(outputs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const found = outputs.find(o => o.output.type === "image")
    if (!found || found.output.type !== "image") return undefined
    return found.output
}

function pixelKey(data: Uint8Array, w: number, x: number, y: number): number {
    const i = (y * w + x) * 4
    return (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]
}

function pixelAlpha(data: Uint8Array, w: number, x: number, y: number): number {
    return data[(y * w + x) * 4 + 3]
}

async function runFloodFill(grid: number[][], params: Partial<{ threshold: number; seed: number; connectivity: "4" | "8" }> = {}) {
    const { handle, w, h } = maskFromGrid(grid)
    const ctx = makeContext({ "in-image": { type: "image", handle } })
    const outputs = await floodFillNode.execute({
        threshold: 0.5,
        seed: 42,
        connectivity: "8",
        ...params,
    }, ctx)
    const out = getImageOutput(outputs)
    if (!out) throw new Error("FloodFill produced no image output")
    return { data: out.handle.data!, w, h, handle: out.handle }
}

// FloodFill: registration

describe("floodFill node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("floodFill")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("floodFill")
        expect(def?.displayName).toBe("Flood Fill")
    })

    test("has one image input and one image output", () => {
        expect(floodFillNode.ports.inputs).toHaveLength(1)
        expect(floodFillNode.ports.inputs[0].id).toBe("in-image")
        expect(floodFillNode.ports.outputs).toHaveLength(1)
        expect(floodFillNode.ports.outputs[0].id).toBe("out-image")
    })

    test("default params: threshold=0.5, seed=42, connectivity='8'", () => {
        const defaults = floodFillNode.getDefaultParams()
        expect(defaults.threshold).toBe(0.5)
        expect(defaults.seed).toBe(42)
        expect(defaults.connectivity).toBe("8")
    })
})

// FloodFill: algorithm

describe("floodFill node: algorithm", () => {
    test("single foreground blob gets one colour; background stays transparent", async () => {
        // 4x4 with a 2x2 white block in the centre.
        const { data, w } = await runFloodFill([
            [0, 0, 0, 0],
            [0, 1, 1, 0],
            [0, 1, 1, 0],
            [0, 0, 0, 0],
        ])

        // All four white pixels share one key.
        const k1 = pixelKey(data, w, 1, 1)
        expect(pixelKey(data, w, 2, 1)).toBe(k1)
        expect(pixelKey(data, w, 1, 2)).toBe(k1)
        expect(pixelKey(data, w, 2, 2)).toBe(k1)
        expect(pixelAlpha(data, w, 1, 1)).toBe(255)

        // All background pixels have alpha 0.
        expect(pixelAlpha(data, w, 0, 0)).toBe(0)
        expect(pixelAlpha(data, w, 3, 3)).toBe(0)
    })

    test("two disjoint blobs get distinct colours", async () => {
        // 5x3 with two separate white pixels.
        const { data, w } = await runFloodFill([
            [1, 0, 0, 0, 1],
            [0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0],
        ])
        const k1 = pixelKey(data, w, 0, 0)
        const k2 = pixelKey(data, w, 4, 0)
        expect(k1).not.toBe(k2)
    })

    test("8-connectivity treats diagonal touches as same component", async () => {
        // Diagonal pair touching only at corners.
        const { data, w } = await runFloodFill([
            [1, 0],
            [0, 1],
        ], { connectivity: "8" })
        expect(pixelKey(data, w, 0, 0)).toBe(pixelKey(data, w, 1, 1))
    })

    test("4-connectivity treats diagonal touches as distinct components", async () => {
        const { data, w } = await runFloodFill([
            [1, 0],
            [0, 1],
        ], { connectivity: "4" })
        expect(pixelKey(data, w, 0, 0)).not.toBe(pixelKey(data, w, 1, 1))
    })

    test("U-shape gets a single component (validates union across early-split branches)", async () => {
        // The U-shape has the bottom row joining two columns; the
        // raster scan initially assigns different labels to the two
        // top arms, then the bottom row unions them. The output must
        // reflect that union (one colour across all foreground pixels).
        const { data, w } = await runFloodFill([
            [1, 0, 0, 0, 1],
            [1, 0, 0, 0, 1],
            [1, 1, 1, 1, 1],
        ])
        const k = pixelKey(data, w, 0, 0)
        expect(pixelKey(data, w, 4, 0)).toBe(k)  // top-right arm same as top-left
        expect(pixelKey(data, w, 2, 2)).toBe(k)  // bottom mid same as both
    })

    test("threshold gates foreground (raise threshold -> fewer foreground pixels)", async () => {
        // Build a mid-gray pixel via custom data.
        const data = new Uint8Array(2 * 1 * 4)
        // Pixel 0: luma = 100 (below 0.5 * 255 = 127.5)
        data[0] = 100; data[1] = 100; data[2] = 100; data[3] = 255
        // Pixel 1: luma = 200 (above 0.5 * 255)
        data[4] = 200; data[5] = 200; data[6] = 200; data[7] = 255

        const handle = makeCPUHandle(data, 2, 1)
        const ctx = makeContext({ "in-image": { type: "image", handle } })

        // Default threshold 0.5: only pixel 1 is foreground.
        const out1 = await floodFillNode.execute({ threshold: 0.5, seed: 42, connectivity: "8" }, ctx)
        const d1 = getImageOutput(out1)!.handle.data!
        expect(pixelAlpha(d1, 2, 0, 0)).toBe(0)
        expect(pixelAlpha(d1, 2, 1, 0)).toBe(255)

        // Lower threshold to 0.3: both pixels foreground (and adjacent -> same component).
        const out2 = await floodFillNode.execute({ threshold: 0.3, seed: 42, connectivity: "8" }, makeContext({ "in-image": { type: "image", handle } }))
        const d2 = getImageOutput(out2)!.handle.data!
        expect(pixelAlpha(d2, 2, 0, 0)).toBe(255)
        expect(pixelAlpha(d2, 2, 1, 0)).toBe(255)
        expect(pixelKey(d2, 2, 0, 0)).toBe(pixelKey(d2, 2, 1, 0))
    })

    test("output is deterministic: same input + same seed -> same colours", async () => {
        const grid = [[1, 0, 1], [0, 1, 0]]
        const a = await runFloodFill(grid, { seed: 7 })
        const b = await runFloodFill(grid, { seed: 7 })
        for (let i = 0; i < a.data.length; i++) {
            expect(a.data[i]).toBe(b.data[i])
        }
    })

    test("different seeds produce different colours for the same components", async () => {
        const grid = [[1, 0, 1], [0, 1, 0]]
        const a = await runFloodFill(grid, { seed: 1 })
        const b = await runFloodFill(grid, { seed: 999 })
        // At least one component should land on a different colour.
        let differs = false
        for (let i = 0; i < a.data.length; i += 4) {
            if (a.data[i + 3] === 0) continue
            if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) {
                differs = true
                break
            }
        }
        expect(differs).toBe(true)
    })

    test("missing input waits", async () => {
        const outputs = await floodFillNode.execute({ threshold: 0.5, seed: 42, connectivity: "8" }, makeContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})

// FloodFill GPU dispatch (mock GPU)
// Pins the CCL helper's call sequence: 1 seed pass + K iteration passes
// + 1 colorise pass. K depends on max(w, h) capped at 256.

interface FfShaderCall {
    src: string
    inputTextureId: string
    paramsX: number
    width: number
    height: number
}

function createMockCclGpu(w = 64, h = 64): {
    gpu: GPUContext
    calls: FfShaderCall[]
    released: string[]
    labelled: Array<{ textureId: string, threshold: number, connectivity: number }>
} {
    const calls: FfShaderCall[] = []
    const released: string[] = []
    const labelled: Array<{ textureId: string, threshold: number, connectivity: number }> = []
    let n = 1
    const gpu: GPUContext = {
        labelComponents: (textureId: string, threshold: number, connectivity: number) => {
            labelled.push({ textureId, threshold, connectivity })
            return `ff-labels-${n++}`
        },
        retainTexture: () => undefined,
        releaseTexture: (id: string) => { released.push(id) },
        hasTexture: () => true,
        getTextureSize: () => ({ width: w, height: h }),
        compileAndRunShader: (
            src: string,
            inputTextureId: string,
            width: number,
            height: number,
            paramsX: number,
        ) => {
            const textureId = `ff-${n++}`
            calls.push({ src, inputTextureId, paramsX, width, height })
            return { textureId, error: "" }
        },
    } as unknown as GPUContext
    return { gpu, calls, released, labelled }
}

function ffGpuContext(gpu: GPUContext, handle: ImageHandle): ExecutionContext {
    return createMockContext({
        nodeId: "test",
        gpu,
        getInput: (id: string) => id === "in-image" ? { type: "image", handle } : null,
        outputSize: { width: handle.width, height: handle.height },
    })
}

describe("floodFill node: GPU dispatch (region labels)", () => {
    test("any size: one labelComponents call, then the colourise; the labels released", async () => {
        // One call at any size: the pass count does not grow with the image.
        for (const [w, h] of [[64, 32], [4096, 4096]]) {
            const { gpu, calls, released, labelled } = createMockCclGpu(w, h)
            const handle = { id: "src", width: w, height: h, refCount: 1, textureId: "src", isGPU: true } as unknown as ImageHandle
            await floodFillNode.execute(
                { threshold: 0.5, seed: 42, connectivity: "8" },
                ffGpuContext(gpu, handle),
            )
            expect(labelled).toEqual([{ textureId: "src", threshold: 0.5, connectivity: 8 }])
            expect(calls).toHaveLength(1)
            expect(calls[0].inputTextureId).toBe("ff-labels-1")
            expect(calls[0].paramsX).toBe(42)
            expect(released).toEqual(["ff-labels-1"])
        }
    })

    test("connectivity='4' reaches labelComponents as 4", async () => {
        const { gpu, labelled } = createMockCclGpu(16, 16)
        const handle = { id: "src", width: 16, height: 16, refCount: 1, textureId: "src", isGPU: true } as unknown as ImageHandle
        await floodFillNode.execute(
            { threshold: 0.5, seed: 42, connectivity: "4" },
            ffGpuContext(gpu, handle),
        )
        expect(labelled.map(l => l.connectivity)).toEqual([4])
    })
})

// FloodFillToRandomGrayscale

describe("floodFillToRandomGrayscale: registration + defaults", () => {
    test("registered with correct shape", () => {
        const def = nodeRegistry.get("floodFillToRandomGrayscale")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Flood Fill to Random Grayscale")
        expect(floodFillToRandomGrayscaleNode.ports.inputs).toHaveLength(1)
        expect(floodFillToRandomGrayscaleNode.ports.outputs).toHaveLength(1)
    })

    test("default params: bias=0.5, range=1, seed=42", () => {
        const d = floodFillToRandomGrayscaleNode.getDefaultParams()
        expect(d.bias).toBe(0.5)
        expect(d.range).toBe(1)
        expect(d.seed).toBe(42)
    })
})

describe("floodFillToRandomGrayscale: algorithm", () => {
    test("two-component flood-fill output -> two distinct brightnesses", async () => {
        // Two disjoint pixels -> two components -> two RGB keys.
        const ff = await runFloodFill([[1, 0, 1]])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToRandomGrayscaleNode.execute({ bias: 0.5, range: 1, seed: 42 }, ctx)
        const out = getImageOutput(outputs)!
        const d = out.handle.data!
        const v0 = d[0]  // (0,0) brightness
        const v1 = d[2 * 4]  // (2,0) brightness
        expect(v0).not.toBe(v1)
        // Output is grayscale: R == G == B per pixel.
        expect(d[0]).toBe(d[1])
        expect(d[1]).toBe(d[2])
        // Background middle pixel stays transparent.
        expect(d[1 * 4 + 3]).toBe(0)
    })

    test("same RGB key in input -> same brightness in output (same-component contract)", async () => {
        // Hand-build a 2-pixel input where both pixels share an RGB key.
        const data = new Uint8Array(2 * 1 * 4)
        data[0] = 50; data[1] = 80; data[2] = 110; data[3] = 255
        data[4] = 50; data[5] = 80; data[6] = 110; data[7] = 255
        const ctx = makeContext({ "in-image": { type: "image", handle: makeCPUHandle(data, 2, 1) } })
        const outputs = await floodFillToRandomGrayscaleNode.execute({ bias: 0.5, range: 1, seed: 42 }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        expect(d[0]).toBe(d[4])  // both pixels share brightness
    })

    test("range=0 -> every component lands exactly at bias", async () => {
        const ff = await runFloodFill([[1, 0, 1], [0, 1, 0]])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToRandomGrayscaleNode.execute({ bias: 0.7, range: 0, seed: 42 }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        const target = Math.round(0.7 * 255)
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 0) continue
            expect(d[i]).toBe(target)
        }
    })

    test("missing input waits", async () => {
        const outputs = await floodFillToRandomGrayscaleNode.execute({ bias: 0.5, range: 1, seed: 42 }, makeContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})

// FloodFillToPosition

describe("floodFillToPosition: registration + defaults", () => {
    test("registered with correct shape", () => {
        const def = nodeRegistry.get("floodFillToPosition")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Flood Fill to Position")
        expect(floodFillToPositionNode.ports.inputs).toHaveLength(1)
        expect(floodFillToPositionNode.ports.outputs).toHaveLength(1)
    })
})

describe("floodFillToPosition: algorithm", () => {
    test("single-pixel component centroid lands at that pixel's normalized position", async () => {
        // 3x3 with a single foreground pixel at (2, 1).
        const ff = await runFloodFill([
            [0, 0, 0],
            [0, 0, 1],
            [0, 0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToPositionNode.execute({}, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // Expected normalized centroid: x = 2 / (3 - 1) = 1.0, y = 1 / (3 - 1) = 0.5
        const i = (1 * 3 + 2) * 4
        expect(d[i]).toBe(255)  // R = x = 1.0
        expect(d[i + 1]).toBe(Math.round(0.5 * 255))  // G = y = 0.5
        expect(d[i + 2]).toBe(0)
        expect(d[i + 3]).toBe(255)
    })

    test("centroid of a horizontal blob equals its average column", async () => {
        // 5x1 row, foreground at columns 1 and 3. Expected centroid x = 2 / 4 = 0.5.
        // (Columns 1 + 3) / 2 = 2; normalized = 2 / (5 - 1) = 0.5.
        const data = new Uint8Array(5 * 1 * 4)
        // Hand-build a FloodFill-style input: two pixels share an RGB key.
        const fgKey: [number, number, number] = [200, 100, 50]
        const setFg = (x: number) => {
            const i = x * 4
            data[i] = fgKey[0]; data[i + 1] = fgKey[1]; data[i + 2] = fgKey[2]; data[i + 3] = 255
        }
        setFg(1)
        setFg(3)
        const ctx = makeContext({ "in-image": { type: "image", handle: makeCPUHandle(data, 5, 1) } })
        const outputs = await floodFillToPositionNode.execute({}, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // Both foreground pixels should carry centroid x = 0.5 (-> 128).
        const expected = Math.round(0.5 * 255)
        expect(d[1 * 4]).toBe(expected)
        expect(d[3 * 4]).toBe(expected)
    })

    test("background stays transparent black", async () => {
        const ff = await runFloodFill([
            [1, 0],
            [0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToPositionNode.execute({}, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // Pixel (1, 1) is background.
        const i = (1 * 2 + 1) * 4
        expect(d[i + 3]).toBe(0)
    })

    test("missing input waits", async () => {
        const outputs = await floodFillToPositionNode.execute({}, makeContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})

// FloodFillToBBoxSize

describe("floodFillToBBoxSize: registration + defaults", () => {
    test("registered with correct shape", () => {
        const def = nodeRegistry.get("floodFillToBBoxSize")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Flood Fill to Bounding Box")
        expect(floodFillToBBoxSizeNode.ports.inputs).toHaveLength(1)
        expect(floodFillToBBoxSizeNode.ports.outputs).toHaveLength(1)
    })
})

describe("floodFillToBBoxSize: algorithm", () => {
    test("2x2 blob -> bbox = (2/w, 2/h)", async () => {
        // 4x4 input with a 2x2 white block top-left.
        const ff = await runFloodFill([
            [1, 1, 0, 0],
            [1, 1, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToBBoxSizeNode.execute({}, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // Bbox: width = 2 / 4 = 0.5; height = 2 / 4 = 0.5.
        const expected = Math.round(0.5 * 255)
        // All four foreground pixels should carry the same RG.
        const idxs = [
            (0 * 4 + 0) * 4,
            (0 * 4 + 1) * 4,
            (1 * 4 + 0) * 4,
            (1 * 4 + 1) * 4,
        ]
        for (const i of idxs) {
            expect(d[i]).toBe(expected)
            expect(d[i + 1]).toBe(expected)
            expect(d[i + 2]).toBe(0)
            expect(d[i + 3]).toBe(255)
        }
    })

    test("horizontal line blob -> wide bbox, narrow height", async () => {
        // 4x4 with a 4-pixel horizontal line on row 1.
        const ff = await runFloodFill([
            [0, 0, 0, 0],
            [1, 1, 1, 1],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToBBoxSizeNode.execute({}, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // bbox width = 4 / 4 = 1.0, bbox height = 1 / 4 = 0.25.
        const i = (1 * 4 + 0) * 4
        expect(d[i]).toBe(255)
        expect(d[i + 1]).toBe(Math.round(0.25 * 255))
    })

    test("missing input waits", async () => {
        const outputs = await floodFillToBBoxSizeNode.execute({}, makeContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})

// FloodFillToRandomColor

describe("floodFillToRandomColor: registration + defaults", () => {
    test("registered with correct shape", () => {
        const def = nodeRegistry.get("floodFillToRandomColor")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Flood Fill to Random Color")
        expect(floodFillToRandomColorNode.ports.inputs).toHaveLength(1)
        expect(floodFillToRandomColorNode.ports.outputs).toHaveLength(1)
    })

    test("default params: full hue range, moderate sat/lit jitter, seed=42", () => {
        const d = floodFillToRandomColorNode.getDefaultParams()
        expect(d.hueBias).toBe(0)
        expect(d.hueRange).toBe(1)
        expect(d.saturationBias).toBe(0.6)
        expect(d.saturationRange).toBe(0.3)
        expect(d.lightnessBias).toBe(0.5)
        expect(d.lightnessRange).toBe(0.3)
        expect(d.seed).toBe(42)
    })
})

describe("floodFillToRandomColor: algorithm", () => {
    test("two-component flood-fill output -> two distinct colours", async () => {
        const ff = await runFloodFill([[1, 0, 1]])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToRandomColorNode.execute(floodFillToRandomColorNode.getDefaultParams(), ctx)
        const d = getImageOutput(outputs)!.handle.data!
        const k0 = (d[0] << 16) | (d[1] << 8) | d[2]
        const k1 = (d[2 * 4] << 16) | (d[2 * 4 + 1] << 8) | d[2 * 4 + 2]
        expect(k0).not.toBe(k1)
        // Background middle pixel transparent.
        expect(d[1 * 4 + 3]).toBe(0)
        // Foreground pixels opaque.
        expect(d[3]).toBe(255)
        expect(d[2 * 4 + 3]).toBe(255)
    })

    test("same RGB key in input -> same colour out (same-component contract)", async () => {
        // Two pixels sharing an RGB key (simulating two pixels in the same component).
        const data = new Uint8Array(2 * 1 * 4)
        data[0] = 50; data[1] = 80; data[2] = 110; data[3] = 255
        data[4] = 50; data[5] = 80; data[6] = 110; data[7] = 255
        const ctx = makeContext({ "in-image": { type: "image", handle: makeCPUHandle(data, 2, 1) } })
        const outputs = await floodFillToRandomColorNode.execute(floodFillToRandomColorNode.getDefaultParams(), ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // Both pixels should share output RGB.
        expect(d[0]).toBe(d[4])
        expect(d[1]).toBe(d[5])
        expect(d[2]).toBe(d[6])
    })

    test("saturation=0 -> grayscale output (no chroma)", async () => {
        // S=0 collapses HSL to grayscale regardless of hue.
        const ff = await runFloodFill([[1, 0, 1]])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToRandomColorNode.execute({
            ...floodFillToRandomColorNode.getDefaultParams(),
            saturationBias: 0,
            saturationRange: 0,
            lightnessBias: 0.5,
            lightnessRange: 0,
        }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // Every foreground pixel should have R == G == B.
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 0) continue
            expect(d[i]).toBe(d[i + 1])
            expect(d[i + 1]).toBe(d[i + 2])
        }
    })

    test("deterministic per seed: same seed = same colours", async () => {
        const ff = await runFloodFill([[1, 0, 1], [0, 1, 0]])
        const params = { ...floodFillToRandomColorNode.getDefaultParams(), seed: 7 }
        const a = await floodFillToRandomColorNode.execute(params, makeContext({ "in-image": { type: "image", handle: ff.handle } }))
        const b = await floodFillToRandomColorNode.execute(params, makeContext({ "in-image": { type: "image", handle: ff.handle } }))
        const da = getImageOutput(a)!.handle.data!
        const db = getImageOutput(b)!.handle.data!
        for (let i = 0; i < da.length; i++) expect(da[i]).toBe(db[i])
    })

    test("missing input waits", async () => {
        const outputs = await floodFillToRandomColorNode.execute(floodFillToRandomColorNode.getDefaultParams(), makeContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})

// FloodFillToGradient

describe("floodFillToGradient: registration + defaults", () => {
    test("registered with correct shape", () => {
        const def = nodeRegistry.get("floodFillToGradient")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Flood Fill to Gradient")
        expect(floodFillToGradientNode.ports.inputs).toHaveLength(1)
        expect(floodFillToGradientNode.ports.outputs).toHaveLength(1)
    })

    test("default params: seed=42", () => {
        const d = floodFillToGradientNode.getDefaultParams()
        expect(d.seed).toBe(42)
    })
})

describe("floodFillToGradient: algorithm", () => {
    test("single component spans 0..255 across its bbox (foreground covers full range)", async () => {
        // 8x8 white square. The gradient runs across the bbox at a
        // random angle, so the min and max values inside should land
        // near 0 and 255.
        const grid: number[][] = []
        for (let i = 0; i < 8; i++) grid.push([1, 1, 1, 1, 1, 1, 1, 1])
        const ff = await runFloodFill(grid)
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToGradientNode.execute({ seed: 5 }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        let min = 255, max = 0
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 0) continue
            if (d[i] < min) min = d[i]
            if (d[i] > max) max = d[i]
        }
        // Gradient runs corner-to-corner across the 8x8 bbox in a
        // random direction; min should be at or near 0, max near 255.
        expect(min).toBe(0)
        expect(max).toBe(255)
    })

    test("two disjoint components each span 0..255 across their own bbox", async () => {
        // Two 4x4 blocks separated horizontally. Each gets its own
        // gradient that should span the full 0..255 range across the
        // 4x4 bbox, independent of the other.
        const grid = [
            [1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1],
            [1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1],
            [1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1],
            [1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1],
        ]
        const ff = await runFloodFill(grid)
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToGradientNode.execute({ seed: 13 }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        const w = 12
        // Track min/max in each block separately.
        let leftMin = 255, leftMax = 0, rightMin = 255, rightMax = 0
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
                const lv = d[(y * w + x) * 4]
                if (lv < leftMin) leftMin = lv
                if (lv > leftMax) leftMax = lv
                const rv = d[(y * w + (x + 8)) * 4]
                if (rv < rightMin) rightMin = rv
                if (rv > rightMax) rightMax = rv
            }
        }
        expect(leftMin).toBe(0)
        expect(leftMax).toBe(255)
        expect(rightMin).toBe(0)
        expect(rightMax).toBe(255)
    })

    test("output is grayscale (R == G == B) on foreground", async () => {
        const ff = await runFloodFill([[1, 1, 1], [1, 1, 1]])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToGradientNode.execute({ seed: 1 }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 0) continue
            expect(d[i]).toBe(d[i + 1])
            expect(d[i + 1]).toBe(d[i + 2])
        }
    })

    test("deterministic per seed", async () => {
        const ff = await runFloodFill([[1, 0, 1], [0, 1, 0]])
        const a = await floodFillToGradientNode.execute({ seed: 11 }, makeContext({ "in-image": { type: "image", handle: ff.handle } }))
        const b = await floodFillToGradientNode.execute({ seed: 11 }, makeContext({ "in-image": { type: "image", handle: ff.handle } }))
        const da = getImageOutput(a)!.handle.data!
        const db = getImageOutput(b)!.handle.data!
        for (let i = 0; i < da.length; i++) expect(da[i]).toBe(db[i])
    })

    test("background stays transparent black", async () => {
        const ff = await runFloodFill([
            [1, 0],
            [0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle: ff.handle } })
        const outputs = await floodFillToGradientNode.execute({ seed: 1 }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // (1, 1) is background.
        const i = (1 * 2 + 1) * 4
        expect(d[i + 3]).toBe(0)
    })

    test("missing input waits", async () => {
        const outputs = await floodFillToGradientNode.execute({ seed: 42 }, makeContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})
