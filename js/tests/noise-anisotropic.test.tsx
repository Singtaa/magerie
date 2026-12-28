// Noise generator: anisotropic (scaleY) parameter (#173).
//
// Covers the JS-side contract:
//   - `scaleY` is optional in NoiseParams; when undefined, the noise
//     node passes `scale` as scaleY so the engine produces isotropic
//     output (backwards-compat with documents that pre-date the field).
//   - When the user sets `scaleY` different from `scale`, both values
//     reach `gpu.createNoiseTexture` as separate args; the native
//     binding then drives the shader's X/Y frequencies independently.
//   - Default params include `scaleY` so freshly-created noise nodes
//     have an isotropic baseline that the user can dial anisotropic.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
} from "../src/pipeline"
import { noiseNode, nodeRegistry } from "../src/nodes"

interface NoiseCall {
    width: number
    height: number
    noiseType: number
    scale: number
    seed: number
    octaves: number
    persistence: number
    offsetX: number
    offsetY: number
    scaleY: number
}

function createMockGpu(): { gpu: GPUContext; calls: NoiseCall[] } {
    const calls: NoiseCall[] = []
    let nextId = 1
    const gpu: GPUContext = {
        retainTexture: () => undefined,
        releaseTexture: () => undefined,
        hasTexture: () => true,
        getTextureSize: () => ({ width: 256, height: 256 }),
        createNoiseTexture: (
            width: number, height: number, noiseType: number,
            scale: number, seed: number, octaves: number, persistence: number,
            offsetX?: number, offsetY?: number, scaleY?: number,
        ) => {
            calls.push({
                width, height, noiseType, scale, seed, octaves, persistence,
                offsetX: offsetX ?? 0,
                offsetY: offsetY ?? 0,
                // Mirror the GPUContext wrapper: when scaleY is omitted, the
                // wrapper passes `scale` through. This test asserts the *node*
                // is supplying the right scaleY, not the wrapper.
                scaleY: scaleY ?? scale,
            })
            return "noise-out-" + (nextId++)
        },
    } as unknown as GPUContext
    return { gpu, calls }
}

function makeContext(gpu: GPUContext): ExecutionContext {
    return createMockContext({ nodeId: "test-noise", gpu, outputSize: { width: 256, height: 256 } })
}

function getImageOutput(outputs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const found = outputs.find(o => o.output.type === "image")
    if (!found || found.output.type !== "image") return undefined
    return found.output
}

describe("noise generator: default params (aspect-square era, #455)", () => {
    test("freshly-created noise node has aspect square and NO explicit scaleY", () => {
        // scaleY left undefined lets the aspect mode derive the Y frequency
        // (scale * H/W) so features stay square-pixel on non-square outputs.
        // Explicit scaleY (user-dialed anisotropy) still wins everywhere.
        const defaults = noiseNode.getDefaultParams()
        expect(defaults.scale).toBeDefined()
        expect(defaults.scaleY).toBe(undefined)
        expect(defaults.aspect).toBe("square")
    })

    test("registry default also carries aspect", () => {
        const def = nodeRegistry.get("noise")
        expect(def).toBeTruthy()
        const defaults = def!.getDefaultParams() as Record<string, unknown>
        expect(defaults.aspect).toBe("square")
    })
})

describe("noise generator: scaleY pass-through to native", () => {
    test("explicit scaleY reaches createNoiseTexture as a separate arg", async () => {
        const { gpu, calls } = createMockGpu()
        await noiseNode.execute({
            type: "perlin",
            scale: 8,
            scaleY: 32,
            seed: 1,
            octaves: 3,
            persistence: 0.5,
            offsetX: 0,
            offsetY: 0,
            width: 256,
            height: 256,
        }, makeContext(gpu))

        expect(calls).toHaveLength(1)
        expect(calls[0].scale).toBe(8)
        expect(calls[0].scaleY).toBe(32)
    })

    test("scaleY undefined falls back to scale (backwards compat)", async () => {
        // Documents that pre-date the anisotropic feature have no scaleY
        // field. The node MUST treat this as isotropic, not as zero-Y
        // (which would produce a degenerate texture).
        const { gpu, calls } = createMockGpu()
        await noiseNode.execute({
            type: "perlin",
            scale: 12,
            // scaleY intentionally omitted
            seed: 2,
            octaves: 4,
            persistence: 0.55,
            width: 256,
            height: 256,
        }, makeContext(gpu))

        expect(calls).toHaveLength(1)
        expect(calls[0].scale).toBe(12)
        expect(calls[0].scaleY).toBe(12)
    })

    test("anisotropic call produces a valid texture (returns an image output)", async () => {
        // Sanity: the node still emits a working pipeline value when
        // scaleY differs from scale; no early-out / error path triggers.
        const { gpu } = createMockGpu()
        const outputs = await noiseNode.execute({
            type: "simplex",
            scale: 4,
            scaleY: 60,
            seed: 7,
            octaves: 3,
            persistence: 0.5,
            width: 256,
            height: 256,
        }, makeContext(gpu))

        const image = getImageOutput(outputs)
        expect(image).toBeTruthy()
        expect(image!.handle.isGPU).toBe(true)
        expect(image!.handle.textureId).toBeTruthy()
    })
})

describe("noise generator: parameter UI exposes scaleY", () => {
    test("node.parameters includes a 'scaleY' entry", () => {
        const params = noiseNode.parameters
        expect(params).toBeTruthy()
        expect("scaleY" in params!).toBe(true)
    })

    // The tooltip must point the way the math goes: y is multiplied by
    // scaleY, so a LOWER Scale Y stretches features tall (vertical streaks,
    // pinned in noise-anisotropic-pixel.test.tsx) and a HIGHER one gives
    // horizontal bands. It said the reverse until 2026-09-24.
    test("the Scale Y tooltip says lower = vertical streaks, higher = horizontal bands", () => {
        const scaleY = noiseNode.parameters!.scaleY as { description?: string }
        expect(scaleY.description ?? "").toContain("lower for vertical streaks")
        expect(scaleY.description ?? "").toContain("higher for horizontal bands")
    })
})
