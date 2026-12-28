// MaterialBlend node tests (#146)
//
// Covers the channel-by-channel blend contract:
//   - Registration + port shape (A, B, optional mask, material output).
//   - Single-input shortcuts: only A → passthrough A (refcount-disciplined);
//     only B → passthrough B; neither → error.
//   - Albedo paths: no mask → gpu.blendTextures one-shot;
//     mask → blendTextures(opacity=1) + custom mask-lerp shader.
//   - Normal paths: neither side has normal → output has no normal;
//     both have normal → RNM shader invoked at A.normal's resolution;
//     A has normal but B doesn't → RNM still runs with a flat-up B;
//     B has normal but A doesn't → output uses B's resolution with flat-up A.
//   - Mask uses the connected texture id directly (no extra blank alloc).
//   - Refcount discipline mirrors Material: upstream textures retained.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { materialBlendNode } from "../src/nodes/material/materialBlend"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

// Mock GPU — tracks blendTextures, createBlankTexture, compileAndRunShader

interface ShaderCall {
    source: string
    inputTextureId: string
    width: number
    height: number
    paramsX: number
    additional: string[]
}

interface GpuStats {
    retainCalls: string[]
    releaseCalls: string[]
    allocations: string[]
    blendCalls: Array<{ baseId: string; topId: string; mode: number; opacity: number }>
    shaderCalls: ShaderCall[]
    blankTextureCalls: Array<{ r: number; g: number; b: number; a: number }>
    refcounts: Record<string, number>
}

function createMockGpu(opts: { shaderReturns?: { textureId: string; error: string } | null; blendReturns?: string | null } = {}): { gpu: GPUContext; stats: GpuStats } {
    const stats: GpuStats = {
        retainCalls: [],
        releaseCalls: [],
        allocations: [],
        blendCalls: [],
        shaderCalls: [],
        blankTextureCalls: [],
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
        retainTexture: (textureId: string) => {
            stats.retainCalls.push(textureId)
            stats.refcounts[textureId] = (stats.refcounts[textureId] ?? 0) + 1
        },
        releaseTexture: (textureId: string) => {
            stats.releaseCalls.push(textureId)
            const count = stats.refcounts[textureId] ?? 0
            if (count > 0) stats.refcounts[textureId] = count - 1
        },
        hasTexture: (textureId: string) => (stats.refcounts[textureId] ?? 0) > 0,
        getTextureSize: () => ({ width: 256, height: 256 }),
        createBlankTexture: (_w: number, _h: number, r: number, g: number, b: number, a: number) => {
            stats.blankTextureCalls.push({ r, g, b, a })
            return alloc("blank")
        },
        resizeTexture: () => alloc("resized"),
        blendTextures: (baseId: string, topId: string, mode: number, opacity: number) => {
            stats.blendCalls.push({ baseId, topId, mode, opacity })
            if (opts.blendReturns === undefined) {
                return alloc("blended")
            }
            return opts.blendReturns ?? ""
        },
        compileAndRunShader: (
            source: string,
            inputTextureId: string,
            width: number,
            height: number,
            paramsX: number,
            _py: number,
            _pz: number,
            _pw: number,
            additional?: string[],
        ) => {
            stats.shaderCalls.push({
                source,
                inputTextureId,
                width,
                height,
                paramsX,
                additional: additional ? [...additional] : [],
            })
            if (opts.shaderReturns === undefined) {
                return { textureId: alloc("shader-out"), error: "" }
            }
            return opts.shaderReturns
        },
    } as unknown as GPUContext
    return { gpu, stats }
}

// Helpers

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
): ExecutionContext {
    return createMockContext({
        gpu,
        getInput: (id: string) => inputs[id] ?? null,
        outputSize: { width: 256, height: 256 },
    })
}

function getMaterialOutput(outputs: PortOutput[]): Extract<NodeOutput, { type: "material" }> | undefined {
    const found = outputs.find(o => o.output.type === "material")
    if (!found || found.output.type !== "material") return undefined
    return found.output
}

function rnmShaderInvocation(stats: GpuStats): ShaderCall | undefined {
    // Match the B-normal input binding, which the RNM pass (and only it) declares
    // on both platforms - the MSL "Reoriented Normal Mapping" comment isn't in the
    // Windows HLSL twin (#162).
    return stats.shaderCalls.find(c => c.source.includes("materialBlendNormalRNM"))
}

function maskLerpShaderInvocation(stats: GpuStats): ShaderCall | undefined {
    return stats.shaderCalls.find(c => c.source.includes("materialBlendAlbedoMaskLerp"))
}

const DEFAULT_PARAMS = { mode: "normal" as const, opacity: 1 }

// Registration

describe("materialBlend node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("materialBlend")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("materialBlend")
        expect(def?.displayName).toBe("Material Blend")
    })

    test("has A + B material inputs, optional image mask, one material output", () => {
        expect(materialBlendNode.ports.inputs).toHaveLength(3)
        expect(materialBlendNode.ports.inputs[0].id).toBe("in-a")
        expect(materialBlendNode.ports.inputs[0].type).toBe("material")
        expect(materialBlendNode.ports.inputs[1].id).toBe("in-b")
        expect(materialBlendNode.ports.inputs[1].type).toBe("material")
        expect(materialBlendNode.ports.inputs[2].id).toBe("in-mask")
        expect(materialBlendNode.ports.inputs[2].type).toBe("image")
        expect(materialBlendNode.ports.outputs).toHaveLength(1)
        expect(materialBlendNode.ports.outputs[0].id).toBe("out-material")
        expect(materialBlendNode.ports.outputs[0].type).toBe("material")
    })

    test("default params are mode='normal' and opacity=1", () => {
        const defaults = materialBlendNode.getDefaultParams()
        expect(defaults.mode).toBe("normal")
        expect(defaults.opacity).toBe(1)
    })
})

// Single-input shortcuts (no shader work; refcount discipline)

describe("materialBlend node: single-input passthrough", () => {
    test("waits when both A and B are missing", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, {}))

        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.blendCalls).toHaveLength(0)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("passes A through (refcount-disciplined) when only A is connected", async () => {
        const { gpu, stats } = createMockGpu()
        stats.refcounts["a-albedo"] = 1
        stats.refcounts["a-normal"] = 1
        const inputs: Record<string, NodeOutput> = {
            "in-a": {
                type: "material",
                albedo: makeImageHandle("a-albedo"),
                normal: makeImageHandle("a-normal"),
            },
        }

        const outputs = await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))
        const material = getMaterialOutput(outputs)

        expect(material).toBeTruthy()
        expect(material!.albedo.textureId).toBe("a-albedo")
        expect(material!.normal?.textureId).toBe("a-normal")
        // No blend math runs in the single-input shortcut, but the node
        // still bakes a default-lit preview so the in-body NodePreview
        // shows the lit thumbnail — same Lambert shader Material Preview
        // uses with its default lighting.
        expect(stats.blendCalls).toHaveLength(0)
        expect(material!.preview?.textureId).toBeTruthy()
        const litCalls = stats.shaderCalls.filter(c => c.source.includes("lightAngle"))
        expect(litCalls).toHaveLength(1)
        // Bundle holds independent refs.
        expect(stats.refcounts["a-albedo"]).toBeGreaterThanOrEqual(2)
        expect(stats.refcounts["a-normal"]).toBeGreaterThanOrEqual(2)
    })

    test("passes B through (refcount-disciplined) when only B is connected", async () => {
        const { gpu, stats } = createMockGpu()
        stats.refcounts["b-albedo"] = 1
        const inputs: Record<string, NodeOutput> = {
            "in-b": {
                type: "material",
                albedo: makeImageHandle("b-albedo"),
            },
        }

        const outputs = await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))
        const material = getMaterialOutput(outputs)

        expect(material).toBeTruthy()
        expect(material!.albedo.textureId).toBe("b-albedo")
        expect(material!.normal).toBe(undefined)
        expect(stats.refcounts["b-albedo"]).toBeGreaterThanOrEqual(2)
    })
})

// Albedo blend paths

describe("materialBlend node: albedo blend", () => {
    test("uses gpu.blendTextures with the chosen mode + opacity when no mask connected", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "material", albedo: makeImageHandle("a-albedo") },
            "in-b": { type: "material", albedo: makeImageHandle("b-albedo") },
        }

        const outputs = await materialBlendNode.execute(
            { mode: "multiply", opacity: 0.5 },
            makeContext(gpu, inputs),
        )

        expect(stats.blendCalls).toHaveLength(1)
        // multiply = 1 in BLEND_MODE_MAP.
        expect(stats.blendCalls[0]).toEqual({
            baseId: "a-albedo",
            topId: "b-albedo",
            mode: 1,
            opacity: 0.5,
        })
        // No mask, so no extra mask-lerp shader pass.
        expect(maskLerpShaderInvocation(stats)).toBe(undefined)

        const material = getMaterialOutput(outputs)
        expect(material).toBeTruthy()
        expect(material!.albedo.textureId).toBeTruthy()
        expect(material!.albedo.textureId).not.toBe("a-albedo")
        expect(material!.albedo.width).toBe(256)
    })

    test("with a mask: runs blendTextures at opacity=1 then a mask-lerp shader pass", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "material", albedo: makeImageHandle("a-albedo") },
            "in-b": { type: "material", albedo: makeImageHandle("b-albedo") },
            "in-mask": { type: "image", handle: makeImageHandle("mask-tex") },
        }

        await materialBlendNode.execute(
            { mode: "overlay", opacity: 0.4 },
            makeContext(gpu, inputs),
        )

        // First call: full-strength blend.
        expect(stats.blendCalls).toHaveLength(1)
        expect(stats.blendCalls[0].opacity).toBe(1.0)
        expect(stats.blendCalls[0].mode).toBe(3)  // overlay

        // Mask-lerp shader was invoked with A as base and the mask in slot 4.
        const lerp = maskLerpShaderInvocation(stats)
        expect(lerp).toBeTruthy()
        expect(lerp!.inputTextureId).toBe("a-albedo")
        expect(lerp!.paramsX).toBe(0.4)
        expect(lerp!.additional[1]).toBe("mask-tex")

        // The intermediate full-strength blend was released after the lerp.
        const intermediate = lerp!.additional[0]
        expect(stats.releaseCalls).toContain(intermediate)
    })

    test("output albedo size matches A's dimensions, not B's", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "material", albedo: makeImageHandle("a-albedo", 512, 256) },
            "in-b": { type: "material", albedo: makeImageHandle("b-albedo", 1024, 1024) },
        }

        const outputs = await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))
        const material = getMaterialOutput(outputs)

        expect(material!.albedo.width).toBe(512)
        expect(material!.albedo.height).toBe(256)
        // The mix size rule (#875): A's size, with B's albedo stretched to it.
        expect(stats.blendCalls[0].topId.startsWith("resized")).toBe(true)
    })
})

// Normal blend paths

describe("materialBlend node: normal blend (RNM)", () => {
    test("does not run RNM when neither material carries a normal", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "material", albedo: makeImageHandle("a-albedo") },
            "in-b": { type: "material", albedo: makeImageHandle("b-albedo") },
        }

        const outputs = await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))
        const material = getMaterialOutput(outputs)

        expect(rnmShaderInvocation(stats)).toBe(undefined)
        expect(material!.normal).toBe(undefined)
    })

    test("runs RNM at A.normal's dimensions when both materials carry normals", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": {
                type: "material",
                albedo: makeImageHandle("a-albedo"),
                normal: makeImageHandle("a-normal", 512, 512),
            },
            "in-b": {
                type: "material",
                albedo: makeImageHandle("b-albedo"),
                normal: makeImageHandle("b-normal", 256, 256),
            },
        }

        const outputs = await materialBlendNode.execute(
            { mode: "normal", opacity: 0.75 },
            makeContext(gpu, inputs),
        )

        const rnm = rnmShaderInvocation(stats)
        expect(rnm).toBeTruthy()
        expect(rnm!.inputTextureId).toBe("a-normal")
        expect(rnm!.width).toBe(512)
        expect(rnm!.height).toBe(512)
        expect(rnm!.paramsX).toBe(0.75)
        // B.normal binds at slot 3.
        expect(rnm!.additional[0]).toBe("b-normal")
        // With no mask connected the blend synthesises an all-white one and
        // binds it at slot 4. Asserted through the SHADER BINDING rather than
        // by counting white 1x1 allocations: since #586 the ao and opacity
        // channel defaults are also white 1x1s, so a global count no longer
        // isolates the mask.
        expect(rnm!.additional[1]).toBeTruthy()
        expect(rnm!.additional[1]).not.toBe("mask-tex")
        const material = getMaterialOutput(outputs)
        expect(material!.normal?.width).toBe(512)
    })

    test("substitutes flat-up for B when only A has a normal", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": {
                type: "material",
                albedo: makeImageHandle("a-albedo"),
                normal: makeImageHandle("a-normal", 512, 512),
            },
            "in-b": { type: "material", albedo: makeImageHandle("b-albedo") },
        }

        await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))

        const rnm = rnmShaderInvocation(stats)
        expect(rnm).toBeTruthy()
        expect(rnm!.inputTextureId).toBe("a-normal")
        // A flat-up texture got allocated for B's slot — (0.5, 0.5, 1.0, 1.0).
        const flatAllocs = stats.blankTextureCalls.filter(c => c.r === 0.5 && c.g === 0.5 && c.b === 1)
        expect(flatAllocs).toHaveLength(1)
        // And it was released after the shader call.
        const flatId = stats.allocations.find(a => a.startsWith("blank-"))!
        expect(stats.releaseCalls).toContain(flatId)
    })

    test("sizes output to B and substitutes flat-up for A when only B has a normal", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "material", albedo: makeImageHandle("a-albedo") },
            "in-b": {
                type: "material",
                albedo: makeImageHandle("b-albedo"),
                normal: makeImageHandle("b-normal", 1024, 512),
            },
        }

        const outputs = await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))

        const rnm = rnmShaderInvocation(stats)
        expect(rnm).toBeTruthy()
        // Output dim follows B since A has no normal.
        expect(rnm!.width).toBe(1024)
        expect(rnm!.height).toBe(512)
        // The base sampler is a flat-up texture we allocated for A.
        const flatAllocs = stats.blankTextureCalls.filter(c => c.r === 0.5 && c.g === 0.5 && c.b === 1)
        expect(flatAllocs.length).toBeGreaterThanOrEqual(1)
        const material = getMaterialOutput(outputs)
        expect(material!.normal?.width).toBe(1024)
    })

    test("uses the connected mask texture directly for the normal pass", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": {
                type: "material",
                albedo: makeImageHandle("a-albedo"),
                normal: makeImageHandle("a-normal"),
            },
            "in-b": {
                type: "material",
                albedo: makeImageHandle("b-albedo"),
                normal: makeImageHandle("b-normal"),
            },
            "in-mask": { type: "image", handle: makeImageHandle("mask-tex") },
        }

        await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))

        const rnm = rnmShaderInvocation(stats)
        expect(rnm).toBeTruthy()
        // Mask binds at slot 4 (additional[1]).
        expect(rnm!.additional[1]).toBe("mask-tex")
        // The connected mask is bound directly - no synthesised stand-in.
        // Checked at the binding rather than by counting white 1x1 allocations,
        // which since #586 also covers the ao / opacity channel defaults.
        const synthesised = stats.shaderCalls
            .filter(c => c.source.includes("materialBlendNormalRNM"))
            .filter(c => c.additional[1] !== "mask-tex")
        expect(synthesised).toHaveLength(0)
    })
})

// Error paths

describe("materialBlend node: errors", () => {
    test("errors when gpu.blendTextures fails", async () => {
        const { gpu } = createMockGpu({ blendReturns: null })
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "material", albedo: makeImageHandle("a-albedo") },
            "in-b": { type: "material", albedo: makeImageHandle("b-albedo") },
        }

        const outputs = await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))
        expect(outputs[0].output.type).toBe("error")
    })

    test("errors when the RNM shader fails", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const inputs: Record<string, NodeOutput> = {
            "in-a": {
                type: "material",
                albedo: makeImageHandle("a-albedo"),
                normal: makeImageHandle("a-normal"),
            },
            "in-b": {
                type: "material",
                albedo: makeImageHandle("b-albedo"),
                normal: makeImageHandle("b-normal"),
            },
        }

        const outputs = await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))
        expect(outputs[0].output.type).toBe("error")
    })
})

// Refcount discipline (parity with the Material pass-through invariant)

describe("materialBlend node: refcount discipline", () => {
    test("upstream albedo textures are not released when MaterialBlend runs", async () => {
        const { gpu, stats } = createMockGpu()
        stats.refcounts["a-albedo"] = 1
        stats.refcounts["b-albedo"] = 1
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "material", albedo: makeImageHandle("a-albedo") },
            "in-b": { type: "material", albedo: makeImageHandle("b-albedo") },
        }

        await materialBlendNode.execute(DEFAULT_PARAMS, makeContext(gpu, inputs))

        // Bundled output owns a fresh texture (blendTextures alloc), not the
        // upstream A/B textures; upstreams are still 1-referenced.
        expect(stats.refcounts["a-albedo"]).toBe(1)
        expect(stats.refcounts["b-albedo"]).toBe(1)
        expect(stats.releaseCalls).not.toContain("a-albedo")
        expect(stats.releaseCalls).not.toContain("b-albedo")
    })
})
