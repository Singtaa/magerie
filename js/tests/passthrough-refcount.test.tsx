// @census nodes
// Pass-through Node Refcount Enforcement (#38, priority 1)
//
// A critical rule: nodes that return an upstream
// handle must call `context.gpu.retainTexture(textureId)` to manage their
// own refcount. Without this, when the upstream's OutputCache entry is
// evicted, the texture is freed while this node still holds the dangling
// ID — a use-after-free segfault.
//
// This test file pins the rule for the known pass-through nodes with a
// mock GPU that tracks retain/release counts per textureId. The test
// fails loudly if a pass-through path stops calling retain, catching a
// class of bug that no automated check caught before.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { switchNode } from "../src/nodes/generators/switch"
import { multiBlendNode } from "../src/nodes/blend/multiBlend"
import { imageNode } from "../src/nodes/io/image"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

// Mock GPU — tracks retain/release and every allocation

interface GpuStats {
    retainCalls: string[]      // textureIds passed to retainTexture
    releaseCalls: string[]     // textureIds passed to releaseTexture
    allocations: string[]      // textureIds returned from create/blend/etc.
    refcounts: Record<string, number>
}

function createMockGpu(): { gpu: GPUContext; stats: GpuStats } {
    const stats: GpuStats = {
        retainCalls: [],
        releaseCalls: [],
        allocations: [],
        refcounts: {},
    }
    let nextId = 1
    const alloc = (prefix: string): string => {
        const id = `${prefix}-${nextId++}`
        stats.allocations.push(id)
        stats.refcounts[id] = 1
        return id
    }

    const gpu: GPUContext = {
        createNoiseTexture: () => alloc("noise"),
        createGradientTexture: () => alloc("gradient"),
        createBlankTexture: (_w, _h, _r, _g, _b, _a) => alloc("blank"),
        createSolidColorTexture: () => alloc("solid"),
        createSDFShapeTexture: () => alloc("sdf"),
        createTextTexture: () => alloc("text"),
        applyBlur: (id) => alloc(`blur-of-${id}`),
        applyColorAdjust: (id) => alloc(`ca-of-${id}`),
        applySharpen: (id) => alloc(`sharpen-of-${id}`),
        applyLevels: (id) => alloc(`levels-of-${id}`),
        applyInvert: (id) => alloc(`invert-of-${id}`),
        applyThreshold: (id) => alloc(`threshold-of-${id}`),
        applyTransform: (id) => alloc(`transform-of-${id}`),
        applyCrop: (id) => alloc(`crop-of-${id}`),
        applyBlend: () => alloc("blend"),
        applyComposite: (a, b) => alloc(`composite-${a}-${b}`),
        applyMask: () => alloc("mask"),
        applyGradientMap: (id) => alloc(`gm-${id}`),
        applyWarp: (id) => alloc(`warp-${id}`),
        applyTile: (id) => alloc(`tile-${id}`),
        applyHslAdjust: (id) => alloc(`hsl-${id}`),
        blendTextures: (a, b) => alloc(`blend-${a}-${b}`),
        blendTexturesMasked: () => alloc("blendMasked"),
        blendTexturesRegion: () => {},
        releaseTexture: (textureId: string) => {
            stats.releaseCalls.push(textureId)
            const count = stats.refcounts[textureId] ?? 0
            if (count > 0) stats.refcounts[textureId] = count - 1
        },
        retainTexture: (textureId: string) => {
            stats.retainCalls.push(textureId)
            stats.refcounts[textureId] = (stats.refcounts[textureId] ?? 0) + 1
        },
        hasTexture: (textureId: string) => (stats.refcounts[textureId] ?? 0) > 0,
        getTextureSize: () => ({ width: 256, height: 256 }),
        copyTexture: (id) => alloc(`copy-${id}`),
        loadImageFromFile: () => null,
        exportTexture: () => null,
        readbackTexture: () => null,
        resizeTexture: (id) => alloc(`resized-${id}`),
        compileAndRunShader: () => null,
        applyChannelSplit: () => [alloc("r"), alloc("g"), alloc("b"), alloc("a")],
        applyChannelMerge: () => alloc("merge"),
        applyChannelShuffle: (id) => alloc(`shuffle-${id}`),
        applyPremultiplyAlpha: (id) => alloc(`premul-${id}`),
        applyColorSpaceDecompose: () => [alloc("x"), alloc("y"), alloc("z")],
        applyColorSpaceCompose: () => alloc("compose"),
        applyLuminance: (id) => alloc(`lum-${id}`),
        applyChannelClamp: (id) => alloc(`clamp-${id}`),
        applyChannelMath: () => alloc("math"),
        applyChannelMix: () => alloc("mix"),
        applyDropShadow: (id) => alloc(`shadow-${id}`),
        applyColorPalette: (id) => alloc(`palette-${id}`),
        applyNormalMap: (id) => alloc(`normal-${id}`),
        applyEdgeDetect: (id) => alloc(`edge-${id}`),
        applyCurvature: (id) => alloc(`curv-${id}`),
        applyAmbientOcclusion: (id) => alloc(`ao-${id}`),
        applyCurves: (id) => alloc(`curves-${id}`),
        applyColorBalance: (id) => alloc(`cb-${id}`),
        applyPosterize: (id) => alloc(`post-${id}`),
        applyPixelate: (id) => alloc(`pix-${id}`),
        applyScatter: () => alloc("scatter"),
        applyPattern: () => alloc("pattern"),
    } as unknown as GPUContext
    return { gpu, stats }
}

// Context helper — builds a minimal ExecutionContext with mock inputs

function makeImageHandle(textureId: string, width = 256, height = 256): ImageHandle {
    return {
        id: `handle-${textureId}`,
        width,
        height,
        refCount: 1,
        textureId,
        isGPU: true,
    }
}

function makeContext(
    gpu: GPUContext,
    inputs: Record<string, NodeOutput>,
    opts: { nodeId?: string; outputSize?: { width: number; height: number } } = {},
): ExecutionContext {
    return createMockContext({
        nodeId: opts.nodeId ?? "test-node",
        gpu,
        getInput: (id: string) => inputs[id] ?? null,
        outputSize: opts.outputSize ?? { width: 256, height: 256 },
    })
}

function outputTextureId(outputs: PortOutput[]): string | undefined {
    const image = outputs.find(o => o.output.type === "image")
    if (image && image.output.type === "image") return image.output.handle.textureId
    return undefined
}

// Switch node — the canonical pass-through case

describe("pass-through refcount: switch", () => {
    test("retains the selected input's texture when routing Input A", async () => {
        const { gpu, stats } = createMockGpu()
        const INPUT_TEX = "upstream-tex-a"
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "image", handle: makeImageHandle(INPUT_TEX) },
        }
        const outputs = await switchNode.execute({ selection: 1 }, makeContext(gpu, inputs))

        // Output textureId should be the same as the input (pass-through)
        expect(outputTextureId(outputs)).toBe(INPUT_TEX)
        // retainTexture must have been called on it
        expect(stats.retainCalls).toContain(INPUT_TEX)
    })

    test("retains the correct texture when Input B is selected", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "image", handle: makeImageHandle("tex-a") },
            "in-b": { type: "image", handle: makeImageHandle("tex-b") },
        }
        const outputs = await switchNode.execute({ selection: 2 }, makeContext(gpu, inputs))

        expect(outputTextureId(outputs)).toBe("tex-b")
        expect(stats.retainCalls).toContain("tex-b")
        // tex-a must NOT be retained (we didn't select it)
        expect(stats.retainCalls).not.toContain("tex-a")
    })

    test("falls back to the first connected input when the selected slot is empty", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-b": { type: "image", handle: makeImageHandle("fallback-tex") },
        }
        // Ask for Input A but only B is connected
        const outputs = await switchNode.execute({ selection: 1 }, makeContext(gpu, inputs))

        expect(outputTextureId(outputs)).toBe("fallback-tex")
        expect(stats.retainCalls).toContain("fallback-tex")
    })

    test("waits when no inputs are connected", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await switchNode.execute({ selection: 1 }, makeContext(gpu, {}))
        const out = outputs[0].output
        expect(isWaiting(out)).toBe(true)
        // Nothing to retain
        expect(stats.retainCalls).toHaveLength(0)
    })

    test("net refcount for the returned texture is non-negative after one execution", async () => {
        const { gpu, stats } = createMockGpu()
        const INPUT_TEX = "net-check"
        // Pre-register the texture as if it came from an upstream cache entry
        stats.refcounts[INPUT_TEX] = 1
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "image", handle: makeImageHandle(INPUT_TEX) },
        }
        await switchNode.execute({ selection: 1 }, makeContext(gpu, inputs))

        // Upstream still holds a refcount, Switch added its own → refcount ≥ 2
        expect(stats.refcounts[INPUT_TEX]).toBeGreaterThanOrEqual(2)
    })
})

// Multi-Blend single-layer: the use-after-free fixed in audit 8 (on
// Composite, since folded into Multi-Blend)

describe("pass-through refcount: multiBlend single-layer", () => {
    test("single-layer GPU path allocates a new texture (does not pass through)", async () => {
        const { gpu, stats } = createMockGpu()
        const LAYER_TEX = "layer-tex"
        const inputs: Record<string, NodeOutput> = {
            "in-layer1": { type: "image", handle: makeImageHandle(LAYER_TEX) },
        }
        const outputs = await multiBlendNode.execute(multiBlendNode.getDefaultParams(), makeContext(gpu, inputs) as any)
        const outId = outputTextureId(outputs)
        // The fix makes single-layer use blendTextures which allocates a new texture
        expect(outId).toBeTruthy()
        expect(outId).not.toBe(LAYER_TEX)
        // blendTextures was called with the layer as both source and dest
        expect(stats.allocations).toContain(outId)
    })

    test("single-layer with failed GPU path returns error (no raw pass-through)", async () => {
        // Force GPU failure by overriding blendTextures to return empty string
        const { gpu, stats } = createMockGpu()
        const failGpu: GPUContext = { ...gpu, blendTextures: () => "" } as GPUContext
        const inputs: Record<string, NodeOutput> = {
            "in-layer1": { type: "image", handle: makeImageHandle("tex-1") },
        }
        const outputs = await multiBlendNode.execute(multiBlendNode.getDefaultParams(), makeContext(failGpu, inputs) as any)
        const out = outputs[0].output
        // Audit 8 fix: this must NOT return the upstream handle; it returns error
        // (a GPU input has no CPU fallback).
        expect(out.type === "error" ? out.message : out.type).toBe("Failed to create owned copy of input image")
    })
})

// Image node — upstream pass-through path (layers bypassed)

describe("pass-through refcount: image upstream path", () => {
    test("retains the upstream texture when bypassing layers", async () => {
        const { gpu, stats } = createMockGpu()
        const UPSTREAM_TEX = "upstream-img"
        // Prime the refcount so hasTexture returns true inside the node.
        stats.refcounts[UPSTREAM_TEX] = 1
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeImageHandle(UPSTREAM_TEX) },
        }
        const outputs = await imageNode.execute(
            { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
            makeContext(gpu, inputs),
        )

        expect(outputTextureId(outputs)).toBe(UPSTREAM_TEX)
        // Expect two retains: one for snapshot state, one for cache output.
        const retainCount = stats.retainCalls.filter(id => id === UPSTREAM_TEX).length
        expect(retainCount).toBeGreaterThanOrEqual(2)
    })

    test("bypass path is skipped when params.locked is true", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeImageHandle("would-not-use") },
        }
        await imageNode.execute(
            { assetRef: "", canvasWidth: 1024, canvasHeight: 1024, locked: true },
            makeContext(gpu, inputs),
        )
        // When locked, the upstream is not consulted, so we should not have
        // retained that texture.
        expect(stats.retainCalls).not.toContain("would-not-use")
    })
})

// Generic invariant: no node should return an upstream textureId without
// retaining it. This is the rule every pass-through node must honour.

describe("pass-through refcount: invariant", () => {
    type PassThroughCase = {
        name: string
        run: (gpu: GPUContext, inputs: Record<string, NodeOutput>) => Promise<PortOutput[]>
        inputs: Record<string, NodeOutput>
        primeRefcounts?: Record<string, number>
    }

    const cases: PassThroughCase[] = [
        {
            name: "switch",
            run: (gpu, inputs) =>
                switchNode.execute({ selection: 1 }, makeContext(gpu, inputs)),
            inputs: { "in-a": { type: "image", handle: makeImageHandle("sw-in") } },
        },
        {
            name: "image (upstream bypass)",
            run: (gpu, inputs) =>
                imageNode.execute(
                    { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
                    makeContext(gpu, inputs),
                ),
            inputs: { "in-image": { type: "image", handle: makeImageHandle("img-in") } },
            primeRefcounts: { "img-in": 1 },
        },
    ]

    for (const c of cases) {
        test(`${c.name}: output texture is either a new allocation OR was retained`, async () => {
            const { gpu, stats } = createMockGpu()
            if (c.primeRefcounts) Object.assign(stats.refcounts, c.primeRefcounts)
            const outputs = await c.run(gpu, c.inputs)

            // Liveness: every case outputs an image.
            const outId = outputTextureId(outputs)
            expect(outId).toBeTruthy()
            const isNewAllocation = stats.allocations.includes(outId!)
            const wasRetained = stats.retainCalls.includes(outId!)
            // Rule: a brand-new output texture, or the node's own ref on the upstream.
            expect(isNewAllocation || wasRetained).toBe(true)
        })
    }
})

// Drift guard — every node flagged `isPassThrough: true` must appear in the
// `cases` list above. Adding a new pass-through node fails this check until
// a test case is added, ensuring the refcount invariant is exercised for it.

describe("pass-through refcount: drift guard", () => {
    test("every isPassThrough node in the registry has a test case", () => {
        const flagged = nodeRegistry.getAll()
            .filter(def => def.isPassThrough === true)
            .map(def => def.type)
            .sort()
        // Keep this list in sync with the `cases` array above.
        const tested = ["image", "switch"].sort()
        expect(flagged).toEqual(tested)
    })
})
