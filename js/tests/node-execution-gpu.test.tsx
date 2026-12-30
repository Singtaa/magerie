// GPU Node Execution Tests
// Tests for GPU-accelerated node execution paths using real magerie.gpu.* bindings.
// Each test creates GPU textures, executes nodes with a real GPU context,
// and verifies output is a valid GPU texture with correct dimensions.

import { describeIf, test, expect, beforeEach, readTexture, assertGPUPixel } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable, getGPUTextureCount } from "../src/pipeline"
import type { ExecutionContext, NodeOutput, GPUContext, ImageHandle } from "../src/pipeline"
import { isWindowsPlatform } from "../src/utils"

// Import node definitions
import { materialPreviewNode } from "../src/nodes/materialPreview"
import { DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, renderLitPreview } from "../src/nodes/material/litPreview"
import { nodeRegistry, noiseNode, blurNode } from "../src/nodes"
import { gradientNode } from "../src/nodes/generators/gradient"
import { solidColorNode } from "../src/nodes/generators/solidColor"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { invertNode } from "../src/nodes/filters/invert"
import { thresholdNode } from "../src/nodes/filters/threshold"
import { cropNode } from "../src/nodes/filters/crop"
import { levelsNode } from "../src/nodes/filters/levels"
import { colorAdjustNode } from "../src/nodes/filters/colorAdjust"
import { sharpenNode } from "../src/nodes/filters/sharpen"
import { transformNode } from "../src/nodes/filters/transform"
import { blendNode } from "../src/nodes/blend/blend"
import { multiBlendNode } from "../src/nodes/blend/multiBlend"
import { maskNode } from "../src/nodes/blend/mask"
import { imageNode } from "../src/nodes/io/image"
import { channelSplitNode } from "../src/nodes/filters/channelSplit"
import { channelMergeNode } from "../src/nodes/filters/channelMerge"
import { gradientMapNode } from "../src/nodes/filters/gradientMap"
import { tileNode } from "../src/nodes/filters/tile"
import { hslAdjustNode } from "../src/nodes/filters/hslAdjust"
import { warpNode } from "../src/nodes/filters/warp"
import { distanceNode } from "../src/nodes/filters/distance"
import { bevelNode } from "../src/nodes/filters/bevel"
import { alphaMergeNode } from "../src/nodes/filters/alphaMerge"
import { materialNode } from "../src/nodes/material"
import { dropShadowNode } from "../src/nodes/filters/dropShadow"
import { curvatureNode } from "../src/nodes/filters/curvature"
import { buildAvatarFrame } from "../src/fixtures/avatar-frame"
import { normalMapNode } from "../src/nodes/filters/normalMap"
import { curvesNode } from "../src/nodes/filters/curves"
import { innerShadowNode } from "../src/nodes/filters/innerShadow"
import { innerGlowNode } from "../src/nodes/filters/innerGlow"
import { floodFillNode } from "../src/nodes/filters/floodFill"
import { floodFillToPositionNode } from "../src/nodes/filters/floodFillToPosition"
import { floodFillToBBoxSizeNode } from "../src/nodes/filters/floodFillToBBoxSize"
import { floodFillToGradientNode } from "../src/nodes/filters/floodFillToGradient"
import { isWaiting } from "./test-helpers"

// GPU Helpers

function createGPUMockContext(
    gpu: GPUContext,
    overrides?: Partial<ExecutionContext>
): ExecutionContext {
    return createMockContext({ nodeId: "test-gpu-node", gpu, ...overrides })
}

/** Create a GPU-backed image NodeOutput by generating a noise texture */
function createGPUInput(gpu: GPUContext, w: number, h: number): NodeOutput {
    const textureId = gpu.createNoiseTexture(w, h, 0, 1, 0, 1, 0.5)
    return {
        type: "image",
        handle: {
            id: "gpu-input",
            width: w,
            height: h,
            refCount: 1,
            textureId,
            isGPU: true,
        },
    }
}

/** Create a GPU-backed solid-color image for pixel-correctness tests.
 *  Colors are in 0-1 float range (same as GPU API). */
function createGPUSolidInput(
    gpu: GPUContext, w: number, h: number,
    r: number, g: number, b: number, a: number = 1
): NodeOutput {
    const textureId = gpu.createBlankTexture(w, h, r, g, b, a)
    return {
        type: "image",
        handle: {
            id: "gpu-solid-input",
            width: w,
            height: h,
            refCount: 1,
            textureId,
            isGPU: true,
        },
    }
}

type GPUImageOutput = { type: "image"; handle: ImageHandle & { textureId: string } }

/** Fails the test unless `out` is a GPU image, so an executor that regresses to an
 *  error output fails here instead of passing with no assertions. */
function assertGPUImage(out: NodeOutput | undefined, what: string): asserts out is GPUImageOutput {
    if (!out) throw new Error(`expected a GPU image from ${what}, got no output`)
    if (out.type === "error") throw new Error(`expected a GPU image from ${what}, got an error: ${out.message}`)
    if (out.type !== "image") throw new Error(`expected a GPU image from ${what}, got ${out.type}`)
    if (!out.handle.textureId) throw new Error(`expected a GPU image from ${what}, got a CPU image`)
}

/** The textureId of a node execution result (first output port). */
function getResultTextureId(result: { portId: string; output: NodeOutput }[]): string {
    const out = result[0]?.output
    assertGPUImage(out, `port ${result[0]?.portId ?? "(none)"}`)
    return out.handle.textureId
}

// GPU Generator Tests

describeIf(isGPUAvailable(), "GPU generators", () => {
    test("noise: produces valid textureId with correct dimensions", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const params = { ...noiseNode.getDefaultParams(), width: 32, height: 32 }
        const result = await noiseNode.execute(params, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBeDefined()
            expect(result[0].output.handle.textureId!.length).toBeGreaterThan(0)
            expect(result[0].output.handle.width).toBe(32)
            expect(result[0].output.handle.height).toBe(32)
            gpu.releaseTexture(result[0].output.handle.textureId!)
        }
    })

    test("gradient: produces valid textureId with correct dimensions", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const params = { ...gradientNode.getDefaultParams(), width: 32, height: 32 }
        const result = await gradientNode.execute(params, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBeDefined()
            expect(result[0].output.handle.textureId!.length).toBeGreaterThan(0)
            expect(result[0].output.handle.width).toBe(32)
            expect(result[0].output.handle.height).toBe(32)
            gpu.releaseTexture(result[0].output.handle.textureId!)
        }
    })

    test("solidColor: produces valid output", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const result = await solidColorNode.execute(
            { color: "#ff0000", width: 16, height: 16 }, ctx
        )
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(16)
            expect(result[0].output.handle.height).toBe(16)
        }
    })

    test("sdfShape: produces valid textureId", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const params = { ...sdfShapeNode.getDefaultParams(), width: 32, height: 32 }
        const result = await sdfShapeNode.execute(params, ctx)
        // #430 Part 3: out-image + out-distance.
        expect(result.length).toBe(2)
        const imgOut = result.find(r => r.portId === "out-image")
        const distOut = result.find(r => r.portId === "out-distance")
        expect(imgOut).toBeDefined()
        expect(distOut).toBeDefined()
        if (imgOut!.output.type === "image") {
            expect(imgOut!.output.handle.width).toBe(32)
            expect(imgOut!.output.handle.height).toBe(32)
            if (imgOut!.output.handle.textureId) gpu.releaseTexture(imgOut!.output.handle.textureId)
        }
        if (distOut?.output.type === "image" && distOut.output.handle.textureId) {
            gpu.releaseTexture(distOut.output.handle.textureId)
        }
    })

    test("texture dimensions match requested width/height", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const params = { ...noiseNode.getDefaultParams(), width: 64, height: 128 }
        const result = await noiseNode.execute(params, ctx)
        if (!(result[0].output.type === "image" && result[0].output.handle.textureId)) throw new Error("expected an image output with a texture")
        const size = gpu.getTextureSize(result[0].output.handle.textureId)
        expect(size).toBeDefined()
        expect(size!.width).toBe(64)
        expect(size!.height).toBe(128)
        gpu.releaseTexture(result[0].output.handle.textureId)
    })
})

// GPU Filter Tests

describeIf(isGPUAvailable(), "GPU filters", () => {
    test("blur: produces valid output different from input", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 32, 32)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await blurNode.execute({ radius: 5, quality: "medium" }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBeDefined()
            expect(result[0].output.handle.textureId).not.toBe(
                (input as Extract<NodeOutput, { type: "image" }>).handle.textureId
            )
        }
    })

    test("blur radius=0: valid output (no crash)", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await blurNode.execute({ radius: 0, quality: "medium" }, ctx)
        expect(result[0].output.type).toBe("image")
    })

    test("invert RGB: produces valid output", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await invertNode.execute({ channels: "rgb" }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBeDefined()
            expect(result[0].output.handle.textureId!.length).toBeGreaterThan(0)
        }
    })

    test("invert single channel (r): produces valid output", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await invertNode.execute({ channels: "r" }, ctx)
        expect(result[0].output.type).toBe("image")
    })

    test("threshold: produces valid output", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await thresholdNode.execute(
            { threshold: 0.5, smooth: false, smoothness: 0 }, ctx
        )
        expect(result[0].output.type).toBe("image")
    })

    test("threshold smooth mode: produces valid output", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await thresholdNode.execute(
            { threshold: 0.5, smooth: true, smoothness: 0.05 }, ctx
        )
        expect(result[0].output.type).toBe("image")
    })

    test("crop on 64x64: quarter crop outputs 32x32", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 64, 64)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await cropNode.execute(
            { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 }, ctx
        )
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(32)
            expect(result[0].output.handle.height).toBe(32)
        }
    })

    // #1222: edges given as fractions of the size are not exact in float32;
    // the middle 272 x 32 of a 272 x 272 canvas came out 272 x 31.
    test("crop by fractions of the size: the middle 272 x 32 of 272 x 272 is 32 rows, not 31 (#1222)", async () => {
        const gpu = createGPUContext()!
        const input = createGPUInput(gpu, 272, 272)
        const ctx = createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? input : null })
        const sizes: string[] = []
        for (const [top, bottom] of [[120, 152], [100, 199], [0, 27], [17, 72]]) {
            const result = await cropNode.execute({ left: 0, top: top / 272, right: 1, bottom: bottom / 272 }, ctx)
            const out = result[0].output
            sizes.push(out.type === "image" ? `${out.handle.width}x${out.handle.height}` : out.type)
        }
        expect(sizes.join(" ")).toBe("272x32 272x99 272x27 272x55")
    })

    test("crop full region: preserves dimensions", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 64, 64)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await cropNode.execute(
            { left: 0, top: 0, right: 1, bottom: 1 }, ctx
        )
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(64)
            expect(result[0].output.handle.height).toBe(64)
        }
    })
})

// GPU Blend / Composite / Mask Tests

describeIf(isGPUAvailable(), "GPU blend/composite/mask", () => {
    test("blend two textures (normal mode): produces valid output", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUInput(gpu, 32, 32)
        const inputB = createGPUInput(gpu, 32, 32)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "normal", opacity: 0.5 }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBeDefined()
        }
    })

    test("blend (multiply mode): produces valid output", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUInput(gpu, 16, 16)
        const inputB = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "multiply", opacity: 1 }, ctx)
        expect(result[0].output.type).toBe("image")
    })

    test("blend single input: creates owned copy (textureId differs)", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUInput(gpu, 16, 16)
        const inputAHandle = (inputA as Extract<NodeOutput, { type: "image" }>).handle
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-a" ? inputA : null,
        })
        const result = await blendNode.execute(blendNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            expect(result[0].output.handle.textureId).not.toBe(inputAHandle.textureId)
        }
    })

    test("composite two textures: produces valid output", async () => {
        const gpu = createGPUContext()!

        const base = createGPUInput(gpu, 16, 16)
        const layer1 = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-layer1") return base
                if (id === "in-layer2") return layer1
                return null
            },
        })
        const result = await multiBlendNode.execute(multiBlendNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("image")
    })

    test("mask: produces valid output", async () => {
        const gpu = createGPUContext()!

        const image = createGPUInput(gpu, 16, 16)
        const mask = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-image") return image
                if (id === "in-mask") return mask
                return null
            },
        })
        const result = await maskNode.execute({ invert: false }, ctx)
        expect(result[0].output.type).toBe("image")
    })
})

// GPU Image Node Tests

describeIf(isGPUAvailable(), "GPU image nodes", () => {
    test("image node: GPU upstream passthrough returns valid textureId", async () => {
        const gpu = createGPUContext()!

        const upstream = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? upstream : null,
        })
        const result = await imageNode.execute({ assetRef: "" }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBeDefined()
        }
    })

    test("image node: paint canvas texture returned when set in state", async () => {
        const gpu = createGPUContext()!

        // Create a blank texture to simulate paint canvas
        const canvasId = gpu.createBlankTexture(32, 32, 1, 0, 0, 1)
        const stateMap = new Map<string, unknown>()
        stateMap.set("paintCanvasTextureId", canvasId)
        const ctx = createGPUMockContext(gpu, {
            getState: <T,>(key: string): T | undefined => stateMap.get(key) as T | undefined,
            setState: <T,>(key: string, value: T): void => { stateMap.set(key, value) },
        })
        const result = await imageNode.execute({ assetRef: "" }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBe(canvasId)
        }
    })

    // #1364: a path with nothing at it says so, naming the path ("Failed to
    // load image" sent the reader to stderr), and stays a failure for now, so
    // a file that arrives still shows (#936, pipeline-transient-outputs).
    test("image node: a path with no file at it fails naming the path, for now (#1364)", async () => {
        const gpu = createGPUContext()!
        const dir = magerie.fs.processCacheDir("image-no-file-1364")
        expect(dir.length).toBeGreaterThan(0)
        const path = `${dir}/nope.png`
        const out = (await imageNode.execute({ assetRef: path }, createGPUMockContext(gpu)))[0]
        expect(out.output.type === "error" ? out.output.message : out.output.type).toBe(`No file at ${path}`)
        expect(out.transient).toBe(true)
    })

    test("image node: a file that is there but does not decode is not called missing (#1364)", async () => {
        const gpu = createGPUContext()!
        const dir = magerie.fs.processCacheDir("image-no-file-1364")
        const path = `${dir}/half.png`
        expect(magerie.fs.writeFile(path, "not a png yet").ok).toBe(true)
        const out = (await imageNode.execute({ assetRef: path }, createGPUMockContext(gpu)))[0]
        expect(out.output.type === "error" ? out.output.message : out.output.type).not.toContain("No file at")
        expect(out.transient).toBe(true)
    })
})

// GPU Pixel-Correctness Tests
// These tests use GPU texture readback to verify actual pixel values,
// catching shader bugs like the Levels /255 unit mismatch.

describeIf(isGPUAvailable(), "GPU pixel: generators", () => {
    test("createBlankTexture: solid red produces correct pixels", async () => {
        const gpu = createGPUContext()!

        const texId = gpu.createBlankTexture(8, 8, 1, 0, 0, 1)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 0, b: 0, a: 255 })
        gpu.releaseTexture(texId)
    })

    test("createBlankTexture: mid-gray produces ~128 values", async () => {
        const gpu = createGPUContext()!

        const texId = gpu.createBlankTexture(8, 8, 0.5, 0.5, 0.5, 1)
        assertGPUPixel(texId, 4, 4, { r: 128, g: 128, b: 128, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("createBlankTexture: transparent black", async () => {
        const gpu = createGPUContext()!

        const texId = gpu.createBlankTexture(8, 8, 0, 0, 0, 0)
        assertGPUPixel(texId, 0, 0, { r: 0, g: 0, b: 0, a: 0 })
        gpu.releaseTexture(texId)
    })

    test("solidColor node: #ff0000 produces red pixels", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const result = await solidColorNode.execute(
            { color: "#ff0000", width: 8, height: 8 }, ctx
        )
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("solidColor node: #00ff00 produces green pixels", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const result = await solidColorNode.execute(
            { color: "#00ff00", width: 8, height: 8 }, ctx
        )
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 0, g: 255, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: levels", () => {
    test("levels identity: output matches input (catches /255 bug)", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0.5, 0.5, 0.5, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await levelsNode.execute(levelsNode.getDefaultParams(), ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 128, g: 128, b: 128, a: 255 }, 3)
        gpu.releaseTexture(texId)
    })

    test("levels identity on white: output is white", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await levelsNode.execute(levelsNode.getDefaultParams(), ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 255, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("levels identity on black: output is black", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0, 0, 0, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await levelsNode.execute(levelsNode.getDefaultParams(), ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 0, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("levels gamma=2 on mid-gray: pow(0.5, 0.5) ≈ 0.707 → ~180", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0.5, 0.5, 0.5, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        // gamma=2 means invGamma=0.5, so pow(0.5, 0.5) ≈ 0.707 → ~180
        const result = await levelsNode.execute(
            { inputBlack: 0, inputWhite: 1, gamma: 2, outputBlack: 0, outputWhite: 1 }, ctx
        )
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 180, g: 180, b: 180, a: 255 }, 5)
        gpu.releaseTexture(texId)
    })

    test("levels outputBlack=1 outputWhite=1: all white", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0.5, 0.5, 0.5, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await levelsNode.execute(
            { inputBlack: 0, inputWhite: 1, gamma: 1, outputBlack: 1, outputWhite: 1 }, ctx
        )
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 255, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: invert", () => {
    test("invert solid red → cyan (0,255,255)", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await invertNode.execute({ channels: "rgb" }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 0, g: 255, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("invert solid white → black", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await invertNode.execute({ channels: "rgb" }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 0, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("invert double: output matches original", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0.8, 0.3, 0.6, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        // First invert
        const result1 = await invertNode.execute({ channels: "rgb" }, ctx)
        const texId1 = getResultTextureId(result1)
        // Second invert (feed result of first)
        const invertedInput: NodeOutput = {
            type: "image",
            handle: { id: "inv1", width: 8, height: 8, refCount: 1, textureId: texId1, isGPU: true },
        }
        const ctx2 = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? invertedInput : null,
        })
        const result2 = await invertNode.execute({ channels: "rgb" }, ctx2)
        const texId2 = getResultTextureId(result2)
        // 0.8*255=204, 0.3*255=77, 0.6*255=153
        assertGPUPixel(texId2, 4, 4, { r: 204, g: 77, b: 153, a: 255 }, 3)
        gpu.releaseTexture(texId2)
        gpu.releaseTexture(texId1)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: threshold", () => {
    test("threshold 0.5 on white → white", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await thresholdNode.execute(
            { threshold: 0.5, smooth: false, smoothness: 0 }, ctx
        )
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 255, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("threshold 0.5 on black → black", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0, 0, 0, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await thresholdNode.execute(
            { threshold: 0.5, smooth: false, smoothness: 0 }, ctx
        )
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 0, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("threshold 0: all white output", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0.1, 0.1, 0.1, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await thresholdNode.execute(
            { threshold: 0, smooth: false, smoothness: 0 }, ctx
        )
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 255, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: blend", () => {
    test("blend normal opacity=1: output matches B input", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const inputB = createGPUSolidInput(gpu, 8, 8, 0, 0, 1, 1) // blue
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "normal", opacity: 1 }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 0, g: 0, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("blend normal opacity=0: output matches A input", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const inputB = createGPUSolidInput(gpu, 8, 8, 0, 0, 1, 1) // blue
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "normal", opacity: 0 }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("blend multiply: red * white = red", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const inputB = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1) // white
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "multiply", opacity: 1 }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("blend multiply: anything * black = black", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUSolidInput(gpu, 8, 8, 0.8, 0.5, 0.3, 1)
        const inputB = createGPUSolidInput(gpu, 8, 8, 0, 0, 0, 1) // black
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "multiply", opacity: 1 }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 0, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: crop", () => {
    test("crop full [0,0,1,1]: output pixels match input", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 16, 16, 0.6, 0.2, 0.8, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await cropNode.execute(
            { left: 0, top: 0, right: 1, bottom: 1 }, ctx
        )
        const texId = getResultTextureId(result)
        // 0.6*255=153, 0.2*255=51, 0.8*255=204
        assertGPUPixel(texId, 4, 4, { r: 153, g: 51, b: 204, a: 255 }, 3)
        gpu.releaseTexture(texId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: colorAdjust", () => {
    test("colorAdjust identity: output matches input", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0.6, 0.3, 0.8, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await colorAdjustNode.execute(
            colorAdjustNode.getDefaultParams(), ctx
        )
        const texId = getResultTextureId(result)
        // 0.6*255=153, 0.3*255=77, 0.8*255=204
        assertGPUPixel(texId, 4, 4, { r: 153, g: 77, b: 204, a: 255 }, 3)
        gpu.releaseTexture(texId)
    })

    test("colorAdjust saturation=0: grayscale output", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // pure red
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await colorAdjustNode.execute(
            { brightness: 0, contrast: 1, saturation: 0, hue: 0 }, ctx
        )
        const texId = getResultTextureId(result)
        // Desaturated red should produce a gray where R=G=B
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback failed")
        const px = readback.at(4, 4)
        // All channels should be equal (grayscale)
        expect(Math.abs(px.r - px.g)).toBeLessThanOrEqual(2)
        expect(Math.abs(px.r - px.b)).toBeLessThanOrEqual(2)
        // Should not be zero (red has luminance)
        expect(px.r).toBeGreaterThan(20)
        gpu.releaseTexture(texId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: readback infrastructure", () => {
    test("readbackTexture returns correct dimensions", () => {
        const gpu = createGPUContext()!

        const texId = gpu.createBlankTexture(16, 32, 1, 1, 1, 1)
        const readback = readTexture(texId)
        expect(readback.width).toBe(16)
        expect(readback.height).toBe(32)
        expect(readback.data.length).toBe(16 * 32 * 4)
        gpu.releaseTexture(texId)
    })

    test("readbackTexture all pixels consistent for solid color", () => {
        const gpu = createGPUContext()!

        const texId = gpu.createBlankTexture(4, 4, 0, 1, 0, 1) // green
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback of a blank texture failed")
        // Check all 16 pixels are green
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
                const px = readback.at(x, y)
                expect(Math.abs(px.r - 0)).toBeLessThanOrEqual(2)
                expect(Math.abs(px.g - 255)).toBeLessThanOrEqual(2)
                expect(Math.abs(px.b - 0)).toBeLessThanOrEqual(2)
                expect(Math.abs(px.a - 255)).toBeLessThanOrEqual(2)
            }
        }
        gpu.releaseTexture(texId)
    })
})

// GPU Pixel-Correctness: Blur

describeIf(isGPUAvailable(), "GPU pixel: blur", () => {
    test("blur on solid color: output matches input (uniform is blur-invariant)", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 16, 16, 0.7, 0.3, 0.5, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await blurNode.execute({ radius: 5, quality: "high" }, ctx)
        const texId = getResultTextureId(result)
        // Blurring a uniform image produces the same color (center pixel)
        assertGPUPixel(texId, 8, 8, { r: 179, g: 77, b: 128, a: 255 }, 3)
        gpu.releaseTexture(texId)
    })

    test("blur radius=0 on solid color: output matches input exactly", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await blurNode.execute({ radius: 0, quality: "medium" }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })
})

// GPU Pixel-Correctness: Sharpen

describeIf(isGPUAvailable(), "GPU pixel: sharpen", () => {
    test("sharpen produces valid output", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await sharpenNode.execute({ amount: 0.5, radius: 1 }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBeDefined()
            expect(result[0].output.handle.textureId!.length).toBeGreaterThan(0)
        }
    })

    test("sharpen on solid color: output matches input (uniform is sharpen-invariant)", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 16, 16, 0.4, 0.8, 0.2, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await sharpenNode.execute({ amount: 1.0, radius: 2 }, ctx)
        const texId = getResultTextureId(result)
        // Sharpening a uniform image should produce the same color (center)
        assertGPUPixel(texId, 8, 8, { r: 102, g: 204, b: 51, a: 255 }, 3)
        gpu.releaseTexture(texId)
    })

    test("sharpen amount=0: identity (output matches input)", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0.6, 0.1, 0.9, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await sharpenNode.execute({ amount: 0, radius: 1 }, ctx)
        const texId = getResultTextureId(result)
        // 0.6*255=153, 0.1*255=26, 0.9*255=230
        assertGPUPixel(texId, 4, 4, { r: 153, g: 26, b: 230, a: 255 }, 3)
        gpu.releaseTexture(texId)
    })
})

// GPU Pixel-Correctness: Transform

describeIf(isGPUAvailable(), "GPU pixel: transform", () => {
    test("transform produces valid output", async () => {
        const gpu = createGPUContext()!

        const input = createGPUInput(gpu, 16, 16)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await transformNode.execute(transformNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBeDefined()
        }
    })

    test("transform identity: output matches input (default params)", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 0.3, 0.7, 0.5, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await transformNode.execute(transformNode.getDefaultParams(), ctx)
        const texId = getResultTextureId(result)
        // 0.3*255=77, 0.7*255=179, 0.5*255=128
        assertGPUPixel(texId, 4, 4, { r: 77, g: 179, b: 128, a: 255 }, 3)
        gpu.releaseTexture(texId)
    })

    test("transform scale=1 rotation=0 no flip: identity on solid color", async () => {
        const gpu = createGPUContext()!

        const input = createGPUSolidInput(gpu, 8, 8, 1, 1, 0, 1) // yellow
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await transformNode.execute(
            { translateX: 0, translateY: 0, scale: 1, rotation: 0, flipX: false, flipY: false }, ctx
        )
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 255, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })
})

// GPU Pixel-Correctness: Multi-Blend at Normal 100% (Composite's cases;
// Composite was folded into it)

describeIf(isGPUAvailable(), "GPU pixel: multiBlend as composite", () => {
    test("composite opaque base only: output matches base", async () => {
        const gpu = createGPUContext()!

        const base = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-layer1" ? base : null,
        })
        const result = await multiBlendNode.execute(multiBlendNode.getDefaultParams(), ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("composite opaque base + opaque layer: layer covers base", async () => {
        const gpu = createGPUContext()!

        const base = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const layer1 = createGPUSolidInput(gpu, 8, 8, 0, 0, 1, 1) // blue opaque
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-layer1") return base
                if (id === "in-layer2") return layer1
                return null
            },
        })
        const result = await multiBlendNode.execute(multiBlendNode.getDefaultParams(), ctx)
        const texId = getResultTextureId(result)
        // Opaque blue over anything = blue
        assertGPUPixel(texId, 4, 4, { r: 0, g: 0, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("composite base + transparent layer: base shows through", async () => {
        const gpu = createGPUContext()!

        const base = createGPUSolidInput(gpu, 8, 8, 0, 1, 0, 1) // green opaque
        const layer1 = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 0) // red fully transparent
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-layer1") return base
                if (id === "in-layer2") return layer1
                return null
            },
        })
        const result = await multiBlendNode.execute(multiBlendNode.getDefaultParams(), ctx)
        const texId = getResultTextureId(result)
        // Transparent overlay doesn't affect base
        assertGPUPixel(texId, 4, 4, { r: 0, g: 255, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })
})

// GPU Pixel-Correctness: Mask

describeIf(isGPUAvailable(), "GPU pixel: mask", () => {
    test("mask with white mask: image fully visible (alpha=255)", async () => {
        const gpu = createGPUContext()!

        const image = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const mask = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1)  // white mask
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-image") return image
                if (id === "in-mask") return mask
                return null
            },
        })
        const result = await maskNode.execute({ invert: false }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 255, g: 0, b: 0, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("mask with black mask: image fully transparent (alpha≈0)", async () => {
        const gpu = createGPUContext()!

        const image = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const mask = createGPUSolidInput(gpu, 8, 8, 0, 0, 0, 1)  // black mask
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-image") return image
                if (id === "in-mask") return mask
                return null
            },
        })
        const result = await maskNode.execute({ invert: false }, ctx)
        const texId = getResultTextureId(result)
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback failed")
        const px = readback.at(4, 4)
        // Black mask → alpha should be 0 (fully transparent)
        expect(px.a).toBeLessThanOrEqual(2)
        gpu.releaseTexture(texId)
    })

    test("mask with white mask + invert: image fully transparent", async () => {
        const gpu = createGPUContext()!

        const image = createGPUSolidInput(gpu, 8, 8, 0, 1, 0, 1) // green
        const mask = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1)  // white mask
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-image") return image
                if (id === "in-mask") return mask
                return null
            },
        })
        const result = await maskNode.execute({ invert: true }, ctx)
        const texId = getResultTextureId(result)
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback failed")
        const px = readback.at(4, 4)
        // Inverted white mask → alpha should be 0
        expect(px.a).toBeLessThanOrEqual(2)
        gpu.releaseTexture(texId)
    })

    test("mask no mask input: passes through image content", async () => {
        const gpu = createGPUContext()!

        const image = createGPUSolidInput(gpu, 8, 8, 0, 0, 1, 1) // blue
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? image : null,
        })
        const result = await maskNode.execute({ invert: false }, ctx)
        const texId = getResultTextureId(result)
        assertGPUPixel(texId, 4, 4, { r: 0, g: 0, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })
})

// GPU Pixel-Correctness: Gradient

describeIf(isGPUAvailable(), "GPU pixel: gradient", () => {
    test("gradient black-to-white linear: left edge dark, right edge bright", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const result = await gradientNode.execute({
            type: "linear",
            colors: [{ position: 0, color: "#000000" }, { position: 1, color: "#ffffff" }],
            angle: 0,
            width: 32,
            height: 8,
        }, ctx)
        const texId = getResultTextureId(result)
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback failed")
        const leftPx = readback.at(1, 4)
        const rightPx = readback.at(30, 4)
        // Left edge should be dark
        expect(leftPx.r).toBeLessThan(40)
        // Right edge should be bright
        expect(rightPx.r).toBeGreaterThan(215)
        // Gradient should go from dark to light
        expect(rightPx.r).toBeGreaterThan(leftPx.r)
        gpu.releaseTexture(texId)
    })

    test("gradient same start/end color: uniform output (solid fill)", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const result = await gradientNode.execute({
            type: "linear",
            colors: [{ position: 0, color: "#ff8800" }, { position: 1, color: "#ff8800" }],
            angle: 0,
            width: 8,
            height: 8,
        }, ctx)
        const texId = getResultTextureId(result)
        // Same color everywhere → uniform
        assertGPUPixel(texId, 0, 0, { r: 255, g: 136, b: 0, a: 255 }, 3)
        assertGPUPixel(texId, 7, 7, { r: 255, g: 136, b: 0, a: 255 }, 3)
        gpu.releaseTexture(texId)
    })
})

// GPU Pixel-Correctness: Noise

describeIf(isGPUAvailable(), "GPU pixel: noise", () => {
    test("noise with fixed seed: output is not all black", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const result = await noiseNode.execute({
            ...noiseNode.getDefaultParams(),
            width: 16, height: 16, seed: 42,
        }, ctx)
        const texId = getResultTextureId(result)
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback failed")
        // Check that not all pixels are black (noise should have variation)
        let hasNonZero = false
        for (let i = 0; i < readback.data.length; i += 4) {
            if (readback.data[i] > 5 || readback.data[i + 1] > 5 || readback.data[i + 2] > 5) {
                hasNonZero = true
                break
            }
        }
        expect(hasNonZero).toBe(true)
        gpu.releaseTexture(texId)
    })

    test("noise output has pixel variation (not all same value)", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const result = await noiseNode.execute({
            ...noiseNode.getDefaultParams(),
            type: "perlin", width: 16, height: 16, seed: 7,
        }, ctx)
        const texId = getResultTextureId(result)
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback failed")
        // Collect unique pixel values to verify noise has variation
        const firstR = readback.data[0]
        let hasDifferent = false
        for (let i = 4; i < readback.data.length; i += 4) {
            if (Math.abs(readback.data[i] - firstR) > 3) {
                hasDifferent = true
                break
            }
        }
        expect(hasDifferent).toBe(true)
        gpu.releaseTexture(texId)
    })
})

// GPU Pixel-Correctness: SDF Shape

describeIf(isGPUAvailable(), "GPU pixel: sdfShape", () => {
    test("sdfShape circle: center is fill color, corner is bg color", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const params = {
            ...sdfShapeNode.getDefaultParams(),
            width: 32, height: 32,
            shape: "circle",
            size: 0.8,
            fillColor: "#ff0000",       // red fill
            edgeColor: "#ff0000",       // red edge (same as fill)
            backgroundColor: "#0000ff", // blue background
        }
        const result = await sdfShapeNode.execute(params, ctx)
        const imgOut = result.find(r => r.portId === "out-image")
        if (!(imgOut && imgOut.output.type === "image" && imgOut.output.handle.textureId)) throw new Error("expected an image output with a texture")
        const texId = imgOut.output.handle.textureId
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback failed")
        // Center should be fill color (red)
        const center = readback.at(16, 16)
        expect(center.r).toBeGreaterThan(200)
        expect(center.b).toBeLessThan(55)
        // Corner should be bg color (blue)
        const corner = readback.at(0, 0)
        expect(corner.b).toBeGreaterThan(200)
        expect(corner.r).toBeLessThan(55)
    })

    test("sdfShape image output: center brighter than corner", async () => {
        const gpu = createGPUContext()!

        const ctx = createGPUMockContext(gpu)
        const params = {
            ...sdfShapeNode.getDefaultParams(),
            width: 32, height: 32,
            shape: "circle",
            size: 0.8,
            fillColor: "#ffffff",
            backgroundColor: "#000000",
        }
        const result = await sdfShapeNode.execute(params, ctx)
        const imgOut = result.find(r => r.portId === "out-image")
        if (!(imgOut && imgOut.output.type === "image" && imgOut.output.handle.textureId)) throw new Error("expected an image output with a texture")
        const texId = imgOut.output.handle.textureId
        const readback = readTexture(texId)
        if (!readback) throw new Error("readback failed")
        const center = readback.at(16, 16)
        const corner = readback.at(0, 0)
        expect(corner.r).not.toBe(center.r)
    })
})

// GPU Pixel-Correctness: Blend modes (screen, overlay, add, subtract)

describeIf(isGPUAvailable(), "GPU pixel: blend modes extended", () => {
    test("blend screen: white screen anything = white", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUSolidInput(gpu, 8, 8, 0.5, 0.3, 0.7, 1)
        const inputB = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1) // white
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "screen", opacity: 1 }, ctx)
        const texId = getResultTextureId(result)
        // screen(A, white) = 1 - (1-A)*(1-1) = 1 - 0 = 1 = white
        assertGPUPixel(texId, 4, 4, { r: 255, g: 255, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("blend add: red + blue = magenta", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const inputB = createGPUSolidInput(gpu, 8, 8, 0, 0, 1, 1) // blue
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "add", opacity: 1 }, ctx)
        const texId = getResultTextureId(result)
        // add(red, blue) = (1+0, 0+0, 0+1) clamped = (1, 0, 1) = magenta
        assertGPUPixel(texId, 4, 4, { r: 255, g: 0, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("blend subtract: white - red = cyan", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1) // white
        const inputB = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // red
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "subtract", opacity: 1 }, ctx)
        const texId = getResultTextureId(result)
        // subtract(white, red) = (1-1, 1-0, 1-0) = (0, 1, 1) = cyan
        assertGPUPixel(texId, 4, 4, { r: 0, g: 255, b: 255, a: 255 }, 2)
        gpu.releaseTexture(texId)
    })

    test("blend overlay: mid-gray overlay with mid-gray = mid-gray", async () => {
        const gpu = createGPUContext()!

        const inputA = createGPUSolidInput(gpu, 8, 8, 0.5, 0.5, 0.5, 1)
        const inputB = createGPUSolidInput(gpu, 8, 8, 0.5, 0.5, 0.5, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-a") return inputA
                if (id === "in-b") return inputB
                return null
            },
        })
        const result = await blendNode.execute({ mode: "overlay", opacity: 1 }, ctx)
        const texId = getResultTextureId(result)
        // overlay(0.5, 0.5): since A=0.5, we use 2*0.5*0.5 = 0.5 → ~128
        assertGPUPixel(texId, 4, 4, { r: 128, g: 128, b: 128, a: 255 }, 5)
        gpu.releaseTexture(texId)
    })
})

// GPU: Channel Split & Merge

describeIf(isGPUAvailable(), "GPU pixel: channelSplit", () => {
    test("splits red image into R=white, G=black, B=black channels", async () => {
        const gpu = createGPUContext()!
        const input = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // pure red
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await channelSplitNode.execute({}, ctx)

        expect(result.length).toBe(4)
        for (const output of result) {
            expect(output.output.type).toBe("image")
        }

        // R channel should be white (255)
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            assertGPUPixel(result[0].output.handle.textureId, 4, 4, { r: 255, g: 255, b: 255, a: 255 }, 2)
        }
        // G channel should be black (0)
        if (result[1].output.type === "image" && result[1].output.handle.textureId) {
            assertGPUPixel(result[1].output.handle.textureId, 4, 4, { r: 0, g: 0, b: 0, a: 255 }, 2)
        }
        // B channel should be black (0)
        if (result[2].output.type === "image" && result[2].output.handle.textureId) {
            assertGPUPixel(result[2].output.handle.textureId, 4, 4, { r: 0, g: 0, b: 0, a: 255 }, 2)
        }

        // Clean up
        for (const output of result) {
            if (output.output.type === "image" && output.output.handle.textureId) {
                gpu.releaseTexture(output.output.handle.textureId)
            }
        }
    })

    test("split preserves alpha channel", async () => {
        const gpu = createGPUContext()!
        const input = createGPUSolidInput(gpu, 8, 8, 0.5, 0.5, 0.5, 0.5) // 50% transparent gray
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await channelSplitNode.execute({}, ctx)

        // A channel should be ~128 (0.5 * 255)
        if (!(result[3].output.type === "image" && result[3].output.handle.textureId)) throw new Error("expected an image output with a texture")
        assertGPUPixel(result[3].output.handle.textureId, 4, 4, { r: 128, g: 128, b: 128, a: 255 }, 5)

        for (const output of result) {
            if (output.output.type === "image" && output.output.handle.textureId) {
                gpu.releaseTexture(output.output.handle.textureId)
            }
        }
    })
})

describeIf(isGPUAvailable(), "GPU pixel: channelMerge", () => {
    test("merges separate channel textures into combined image", async () => {
        const gpu = createGPUContext()!

        // Create individual channel textures (grayscale values)
        const rTex = createGPUSolidInput(gpu, 8, 8, 1, 1, 1, 1)   // R = 255
        const gTex = createGPUSolidInput(gpu, 8, 8, 0.5, 0.5, 0.5, 1)  // G = 128
        const bTex = createGPUSolidInput(gpu, 8, 8, 0, 0, 0, 1)   // B = 0

        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-r") return rTex
                if (id === "in-g") return gTex
                if (id === "in-b") return bTex
                return null
            },
        })
        const result = await channelMergeNode.execute({}, ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(8)
            expect(result[0].output.handle.height).toBe(8)
            expect(result[0].output.handle.isGPU).toBe(true)
            if (result[0].output.handle.textureId) {
                gpu.releaseTexture(result[0].output.handle.textureId)
            }
        }
    })

    // The node's README says so. Luma would read green as 150 and red as 76 (#1529).
    test("reads the red value of a color input; an open A is opaque", async () => {
        const gpu = createGPUContext()!
        const inputs: Record<string, NodeOutput> = {
            "in-r": createGPUSolidInput(gpu, 8, 8, 0, 1, 0, 1),
            "in-g": createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1),
        }
        const ctx = createGPUMockContext(gpu, { getInput: (id: string) => inputs[id] ?? null })
        const result = await channelMergeNode.execute({}, ctx)

        const { output } = result[0]
        if (output.type !== "image" || !output.handle.isGPU) throw new Error("expected a GPU image")
        const texId = output.handle.textureId
        assertGPUPixel(texId, 4, 4, { r: 0, g: 255, b: 0, a: 255 })
        gpu.releaseTexture(texId)
    })
})

// GPU: Gradient Map

describeIf(isGPUAvailable(), "GPU pixel: gradientMap", () => {
    test("black-to-white gradient map preserves grayscale input", async () => {
        const gpu = createGPUContext()!
        const input = createGPUSolidInput(gpu, 8, 8, 0.5, 0.5, 0.5, 1) // mid-gray
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await gradientMapNode.execute(gradientMapNode.getDefaultParams(), ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            const texId = result[0].output.handle.textureId
            // Default gradient: black→white, so mid-gray input → mid-gray output
            assertGPUPixel(texId, 4, 4, { r: 128, g: 128, b: 128, a: 255 }, 10)
            gpu.releaseTexture(texId)
        }
    })

    test("gradient map output has correct dimensions", async () => {
        const gpu = createGPUContext()!
        const input = createGPUSolidInput(gpu, 32, 16, 0.5, 0.5, 0.5, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await gradientMapNode.execute(gradientMapNode.getDefaultParams(), ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(32)
            expect(result[0].output.handle.height).toBe(16)
            if (result[0].output.handle.textureId) {
                gpu.releaseTexture(result[0].output.handle.textureId)
            }
        }
    })
})

// GPU: Tile

describeIf(isGPUAvailable(), "GPU pixel: tile", () => {
    test("tile produces valid output texture", async () => {
        const gpu = createGPUContext()!
        const input = createGPUSolidInput(gpu, 16, 16, 1, 0, 0, 1) // red
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await tileNode.execute(tileNode.getDefaultParams(), ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(16)
            expect(result[0].output.handle.height).toBe(16)
            expect(result[0].output.handle.isGPU).toBe(true)
            if (result[0].output.handle.textureId) {
                // Tiled red should still be red everywhere
                assertGPUPixel(result[0].output.handle.textureId, 4, 4, { r: 255, g: 0, b: 0, a: 255 }, 2)
                gpu.releaseTexture(result[0].output.handle.textureId)
            }
        }
    })
})

// GPU: HSL Adjust

describeIf(isGPUAvailable(), "GPU pixel: hslAdjust", () => {
    test("identity params produce unchanged output", async () => {
        const gpu = createGPUContext()!
        const input = createGPUSolidInput(gpu, 8, 8, 0.5, 0.3, 0.7, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await hslAdjustNode.execute(hslAdjustNode.getDefaultParams(), ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            const texId = result[0].output.handle.textureId
            // Default params are all zero → output should match input
            assertGPUPixel(texId, 4, 4, { r: 128, g: 77, b: 179, a: 255 }, 3)
            gpu.releaseTexture(texId)
        }
    })

    test("full desaturation produces valid output", async () => {
        const gpu = createGPUContext()!
        const input = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // pure red
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await hslAdjustNode.execute({
            hue: 0, saturation: -1, lightness: 0,
            targetHue: 0, targetRange: 180, targetFalloff: 0.5,
        }, ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.isGPU).toBe(true)
            expect(result[0].output.handle.width).toBe(8)
            expect(result[0].output.handle.height).toBe(8)
            const texId = result[0].output.handle.textureId
            // Verify readback works — desaturated red should be grayscale
            const pixels = readTexture(texId)
            if (pixels) {
                // R, G, B channels should be approximately equal (grayscale)
                expect(Math.abs(pixels.data[0] - pixels.data[1])).toBeLessThan(10)
                expect(Math.abs(pixels.data[1] - pixels.data[2])).toBeLessThan(10)
            }
            gpu.releaseTexture(texId)
        }
    })
})

// GPU: Warp

describeIf(isGPUAvailable(), "GPU pixel: warp", () => {
    test("warp with both inputs produces valid output", async () => {
        const gpu = createGPUContext()!
        const source = createGPUSolidInput(gpu, 16, 16, 1, 0, 0, 1) // red
        // Neutral displacement (0.5 = no offset)
        const displacement = createGPUSolidInput(gpu, 16, 16, 0.5, 0.5, 0, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-image") return source
                if (id === "in-displacement") return displacement
                return null
            },
        })
        const result = await warpNode.execute({ strength: 10 }, ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.isGPU).toBe(true)
            expect(result[0].output.handle.width).toBe(16)
            expect(result[0].output.handle.height).toBe(16)
            if (result[0].output.handle.textureId) {
                // Neutral displacement should preserve the original color
                assertGPUPixel(result[0].output.handle.textureId, 8, 8, { r: 255, g: 0, b: 0, a: 255 }, 5)
                gpu.releaseTexture(result[0].output.handle.textureId)
            }
        }
    })

    test("zero strength warp preserves image", async () => {
        const gpu = createGPUContext()!
        const source = createGPUSolidInput(gpu, 8, 8, 0, 1, 0, 1) // green
        const displacement = createGPUSolidInput(gpu, 8, 8, 1, 0, 0, 1) // extreme displacement
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => {
                if (id === "in-image") return source
                if (id === "in-displacement") return displacement
                return null
            },
        })
        const result = await warpNode.execute({ strength: 0 }, ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            // Zero strength should preserve original
            assertGPUPixel(result[0].output.handle.textureId, 4, 4, { r: 0, g: 255, b: 0, a: 255 }, 5)
            gpu.releaseTexture(result[0].output.handle.textureId)
        }
    })
})

// GPU pixel: distance + bevel (JFA-based, shared via _jfaDistance)

/** Build a GPU mask: left half (x < w/2) black (BG), right half white (FG). */
function createSplitMask(gpu: GPUContext, w: number, h: number): NodeOutput {
    const bytes = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            const v = x < w / 2 ? 0 : 255
            bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
        }
    }
    const textureId = gpu.createTextureFromRGBA(bytes, w, h)
    return {
        type: "image",
        handle: { id: "split-mask", width: w, height: h, refCount: 1, textureId, isGPU: true },
    }
}

describeIf(isGPUAvailable(), "GPU pixel: distance (JFA)", () => {
    test("inside mode: BG pixels output 0, FG pixels near edge ramp upward", async () => {
        const gpu = createGPUContext()!
        const w = 32, h = 16
        const input = createSplitMask(gpu, w, h)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await distanceNode.execute(
            { threshold: 0.5, maxDistance: 8, mode: "inside" }, ctx,
        )
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            const texId = result[0].output.handle.textureId
            // BG pixel (x=4): interior seed, distance 0 -> 0.
            assertGPUPixel(texId, 4, 8, { r: 0, g: 0, b: 0 }, 4)
            // FG pixel right at the edge (x=16): #430 AEDT places the seed on the
            // sub-pixel iso-line (x=15.5), so the distance is ~0.5px, not the old
            // integer 1px -> 0.5/8 ~ 0.0625 -> ~16 (was 32).
            assertGPUPixel(texId, 16, 8, { r: 16, g: 16, b: 16 }, 6)
            // FG pixel further inside (x=24): dist ~8.5, clamped to 1.0 -> 255.
            assertGPUPixel(texId, 24, 8, { r: 255, g: 255, b: 255 }, 4)
            gpu.releaseTexture(texId)
        }
        if (input.type === "image" && input.handle.textureId) {
            gpu.releaseTexture(input.handle.textureId)
        }
    })

    test("outside mode: FG pixels output 0, BG pixels carry distance-from-edge", async () => {
        const gpu = createGPUContext()!
        const w = 32, h = 16
        const input = createSplitMask(gpu, w, h)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await distanceNode.execute(
            { threshold: 0.5, maxDistance: 8, mode: "outside" }, ctx,
        )
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            const texId = result[0].output.handle.textureId
            // FG pixel (x=24): interior seed, distance 0 -> 0.
            assertGPUPixel(texId, 24, 8, { r: 0, g: 0, b: 0 }, 4)
            // BG pixel right at edge (x=15): #430 AEDT seed on the iso-line
            // (x=15.5), so ~0.5px -> ~16 (was the integer 1px -> 32).
            assertGPUPixel(texId, 15, 8, { r: 16, g: 16, b: 16 }, 6)
            // BG pixel further out (x=4): dist ~11.5, clamped to 1.0 -> 255.
            assertGPUPixel(texId, 4, 8, { r: 255, g: 255, b: 255 }, 4)
            gpu.releaseTexture(texId)
        }
        if (input.type === "image" && input.handle.textureId) {
            gpu.releaseTexture(input.handle.textureId)
        }
    })

    test("inside mode + all-foreground input: invalid sentinel -> all white", async () => {
        const gpu = createGPUContext()!
        const input = createGPUSolidInput(gpu, 16, 16, 1, 1, 1, 1)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await distanceNode.execute(
            { threshold: 0.5, maxDistance: 8, mode: "inside" }, ctx,
        )
        if (!(result[0].output.type === "image" && result[0].output.handle.textureId)) throw new Error("expected an image output with a texture")
        assertGPUPixel(result[0].output.handle.textureId, 8, 8, { r: 255, g: 255, b: 255 }, 2)
        gpu.releaseTexture(result[0].output.handle.textureId)
        if (input.type === "image" && input.handle.textureId) {
            gpu.releaseTexture(input.handle.textureId)
        }
    })
})

describeIf(isGPUAvailable(), "GPU pixel: floodFill (CCL)", () => {
    test("1024² with a ~150 px-radius disc converges: every disc pixel one colour, BG transparent", async () => {
        // Realistic-scale exercise of the CCL iteration cap (K = min(maxDim, 256)).
        // A round component of radius 150 px = diameter 300; the iteration cap at 256
        // covers compact components up to ~256 across, so this disc converges to one
        // canonical label (its pixels share an RGB key).
        const gpu = createGPUContext()!
        const w = 1024, h = 1024
        const bytes = new Uint8Array(w * h * 4)
        const cx = 512, cy = 512, r = 150
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const inside = (x - cx) * (x - cx) + (y - cy) * (y - cy) < r * r
                const i = (y * w + x) * 4
                const v = inside ? 255 : 0
                bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
            }
        }
        const textureId = gpu.createTextureFromRGBA(bytes, w, h)
        const input: NodeOutput = {
            type: "image",
            handle: { id: "big-blob", width: w, height: h, refCount: 1, textureId, isGPU: true },
        }
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await floodFillNode.execute({ threshold: 0.5, seed: 42, connectivity: "8" }, ctx)
        if (!(result[0].output.type === "image" && result[0].output.handle.textureId)) throw new Error("expected an image output with a texture")
        const tex = result[0].output.handle.textureId
        const rb = magerie.gpu.readbackTexture(tex)!
        const pick = (x: number, y: number) => {
            const i = (y * w + x) * 4
            return rb.data[i] << 16 | rb.data[i + 1] << 8 | rb.data[i + 2]
        }
        // Two sample points inside the disc, well-separated. After CCL, they share a colour.
        const a = pick(cx - 100, cy)
        const b = pick(cx + 100, cy)
        expect(a).toBe(b)
        // Disc pixels are opaque; BG pixels are transparent.
        expect(rb.data[(cy * w + cx) * 4 + 3]).toBe(255)
        expect(rb.data[0 + 3]).toBe(0)
        gpu.releaseTexture(tex)
        gpu.releaseTexture(textureId)
    })

    test("two disjoint blobs get distinct non-zero colours; BG is transparent", async () => {
        const gpu = createGPUContext()!
        const w = 16, h = 8
        // Two 3x3 FG blobs separated by a 4-pixel BG gap horizontally.
        // Layout (1 = FG, 0 = BG):
        //   . . F F F . . . . F F F . . . .  (rows 2-4)
        const bytes = new Uint8Array(w * h * 4)
        const set = (x: number, y: number, v: number) => {
            const i = (y * w + x) * 4
            bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
        }
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) set(x, y, 0)
        for (let y = 2; y <= 4; y++) {
            for (let x = 2; x <= 4; x++) set(x, y, 255)
            for (let x = 9; x <= 11; x++) set(x, y, 255)
        }
        const textureId = gpu.createTextureFromRGBA(bytes, w, h)
        const input: NodeOutput = {
            type: "image",
            handle: { id: "blob-mask", width: w, height: h, refCount: 1, textureId, isGPU: true },
        }
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await floodFillNode.execute(
            { threshold: 0.5, seed: 42, connectivity: "8" }, ctx,
        )
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            const tex = result[0].output.handle.textureId
            const rb = magerie.gpu.readbackTexture(tex)!
            const pix = (x: number, y: number) => {
                const i = (y * w + x) * 4
                return { r: rb.data[i], g: rb.data[i + 1], b: rb.data[i + 2], a: rb.data[i + 3] }
            }
            // BG pixel is fully transparent.
            expect(pix(0, 0).a).toBe(0)
            // FG pixels in left blob share one colour.
            const leftA = pix(2, 2), leftB = pix(4, 4)
            expect(leftA.a).toBe(255)
            expect(leftA.r).toBe(leftB.r)
            expect(leftA.g).toBe(leftB.g)
            expect(leftA.b).toBe(leftB.b)
            // FG pixels in right blob share one colour, distinct from left.
            const rightA = pix(9, 2), rightB = pix(11, 4)
            expect(rightA.a).toBe(255)
            expect(rightA.r).toBe(rightB.r)
            // Cross-blob colours differ on at least one channel.
            const sameLeftRight = leftA.r === rightA.r && leftA.g === rightA.g && leftA.b === rightA.b
            expect(sameLeftRight).toBe(false)
            gpu.releaseTexture(tex)
        }
        gpu.releaseTexture(textureId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: floodFillToPosition (lookup)", () => {
    test("single-component centroid: every FG pixel carries the component's mean position", async () => {
        const gpu = createGPUContext()!
        const w = 8, h = 8
        // One 4x4 FG block top-left (component spans rows 0-3, cols 0-3).
        // Centroid x = (0+1+2+3)/4 = 1.5; normalized to (w-1) = 7: 1.5/7 ≈ 0.214 → ~55.
        // Centroid y = same: ~55.
        // Build a FloodFill-style input: all FG pixels share one RGB key.
        const bytes = new Uint8Array(w * h * 4)
        const keyR = 200, keyG = 100, keyB = 50
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4
                if (y < 4 && x < 4) {
                    bytes[i] = keyR; bytes[i + 1] = keyG; bytes[i + 2] = keyB; bytes[i + 3] = 255
                } else {
                    bytes[i] = 0; bytes[i + 1] = 0; bytes[i + 2] = 0; bytes[i + 3] = 0
                }
            }
        }
        const textureId = gpu.createTextureFromRGBA(bytes, w, h)
        const input: NodeOutput = {
            type: "image",
            handle: { id: "src", width: w, height: h, refCount: 1, textureId, isGPU: true },
        }
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await floodFillToPositionNode.execute({}, ctx)
        if (!(result[0].output.type === "image" && result[0].output.handle.textureId)) throw new Error("expected an image output with a texture")
        const tex = result[0].output.handle.textureId
        const expected = Math.round((1.5 / 7) * 255)
        assertGPUPixel(tex, 0, 0, { r: expected, g: expected, b: 0, a: 255 }, 2)
        assertGPUPixel(tex, 3, 3, { r: expected, g: expected, b: 0, a: 255 }, 2)
        // BG pixel is transparent.
        assertGPUPixel(tex, 6, 6, { r: 0, g: 0, b: 0, a: 0 }, 2)
        gpu.releaseTexture(tex)
        gpu.releaseTexture(textureId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: floodFillToBBoxSize (lookup)", () => {
    test("2x2 blob in 4x4 -> width=height=0.5 (->128)", async () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        const bytes = new Uint8Array(w * h * 4)
        const keyR = 50, keyG = 75, keyB = 100
        for (let y = 0; y < 2; y++) {
            for (let x = 0; x < 2; x++) {
                const i = (y * w + x) * 4
                bytes[i] = keyR; bytes[i + 1] = keyG; bytes[i + 2] = keyB; bytes[i + 3] = 255
            }
        }
        const textureId = gpu.createTextureFromRGBA(bytes, w, h)
        const input: NodeOutput = {
            type: "image",
            handle: { id: "src", width: w, height: h, refCount: 1, textureId, isGPU: true },
        }
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await floodFillToBBoxSizeNode.execute({}, ctx)
        if (!(result[0].output.type === "image" && result[0].output.handle.textureId)) throw new Error("expected an image output with a texture")
        const tex = result[0].output.handle.textureId
        const expected = Math.round(0.5 * 255)
        assertGPUPixel(tex, 0, 0, { r: expected, g: expected, b: 0, a: 255 }, 2)
        assertGPUPixel(tex, 1, 1, { r: expected, g: expected, b: 0, a: 255 }, 2)
        // BG pixel is transparent.
        assertGPUPixel(tex, 3, 3, { r: 0, g: 0, b: 0, a: 0 }, 2)
        gpu.releaseTexture(tex)
        gpu.releaseTexture(textureId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: floodFillToGradient (lookup)", () => {
    test("gradient runs from 0 at one bbox corner to 1 at the opposite corner", async () => {
        const gpu = createGPUContext()!
        const w = 8, h = 8
        // Single 6x6 FG block from (1,1) to (6,6).
        const bytes = new Uint8Array(w * h * 4)
        const keyR = 123, keyG = 45, keyB = 78
        for (let y = 1; y <= 6; y++) {
            for (let x = 1; x <= 6; x++) {
                const i = (y * w + x) * 4
                bytes[i] = keyR; bytes[i + 1] = keyG; bytes[i + 2] = keyB; bytes[i + 3] = 255
            }
        }
        const textureId = gpu.createTextureFromRGBA(bytes, w, h)
        const input: NodeOutput = {
            type: "image",
            handle: { id: "src", width: w, height: h, refCount: 1, textureId, isGPU: true },
        }
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await floodFillToGradientNode.execute({ seed: 42 }, ctx)
        if (!(result[0].output.type === "image" && result[0].output.handle.textureId)) throw new Error("expected an image output with a texture")
        const tex = result[0].output.handle.textureId
        const rb = magerie.gpu.readbackTexture(tex)!
        // Collect FG pixels' values; they should span 0..255 (with the projection covering the full bbox).
        let minV = 255, maxV = 0
        for (let y = 1; y <= 6; y++) {
            for (let x = 1; x <= 6; x++) {
                const v = rb.data[(y * w + x) * 4]
                if (v < minV) minV = v
                if (v > maxV) maxV = v
            }
        }
        // Across a 6x6 block with a random angle, we expect a meaningful span.
        expect(maxV - minV).toBeGreaterThan(100)
        // BG pixel transparent.
        assertGPUPixel(tex, 0, 0, { r: 0, g: 0, b: 0, a: 0 }, 2)
        gpu.releaseTexture(tex)
        gpu.releaseTexture(textureId)
    })
})

describeIf(isGPUAvailable(), "GPU pixel: bevel (JFA)", () => {
    test("BG = 0, FG ramp from 0 to 1 over `distance` pixels", async () => {
        const gpu = createGPUContext()!
        const w = 32, h = 16
        const input = createSplitMask(gpu, w, h)
        const ctx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? input : null,
        })
        const result = await bevelNode.execute(
            { distance: 4, threshold: 0.5 }, ctx,
        )
        if (!(result[0].output.type === "image" && result[0].output.handle.textureId)) throw new Error("expected an image output with a texture")
        const texId = result[0].output.handle.textureId
        // BG pixel: interior seed, dist 0 -> 0.
        assertGPUPixel(texId, 4, 8, { r: 0, g: 0, b: 0 }, 2)
        // FG just past the edge (x=16): #430 AEDT seed on the iso-line (x=15.5)
        // -> ~0.5px -> 0.5/4 = 0.125 -> ~32 (was the integer 1px -> 64).
        assertGPUPixel(texId, 16, 8, { r: 32, g: 32, b: 32 }, 8)
        // FG deeper (x=22, dist ~6.5): clamps to 1.0 -> 255.
        assertGPUPixel(texId, 22, 8, { r: 255, g: 255, b: 255 }, 2)
        gpu.releaseTexture(texId)
        if (input.type === "image" && input.handle.textureId) {
            gpu.releaseTexture(input.handle.textureId)
        }
    })
})

// #430: an anti-aliased CIRCLE. The straight split-mask above can't expose seed
// chatter (a grid-aligned edge has a degenerate staircase); a curved edge does.
function createAACircle(gpu: GPUContext, w: number, h: number, cx: number, cy: number, r: number, aa = 1.5): NodeOutput {
    const bytes = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy))
            const cov = Math.max(0, Math.min(1, 0.5 + (r - d) / aa))   // smooth AA edge
            const v = Math.round(cov * 255)
            const i = (y * w + x) * 4
            bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
        }
    }
    const textureId = gpu.createTextureFromRGBA(bytes, w, h)
    return { type: "image", handle: { id: "aa-circle", width: w, height: h, refCount: 1, textureId, isGPU: true } }
}

// Tangential scan just inside the top apex: along it the distance-to-edge varies
// only with the arc's gentle curvature, so a smooth field steps by ~1-2/px. The
// pre-#430 integer-seed staircase produced radial fins = periodic spikes there.
function maxTangentialDelta(gpu: GPUContext, texId: string, w: number, cx: number, apexY: number, half = 24): number {
    const rb = gpu.readbackTexture(texId)!
    const vals: number[] = []
    for (let x = cx - half; x <= cx + half; x++) vals.push(rb.data[(apexY * w + x) * 4])
    let maxDelta = 0
    for (let i = 1; i < vals.length; i++) maxDelta = Math.max(maxDelta, Math.abs(vals[i] - vals[i - 1]))
    return maxDelta
}

describeIf(isGPUAvailable(), "GPU pixel: AEDT curved-edge smoothness (#430)", () => {
    const W = 256, H = 256, CX = 128, CY = 128, R = 100

    test("bevel of a curved edge has no radial fins at the apex", async () => {
        const gpu = createGPUContext()!
        const input = createAACircle(gpu, W, H, CX, CY, R)
        const ctx = createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? input : null })
        const result = await bevelNode.execute({ distance: 40, threshold: 0.5 }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            const texId = result[0].output.handle.textureId
            const delta = maxTangentialDelta(gpu, texId, W, CX, CY - R + 8)
            expect(delta).toBeLessThan(8)   // smooth; the fin staircase spiked far higher
            gpu.releaseTexture(texId)
        }
        if (input.type === "image" && input.handle.textureId) gpu.releaseTexture(input.handle.textureId)
    })

    test("distance (inside) of a curved edge is smooth at the apex", async () => {
        const gpu = createGPUContext()!
        const input = createAACircle(gpu, W, H, CX, CY, R)
        const ctx = createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? input : null })
        const result = await distanceNode.execute({ threshold: 0.5, maxDistance: 40, mode: "inside" }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            const texId = result[0].output.handle.textureId
            const delta = maxTangentialDelta(gpu, texId, W, CX, CY - R + 8)
            expect(delta).toBeLessThan(8)
            gpu.releaseTexture(texId)
        }
        if (input.type === "image" && input.handle.textureId) gpu.releaseTexture(input.handle.textureId)
    })

    test("bevel smoothing param (#430 Part 2) produces a valid, still-smooth height", async () => {
        const gpu = createGPUContext()!
        const input = createAACircle(gpu, W, H, CX, CY, R)
        const ctx = createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? input : null })
        const result = await bevelNode.execute({ distance: 40, threshold: 0.5, smoothing: 6 }, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image" && result[0].output.handle.textureId) {
            const texId = result[0].output.handle.textureId
            const rb = gpu.readbackTexture(texId)!
            // Interior is high (near white), apex ramp is present, and smooth.
            expect(rb.data[(CY * W + CX) * 4]).toBeGreaterThan(200)     // centre = deep interior -> ~white
            expect(maxTangentialDelta(gpu, texId, W, CX, CY - R + 8)).toBeLessThan(8)
            gpu.releaseTexture(texId)
        }
        if (input.type === "image" && input.handle.textureId) gpu.releaseTexture(input.handle.textureId)
    })

    // #430 Part 4: bevel HEIGHT is clean (pins above), but NormalMap's raw 3x3
    // Sobel amplifies sub-quantum height ripple into visible normal fins under
    // specular. The default Gaussian-regularized derivative removes it. Uses the
    // REAL sdfShape executor (smoothstep AA), per the round-2 measurement.
    test("SDF -> bevel(smoothing 0) -> normalMap: default smoothing removes the fin ripple in the normal", async () => {
        const gpu = createGPUContext()!
        // A large, low-curvature circle (like the user's 2048 ring) so a tangential
        // apex scan sees fin ripple, not the arc's legitimate normal rotation.
        const DIM = 512, C = 256
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 0.8, width: DIM, height: DIM,
              fillColor: "#ffffff", backgroundColor: "#000000" },
            createGPUMockContext(gpu),
        )
        const sdfImg = sdf.find(o => o.portId === "out-image")?.output
        expect(sdfImg?.type).toBe("image")
        assertGPUImage(sdfImg, "sdfImg")
        const bevel = await bevelNode.execute(
            { distance: 40, threshold: 0.5, smoothing: 0 },
            createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? sdfImg : null }),
        )
        const bevelImg = bevel[0].output
        expect(bevelImg.type).toBe("image")
        assertGPUImage(bevelImg, "bevelImg")

        // Mid-LINEAR-ramp row at the apex column: edge (first bevel > 10) + half the
        // 40px inset. There the profile slope is constant, so a smooth field is flat
        // tangentially and any adjacent-x jump is fin ripple - not the sharp edge or
        // the ramp->interior curvature.
        const brb = gpu.readbackTexture(bevelImg.handle.textureId)!
        let edgeY = 0
        for (let y = 4; y < C; y++) { if (brb.data[(y * DIM + C) * 4] > 10) { edgeY = y; break } }
        const midY = edgeY + 20

        const normalRipple = async (smoothRadius: number): Promise<number> => {
            const nm = await normalMapNode.execute(
                { strength: 5, flipY: false, smoothRadius },
                createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? bevelImg : null }),
            )
            const out = nm[0].output
            assertGPUImage(out, "out")
            const rb = gpu.readbackTexture(out.handle.textureId)!
            let maxDelta = 0
            for (let y = midY - 2; y <= midY + 2; y++) {
                for (let x = C - 8; x <= C + 8; x++) {
                    for (const c of [0, 1]) {
                        maxDelta = Math.max(maxDelta, Math.abs(rb.data[(y * DIM + x) * 4 + c] - rb.data[(y * DIM + x - 1) * 4 + c]))
                    }
                }
            }
            gpu.releaseTexture(out.handle.textureId)
            return maxDelta
        }
        const rawDelta = await normalRipple(0)      // raw Sobel: fins amplified
        const defaultDelta = await normalRipple(4)  // node default: fins gone (clean)
        const fullyClean = await normalRipple(6)    // dial higher -> the strict floor
        // Edge present + raw ripples (guards a trivial pass); the default pre-smooth
        // collapses it toward the readback-quantization floor (~2); a higher radius
        // reaches the < 3 target. (raw ~10, default ~3, r6 ~2 in-session.)
        expect(rawDelta).toBeGreaterThan(5)
        expect(defaultDelta).toBeLessThan(4)
        expect(defaultDelta).toBeLessThan(rawDelta * 0.6)
        expect(fullyClean).toBeLessThan(3)
    })

    test("normalMap smoothRadius=0 is the raw Sobel (differs from a smoothed pass)", async () => {
        const gpu = createGPUContext()!
        const input = createAACircle(gpu, W, H, CX, CY, R)
        const ctx = () => createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? input : null })
        const raw = await normalMapNode.execute({ strength: 5, flipY: false, smoothRadius: 0 }, ctx())
        const smooth = await normalMapNode.execute({ strength: 5, flipY: false, smoothRadius: 4 }, ctx())
        if (!(raw[0].output.type === "image" && smooth[0].output.type === "image"
            && raw[0].output.handle.textureId && smooth[0].output.handle.textureId)) throw new Error("expected two image outputs with textures")
        const rraw = gpu.readbackTexture(raw[0].output.handle.textureId)!
        const rsm = gpu.readbackTexture(smooth[0].output.handle.textureId)!
        let maxDiff = 0
        for (let i = 0; i < rraw.data.length; i++) maxDiff = Math.max(maxDiff, Math.abs(rraw.data[i] - rsm.data[i]))
        expect(maxDiff).toBeGreaterThan(2)   // smoothRadius has a real effect
        gpu.releaseTexture(raw[0].output.handle.textureId)
        gpu.releaseTexture(smooth[0].output.handle.textureId)
        if (input.type === "image" && input.handle.textureId) gpu.releaseTexture(input.handle.textureId)
    })
})

describeIf(isGPUAvailable(), "Bevel out-normal (#430 Part 5)", () => {
    test("packs like normalMap on a straight edge (flat = up; ramp tilts the same way)", async () => {
        const gpu = createGPUContext()!
        const input = createSplitMask(gpu, 32, 16)   // BG left, FG right, edge at x=16
        const bevel = await bevelNode.execute(
            { distance: 8, threshold: 0.5, normalIntensity: 1 },
            createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? input : null }),
        )
        const normalOut = bevel.find(o => o.portId === "out-normal")?.output
        const heightOut = bevel.find(o => o.portId === "out-image")?.output
        expect(normalOut?.type).toBe("image")
        expect(heightOut?.type).toBe("image")
        assertGPUImage(normalOut, "normalOut")
        assertGPUImage(heightOut, "heightOut")
        // normalMap the bevel HEIGHT (raw Sobel) as the packing reference.
        const nm = await normalMapNode.execute(
            { strength: 5, flipY: false, smoothRadius: 0 },
            createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? heightOut : null }),
        )
        const nmOut = nm[0].output
        assertGPUImage(nmOut, "nmOut")
        const bn = gpu.readbackTexture(normalOut.handle.textureId)!
        const mn = gpu.readbackTexture(nmOut.handle.textureId)!
        const at = (rb: { data: Uint8Array | Uint8ClampedArray }, x: number, y: number, c: number) => rb.data[(y * 32 + x) * 4 + c]
        // Flat background: normal points up -> packed (128,128,255).
        expect(Math.abs(at(bn, 4, 8, 0) - 128)).toBeLessThan(3)
        expect(Math.abs(at(bn, 4, 8, 1) - 128)).toBeLessThan(3)
        expect(at(bn, 4, 8, 2)).toBeGreaterThan(250)
        // FG ramp (x=18, just inside the edge): both tilt LEFT (R < 128), same convention.
        expect(at(bn, 18, 8, 0)).toBeLessThan(124)
        expect(at(mn, 18, 8, 0)).toBeLessThan(124)
        // A vertical edge has no Y tilt: G ~ 128 in both.
        expect(Math.abs(at(bn, 18, 8, 1) - 128)).toBeLessThan(6)
        expect(at(bn, 18, 8, 2)).toBeGreaterThan(200)   // Z stays positive
        gpu.releaseTexture(normalOut.handle.textureId)
        gpu.releaseTexture(heightOut.handle.textureId)
        gpu.releaseTexture(nmOut.handle.textureId)
        if (input.type === "image" && input.handle.textureId) gpu.releaseTexture(input.handle.textureId)
    })
})

// #430 round 4: the honest instrument is the NORMAL R-channel tangential scan at
// the apex - the earlier glint-reversal pin was blind (the glint saturates at 255,
// so a reversal check passes while combing is rampant). The raw out-normal is a
// Voronoi sawtooth (nearest-seed direction jumps at cell boundaries); the Part-5b
// 2px direction regularization must bring the R maxDelta to <= 3.
function bevelNormalApexMaxDelta(
    gpu: ReturnType<typeof createGPUContext>, normalTexId: string, heightTexId: string, DIM: number, C: number, depths: number[],
): number {
    const hb = gpu!.readbackTexture(heightTexId)!
    let edgeY = 0
    for (let y = 4; y < C; y++) { if (hb.data[(y * DIM + C) * 4] > 10) { edgeY = y; break } }
    const nb = gpu!.readbackTexture(normalTexId)!
    let maxDelta = 0
    for (const depth of depths) {
        const y = edgeY + depth
        for (let x = C - 40; x <= C + 40; x++) {
            maxDelta = Math.max(maxDelta, Math.abs(nb.data[(y * DIM + x) * 4] - nb.data[(y * DIM + x - 1) * 4]))
        }
    }
    return maxDelta
}

// The ring fixtures below ask for Angle 90 at Rotation 180: the arc over the
// top that the default Angle 270 drew before #719 made Angle the sweep.
describeIf(isGPUAvailable(), "bevel out-normal combing (#430 Part 5b)", () => {
    test("SDF ring apex NORMAL R maxDelta <= 3 at depths 4/10/16 (regularized direction field)", async () => {
        const gpu = createGPUContext()!
        const DIM = 1024, C = 512
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "ring", angle: 90, rotation: 180, thickness: 0.08, size: 0.9, width: DIM, height: DIM,
              fillColor: "#ffffff", backgroundColor: "#000000" },
            createGPUMockContext(gpu),
        )
        const mask = sdf.find(o => o.portId === "out-image")?.output
        expect(mask?.type).toBe("image")
        assertGPUImage(mask, "mask")
        const bevel = await bevelNode.execute(
            { distance: 20, threshold: 0.5, normalIntensity: 0.6, smoothing: 0 },
            createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? mask : null }),
        )
        const height = bevel.find(o => o.portId === "out-image")?.output
        const normal = bevel.find(o => o.portId === "out-normal")?.output
        assertGPUImage(height, "height")
        assertGPUImage(normal, "normal")
        const maxDelta = bevelNormalApexMaxDelta(gpu, normal.handle.textureId, height.handle.textureId, DIM, C, [4, 10, 16])
        gpu.releaseTexture(height.handle.textureId)
        gpu.releaseTexture(normal.handle.textureId)
        if (mask.type === "image" && mask.handle.textureId) gpu.releaseTexture(mask.handle.textureId)
        // Raw out-normal is a Voronoi sawtooth (measured R maxDelta 35-57); the 5px
        // direction regularization collapses it to a smooth field.
        expect(maxDelta).toBeLessThanOrEqual(3)
    })
})

describeIf(isGPUAvailable(), "bevel in-distance gold path (#430 Part 3)", () => {
    test("SDF out-distance -> bevel(in-distance): NORMAL maxDelta <= 2 + height matches mask path", async () => {
        const gpu = createGPUContext()!
        const DIM = 1024, C = 512
        const params = { ...sdfShapeNode.getDefaultParams(), shape: "ring", angle: 90, rotation: 180, thickness: 0.08, size: 0.9, width: DIM, height: DIM,
            fillColor: "#ffffff", backgroundColor: "#000000" }
        const sdf = await sdfShapeNode.execute(params, createGPUMockContext(gpu))
        const distOut = sdf.find(o => o.portId === "out-distance")?.output
        const maskOut = sdf.find(o => o.portId === "out-image")?.output
        expect(distOut?.type).toBe("image")
        assertGPUImage(distOut, "distOut")
        const gold = await bevelNode.execute(
            { distance: 20, threshold: 0.5, normalIntensity: 0.6, smoothing: 0 },
            createGPUMockContext(gpu, { getInput: (id: string) => id === "in-distance" ? distOut : null }),
        )
        const goldHeight = gold.find(o => o.portId === "out-image")?.output
        const goldNormal = gold.find(o => o.portId === "out-normal")?.output
        assertGPUImage(goldHeight, "goldHeight")
        assertGPUImage(goldNormal, "goldNormal")
        const normalDelta = bevelNormalApexMaxDelta(gpu, goldNormal.handle.textureId, goldHeight.handle.textureId, DIM, C, [4, 10, 16])

        // Height parity with the raster mask path, mid-ramp at the apex.
        let heightDiff = -1
        if (maskOut?.type === "image" && maskOut.handle.textureId) {
            const maskBevel = await bevelNode.execute(
                { distance: 20, threshold: 0.5, normalIntensity: 0.6, smoothing: 0 },
                createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? maskOut : null }),
            )
            const maskHeight = maskBevel.find(o => o.portId === "out-image")?.output
            const maskNormal = maskBevel.find(o => o.portId === "out-normal")?.output
            if (maskHeight?.type === "image" && maskHeight.handle.textureId) {
                const gh = gpu.readbackTexture(goldHeight.handle.textureId)!
                const mh = gpu.readbackTexture(maskHeight.handle.textureId)!
                let edgeY = 0
                for (let y = 4; y < C; y++) { if (gh.data[(y * DIM + C) * 4] > 10) { edgeY = y; break } }
                heightDiff = Math.abs(gh.data[((edgeY + 10) * DIM + C) * 4] - mh.data[((edgeY + 10) * DIM + C) * 4])
                gpu.releaseTexture(maskHeight.handle.textureId)
            }
            if (maskNormal?.type === "image" && maskNormal.handle.textureId) gpu.releaseTexture(maskNormal.handle.textureId)
            if (maskOut.handle.textureId) gpu.releaseTexture(maskOut.handle.textureId)
        }
        gpu.releaseTexture(goldHeight.handle.textureId)
        gpu.releaseTexture(goldNormal.handle.textureId)
        if (distOut.handle.textureId) gpu.releaseTexture(distOut.handle.textureId)
        // The smooth analytic field gives a seed-noise-free normal (central diffs),
        // and the height matches the raster mask path (same clamp(d/distance) profile).
        expect(normalDelta).toBeLessThanOrEqual(2)
        expect(heightDiff).toBeGreaterThanOrEqual(0)   // parity measured
        expect(heightDiff).toBeLessThan(12)
    })
})

describeIf(isGPUAvailable(), "sdfShape alpha (#427 Phase 2)", () => {
    const base = (over: Record<string, unknown>) => ({
        ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 1.0, edgeBand: 0,
        width: 64, height: 64, fillColor: "#ffffff", backgroundColor: "#000000", ...over,
    })

    test("Transparent BG makes the background alpha 0, the shape stays opaque", async () => {
        const gpu = createGPUContext()!
        const sdf = await sdfShapeNode.execute(base({ transparentBackground: true }), createGPUMockContext(gpu))
        const img = sdf.find(o => o.portId === "out-image")?.output
        const dist = sdf.find(o => o.portId === "out-distance")?.output
        assertGPUImage(img, "img")
        const rb = gpu.readbackTexture(img.handle.textureId)!
        expect(rb.data[(0 * 64 + 0) * 4 + 3]).toBe(0)              // corner (bg) transparent
        expect(rb.data[(32 * 64 + 32) * 4 + 3]).toBeGreaterThan(250)  // center (fill) opaque
        gpu.releaseTexture(img.handle.textureId)
        if (dist?.type === "image" && dist.handle.textureId) gpu.releaseTexture(dist.handle.textureId)
    })

    test("an 8-digit hex fill alpha is honored (premultiplied)", async () => {
        const gpu = createGPUContext()!
        const sdf = await sdfShapeNode.execute(base({ fillColor: "#ffffff80" }), createGPUMockContext(gpu))
        const img = sdf.find(o => o.portId === "out-image")?.output
        const dist = sdf.find(o => o.portId === "out-distance")?.output
        assertGPUImage(img, "img")
        const rb = gpu.readbackTexture(img.handle.textureId)!
        expect(Math.abs(rb.data[(32 * 64 + 32) * 4 + 3] - 128)).toBeLessThanOrEqual(4)   // center alpha ~0x80
        gpu.releaseTexture(img.handle.textureId)
        if (dist?.type === "image" && dist.handle.textureId) gpu.releaseTexture(dist.handle.textureId)
    })

    test("a transparent background leaves the SOLID bevel mask unchanged (edge AA shifts by premultiply)", async () => {
        const gpu = createGPUContext()!
        const bevelHeight = async (transparent: boolean): Promise<Uint8Array | Uint8ClampedArray> => {
            const sdf = await sdfShapeNode.execute(base({ transparentBackground: transparent }), createGPUMockContext(gpu))
            const img = sdf.find(o => o.portId === "out-image")?.output
            const dist = sdf.find(o => o.portId === "out-distance")?.output
            if (dist?.type === "image" && dist.handle.textureId) gpu.releaseTexture(dist.handle.textureId)
            assertGPUImage(img, "img")
            const bevel = await bevelNode.execute(
                { distance: 10, threshold: 0.5, normalIntensity: 1, smoothing: 0 },
                createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? img : null }),
            )
            gpu.releaseTexture(img.handle.textureId)
            const h = bevel.find(o => o.portId === "out-image")?.output
            const n = bevel.find(o => o.portId === "out-normal")?.output
            if (n?.type === "image" && n.handle.textureId) gpu.releaseTexture(n.handle.textureId)
            assertGPUImage(h, "h")
            const data = gpu.readbackTexture(h.handle.textureId)!.data.slice()
            gpu.releaseTexture(h.handle.textureId)
            return data
        }
        const opaque = await bevelHeight(false)
        const transparent = await bevelHeight(true)
        // Solid background (luma 0 for both transparent-black and opaque-black) gives an
        // identical bevel height. NOTE: the anti-aliased EDGE differs slightly because
        // premultiply darkens the transparent fringe (its luma drops), nudging the 0.5
        // threshold crossing - exactly why the gold path (out-distance) + Alpha Merge
        // exist for a clean silhouette. So we pin the deep background, not the edge.
        for (const p of [0, (5 * 64 + 5) * 4, (60 * 64 + 60) * 4]) {
            expect(transparent[p]).toBe(opaque[p])
        }
    })
})

describeIf(isGPUAvailable(), "Bevel profile control (#436 follow-up)", () => {
    const DIM = 256, C = 128
    const img = (o: { portId: string; output: unknown }[], port: string) => {
        const x = o.find(e => e.portId === port)?.output as { type: string; handle?: { textureId?: string } } | undefined
        return x?.type === "image" && x.handle?.textureId ? x.handle.textureId : undefined
    }
    const ctx = (gpu: GPUContext, inputs: Record<string, unknown>) =>
        createMockContext({ nodeId: "b", getInput: (id: string) => (inputs[id] as never) ?? null, outputSize: { width: DIM, height: DIM },
            getState: () => undefined, setState: () => {}, gpu })
    const circleDist = async (gpu: GPUContext) => {
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 0.7, width: DIM, height: DIM,
              fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#000000" } as never, ctx(gpu, {}))
        return { dist: img(sdf, "out-distance"), height: undefined as string | undefined, imgId: img(sdf, "out-image") }
    }

    test("linear profile == the pre-profile default (byte-identical back-compat)", async () => {
        const gpu = createGPUContext()!
        const { dist } = await circleDist(gpu)
        if (!dist) { expect(false).toBe(true); return }
        const distIn = { type: "image", handle: { id: "d", width: DIM, height: DIM, refCount: 1, textureId: dist, isGPU: true } }
        const runLinear = await bevelNode.execute({ ...bevelNode.getDefaultParams(), distance: 60, profile: "linear" } as never, ctx(gpu, { "in-distance": distIn }))
        const runDefault = await bevelNode.execute({ distance: 60, threshold: 0.5, smoothing: 0, normalIntensity: 1 } as never, ctx(gpu, { "in-distance": distIn }))
        const a = gpu.readbackTexture(img(runLinear, "out-image")!)!, b = gpu.readbackTexture(img(runDefault, "out-image")!)!
        const an = gpu.readbackTexture(img(runLinear, "out-normal")!)!, bn = gpu.readbackTexture(img(runDefault, "out-normal")!)!
        let hMax = 0, nMax = 0
        for (let i = 0; i < a.data.length; i++) { hMax = Math.max(hMax, Math.abs(a.data[i] - b.data[i])); nMax = Math.max(nMax, Math.abs(an.data[i] - bn.data[i])) }
        expect(hMax).toBe(0)   // linear height byte-identical to omitting the param
        expect(nMax).toBe(0)   // linear normal byte-identical
    })

    test("rounded (sphere) profile holds a tighter/cleaner glossy specular than the Curves->NormalMap path", async () => {
        const gpu = createGPUContext()!
        const { dist } = await circleDist(gpu)
        if (!dist) { expect(false).toBe(true); return }
        const distIn = { type: "image", handle: { id: "d", width: DIM, height: DIM, refCount: 1, textureId: dist, isGPU: true } }
        // Local roughness of the normal map in the apex window - the #436 pinwheel
        // shows up as high pixel-to-pixel variation; a smooth analytic sphere is flat.
        const apexRoughness = (texId: string): number => {
            const rb = gpu.readbackTexture(texId)!.data
            let sum = 0, n = 0
            for (let y = C - 12; y <= C + 12; y++) for (let x = C - 12; x < C + 12; x++) {
                const i = (y * DIM + x) * 4, r = (y * DIM + (x + 1)) * 4
                sum += Math.abs(rb[i] - rb[r]) + Math.abs(rb[i + 1] - rb[r + 1]); n++
            }
            return sum / n
        }
        // Rounded analytic normal (the fix).
        const rounded = await bevelNode.execute({ ...bevelNode.getDefaultParams(), distance: 90, normalIntensity: 3 / 90, profile: "rounded" } as never, ctx(gpu, { "in-distance": distIn }))
        // The #436 clunky path: linear bevel height -> Curves dome -> NormalMap (Sobel).
        const linHeight = img(await bevelNode.execute({ ...bevelNode.getDefaultParams(), distance: 90, profile: "linear" } as never, ctx(gpu, { "in-distance": distIn })), "out-image")!
        const heightIn = { type: "image", handle: { id: "h", width: DIM, height: DIM, refCount: 1, textureId: linHeight, isGPU: true } }
        const curved = img(await curvesNode.execute({ channel: "rgb", preset: "linear", points: "[[0,0],[0.25,0.5],[0.5,0.72],[0.75,0.88],[1,1]]" } as never, ctx(gpu, { "in-image": heightIn })), "out-image")!
        const curvedIn = { type: "image", handle: { id: "cv", width: DIM, height: DIM, refCount: 1, textureId: curved, isGPU: true } }
        const sobelNormal = img(await normalMapNode.execute({ strength: 3, flipY: false, smoothRadius: 4 } as never, ctx(gpu, { "in-image": curvedIn })), "out-image")!

        const roughRounded = apexRoughness(img(rounded, "out-normal")!)
        const roughCurves = apexRoughness(sobelNormal)
        // The analytic sphere normal is SMOOTH at the apex; the Sobel-of-Curves path
        // carries the #436 pinwheel (high local variation).
        expect(roughRounded).toBeLessThan(roughCurves)

        // And the rounded normal at the apex points ~straight up (packed ~0.5,0.5,>0.9).
        const nrb = gpu.readbackTexture(img(rounded, "out-normal")!)!
        const ai = (C * DIM + C) * 4
        expect(nrb.data[ai + 2] / 255).toBeGreaterThan(0.9)   // N.z ~1 at the dome top
    })
})

describeIf(isGPUAvailable(), "GradientMap alphaFromInput (#436 follow-up)", () => {
    const DIM = 128, C = 64
    const ctxG = (gpu: GPUContext, inputs: Record<string, unknown>) =>
        createMockContext({ nodeId: "g", getInput: (id: string) => (inputs[id] as never) ?? null, outputSize: { width: DIM, height: DIM },
            getState: () => undefined, setState: () => {}, gpu })
    const imG = (o: { portId: string; output: unknown }[]) => {
        const x = o.find(e => e.portId === "out-image")?.output as { type: string; handle?: { textureId?: string } } | undefined
        return x?.type === "image" && x.handle?.textureId ? x.handle.textureId : undefined
    }
    test("luma keys the ramp foot transparent (kills the flood); off stays opaque", async () => {
        const gpu = createGPUContext()!
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 0.5, width: DIM, height: DIM,
              fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#000000" } as never, ctxG(gpu, {}))
        const disc = { type: "image", handle: { id: "d", width: DIM, height: DIM, refCount: 1, textureId: imG(sdf), isGPU: true } }
        const ramp = [{ position: 0, color: "#204080" }, { position: 1, color: "#ffcc40" }]
        const off = await gradientMapNode.execute({ colors: ramp, alphaFromInput: "off" } as never, ctxG(gpu, { "in-image": disc }))
        const lum = await gradientMapNode.execute({ colors: ramp, alphaFromInput: "luma" } as never, ctxG(gpu, { "in-image": disc }))
        const offRb = gpu.readbackTexture(imG(off)!)!, lumRb = gpu.readbackTexture(imG(lum)!)!
        const cornerA = (d: Uint8Array | Uint8ClampedArray) => d[(3 * DIM + 3) * 4 + 3]
        const centerA = (d: Uint8Array | Uint8ClampedArray) => d[(C * DIM + C) * 4 + 3]
        expect(cornerA(offRb.data)).toBe(255)          // off: ramp floods the whole canvas, opaque
        expect(cornerA(lumRb.data)).toBe(0)            // luma: outside the disc (luma 0) -> transparent
        expect(centerA(lumRb.data)).toBeGreaterThan(200)   // inside the disc stays opaque
        // RGB unchanged by the alpha keying (center still the ramp's high color).
        expect(lumRb.data[(C * DIM + C) * 4]).toBe(offRb.data[(C * DIM + C) * 4])
        // PREMULTIPLIED foot: alpha 0 must carry rgb 0. The pipeline composites
        // premultiplied, so a straight (ramp-low-colour, 0) pixel bled the ramp's
        // foot through Blend normal as a flood (the fire fixture's dark-red
        // matte). Liveness: the off path proves the foot colour is non-zero.
        expect(offRb.data[(3 * DIM + 3) * 4]).toBeGreaterThan(0)
        expect(lumRb.data[(3 * DIM + 3) * 4]).toBe(0)
        expect(lumRb.data[(3 * DIM + 3) * 4 + 2]).toBe(0)
    })
})

// A wire into Size arrives as the param (the native merge, port review B7).
describeIf(isGPUAvailable(), "sdfShape Size honors parametric shapes (#436 follow-up)", () => {
    const DIM = 256, C = 128
    const halfExtent = async (gpu: GPUContext, shape: string, size: number) => {
        const ctx = createMockContext({ nodeId: "s", outputSize: { width: DIM, height: DIM }, getState: () => undefined, setState: () => {}, gpu })
        const res = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape, size, shapeWidth: 1, shapeHeight: 1, width: DIM, height: DIM,
              fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#000000" } as never, ctx)
        const t = (res.find(o => o.portId === "out-image")?.output as { handle?: { textureId?: string } })?.handle?.textureId
        const rb = gpu.readbackTexture(t!)!
        let left = -1, right = -1
        for (let x = 0; x < DIM; x++) { if (rb.data[(C * DIM + x) * 4] > 128) { if (left < 0) left = x; right = x } }
        gpu.releaseTexture(t!)
        return left < 0 ? 0 : (right - left) / 2
    }
    for (const shape of ["box", "roundedBox", "ellipse"]) {
        test(`${shape}: Size scales the extent linearly (was a silent no-op)`, async () => {
            const gpu = createGPUContext()!
            const small = await halfExtent(gpu, shape, 0.4)
            const big = await halfExtent(gpu, shape, 1.2)
            expect(small).toBeGreaterThan(5)
            expect(big / small).toBeGreaterThan(2.4)    // 3x size -> ~3x extent
            expect(big / small).toBeLessThan(3.6)        // linear, NOT squared (would be ~9x if double-applied)
        })
    }
})

describeIf(isGPUAvailable(), "Inner Shadow / Inner Glow (#436 follow-up)", () => {
    const DIM = 256, C = 128
    const im = (o: { portId: string; output: unknown }[], port = "out-image") => {
        const x = o.find(e => e.portId === port)?.output as { type: string; handle?: { textureId?: string } } | undefined
        return x?.type === "image" && x.handle?.textureId ? x.handle.textureId : undefined
    }
    const ctx = (gpu: GPUContext, inputs: Record<string, unknown>) =>
        createMockContext({ nodeId: "ie", getInput: (id: string) => (inputs[id] as never) ?? null, outputSize: { width: DIM, height: DIM },
            getState: () => undefined, setState: () => {}, gpu })
    const grayDisc = async (gpu: GPUContext) => {
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 0.75, width: DIM, height: DIM,
              fillColor: "#606060", edgeColor: "#606060", backgroundColor: "#00000000", transparentBackground: true } as never, ctx(gpu, {}))
        const t = im(sdf)
        return t ? { type: "image", handle: { id: "disc", width: DIM, height: DIM, refCount: 1, textureId: t, isGPU: true } } : null
    }
    // Find the disc's right edge on the centre row, then a point `inset` px inside it.
    const rimX = (data: Uint8Array | Uint8ClampedArray, inset: number) => {
        let edge = C
        for (let x = C; x < DIM; x++) { if (data[(C * DIM + x) * 4 + 3] < 128) { edge = x; break } }
        return edge - inset
    }

    test("inner shadow darkens the rim INSIDE the edge, not the centre (kills the #436 trap)", async () => {
        const gpu = createGPUContext()!
        const disc = await grayDisc(gpu)
        if (!disc) { expect(false).toBe(true); return }
        const out = await innerShadowNode.execute(
            { ...innerShadowNode.getDefaultParams(), blur: 14, opacity: 1, color: "#000000", offsetX: 0, offsetY: 0, choke: 0 } as never,
            ctx(gpu, { "in-image": disc }))
        const rb = gpu.readbackTexture(im(out)!)!
        const center = rb.data[(C * DIM + C) * 4]
        const rim = rb.data[(C * DIM + rimX(rb.data, 5)) * 4]
        expect(center).toBeGreaterThan(88)          // centre keeps the gray (~96), NOT darkened
        expect(rim).toBeLessThan(center - 12)        // rim darkened by the inner shadow
        expect(rb.data[(C * DIM + C) * 4 + 3]).toBe(255)   // alpha preserved inside
        expect(rb.data[3]).toBe(0)                   // corner stays transparent (clipped to shape)
    })

    test("inner glow brightens the rim (additive)", async () => {
        const gpu = createGPUContext()!
        const disc = await grayDisc(gpu)
        if (!disc) { expect(false).toBe(true); return }
        const out = await innerGlowNode.execute(
            { ...innerGlowNode.getDefaultParams(), blur: 14, opacity: 1, color: "#ffffff", offsetX: 0, offsetY: 0, choke: 0 } as never,
            ctx(gpu, { "in-image": disc }))
        const rb = gpu.readbackTexture(im(out)!)!
        const center = rb.data[(C * DIM + C) * 4]
        const rim = rb.data[(C * DIM + rimX(rb.data, 5)) * 4]
        expect(rim).toBeGreaterThan(center + 12)     // rim brightened by the inner glow
    })

    // #1231: Shadow Only (and Glow Only) wrote the colour straight, rgb = col
    // at a near-zero alpha, into the premultiplied pipeline, so a Composite
    // added the whole colour to every layer under it: red turned yellow.
    for (const [label, node, only] of [["Inner Shadow, Shadow Only", innerShadowNode, "shadowOnly"], ["Inner Glow, Glow Only", innerGlowNode, "glowOnly"]] as const) {
        test(`${label} over a red base: the base shows unchanged where the effect is not, and the rim takes the colour (#1231)`, async () => {
            const gpu = createGPUContext()!
            const disc = await grayDisc(gpu)
            if (!disc) { expect(false).toBe(true); return }
            const fx = await (node.execute as (p: unknown, c: unknown) => Promise<{ portId: string; output: unknown }[]>)(
                { ...node.getDefaultParams(), blur: 16, opacity: 0.55, color: "#ffc860", offsetX: 0, offsetY: 0, choke: 0, [only]: true },
                ctx(gpu, { "in-image": disc }))
            const base = createGPUSolidInput(gpu, DIM, DIM, 1, 0, 0, 1)
            const out = await multiBlendNode.execute(multiBlendNode.getDefaultParams(),
                ctx(gpu, { "in-layer1": base, "in-layer2": { type: "image", handle: { id: "fx", width: DIM, height: DIM, refCount: 1, textureId: im(fx)!, isGPU: true } } }))
            const rb = gpu.readbackTexture(im(out)!)!
            const discRb = gpu.readbackTexture((disc.handle as { textureId: string }).textureId)!
            const px = (x: number) => Array.from(rb.data.slice((C * DIM + x) * 4, (C * DIM + x) * 4 + 4)).join(",")
            // The disc's middle, far from its rim, and a corner off the disc: red.
            expect(px(C)).toBe("255,0,0,255")
            expect(px(2)).toBe("255,0,0,255")
            // Inside the rim: between red and #ffc860, never past either.
            const rim = (C * DIM + rimX(discRb.data, 3)) * 4
            expect(rb.data[rim]).toBe(255)
            expect(rb.data[rim + 1]).toBeGreaterThan(10)
            expect(rb.data[rim + 1]).toBeLessThan(200)
            expect(rb.data[rim + 2]).toBeLessThan(rb.data[rim + 1])
        })
    }
})

describeIf(isGPUAvailable(), "native ops preserve 16F precision (#429)", () => {
    test("Levels + Blur keep a sub-quantum 16F ramp alive when chained", () => {
        const gpu = createGPUContext()!
        const W = 256, H = 4
        // A 16F ramp spanning 0.5 .. 0.504 - the whole span is under one 8-bit quantum
        // (1/256), so an 8-bit intermediate would crush it flat.
        const RAMP_MSL = `#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(texture2d<float, access::read> inTex [[texture(0)]], texture2d<float, access::write> outTex [[texture(2)]], constant float4& p [[buffer(0)]], uint2 gid [[thread_position_in_grid]]) {
    uint w = outTex.get_width(); if (gid.x >= w) return;
    float v = 0.5 + (float(gid.x) / float(w)) * 0.004;
    outTex.write(float4(v, v, v, 1.0), gid);
}`
        const RAMP_HLSL = `Texture2D<float4> inTex : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 p; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h; outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float v = 0.5 + (float(gid.x) / float(w)) * 0.004;
    outTex[gid.xy] = float4(v, v, v, 1.0);
}`
        const RAMP = isWindowsPlatform() ? RAMP_HLSL : RAMP_MSL
        const seed = gpu.createBlankTexture(W, H, 0, 0, 0, 1)
        const ramp16 = gpu.compileAndRunShader(RAMP, seed, W, H, 0, 0, 0, 0, undefined, undefined, 1 /* RGBA16F */)
        if (!ramp16?.textureId) { expect(false).toBe(true); return }
        // Chain an identity op, then amplify the 0.004 window to 0-1. If the identity op
        // kept 16F, the sub-quantum ramp survives and amplifies to a smooth full ramp;
        // if it re-quantized to 8-bit, the ramp is crushed flat and amplifies to nothing.
        const distinctAfter = (chainedId: string): number => {
            const amp = gpu.applyLevels(chainedId, 0.5, 0.504, 1, 0, 1)
            const rb = gpu.readbackTexture(amp)!
            const s = new Set<number>()
            for (let x = 0; x < W; x++) s.add(rb.data[x * 4])
            gpu.releaseTexture(amp)
            return s.size
        }
        // 16F near 0.5 resolves ~8 levels across the 0.004 window; an 8-bit intermediate
        // crushes it to 1. So >4 distinct after amplify = the intermediate kept 16F.
        const lvl = gpu.applyLevels(ramp16.textureId, 0, 1, 1, 0, 1)   // identity
        expect(distinctAfter(lvl)).toBeGreaterThan(4)                  // Levels preserved 16F (8-bit -> 1)
        gpu.releaseTexture(lvl)
        const blr = gpu.applyBlur(ramp16.textureId, 0.03, 1)          // tiny blur
        expect(distinctAfter(blr)).toBeGreaterThan(4)                  // Blur preserved 16F
        gpu.releaseTexture(blr)
        gpu.releaseTexture(ramp16.textureId)
        gpu.releaseTexture(seed)
    })
})

describeIf(isGPUAvailable(), "Alpha Merge node (#427 Phase 2)", () => {
    const img = (id: string, w: number, h: number) => ({ type: "image" as const, handle: { id: `h-${id}`, width: w, height: h, refCount: 1, textureId: id, isGPU: true as const } })

    test("RGB from input 1, alpha from input 2 (luma), premultiplied", async () => {
        const gpu = createGPUContext()!
        const rgbId = gpu.createBlankTexture(8, 8, 1.0, 0.0, 0.0, 1.0)      // opaque red
        const alphaId = gpu.createBlankTexture(8, 8, 0.5, 0.5, 0.5, 1.0)    // luma 0.5
        const result = await alphaMergeNode.execute(
            { alphaChannel: "luma" },
            createGPUMockContext(gpu, { getInput: (id: string) => id === "in-rgb" ? img(rgbId, 8, 8) : id === "in-alpha" ? img(alphaId, 8, 8) : null }),
        )
        const out = result[0].output
        if (out.type !== "image" || !out.handle.textureId) { expect(false).toBe(true); return }
        const rb = gpu.readbackTexture(out.handle.textureId)!
        expect(Math.abs(rb.data[3] - 128)).toBeLessThanOrEqual(3)   // alpha = luma 0.5
        expect(Math.abs(rb.data[0] - 128)).toBeLessThanOrEqual(3)   // red premultiplied by 0.5
        expect(rb.data[1]).toBe(0)
        gpu.releaseTexture(out.handle.textureId)
        gpu.releaseTexture(rgbId)
        gpu.releaseTexture(alphaId)
    })

    test("a black alpha source yields a fully transparent, premultiplied-black output", async () => {
        const gpu = createGPUContext()!
        const rgbId = gpu.createBlankTexture(8, 8, 1.0, 1.0, 1.0, 1.0)
        const alphaId = gpu.createBlankTexture(8, 8, 0.0, 0.0, 0.0, 1.0)    // luma 0 -> alpha 0
        const result = await alphaMergeNode.execute(
            { alphaChannel: "luma" },
            createGPUMockContext(gpu, { getInput: (id: string) => id === "in-rgb" ? img(rgbId, 8, 8) : id === "in-alpha" ? img(alphaId, 8, 8) : null }),
        )
        const out = result[0].output
        if (out.type !== "image" || !out.handle.textureId) { expect(false).toBe(true); return }
        const rb = gpu.readbackTexture(out.handle.textureId)!
        expect(rb.data[3]).toBe(0)
        expect(rb.data[0]).toBe(0)   // premultiplied
        gpu.releaseTexture(out.handle.textureId)
        gpu.releaseTexture(rgbId)
        gpu.releaseTexture(alphaId)
    })
})

describeIf(isGPUAvailable(), "transparent metallic ring e2e (#427 Phase 2)", () => {
    test("sdf ring -> bevel(distance) -> material -> light -> alphaMerge -> dropShadow: transparent corner, ring shadow, PNG round-trip", async () => {
        const gpu = createGPUContext()!
        const DIM = 256, C = 128
        const ctx = (inputs: Record<string, unknown>) => createGPUMockContext(gpu, { getInput: (id: string) => (inputs[id] as never) ?? null })
        const img = (id: string) => ({ type: "image" as const, handle: { id: `h-${id}`, width: DIM, height: DIM, refCount: 1, textureId: id, isGPU: true as const } })
        const toRelease: string[] = []

        // 1. SDF ring: silhouette image (white ring on black) + analytic distance.
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "ring", angle: 90, rotation: 180, thickness: 0.18, size: 0.75, width: DIM, height: DIM,
              fillColor: "#ffffff", backgroundColor: "#000000" },
            createGPUMockContext(gpu),
        )
        const sil = sdf.find(o => o.portId === "out-image")?.output
        const dist = sdf.find(o => o.portId === "out-distance")?.output
        if (!sil || sil.type !== "image" || !dist || dist.type !== "image") { expect(false).toBe(true); return }

        // 2. Bevel via the distance gold path.
        const bevel = await bevelNode.execute(
            { distance: 10, threshold: 0.5, normalIntensity: 0.8, smoothing: 0 },
            ctx({ "in-distance": dist }),
        )
        const bnormal = bevel.find(o => o.portId === "out-normal")?.output
        const bheight = bevel.find(o => o.portId === "out-image")?.output
        if (!bnormal || bnormal.type !== "image") { expect(false).toBe(true); return }
        if (bheight?.type === "image" && bheight.handle.textureId) toRelease.push(bheight.handle.textureId)

        // 3. Material: gold albedo + the bevel normal + glossy metal.
        const albedoId = gpu.createBlankTexture(DIM, DIM, 0.9, 0.7, 0.2, 1.0)
        const roughId = gpu.createBlankTexture(1, 1, 0.35, 0.35, 0.35, 1.0)
        const metalId = gpu.createBlankTexture(1, 1, 1.0, 1.0, 1.0, 1.0)
        const material = await materialNode.execute(
            materialNode.getDefaultParams(),
            ctx({ "in-albedo": img(albedoId), "in-normal": bnormal, "in-roughness": img(roughId), "in-metallic": img(metalId) }),
        )
        const mat = material.find(o => o.portId === "out-material")?.output
        if (!mat || mat.type !== "material") { expect(false).toBe(true); return }

        // 4. Material Preview -> lit RGB.
        const lit = await materialPreviewNode.execute(
            materialPreviewNode.getDefaultParams(),
            ctx({ "in-material": mat }),
        )
        const litImg = lit.find(o => o.portId === "out-image")?.output
        if (!litImg || litImg.type !== "image") { expect(false).toBe(true); return }

        // 5. Alpha Merge: lit RGB + the ring silhouette alpha (from the SDF image luma).
        const merged = await alphaMergeNode.execute(
            { alphaChannel: "luma" },
            ctx({ "in-rgb": litImg, "in-alpha": sil }),
        )
        const mergedImg = merged.find(o => o.portId === "out-image")?.output
        if (!mergedImg || mergedImg.type !== "image" || !mergedImg.handle.textureId) { expect(false).toBe(true); return }

        // Count alpha-covered pixels on the merged ring (before the shadow).
        const mrb = gpu.readbackTexture(mergedImg.handle.textureId)!
        let ringCovered = 0
        for (let i = 3; i < mrb.data.length; i += 4) if (mrb.data[i] > 8) ringCovered++
        expect(ringCovered).toBeGreaterThan(0)                              // the ring exists
        expect(mrb.data[(2 * DIM + 2) * 4 + 3]).toBe(0)                     // corner transparent

        // 6. Drop Shadow.
        const shadow = await dropShadowNode.execute(
            { ...dropShadowNode.getDefaultParams(), offsetX: 8, offsetY: 8, blur: 6, opacity: 0.8 },
            ctx({ "in-image": mergedImg }),
        )
        const finalImg = shadow.find(o => o.portId === "out-image")?.output
        if (!finalImg || finalImg.type !== "image" || !finalImg.handle.textureId) { expect(false).toBe(true); return }
        const frb = gpu.readbackTexture(finalImg.handle.textureId)!

        // (a) The far corner (opposite the shadow offset) stays fully transparent.
        expect(frb.data[(2 * DIM + 2) * 4 + 3]).toBe(0)
        // (b) The shadow adds alpha coverage offset from the ring (more than the bare ring),
        //     and none of it reaches the far corner.
        let shadowCovered = 0
        for (let i = 3; i < frb.data.length; i += 4) if (frb.data[i] > 8) shadowCovered++
        expect(shadowCovered).toBeGreaterThan(ringCovered)

        // (c) Export to PNG, reload, and confirm the corner is still transparent.
        const fsAny = (magerie as unknown as { fs: { tempDir: string; join: (...s: string[]) => string; readFileBuffer: (p: string) => { ok: boolean; value?: ArrayBuffer }; delete: (p: string) => unknown } }).fs
        const path = fsAny.join(fsAny.tempDir, "magerie-alpha-e2e.png")
        fsAny.delete(path)
        const ok = gpu.exportTexture(finalImg.handle.textureId, path, "png", 1)
        expect(ok).toBe(true)
        const buf = fsAny.readFileBuffer(path)
        expect(buf.ok).toBe(true)
        if (buf.ok && buf.value) {
            const reloaded = gpu.loadImageFromBytes(buf.value)
            if (reloaded?.textureId) {
                const rrb = gpu.readbackTexture(reloaded.textureId)!
                const rw = reloaded.width
                expect(rrb.data[(2 * rw + 2) * 4 + 3]).toBe(0)   // corner still transparent after round-trip
                gpu.releaseTexture(reloaded.textureId)
            }
        }
        fsAny.delete(path)

        gpu.releaseTexture(finalImg.handle.textureId)
        gpu.releaseTexture(mergedImg.handle.textureId)
        if (litImg.handle.textureId) gpu.releaseTexture(litImg.handle.textureId)
        if (bnormal.handle.textureId) gpu.releaseTexture(bnormal.handle.textureId)
        if (sil.handle.textureId) gpu.releaseTexture(sil.handle.textureId)
        if (dist.handle.textureId) gpu.releaseTexture(dist.handle.textureId)
        gpu.releaseTexture(albedoId); gpu.releaseTexture(roughId); gpu.releaseTexture(metalId)
        for (const t of toRelease) gpu.releaseTexture(t)
    })
})

describeIf(isGPUAvailable(), "avatar-frame fixture render e2e (#427 Phase 3)", () => {
    test("gold-path chain renders: specular highlight, transparent corner, offset shadow, clean normal, PNG round-trip", async () => {
        const gpu = createGPUContext()!
        const graph = buildAvatarFrame()
        const P = (label: string) => (graph.nodes.find(n => n.label === label)?.params ?? {}) as never
        const DIM = 1024, C = 512
        const ctx = (inputs: Record<string, unknown>) => createGPUMockContext(gpu, { getInput: (id: string) => (inputs[id] as never) ?? null })
        const rel: string[] = []
        const out = (arr: { portId: string; output: unknown }[], port: string) => {
            const o = arr.find(x => x.portId === port)?.output as { type: string; handle?: { textureId?: string } } | undefined
            if (o?.type === "image" && o.handle?.textureId) rel.push(o.handle.textureId)
            return o
        }

        // 1. Ring -> silhouette + analytic distance.
        const sdf = await sdfShapeNode.execute(P("Frame Ring"), createGPUMockContext(gpu))
        const sil = out(sdf, "out-image"), dist = out(sdf, "out-distance")
        if (sil?.type !== "image" || dist?.type !== "image") { expect(false).toBe(true); return }

        // 2. Bevel via the distance gold path.
        const bevel = await bevelNode.execute(P("Frame Bevel"), ctx({ "in-distance": dist }))
        const height = out(bevel, "out-image"), normal = out(bevel, "out-normal")
        if (height?.type !== "image" || normal?.type !== "image" || !normal.handle?.textureId || !height.handle?.textureId) { expect(false).toBe(true); return }

        // PIN: the gold-path normal is seed-noise-free at the ring apex.
        const normalDelta = bevelNormalApexMaxDelta(gpu, normal.handle.textureId, height.handle.textureId, DIM, C, [4, 10, 16])
        expect(normalDelta).toBeLessThanOrEqual(3)

        // 3-7. Albedo: gold ramp + scratches overlay + convex-edge glints screened.
        const gold = out(await gradientMapNode.execute(P("Gold Ramp"), ctx({ "in-image": height })), "out-image")
        const scratches = out(await noiseNode.execute(P("Scratches"), createGPUMockContext(gpu)), "out-image")
        if (gold?.type !== "image" || scratches?.type !== "image") { expect(false).toBe(true); return }
        const scratchedGold = out(await blendNode.execute(P("Scratched Gold"), ctx({ "in-a": gold, "in-b": scratches })), "out-image")
        const curv = out(await curvatureNode.execute(P("Edge Glints"), ctx({ "in-image": height })), "out-image")
        if (scratchedGold?.type !== "image" || curv?.type !== "image") { expect(false).toBe(true); return }
        const albedo = out(await blendNode.execute(P("Albedo"), ctx({ "in-a": scratchedGold, "in-b": curv })), "out-image")
        if (albedo?.type !== "image") { expect(false).toBe(true); return }

        // 8-9. Material (metallic) + a metallic=0 Lambert twin for the highlight pin.
        const matInputs = { "in-albedo": albedo, "in-normal": normal, "in-roughness": scratches }
        const material = out(await materialNode.execute(P("Gold Metal"), ctx(matInputs)), "out-material")
        const lambertMat = out(await materialNode.execute({ metallic: 0, roughness: 0.35 } as never, ctx(matInputs)), "out-material")
        if (material?.type !== "material" || lambertMat?.type !== "material") { expect(false).toBe(true); return }
        const lit = out(await materialPreviewNode.execute(P("Lit"), ctx({ "in-material": material })), "out-image")
        const lambertLit = out(await materialPreviewNode.execute(P("Lit"), ctx({ "in-material": lambertMat })), "out-image")
        if (lit?.type !== "image" || lambertLit?.type !== "image" || !lit.handle?.textureId || !lambertLit.handle?.textureId) { expect(false).toBe(true); return }

        // PIN: the metallic specular highlight out-brightens the Lambert-equivalent.
        const maxLuma = (texId: string) => {
            const rb = gpu.readbackTexture(texId)!
            let m = 0
            for (let i = 0; i < rb.data.length; i += 4) m = Math.max(m, rb.data[i] + rb.data[i + 1] + rb.data[i + 2])
            return m
        }
        expect(maxLuma(lit.handle.textureId)).toBeGreaterThan(maxLuma(lambertLit.handle.textureId))

        // 10-11. Alpha Merge (silhouette) -> Drop Shadow.
        const merged = out(await alphaMergeNode.execute(P("Cut Out"), ctx({ "in-rgb": lit, "in-alpha": sil })), "out-image")
        if (merged?.type !== "image" || !merged.handle?.textureId) { expect(false).toBe(true); return }
        let ringCovered = 0
        const mrb = gpu.readbackTexture(merged.handle.textureId)!
        for (let i = 3; i < mrb.data.length; i += 4) if (mrb.data[i] > 8) ringCovered++

        const shadow = out(await dropShadowNode.execute(P("Framed Avatar"), ctx({ "in-image": merged })), "out-image")
        if (shadow?.type !== "image" || !shadow.handle?.textureId) { expect(false).toBe(true); return }
        const frb = gpu.readbackTexture(shadow.handle.textureId)!

        // PINS: transparent far corner (opposite the +8/+10 shadow offset), and the
        // shadow adds an offset band of coverage beyond the bare ring.
        expect(frb.data[(3 * DIM + 3) * 4 + 3]).toBe(0)
        let shadowCovered = 0
        for (let i = 3; i < frb.data.length; i += 4) if (frb.data[i] > 8) shadowCovered++
        expect(shadowCovered).toBeGreaterThan(ringCovered)

        // Export a preview PNG for eyeballing + PIN the alpha round-trip.
        // Bare relative filename per the explore-screenshot convention:
        // ./test.sh runs the binary with CWD=build/, so this lands at
        // build/avatar-frame-preview.png. Never hardcode a checkout path.
        const previewPath = "avatar-frame-preview.png"
        const okExport = gpu.exportTexture(shadow.handle.textureId, previewPath, "png", 1)
        expect(okExport).toBe(true)
        const fsAny = (magerie as unknown as { fs: { readFileBuffer: (p: string) => { ok: boolean; value?: ArrayBuffer } } }).fs
        const buf = fsAny.readFileBuffer(previewPath)
        expect(buf.ok).toBe(true)
        if (buf.ok && buf.value) {
            const reloaded = gpu.loadImageFromBytes(buf.value)
            if (reloaded?.textureId) {
                const rrb = gpu.readbackTexture(reloaded.textureId)!
                expect(rrb.data[(3 * reloaded.width + 3) * 4 + 3]).toBe(0)
                gpu.releaseTexture(reloaded.textureId)
            }
        }

        for (const t of rel) gpu.releaseTexture(t)
    })
})

describeIf(isGPUAvailable(), "Material Preview's light, in degrees (Material Light folded in, #431)", () => {
    test("registration + degree defaults are the shader's radians defaults", () => {
        expect(nodeRegistry.get("materialPreview")).toBeTruthy()
        expect(nodeRegistry.formerType("materialLight")?.type).toBe("materialPreview")
        const p = materialPreviewNode.getDefaultParams()
        expect(p.lightAngle).toBeCloseTo(DEFAULT_LIGHT_ANGLE * 180 / Math.PI, 9)     // 135
        expect(p.lightElevation).toBeCloseTo(DEFAULT_LIGHT_ELEVATION * 180 / Math.PI, 9)  // 45
        expect(p.lightAngle).toBeCloseTo(135, 9)
        expect(p.lightElevation).toBeCloseTo(45, 9)
        expect(p.lightStrength).toBe(1)
        expect(p.ambient).toBe(0.15)
    })

    test("draws what the shared shader draws at the same light in radians", async () => {
        const gpu = createGPUContext()!
        const albedoId = gpu.createBlankTexture(16, 16, 0.6, 0.6, 0.6, 1)
        const normalId = gpu.createBlankTexture(16, 16, 0.6, 0.5, 1.0, 1)
        const albedo = { id: "a", width: 16, height: 16, refCount: 1, textureId: albedoId, isGPU: true as const }
        const normal = { id: "n", width: 16, height: 16, refCount: 1, textureId: normalId, isGPU: true as const }
        const bundle: NodeOutput = { type: "material", albedo, normal }
        const ctx = createGPUMockContext(gpu, { getInput: (id: string) => id === "in-material" ? bundle : null })
        const node = await materialPreviewNode.execute({ ...materialPreviewNode.getDefaultParams(), lightAngle: 100, lightElevation: 30 }, ctx)
        const direct = renderLitPreview(gpu, albedo, normal, 100 * Math.PI / 180, 30 * Math.PI / 180)
        expect(node[0].output.type).toBe("image")
        if ("error" in direct) throw new Error(direct.error)
        const nTex = node[0].output.type === "image" ? (node[0].output.handle as { textureId?: string }).textureId : undefined
        if (!nTex) throw new Error("no image")
        const nrb = gpu.readbackTexture(nTex)!
        const drb = gpu.readbackTexture(direct.textureId)!
        let maxDiff = 0
        for (let i = 0; i < nrb.data.length; i++) maxDiff = Math.max(maxDiff, Math.abs(nrb.data[i] - drb.data[i]))
        expect(maxDiff).toBe(0)
        gpu.releaseTexture(nTex)
        gpu.releaseTexture(direct.textureId)
        gpu.releaseTexture(albedoId)
        gpu.releaseTexture(normalId)
    })

    test("waits on a missing material input", async () => {
        const gpu = createGPUContext()!
        const ctx = createGPUMockContext(gpu, { getInput: () => null })
        const result = await materialPreviewNode.execute(materialPreviewNode.getDefaultParams(), ctx)
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("has a Reset-to-Defaults button whose targets are the node's defaults (#431)", () => {
        // The button (a trigger param, hidden: the light panel's Reset presses
        // it) is routed by (nodeType, buttonKey) in useGraphPipelineSync,
        // which dispatches paramChange for each of these keys from
        // getDefaultParams.
        const params = materialPreviewNode.parameters as Record<string, { type?: string; buttonLabel?: string }>
        expect(params.resetLight?.type).toBe("button")
        expect(params.resetLight?.buttonLabel).toBe("Reset to Defaults")
        const d = materialPreviewNode.getDefaultParams()
        expect(d.lightAngle).toBeCloseTo(135, 9)
        expect(d.lightElevation).toBeCloseTo(45, 9)
        expect(d.lightStrength).toBe(1)
        expect(d.ambient).toBe(0.15)
    })
})

// GPU: Channel Split + Merge Roundtrip

describeIf(isGPUAvailable(), "GPU pixel: split-merge roundtrip", () => {
    test("split then merge preserves original image", async () => {
        const gpu = createGPUContext()!
        const original = createGPUSolidInput(gpu, 8, 8, 0.8, 0.4, 0.2, 1.0)

        // Split
        const splitCtx = createGPUMockContext(gpu, {
            getInput: (id: string) => id === "in-image" ? original : null,
        })
        const splitResult = await channelSplitNode.execute({}, splitCtx)
        expect(splitResult.length).toBe(4)
        for (const output of splitResult) {
            expect(output.output.type).toBe("image")
        }

        // Merge the split channels back
        const mergeInputs: Record<string, NodeOutput> = {}
        const channelPorts = ["in-r", "in-g", "in-b", "in-a"]
        for (let i = 0; i < 4; i++) {
            mergeInputs[channelPorts[i]] = splitResult[i].output as NodeOutput
        }

        const mergeCtx = createGPUMockContext(gpu, {
            getInput: (id: string) => mergeInputs[id] ?? null,
        })
        const mergeResult = await channelMergeNode.execute({}, mergeCtx)
        expect(mergeResult[0].output.type).toBe("image")

        if (mergeResult[0].output.type === "image" && mergeResult[0].output.handle.textureId) {
            // Roundtrip should preserve original color: (204, 102, 51, 255)
            assertGPUPixel(mergeResult[0].output.handle.textureId, 4, 4,
                { r: 204, g: 102, b: 51, a: 255 }, 5)
            gpu.releaseTexture(mergeResult[0].output.handle.textureId)
        }

        // Clean up split textures
        for (const output of splitResult) {
            if (output.output.type === "image" && (output.output as any).handle?.textureId) {
                gpu.releaseTexture((output.output as any).handle.textureId)
            }
        }
    })
})
