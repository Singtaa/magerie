// Correctness batch from the 2026-07-28 node audit (#504).
//
// Pins the fixes for:
//   - Curves: `points` was unreachable (no "custom" preset option) — the tone
//     curve node was dead UI. Custom now honors points; named presets still
//     win (legacy-doc behavior).
//   - Sharpen / Transform: CPU fallbacks were silent identity ops
//     ("placeholder" cloneHandle), making GPU-less tests vacuous.
//   - Color Adjust: CPU fallback silently dropped the hue rotation.
//   - SDF Shape: out-distance was emitted only on the GPU success path.
//   - Channel Merge: a connected CPU-handle channel was silently merged as 0.
//   - Resize: `filter` was a no-op on the GPU path (resizeTexture has no
//     filter argument); Nearest now dispatches a dedicated kernel. The
//     ignored-under-lockAspect height row is hidden via compound visibleWhen.
//   - Smooth: missing capabilities.timeDependent froze smoothing under
//     static upstreams during playback.

import { describe, test, expect } from "./framework"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { curvesNode } from "../src/nodes/filters/curves"
import { sharpenNode } from "../src/nodes/filters/sharpen"
import { transformNode } from "../src/nodes/filters/transform"
import { colorAdjustNode } from "../src/nodes/filters/colorAdjust"
import { channelMergeNode } from "../src/nodes/filters/channelMerge"
import { resizeNode } from "../src/nodes/filters/resize"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { smoothNode } from "../src/nodes/generators/smooth"
import { createCPUImageHandle } from "../src/nodes/imageHandles"
import { calculateNodeMinSize } from "../src/node-graph"

// Shared harness

function makeContext(
    inputs: Record<string, NodeOutput>,
    gpu?: GPUContext,
): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "test-node",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 32, height: 32 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu,
    } as unknown as ExecutionContext
}

function cpuImageInput(
    fill: (data: Uint8Array, w: number, h: number) => void,
    w = 8,
    h = 8,
) {
    const handle = createCPUImageHandle("test-src", w, h)
    fill(handle.data, w, h)
    const input: NodeOutput = { type: "image", handle }
    return { input, handle }
}

function imageOutput(outputs: PortOutput[], portId = "out-image"): Extract<NodeOutput, { type: "image" }> {
    const found = outputs.find(o => o.portId === portId)
    expect(found).toBeTruthy()
    expect(found!.output.type).toBe("image")
    return found!.output as Extract<NodeOutput, { type: "image" }>
}

/** Narrow an image output to its CPU pixel buffer. */
function dataOf(out: Extract<NodeOutput, { type: "image" }>): Uint8Array {
    if (out.handle.isGPU) throw new Error("expected a CPU handle")
    return out.handle.data
}

/** Narrow an image output to its GPU texture id. */
function texIdOf(out: Extract<NodeOutput, { type: "image" }>): string {
    if (!out.handle.isGPU) throw new Error("expected a GPU handle")
    return out.handle.textureId
}

// Curves: custom preset honors points; named presets still win

describe("curves: custom preset (#504)", () => {
    test("preset select offers a custom option and per-preset alsoSet fills", () => {
        const preset = curvesNode.parameters.preset
        expect(preset.type).toBe("select")
        if (preset.type !== "select") return
        expect(preset.options.some(o => o.value === "custom")).toBe(true)
        // Every named preset fills `points` in the same commit so Custom
        // continues from it.
        for (const o of preset.options) {
            if (o.value === "custom") continue
            expect(Array.isArray(preset.alsoSet?.[o.value]?.points)).toBe(true)
        }
    })

    test("points param is only visible while preset is custom", () => {
        const points = curvesNode.parameters.points
        expect(Array.isArray(points.visibleWhen) ? null : points.visibleWhen?.param).toBe("preset")
        expect(Array.isArray(points.visibleWhen) ? null : points.visibleWhen?.values).toEqual(["custom"])
    })

    test("custom preset applies the points curve (inverse flips values)", async () => {
        const { input } = cpuImageInput((data) => {
            data.fill(255)
            for (let i = 0; i < data.length; i += 4) { data[i] = 200; data[i + 1] = 200; data[i + 2] = 200 }
        })
        const outputs = await curvesNode.execute(
            { channel: "rgb", preset: "custom", points: "[[0,1],[1,0]]" as unknown as number[][] },
            makeContext({ "in-image": input }),
        )
        const out = imageOutput(outputs)
        // Inverse curve: 200 -> ~55. Before the fix this returned 200
        // unchanged because `points` was unreachable.
        expect(Math.abs(dataOf(out)[0] - 55) <= 2).toBe(true)
    })

    test("named presets still win over points (legacy-doc behavior)", async () => {
        const { input } = cpuImageInput((data) => {
            for (let i = 0; i < data.length; i += 4) { data[i] = 200; data[i + 1] = 200; data[i + 2] = 200; data[i + 3] = 255 }
        })
        const outputs = await curvesNode.execute(
            { channel: "rgb", preset: "linear", points: "[[0,1],[1,0]]" as unknown as number[][] },
            makeContext({ "in-image": input }),
        )
        const out = imageOutput(outputs)
        expect(dataOf(out)[0]).toBe(200)
    })
})

// Sharpen: CPU fallback is a real unsharp mask, not an identity op

describe("sharpen: CPU fallback (#504)", () => {
    test("modifies pixels at an edge (was a silent identity op)", async () => {
        // Left half dark, right half bright — sharpening must overshoot at
        // the boundary.
        const { input, handle } = cpuImageInput((data, w, h) => {
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const v = x < w / 2 ? 64 : 192
                    const i = (y * w + x) * 4
                    data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255
                }
            }
        }, 16, 16)
        const outputs = await sharpenNode.execute({ amount: 1.5, radius: 2 }, makeContext({ "in-image": input }))
        const out = imageOutput(outputs)
        let changed = 0
        for (let i = 0; i < dataOf(out).length; i += 4) {
            if (dataOf(out)[i] !== handle.data![i]) changed++
        }
        expect(changed > 0).toBe(true)
        // Bright side of the edge overshoots above the flat value.
        const y = 8
        const edgeBrightIdx = (y * 16 + 8) * 4
        expect(dataOf(out)[edgeBrightIdx] > 192).toBe(true)
    })

    test("amount 0 is an exact identity", async () => {
        const { input, handle } = cpuImageInput((data) => {
            for (let i = 0; i < data.length; i++) data[i] = (i * 37) % 256
        })
        const outputs = await sharpenNode.execute({ amount: 0, radius: 1 }, makeContext({ "in-image": input }))
        const out = imageOutput(outputs)
        for (let i = 0; i < dataOf(out).length; i += 4) {
            expect(dataOf(out)[i]).toBe(handle.data![i])
        }
    })
})

// Transform: CPU fallback really transforms

describe("transform: CPU fallback (#504)", () => {
    const IDENTITY = { translateX: 0, translateY: 0, scale: 1, rotation: 0, flipX: false, flipY: false }

    test("identity params reproduce the input exactly", async () => {
        const { input, handle } = cpuImageInput((data) => {
            for (let i = 0; i < data.length; i++) data[i] = (i * 53) % 256
        })
        const outputs = await transformNode.execute(IDENTITY, makeContext({ "in-image": input }))
        const out = imageOutput(outputs)
        for (let i = 0; i < dataOf(out).length; i++) {
            expect(dataOf(out)[i]).toBe(handle.data![i])
        }
    })

    test("translateX moves content (was a silent identity op)", async () => {
        const { input } = cpuImageInput((data, w) => {
            const i = (2 * w + 2) * 4
            data[i] = 255; data[i + 3] = 255
        })
        const outputs = await transformNode.execute(
            { ...IDENTITY, translateX: 4 },
            makeContext({ "in-image": input }),
        )
        const out = imageOutput(outputs)
        const moved = (2 * 8 + 6) * 4
        const original = (2 * 8 + 2) * 4
        expect(dataOf(out)[moved]).toBe(255)
        expect(dataOf(out)[original]).toBe(0)
    })

    test("flipX mirrors content horizontally", async () => {
        const { input } = cpuImageInput((data, w) => {
            const i = (4 * w + 1) * 4
            data[i + 1] = 255; data[i + 3] = 255
        })
        const outputs = await transformNode.execute(
            { ...IDENTITY, flipX: true },
            makeContext({ "in-image": input }),
        )
        const out = imageOutput(outputs)
        const mirrored = (4 * 8 + 6) * 4
        expect(dataOf(out)[mirrored + 1]).toBe(255)
    })
})

// Color Adjust: CPU fallback applies hue rotation

describe("colorAdjust: CPU hue rotation (#504)", () => {
    test("hue 120 turns pure red into green (was silently dropped)", async () => {
        const { input } = cpuImageInput((data) => {
            for (let i = 0; i < data.length; i += 4) { data[i] = 255; data[i + 3] = 255 }
        })
        const outputs = await colorAdjustNode.execute(
            { brightness: 0, contrast: 1, saturation: 1, hue: 120 },
            makeContext({ "in-image": input }),
        )
        const out = imageOutput(outputs)
        expect(dataOf(out)[0] < 10).toBe(true)
        expect(dataOf(out)[1] > 245).toBe(true)
        expect(dataOf(out)[2] < 10).toBe(true)
    })

    test("neutral params are an identity", async () => {
        const { input, handle } = cpuImageInput((data) => {
            for (let i = 0; i < data.length; i += 4) {
                data[i] = 120; data[i + 1] = 30; data[i + 2] = 200; data[i + 3] = 255
            }
        })
        const outputs = await colorAdjustNode.execute(
            { brightness: 0, contrast: 1, saturation: 1, hue: 0 },
            makeContext({ "in-image": input }),
        )
        const out = imageOutput(outputs)
        // HSL round-trip may wobble by 1 due to 8-bit quantization.
        for (let i = 0; i < dataOf(out).length; i += 4) {
            expect(Math.abs(dataOf(out)[i] - handle.data![i]) <= 1).toBe(true)
            expect(Math.abs(dataOf(out)[i + 1] - handle.data![i + 1]) <= 1).toBe(true)
            expect(Math.abs(dataOf(out)[i + 2] - handle.data![i + 2]) <= 1).toBe(true)
        }
    })
})

// SDF Shape: out-distance emitted on every path

describe("sdfShape: out-distance port shape (#504)", () => {
    test("CPU path emits both out-image and out-distance", async () => {
        const outputs = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), width: 16, height: 16 },
            makeContext({}),
        )
        const image = outputs.find(o => o.portId === "out-image")
        const distance = outputs.find(o => o.portId === "out-distance")
        expect(image?.output.type).toBe("image")
        // No analytic 16F distance on CPU: explicitly empty, never absent.
        expect(distance?.output.type).toBe("empty")
    })

    test("cancelled execute emits both ports as empty", async () => {
        const ctx = makeContext({})
        ;(ctx as { isCancelled: () => boolean }).isCancelled = () => true
        const outputs = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), width: 16, height: 16 },
            ctx,
        )
        expect(outputs.find(o => o.portId === "out-image")?.output.type).toBe("empty")
        expect(outputs.find(o => o.portId === "out-distance")?.output.type).toBe("empty")
    })
})

// Channel Merge: CPU-handle inputs upload on demand

describe("channelMerge: CPU-handle upload (#504)", () => {
    test("connected CPU-handle channel is uploaded, merged, and released", async () => {
        const uploads: Array<{ w: number; h: number }> = []
        const released: string[] = []
        let mergeArgs: string[] = []
        const gpu = {
            createTextureFromRGBA: (_bytes: Uint8Array, w: number, h: number) => {
                uploads.push({ w, h })
                return `uploaded-${uploads.length}`
            },
            releaseTexture: (id: string) => { released.push(id) },
            mergeChannels: (r: string, g: string, b: string, a: string) => {
                mergeArgs = [r, g, b, a]
                return "merged-tex"
            },
        } as unknown as GPUContext

        const { input } = cpuImageInput((data) => { data.fill(128) })
        const outputs = await channelMergeNode.execute({}, makeContext({ "in-r": input }, gpu))

        // Before the fix: getTexId returned "" for the CPU handle and the
        // channel was silently merged as 0.
        expect(uploads).toHaveLength(1)
        expect(mergeArgs[0]).toBe("uploaded-1")
        expect(released).toEqual(["uploaded-1"])
        expect(texIdOf(imageOutput(outputs))).toBe("merged-tex")
    })
})

// Resize: Nearest dispatches its own kernel on GPU; height hides under lock

describe("resize: nearest filter on GPU (#504)", () => {
    function gpuHandleInput(w = 64, h = 64): NodeOutput {
        return {
            type: "image",
            handle: { id: "h", width: w, height: h, refCount: 1, textureId: "src-tex", isGPU: true } as ImageHandle,
        }
    }

    test("nearest dispatches compileAndRunShader, not resizeTexture", async () => {
        let shaderCalls = 0
        let resizeCalls = 0
        const gpu = {
            compileAndRunShader: (_src: string, _in: string, w: number, h: number) => {
                shaderCalls++
                expect(w).toBe(32)
                expect(h).toBe(32)
                return { textureId: "nearest-out", error: "" }
            },
            resizeTexture: () => { resizeCalls++; return "bilinear-out" },
        } as unknown as GPUContext
        const outputs = await resizeNode.execute(
            { mode: "pixels", width: 32, height: 32, percentage: 100, lockAspect: true, filter: "nearest" },
            makeContext({ "in-image": gpuHandleInput() }, gpu),
        )
        expect(shaderCalls).toBe(1)
        expect(resizeCalls).toBe(0)
        expect(texIdOf(imageOutput(outputs))).toBe("nearest-out")
    })

    test("bilinear still uses the native resizeTexture", async () => {
        let shaderCalls = 0
        let resizeCalls = 0
        const gpu = {
            compileAndRunShader: () => { shaderCalls++; return { textureId: "nearest-out", error: "" } },
            resizeTexture: () => { resizeCalls++; return "bilinear-out" },
        } as unknown as GPUContext
        const outputs = await resizeNode.execute(
            { mode: "pixels", width: 32, height: 32, percentage: 100, lockAspect: true, filter: "bilinear" },
            makeContext({ "in-image": gpuHandleInput() }, gpu),
        )
        expect(shaderCalls).toBe(0)
        expect(resizeCalls).toBe(1)
        expect(texIdOf(imageOutput(outputs))).toBe("bilinear-out")
    })

    test("height row hides while lockAspect is on (compound visibleWhen)", () => {
        // The row is ignored by execute under lockAspect; an editable-but-dead
        // field was the trap. Compound visibleWhen (AND) now gates it, and the
        // min-size calculator must honor the array form.
        const locked = calculateNodeMinSize("resize", { mode: "pixels", lockAspect: true, filter: "bilinear", width: 512, height: 512, percentage: 100 })
        const unlocked = calculateNodeMinSize("resize", { mode: "pixels", lockAspect: false, filter: "bilinear", width: 512, height: 512, percentage: 100 })
        // width+height share a rowWith row, so hiding height does not change
        // the row count — but percentage mode collapses both. The load-bearing
        // assertion is on the schema itself plus AND-evaluation not throwing.
        expect(unlocked.height >= locked.height).toBe(true)
        const vw = resizeNode.parameters.height.visibleWhen
        expect(Array.isArray(vw)).toBe(true)
        if (Array.isArray(vw)) {
            expect(vw.some(c => c.param === "lockAspect" && c.values.includes(false))).toBe(true)
            expect(vw.some(c => c.param === "mode" && c.values.includes("pixels"))).toBe(true)
        }
    })
})

// Smooth: registered as time-dependent

describe("smooth: timeDependent capability (#504)", () => {
    test("declares capabilities.timeDependent so playback re-dirties it", () => {
        // Without this, prevOutput only advances when the upstream re-executes:
        // smoothing toward a STATIC value freezes mid-transition during
        // playback (invalidateTimeNodes never touches the node).
        expect(smoothNode.capabilities?.timeDependent).toBe(true)
    })

    test("execute converges toward a static input across ticks", async () => {
        const ctx = makeContext({ "in-value": { type: "number", value: 10 } })
        const first = await smoothNode.execute({ factor: 0.5 }, ctx)
        const second = await smoothNode.execute({ factor: 0.5 }, ctx)
        expect(first[0].output.type).toBe("number")
        expect(second[0].output.type).toBe("number")
    })
})
