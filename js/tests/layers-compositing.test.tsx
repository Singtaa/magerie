// Layer Compositing Tests
// Tests the pure composeLayers function with a mock GPU to verify:
// - Correct bottom-to-top blend order
// - Texture lifecycle (intermediates released, result retained)
// - Hidden layers skipped
// - Clipping mask behavior
// - Single layer optimization
// - Empty/no-visible-layers fallback

import { describe, test, expect } from "./framework"
import { composeLayers } from "../src/nodes"
import type { Layer } from "../src/nodes/io/image/layers"
import type { CompositingGPU } from "../src/nodes/io/image/layers/types"

// Mock GPU

interface GPUCall {
    method: string
    args: unknown[]
    result: string
}

function createMockGPU() {
    let texCounter = 0
    const calls: GPUCall[] = []
    const aliveTextures = new Set<string>()

    const gpu: CompositingGPU = {
        createBlankTexture(w, h, r, g, b, a) {
            const id = `blank-${++texCounter}`
            aliveTextures.add(id)
            calls.push({ method: "createBlankTexture", args: [w, h, r, g, b, a], result: id })
            return id
        },
        blendTextures(baseId, topId, blendMode, opacity) {
            const id = `blend-${++texCounter}`
            aliveTextures.add(id)
            calls.push({ method: "blendTextures", args: [baseId, topId, blendMode, opacity], result: id })
            return id
        },
        blendTexturesMasked(baseId, topId, maskId, blendMode, opacity, maskMode) {
            const id = `masked-${++texCounter}`
            aliveTextures.add(id)
            calls.push({ method: "blendTexturesMasked", args: [baseId, topId, maskId, blendMode, opacity, maskMode], result: id })
            return id
        },
        blendTexturesRegion(destId, baseId, topId, blendMode, opacity, x, y, w, h) {
            calls.push({ method: "blendTexturesRegion", args: [destId, baseId, topId, blendMode, opacity, x, y, w, h], result: "" })
        },
        releaseTexture(textureId) {
            aliveTextures.delete(textureId)
            calls.push({ method: "releaseTexture", args: [textureId], result: "" })
        },
        retainTexture(textureId) {
            // Logged for tests to verify the fast-path call sequence.
            // The mock doesn't simulate refcount; tests verify that the
            // returned id is alive and no spurious releases occurred.
            calls.push({ method: "retainTexture", args: [textureId], result: "" })
        },
        compositeLayers(_layers, _w, _h) {
            // Mock signals "primitive unavailable" by returning empty
            // string so composeLayerRange falls back to the per-pass
            // loop — the path these tests pin call sequences against.
            // The new primitive itself is covered by the parity test
            // (compositor-blend-parity.test.tsx) using a real GPU.
            calls.push({ method: "compositeLayers", args: [_layers, _w, _h], result: "" })
            return ""
        },
        hasTexture(textureId) {
            return aliveTextures.has(textureId)
        },
        getTextureSize(textureId) {
            if (aliveTextures.has(textureId)) return { width: 512, height: 512 }
            return undefined
        },
    }

    return { gpu, calls, aliveTextures }
}

function makeLayer(id: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id,
        name: `Layer ${id}`,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
        ...overrides,
    }
}

// Tests

describe("composeLayers", () => {
    test("no visible layers returns blank transparent texture", () => {
        const { gpu, calls } = createMockGPU()
        const layers = [makeLayer("a", { visible: false })]
        const textures = new Map<string, string>()

        const result = composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        // Should create one blank transparent texture. The bottom layer's
        // white init lives in `executeWithLayers`'s bootstrap, not in
        // composeLayers — this fallback fires only when there's truly no
        // visible content to composite.
        expect(calls.length).toBe(1)
        expect(calls[0].method).toBe("createBlankTexture")
        expect(calls[0].args).toEqual([512, 512, 0, 0, 0, 0])
        expect(result).toBe(calls[0].result)
    })

    test("#195 fast path: single visible opacity-1 layer returns a retained ref to the layer texture", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-a")
        const layers = [makeLayer("a")]
        const textures = new Map([["a", "tex-a"]])

        const result = composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        // Fast path 1: blendTextures(transparent, top, 0, 1) is identity
        // on premul textures, so we skip the createBlank + blend pair
        // and just retainTexture(layer) to balance the caller's release.
        expect(calls.length).toBe(1)
        expect(calls[0].method).toBe("retainTexture")
        expect(calls[0].args[0]).toBe("tex-a")
        expect(result).toBe("tex-a")
        expect(aliveTextures.has(result)).toBe(true)
    })

    test("#195 no fast path: single visible opacity-0.5 layer goes through blendTextures", () => {
        // Opacity != 1 must still go through the blend (it scales the
        // layer's alpha against transparent — not an identity op).
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-a")
        const layers = [makeLayer("a", { opacity: 0.5 })]
        const textures = new Map([["a", "tex-a"]])

        const result = composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)
        expect(calls.find(c => c.method === "retainTexture")).toBeUndefined()
        const blendCalls = calls.filter(c => c.method === "blendTextures")
        expect(blendCalls.length).toBe(1)
        expect(blendCalls[0].args[3]).toBe(0.5)
        expect(result).toBe(blendCalls[0].result)
    })

    test("two layers blended bottom-to-top with correct order", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-bottom")
        aliveTextures.add("tex-top")
        const layers = [
            makeLayer("bottom"),
            makeLayer("top", { blendMode: "multiply" }),
        ]
        const textures = new Map([["bottom", "tex-bottom"], ["top", "tex-top"]])

        const result = composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        // Fast path 2: bottom is opacity-1 + non-clipping, so the
        // (createBlank + blend(blank, bottom, normal, 1)) pair collapses
        // to a retainTexture(tex-bottom). The top still blends as multiply.
        expect(calls.filter(c => c.method === "createBlankTexture").length).toBe(0)
        expect(calls.find(c => c.method === "retainTexture")?.args[0]).toBe("tex-bottom")

        const blendCalls = calls.filter(c => c.method === "blendTextures")
        expect(blendCalls.length).toBe(1)
        expect(blendCalls[0].args[0]).toBe("tex-bottom") // accumulator = retained bottom
        expect(blendCalls[0].args[1]).toBe("tex-top")
        expect(blendCalls[0].args[2]).toBe(1) // multiply

        expect(result).toBe(blendCalls[0].result)
        expect(aliveTextures.has(result)).toBe(true)
    })

    test("hidden layers are skipped", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-a")
        aliveTextures.add("tex-b")
        aliveTextures.add("tex-c")
        const layers = [
            makeLayer("a"),
            makeLayer("b", { visible: false }), // hidden — should be skipped
            makeLayer("c"),
        ]
        const textures = new Map([["a", "tex-a"], ["b", "tex-b"], ["c", "tex-c"]])

        composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        // tex-b should never appear in any blend or retain call
        for (const call of calls) {
            for (const arg of call.args) {
                expect(arg).not.toBe("tex-b")
            }
        }
        // Fast path 2: bottom (a) is opacity-1 → retainTexture(tex-a)
        // plus one blendTextures(tex-a, tex-c) for the visible top.
        expect(calls.find(c => c.method === "retainTexture")?.args[0]).toBe("tex-a")
        const blendCalls = calls.filter(c => c.method === "blendTextures")
        expect(blendCalls.length).toBe(1)
        expect(blendCalls[0].args[0]).toBe("tex-a")
        expect(blendCalls[0].args[1]).toBe("tex-c")
    })

    test("layer opacity is passed to blend", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-a")
        const layers = [makeLayer("a", { opacity: 0.5 })]
        const textures = new Map([["a", "tex-a"]])

        composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        const blendCalls = calls.filter(c => c.method === "blendTextures")
        expect(blendCalls.length).toBe(1)
        expect(blendCalls[0].args[3]).toBe(0.5)
    })

    test("clipping mask uses blendTexturesMasked with layer below as mask", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-base")
        aliveTextures.add("tex-clip")
        const layers = [
            makeLayer("base"),
            makeLayer("clip", { clippingMask: true, blendMode: "screen" }),
        ]
        const textures = new Map([["base", "tex-base"], ["clip", "tex-clip"]])

        composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        const maskedCalls = calls.filter(c => c.method === "blendTexturesMasked")
        expect(maskedCalls.length).toBe(1)
        // base (opacity 1, non-clip) takes fast path 2 → accumulator =
        // retained tex-base, then the clip layer composites onto it.
        expect(maskedCalls[0].args[0]).toBe("tex-base")     // base = retained accumulator
        expect(maskedCalls[0].args[1]).toBe("tex-clip")     // top
        expect(maskedCalls[0].args[2]).toBe("tex-base")     // mask = layer below in full stack
        expect(maskedCalls[0].args[3]).toBe(2)               // screen blend mode
    })

    test("clipping mask skipped when base layer below is hidden in full stack", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-bottom")
        aliveTextures.add("tex-base")
        aliveTextures.add("tex-clip")
        // Stack: bottom(visible) → base(visible) → hidden → clip(visible, clipping mask)
        // The clip layer's base is "hidden" (layers[i-1] in the full stack).
        // Since "hidden" is not visible, the clip layer should be skipped entirely.
        // Old buggy code pre-filtered to visibleLayers and would incorrectly use "base" as mask.
        const layers = [
            makeLayer("bottom"),
            makeLayer("base"),
            makeLayer("hidden", { visible: false }),
            makeLayer("clip", { clippingMask: true, blendMode: "screen" }),
        ]
        const textures = new Map([
            ["bottom", "tex-bottom"],
            ["base", "tex-base"],
            ["clip", "tex-clip"],
        ])

        composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        // Clip layer should be skipped — its base in the full stack is hidden
        const maskedCalls = calls.filter(c => c.method === "blendTexturesMasked")
        expect(maskedCalls.length).toBe(0)

        // Bottom (opacity 1) takes fast path 2 → retainTexture(bottom),
        // then base (opacity 1) composites onto it → 1 blendTextures.
        expect(calls.find(c => c.method === "retainTexture")?.args[0]).toBe("tex-bottom")
        const blendCalls = calls.filter(c => c.method === "blendTextures")
        expect(blendCalls.length).toBe(1)
        expect(blendCalls[0].args[0]).toBe("tex-bottom")
        expect(blendCalls[0].args[1]).toBe("tex-base")
    })

    test("clipping mask skipped when base layer is hidden (only layers in stack)", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-base")
        aliveTextures.add("tex-clip")
        // Stack: base(hidden) → clip(visible, clipping mask)
        // Base is hidden, so clip produces nothing. Result should be blank.
        const layers = [
            makeLayer("base", { visible: false }),
            makeLayer("clip", { clippingMask: true }),
        ]
        const textures = new Map([["base", "tex-base"], ["clip", "tex-clip"]])

        const result = composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        // Clip layer should be skipped because its base is not visible
        const maskedCalls = calls.filter(c => c.method === "blendTexturesMasked")
        expect(maskedCalls.length).toBe(0)

        // No visible non-clip layers → should return a blank texture
        const blendCalls = calls.filter(c => c.method === "blendTextures")
        expect(blendCalls.length).toBe(0)
        expect(calls[0].method).toBe("createBlankTexture")
        expect(result).toBe(calls[0].result)
    })

    test("layer with missing texture is skipped", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-a")
        const layers = [
            makeLayer("a"),
            makeLayer("b"), // no texture for this one
        ]
        const textures = new Map([["a", "tex-a"]]) // only "a" has a texture

        const result = composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        // Only 1 emitting layer (opacity 1, non-clip) → fast path 1 returns
        // a retained ref to the source texture; no blend pass needed.
        expect(calls.filter(c => c.method === "blendTextures").length).toBe(0)
        expect(calls.find(c => c.method === "retainTexture")?.args[0]).toBe("tex-a")
        expect(result).toBe("tex-a")
    })

    test("three layers release intermediate textures correctly", () => {
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-1")
        aliveTextures.add("tex-2")
        aliveTextures.add("tex-3")
        const layers = [
            makeLayer("1"),
            makeLayer("2"),
            makeLayer("3"),
        ]
        const textures = new Map([["1", "tex-1"], ["2", "tex-2"], ["3", "tex-3"]])

        const result = composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        // L1 (opacity 1) takes fast path 2 → retainTexture(tex-1).
        // L2 blends → blend1, releases tex-1 (the retained ref).
        // L3 blends → blend2 (= result), releases blend1.
        // Two release calls: tex-1 (the retained source) and blend1.
        const releaseCalls = calls.filter(c => c.method === "releaseTexture")
        expect(releaseCalls.length).toBe(2)
        expect(releaseCalls[0].args[0]).toBe("tex-1")

        // Final result alive; sources still alive (caller-owned).
        expect(aliveTextures.has(result)).toBe(true)
        expect(aliveTextures.has("tex-2")).toBe(true)
        expect(aliveTextures.has("tex-3")).toBe(true)
        // tex-1 was released-by-name in our mock (which doesn't simulate
        // refcounts); production retain/release keeps it alive — the
        // retainTexture call before is what balances. Verify the retain
        // happened.
        expect(calls.find(c => c.method === "retainTexture")?.args[0]).toBe("tex-1")
    })

    test("all blend modes map correctly", () => {
        const modes = ["normal", "multiply", "screen", "overlay", "add"] as const
        const expectedNums = [0, 1, 2, 3, 4]

        // Use a 2-layer setup: bottom layer + top layer with each blend mode.
        // The bottom takes fast path 2 (opacity-1, non-clip) → only one
        // blendTextures fires, for the top layer with its mode.
        for (let i = 0; i < modes.length; i++) {
            const { gpu, calls, aliveTextures } = createMockGPU()
            aliveTextures.add("tex-base")
            aliveTextures.add("tex-top")
            const layers = [
                makeLayer("base"),
                makeLayer("top", { blendMode: modes[i] }),
            ]
            const textures = new Map([["base", "tex-base"], ["top", "tex-top"]])

            composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

            const blendCalls = calls.filter(c => c.method === "blendTextures")
            expect(blendCalls.length).toBe(1)
            expect(blendCalls[0].args[2]).toBe(expectedNums[i])
        }
    })

    test("bottom layer always composites as normal regardless of blend mode", () => {
        // When the bottom-most visible layer has a non-normal blend mode, the
        // blend mode is meaningless without content below — old path forced
        // mode 0; new fast path skips the blend entirely and returns the
        // retained layer texture. Either way the result is the layer's
        // pixels with no spurious blend-mode application.
        const modes = ["multiply", "screen", "overlay", "add"] as const

        for (const mode of modes) {
            const { gpu, calls, aliveTextures } = createMockGPU()
            aliveTextures.add("tex-a")
            const layers = [makeLayer("a", { blendMode: mode })]
            const textures = new Map([["a", "tex-a"]])

            const result = composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

            // Fast path 1: no blend dispatch at all; just retain + return.
            expect(calls.filter(c => c.method === "blendTextures").length).toBe(0)
            expect(calls.find(c => c.method === "retainTexture")?.args[0]).toBe("tex-a")
            expect(result).toBe("tex-a")
        }
    })

    test("bottom layer blend mode is harmless in multi-layer stack (no spurious blend)", () => {
        // Even with multiple layers and a non-normal mode on the bottom,
        // the bottom contributes its pixels as the composite base — the
        // blend mode only matters when there's content below. Fast path 2
        // (opacity 1) takes a retained reference and skips the blend
        // dispatch entirely, so the mode literally cannot be misapplied.
        const { gpu, calls, aliveTextures } = createMockGPU()
        aliveTextures.add("tex-a")
        aliveTextures.add("tex-b")
        const layers = [
            makeLayer("a", { blendMode: "multiply" }), // bottom — fast path 2
            makeLayer("b", { blendMode: "screen" }),    // top — keeps screen
        ]
        const textures = new Map([["a", "tex-a"], ["b", "tex-b"]])

        composeLayers(layers, (id) => textures.get(id), gpu, 512, 512)

        expect(calls.find(c => c.method === "retainTexture")?.args[0]).toBe("tex-a")
        const blendCalls = calls.filter(c => c.method === "blendTextures")
        expect(blendCalls.length).toBe(1)
        expect(blendCalls[0].args[0]).toBe("tex-a")
        expect(blendCalls[0].args[1]).toBe("tex-b")
        expect(blendCalls[0].args[2]).toBe(2) // screen — top's mode
    })
})
