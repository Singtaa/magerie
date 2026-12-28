// Material + Material Preview node tests (#146)
//
// Covers:
//   - Registry registration + port shape for both nodes.
//   - Material pass-through dataflow: albedo + optional normal flow into a
//     `material` bundle with refcount discipline matching the pass-through
//     invariant. Missing albedo is an error.
//   - Material Preview executes the flat Lambert shader when given a
//     material, sizes its output to match the upstream albedo, allocates
//     + releases a default normal when none is connected, and surfaces
//     a shader error.

import { skip, describe, describeIf, test, expect, missing, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { materialNode, bakeEmissive, NO_EMISSIVE } from "../src/nodes/material"
import { materialPreviewNode } from "../src/nodes/materialPreview"
import { renderLitPreview } from "../src/nodes/material/litPreview"
import { nodeRegistry } from "../src/nodes"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { isWaiting } from "./test-helpers"

// Mock GPU — minimal surface for these tests

interface GpuStats {
    retainCalls: string[]
    releaseCalls: string[]
    allocations: string[]
    shaderCalls: number
    shaderArgs: Array<{ width: number; height: number; additional?: string[] }>
    blankTextureCalls: number
    refcounts: Record<string, number>
}

function createMockGpu(opts: { shaderReturns?: { textureId: string; error: string } | null } = {}): { gpu: GPUContext; stats: GpuStats } {
    const stats: GpuStats = {
        retainCalls: [],
        releaseCalls: [],
        allocations: [],
        shaderCalls: 0,
        shaderArgs: [],
        blankTextureCalls: 0,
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
        createBlankTexture: () => {
            stats.blankTextureCalls++
            return alloc("blank")
        },
        compileAndRunShader: (
            _source: string,
            _inputTextureId: string,
            width: number,
            height: number,
            _px: number,
            _py: number,
            _pz: number,
            _pw: number,
            additional?: string[],
        ) => {
            stats.shaderCalls++
            stats.shaderArgs.push({ width, height, additional: additional ? [...additional] : undefined })
            if (opts.shaderReturns === undefined) {
                return { textureId: alloc("material-preview-out"), error: "" }
            }
            return opts.shaderReturns
        },
    } as unknown as GPUContext
    return { gpu, stats }
}

// Context helper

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

function getImageOutput(outputs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const found = outputs.find(o => o.output.type === "image")
    if (!found || found.output.type !== "image") return undefined
    return found.output
}

// Material — registry + port shape

describe("material node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("material")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("material")
        expect(def?.displayName).toBe("Material")
    })

    test("carries the full eight-channel PBR set on image inputs, one material output", () => {
        // 4 at #427 Phase 1; height / ao / emissive / opacity added in #586 to
        // reach the channel set a Substance-style material graph expects.
        expect(materialNode.ports.inputs).toHaveLength(8)
        expect(materialNode.ports.inputs.map(p => p.id)).toEqual([
            "in-albedo", "in-normal", "in-roughness", "in-metallic",
            "in-height", "in-ao", "in-emissive", "in-opacity",
        ])
        expect(materialNode.ports.inputs.every(p => p.type === "image")).toBe(true)
        expect(materialNode.ports.outputs).toHaveLength(1)
        expect(materialNode.ports.outputs[0].id).toBe("out-material")
        expect(materialNode.ports.outputs[0].type).toBe("material")
    })
})

// Material — dataflow + refcount discipline

describe("material node: dataflow", () => {
    test("retains the albedo texture and emits a material bundle carrying it", async () => {
        const { gpu, stats } = createMockGpu()
        const INPUT_TEX = "upstream-albedo"
        const inputs: Record<string, NodeOutput> = {
            "in-albedo": { type: "image", handle: makeImageHandle(INPUT_TEX) },
        }

        const outputs = await materialNode.execute({}, makeContext(gpu, inputs))

        const material = getMaterialOutput(outputs)
        expect(material).toBeTruthy()
        expect(material!.albedo.textureId).toBe(INPUT_TEX)
        expect(material!.normal).toBe(undefined)
        // Refcount discipline: Material retained the upstream texture so
        // its bundle survives upstream cache eviction.
        expect(stats.retainCalls).toContain(INPUT_TEX)
    })

    test("retains both albedo and normal when normal is connected", async () => {
        const { gpu, stats } = createMockGpu()
        const ALBEDO_TEX = "upstream-albedo"
        const NORMAL_TEX = "upstream-normal"
        const inputs: Record<string, NodeOutput> = {
            "in-albedo": { type: "image", handle: makeImageHandle(ALBEDO_TEX) },
            "in-normal": { type: "image", handle: makeImageHandle(NORMAL_TEX) },
        }

        const outputs = await materialNode.execute({}, makeContext(gpu, inputs))
        const material = getMaterialOutput(outputs)

        expect(material).toBeTruthy()
        expect(material!.albedo.textureId).toBe(ALBEDO_TEX)
        expect(material!.normal?.textureId).toBe(NORMAL_TEX)
        expect(stats.retainCalls).toContain(ALBEDO_TEX)
        expect(stats.retainCalls).toContain(NORMAL_TEX)
    })

    test("waits when albedo input is missing", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await materialNode.execute({}, makeContext(gpu, {}))

        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.retainCalls).toHaveLength(0)
    })

    test("net refcount for the albedo texture is at least 2 (upstream + bundle)", async () => {
        const { gpu, stats } = createMockGpu()
        const INPUT_TEX = "net-check"
        stats.refcounts[INPUT_TEX] = 1
        const inputs: Record<string, NodeOutput> = {
            "in-albedo": { type: "image", handle: makeImageHandle(INPUT_TEX) },
        }

        await materialNode.execute({}, makeContext(gpu, inputs))

        // Same pass-through invariant as the Switch node — see
        // js/tests/passthrough-refcount.test.tsx.
        expect(stats.refcounts[INPUT_TEX]).toBeGreaterThanOrEqual(2)
    })

    test("bakes a default-lit preview texture distinct from the albedo", async () => {
        // The in-body NodePreview should show the lit surface (matching
        // Material Preview's default look), not the raw albedo. Material's
        // execute runs the Lambert shader at default angle/elevation and
        // ships the result as the bundle's `preview` channel.
        const { gpu, stats } = createMockGpu({
            shaderReturns: { textureId: "lit-preview", error: "" },
        })
        const inputs: Record<string, NodeOutput> = {
            "in-albedo": { type: "image", handle: makeImageHandle("upstream") },
        }

        const outputs = await materialNode.execute({}, makeContext(gpu, inputs))
        const material = getMaterialOutput(outputs)

        expect(material).toBeTruthy()
        expect(material!.preview?.textureId).toBe("lit-preview")
        expect(material!.preview!.textureId).not.toBe(material!.albedo.textureId)
        // Exactly one lit-shader pass: the default-lit bake. The shader
        // received the default light angle (3π/4) and elevation (π/4).
        expect(stats.shaderCalls).toBe(1)
    })

    test("preview bake falls through cleanly when no GPU is available", async () => {
        // CPU-only contexts (test envs, headless tools) shouldn't crash —
        // the node ships a valid bundle without a preview field, and the
        // pipeline falls back to the raw albedo for the in-body thumbnail.
        const inputs: Record<string, NodeOutput> = {
            "in-albedo": { type: "image", handle: makeImageHandle("upstream") },
        }
        const ctx: ExecutionContext = {
            nodeId: "no-gpu",
            getInput: (portId: string) => inputs[portId] ?? null,
            reportProgress: () => { /* noop */ },
            isCancelled: () => false,
            readAsset: () => null,
            outputSize: { width: 256, height: 256 },
            getState: () => undefined,
            setState: () => { /* noop */ },
            gpu: undefined,
        } as unknown as ExecutionContext

        const outputs = await materialNode.execute({}, ctx)
        const material = getMaterialOutput(outputs)
        expect(material).toBeTruthy()
        expect(material!.preview).toBe(undefined)
    })
})

// Roughness / metallic channels (#427 Phase 1)

describe("material node: roughness/metallic channels (#427 Phase 1)", () => {
    test("has roughness/metallic slider schemas + defaults (persist via the generic param system)", () => {
        const params = materialNode.getDefaultParams()
        expect(params.roughness).toBe(0.5)
        expect(params.metallic).toBe(0)
        expect(materialNode.parameters.roughness?.type).toBe("slider")
        expect(materialNode.parameters.metallic?.type).toBe("slider")
    })

    test("a non-default roughness/metallic reaches execute intact (save/load proxy)", async () => {
        const { gpu: base } = createMockGpu()
        // The value each unwired channel was baked at, by its texture id.
        const baked = new Map<string, number>()
        const gpu: GPUContext = {
            ...base,
            createBlankTexture: (w: number, h: number, r: number, g: number, b: number, a: number) => {
                const id = base.createBlankTexture(w, h, r, g, b, a)
                baked.set(id, r)
                return id
            },
        }
        const inputs: Record<string, NodeOutput> = { "in-albedo": { type: "image", handle: makeImageHandle("albedo") } }
        const outputs = await materialNode.execute({ roughness: 0.9, metallic: 1 }, makeContext(gpu, inputs))
        const mat = getMaterialOutput(outputs)!
        expect(baked.get(mat.roughness?.isGPU ? mat.roughness.textureId : "")).toBe(0.9)
        expect(baked.get(mat.metallic?.isGPU ? mat.metallic.textureId : "")).toBe(1)
    })

    test("retains connected roughness + metallic textures (refcount discipline)", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-albedo": { type: "image", handle: makeImageHandle("albedo") },
            "in-roughness": { type: "image", handle: makeImageHandle("rough") },
            "in-metallic": { type: "image", handle: makeImageHandle("metal") },
        }
        const outputs = await materialNode.execute({ roughness: 0.5, metallic: 0 }, makeContext(gpu, inputs))
        const mat = getMaterialOutput(outputs)!
        expect(mat.roughness?.isGPU && mat.roughness.textureId).toBe("rough")   // pass-through
        expect(mat.metallic?.isGPU && mat.metallic.textureId).toBe("metal")
        expect(stats.retainCalls).toContain("rough")   // retained (+1 refcount, bundle owns)
        expect(stats.retainCalls).toContain("metal")
    })

    test("bakes the scalar into a 1x1 texture when a channel port is unconnected", async () => {
        const { gpu } = createMockGpu()
        const inputs: Record<string, NodeOutput> = { "in-albedo": { type: "image", handle: makeImageHandle("albedo") } }
        const outputs = await materialNode.execute({ roughness: 0.7, metallic: 1 }, makeContext(gpu, inputs))
        const mat = getMaterialOutput(outputs)!
        // Materialized as 1x1 GPU textures so the scalar propagates through the bundle.
        expect(mat.roughness?.isGPU).toBe(true)
        expect(mat.roughness?.width).toBe(1)
        expect(mat.metallic?.isGPU).toBe(true)
        expect(mat.metallic?.width).toBe(1)
    })
})

describe("material node: the Emissive colour (#1483)", () => {
    const image = (id: string, w = 256, h = 256): NodeOutput => ({ type: "image", handle: makeImageHandle(id, w, h) })
    const run = async (emissive: string | undefined, inputs: Record<string, NodeOutput>) => {
        const { gpu, stats } = createMockGpu()
        const outputs = await materialNode.execute({ ...materialNode.getDefaultParams(), ...(emissive ? { emissive } : {}) }, makeContext(gpu, inputs))
        return { mat: getMaterialOutput(outputs), stats, waiting: isWaiting(outputs[0].output) }
    }
    const id = (h: ImageHandle | undefined) => (h?.isGPU ? h.textureId : undefined)

    test("a colour control that can be None, and is by default", () => {
        expect(materialNode.parameters.emissive).toMatchObject({ type: "color", label: "Emissive", allowNone: true, default: NO_EMISSIVE })
        expect(materialNode.getDefaultParams().emissive).toBe(NO_EMISSIVE)
    })

    test("None and white pass a wired map through; None with no map is no glow", async () => {
        for (const colour of [undefined, "#ffffff"]) {
            const { mat, stats } = await run(colour, { "in-albedo": image("albedo"), "in-emissive": image("glow") })
            expect(id(mat!.emissive)).toBe("glow")
            expect(stats.retainCalls).toContain("glow")
            // The preview alone.
            expect(stats.shaderCalls).toBe(1)
        }
        expect((await run(undefined, { "in-albedo": image("albedo") })).mat!.emissive).toBe(undefined)
        expect((await run("#000000", { "in-albedo": image("albedo"), "in-emissive": image("glow") })).mat!.emissive).toBe(undefined)
    })

    test("a colour over a map is one pass at the map's size; with no map it is one pixel", async () => {
        const tinted = await run("#ff8000", { "in-albedo": image("albedo"), "in-emissive": image("glow", 64, 32) })
        expect(tinted.stats.shaderCalls).toBe(2)
        expect(tinted.stats.shaderArgs[0]).toMatchObject({ width: 64, height: 32 })
        expect(id(tinted.mat!.emissive)).not.toBe("glow")
        const alone = await run("#ff8000", { "in-albedo": image("albedo") })
        expect([alone.mat!.emissive!.width, alone.mat!.emissive!.height]).toEqual([1, 1])
    })

    test("no Albedo: a glow makes a material on one white pixel, sized in the preview by its map; no glow waits", async () => {
        const { mat, stats } = await run(undefined, { "in-emissive": image("glow", 64, 32) })
        expect([mat!.albedo.width, mat!.albedo.height]).toEqual([1, 1])
        expect(id(mat!.emissive)).toBe("glow")
        expect(stats.shaderArgs[0]).toMatchObject({ width: 64, height: 32 })
        expect((await run("#ff8000", {})).mat).toBeTruthy()
        expect((await run(undefined, {})).waiting).toBe(true)
        expect((await run(undefined, { "in-normal": image("normal") })).waiting).toBe(true)
    })
})

describeIf(isGPUAvailable(), "the Emissive colour over a map (real GPU, #1483)", () => {
    test("multiplies as light and keeps the map's tiling", () => {
        const gpu = createGPUContext()!
        const map = gpu.createBlankTexture(4, 4, 0.5, 1, 1, 1)
        const handle: ImageHandle = { id: "m", width: 4, height: 4, refCount: 1, textureId: map, isGPU: true, tiles: true }
        const out = bakeEmissive(handle, "#ff8000", gpu)!
        if (!out.isGPU) throw new Error("no texture")
        const p = readTexture(out.textureId)!.at(1, 1)
        // Red whole, so the map's half stays; green the colour's half; blue none.
        for (const [got, want] of [[p.r, 128], [p.g, 128], [p.b, 0], [p.a, 255]]) expect(Math.abs(got - want)).toBeLessThanOrEqual(1)
        expect(out.tiles).toBe(true)
        gpu.releaseTexture(out.textureId)
        gpu.releaseTexture(map)
    })
})

describe("lit preview specular (#427 Phase 1, real GPU)", () => {
    test("metallic=1 renders a brighter highlight than the metallic=0 baseline", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        // Flat mid-gray albedo, glossy roughness, straight-on light (elevation pi/2)
        // so the specular is strong + uniform across the surface.
        const albedoId = gpu.createBlankTexture(4, 4, 0.6, 0.6, 0.6, 1.0)
        const roughId = gpu.createBlankTexture(1, 1, 0.5, 0.5, 0.5, 1.0)
        const metal0Id = gpu.createBlankTexture(1, 1, 0.0, 0.0, 0.0, 1.0)
        const metal1Id = gpu.createBlankTexture(1, 1, 1.0, 1.0, 1.0, 1.0)
        const albedo = makeImageHandle(albedoId, 4, 4)
        const rough = makeImageHandle(roughId, 1, 1)
        const light = Math.PI / 2
        const lambert = renderLitPreview(gpu, albedo, undefined, 0, light, rough, makeImageHandle(metal0Id, 1, 1))
        const metal = renderLitPreview(gpu, albedo, undefined, 0, light, rough, makeImageHandle(metal1Id, 1, 1))
        try {
            expect("textureId" in lambert).toBe(true)
            expect("textureId" in metal).toBe(true)
            if (!("textureId" in lambert) || !("textureId" in metal)) return
            const lumaOf = (texId: string): number => {
                const rb = gpu.readbackTexture(texId)!
                return rb.data[0] + rb.data[1] + rb.data[2]
            }
            // The specular highlight (metallic) is brighter than the Lambert baseline.
            expect(lumaOf(metal.textureId)).toBeGreaterThan(lumaOf(lambert.textureId))
            gpu.releaseTexture(lambert.textureId)
            gpu.releaseTexture(metal.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(roughId)
            gpu.releaseTexture(metal0Id)
            gpu.releaseTexture(metal1Id)
        }
    })

    test("a below-knee dielectric keeps its brightness (soft-knee tonemap is identity there)", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        // A dielectric whose lit colour lands below the 0.8 knee -> identity
        // tonemap. The pre-#427 1-exp(-c) curve dimmed this; the knee must not.
        //
        // Albedo re-baselined 0.3 -> 0.6 for #580: albedo is now sRGB-decoded, so
        // 0.3 fell to 0.3^2.2 = 0.07 linear and the lit value dropped to ~0.44,
        // squeezing the identity-vs-dimming margin from 30 levels to 16. At 0.6
        // (0.325 linear) the lit value is ~0.734 - still under the knee - and the
        // margin is back to ~33.
        const albedoId = gpu.createBlankTexture(4, 4, 0.6, 0.6, 0.6, 1.0)
        const roughId = gpu.createBlankTexture(1, 1, 0.5, 0.5, 0.5, 1.0)
        const metal0Id = gpu.createBlankTexture(1, 1, 0.0, 0.0, 0.0, 1.0)
        const albedo = makeImageHandle(albedoId, 4, 4)
        const out = renderLitPreview(gpu, albedo, undefined, 0, Math.PI / 2, makeImageHandle(roughId, 1, 1), makeImageHandle(metal0Id, 1, 1))
        try {
            expect("textureId" in out).toBe(true)
            if (!("textureId" in out)) return
            const rb = gpu.readbackTexture(out.textureId)!
            // Derived rather than hardcoded so a future colour-space or lighting
            // change re-baselines itself instead of silently going vacuous.
            //   linear albedo   0.6^2.2                        = 0.3250
            //   NdotL = 1 (elevation pi/2), ambient 0.15
            //   diffuse         0.3250 * 1.15                  = 0.3738
            //   spec            NdotH = 1, shininess 64 -> 9   -> 0.04 * 9 = 0.36
            //   lit             0.3738 + 0.36                  = 0.7338  (< 0.8 knee)
            const lit = Math.pow(0.6, 2.2) * 1.15 + 0.04 * ((64 + 8) / 8)
            expect(lit).toBeLessThan(0.8)                       // still below the knee
            const identity = Math.pow(lit, 1 / 2.2) * 255       // ~222
            const dimmed = Math.pow(1 - Math.exp(-lit), 1 / 2.2) * 255  // pre-#427, ~189
            expect(identity - dimmed).toBeGreaterThan(25)       // the test can discriminate
            expect(rb.data[0]).toBeGreaterThan((identity + dimmed) / 2)
            gpu.releaseTexture(out.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(roughId)
            gpu.releaseTexture(metal0Id)
        }
    })

    test("propagates the source albedo alpha instead of writing 1.0 (#427 Phase 2)", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const roughId = gpu.createBlankTexture(1, 1, 0.5, 0.5, 0.5, 1.0)
        const metal0Id = gpu.createBlankTexture(1, 1, 0.0, 0.0, 0.0, 1.0)
        // A lit dielectric at three source alphas. (The RGB byte-identity pin is the
        // opaque golden above; the alpha channel is stored straight, so it is a clean
        // propagation check regardless of premultiplied RGB.)
        const cases: Array<[number, number]> = [[1.0, 255], [0.5, 128], [0.0, 0]]
        try {
            for (const [srcA, wantA] of cases) {
                const albedoId = gpu.createBlankTexture(4, 4, 0.6, 0.6, 0.6, srcA)
                const out = renderLitPreview(gpu, makeImageHandle(albedoId, 4, 4), undefined, 0, Math.PI / 2, makeImageHandle(roughId, 1, 1), makeImageHandle(metal0Id, 1, 1))
                if (!("textureId" in out)) { expect(false).toBe(true); gpu.releaseTexture(albedoId); return }
                const rb = gpu.readbackTexture(out.textureId)!
                expect(Math.abs(rb.data[3] - wantA)).toBeLessThanOrEqual(4)
                gpu.releaseTexture(out.textureId)
                gpu.releaseTexture(albedoId)
            }
        } finally {
            gpu.releaseTexture(roughId)
            gpu.releaseTexture(metal0Id)
        }
    })
})

// Material Preview — registry + port shape

/** The node's params with the light at (degrees). */
const lit = (lightAngle: number, lightElevation: number) =>
    ({ ...materialPreviewNode.getDefaultParams(), lightAngle, lightElevation })

describe("materialPreview node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("materialPreview")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("materialPreview")
        expect(def?.displayName).toBe("Material Preview")
    })

    test("has a material input, the light's two number inputs, and one image output", () => {
        expect(materialPreviewNode.ports.inputs.map(p => `${p.id}:${p.type}`)).toEqual([
            "in-material:material", "in-param-lightAngle:number", "in-param-lightElevation:number",
        ])
        expect(materialPreviewNode.ports.outputs).toHaveLength(1)
        expect(materialPreviewNode.ports.outputs[0].id).toBe("out-image")
        expect(materialPreviewNode.ports.outputs[0].type).toBe("image")
    })

    test("declares hasOwnPreview and userSized capabilities", () => {
        expect(materialPreviewNode.capabilities?.hasOwnPreview).toBe(true)
        expect(materialPreviewNode.capabilities?.userSized).toBe(true)
    })

    test("default params place the light at top-left, mid elevation, in degrees", () => {
        const defaults = materialPreviewNode.getDefaultParams()
        // Top-left = 135 degrees; mid-elevation = 45 (v2 is degrees, as
        // Material Light was). The geometric intent, so a value tweak in one
        // place doesn't silently drift from the other.
        expect(defaults.lightAngle).toBeGreaterThan(90)
        expect(defaults.lightAngle).toBeLessThan(180)
        expect(defaults.lightElevation).toBeGreaterThan(0)
        expect(defaults.lightElevation).toBeLessThan(90)
    })
})

// Material Preview — execution paths

describe("materialPreview node: dataflow", () => {
    test("invokes the flat-lit shader when given a GPU material input", async () => {
        const { gpu, stats } = createMockGpu()
        const ALBEDO_TEX = "albedo-tex"
        const inputs: Record<string, NodeOutput> = {
            "in-material": {
                type: "material",
                albedo: makeImageHandle(ALBEDO_TEX),
            },
        }

        const outputs = await materialPreviewNode.execute(
            lit(57, 29),
            makeContext(gpu, inputs),
        )

        expect(stats.shaderCalls).toBe(1)
        const image = getImageOutput(outputs)
        expect(image).toBeTruthy()
        expect(image!.handle.isGPU).toBe(true)
        expect(image!.handle.textureId).toBeTruthy()
    })

    test("output resolution matches the upstream albedo's dimensions", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-material": {
                type: "material",
                // Non-square dims so we'd catch a fixed-512 leak.
                albedo: makeImageHandle("hd-albedo", 1280, 720),
            },
        }

        await materialPreviewNode.execute(
            lit(0, 0),
            makeContext(gpu, inputs),
        )

        expect(stats.shaderArgs[0]).toBeTruthy()
        expect(stats.shaderArgs[0].width).toBe(1280)
        expect(stats.shaderArgs[0].height).toBe(720)
    })

    test("allocates and releases a default for every channel the material lacks", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-material": {
                type: "material",
                albedo: makeImageHandle("albedo"),
            },
        }

        await materialPreviewNode.execute(
            lit(0, 0),
            makeContext(gpu, inputs),
        )

        // #427 Phase 1: normal + roughness + metallic all default to a 1x1 blank.
        expect(stats.blankTextureCalls).toBe(6)
        const blanks = stats.allocations.filter(a => a.startsWith("blank-"))
        expect(blanks.length).toBe(6)
        // Each was bound as an extra sampler and released after the shader — no leak.
        for (const b of blanks) {
            expect(stats.shaderArgs[0].additional).toContain(b)
            expect(stats.releaseCalls).toContain(b)
        }
    })

    test("binds the connected normal and defaults only the channels that are missing", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-material": {
                type: "material",
                albedo: makeImageHandle("albedo"),
                normal: makeImageHandle("normal"),
            },
        }

        await materialPreviewNode.execute(
            lit(0, 0),
            makeContext(gpu, inputs),
        )

        // Normal is connected, so no blank for it; roughness, metallic, ao,
        // emissive and opacity all default (5 blanks).
        expect(stats.blankTextureCalls).toBe(5)
        expect(stats.shaderArgs[0].additional).toContain("normal")
    })

    test("waits when material input is missing", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await materialPreviewNode.execute(
            lit(0, 0),
            makeContext(gpu, {}),
        )

        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toBe(0)
    })

    test("surfaces shader compile failure as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const inputs: Record<string, NodeOutput> = {
            "in-material": {
                type: "material",
                albedo: makeImageHandle("any-tex"),
            },
        }

        const outputs = await materialPreviewNode.execute(
            lit(0, 0),
            makeContext(gpu, inputs),
        )

        expect(outputs[0].output.type).toBe("error")
    })
})

// Port type plumbing — sanity check that the new "material" port is wired in

describe("material port type plumbing", () => {
    test("PORT_TYPE_VISUALS contains material with the material family", async () => {
        const { PORT_TYPE_VISUALS } = await import("../src/graph-model")
        expect(PORT_TYPE_VISUALS.material).toBeTruthy()
        expect(PORT_TYPE_VISUALS.material.family).toBe("material")
    })

    test("PORT_FAMILY_COLORS contains a material colour", async () => {
        const { PORT_FAMILY_COLORS } = await import("../src/graph-model")
        expect(typeof PORT_FAMILY_COLORS.material).toBe("string")
        expect(PORT_FAMILY_COLORS.material.length).toBeGreaterThan(0)
    })

    test("material port is compatible with itself only (no coercion)", async () => {
        const { arePortTypesCompatible } = await import("../src/graph-model")
        expect(arePortTypesCompatible("material", "material")).toBe(true)
        expect(arePortTypesCompatible("material", "image")).toBe(false)
        expect(arePortTypesCompatible("material", "number")).toBe(false)
        expect(arePortTypesCompatible("material", "any")).toBe(true)
    })
})

describe("Material Light ambient reformulation (#431, real GPU)", () => {
    const centerLuma = (gpu: ReturnType<typeof createGPUContext>, texId: string): number => {
        const rb = gpu!.readbackTexture(texId)!
        const i = (4 * 8 + 4) * 4
        return rb.data[i] + rb.data[i + 1] + rb.data[i + 2]
    }

    test("ambient brightens a metallic=1 material (the old model zeroed it for metals)", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const albedoId = gpu.createBlankTexture(8, 8, 0.6, 0.6, 0.6, 1)
        const roughId = gpu.createBlankTexture(1, 1, 0.5, 0.5, 0.5, 1)
        const metal1Id = gpu.createBlankTexture(1, 1, 1, 1, 1, 1)
        const albedo = makeImageHandle(albedoId, 8, 8)
        const rough = makeImageHandle(roughId, 1, 1)
        const metal1 = makeImageHandle(metal1Id, 1, 1)
        // Grazing light (low NdotL, off-highlight tiny spec): the metal is dark
        // without ambient, and the ambient*albedo floor is what lights it.
        const amb0 = renderLitPreview(gpu, albedo, undefined, 0, 0.1, rough, metal1, 1, 0)
        const amb5 = renderLitPreview(gpu, albedo, undefined, 0, 0.1, rough, metal1, 1, 0.5)
        try {
            if (!("textureId" in amb0) || !("textureId" in amb5)) { expect(false).toBe(true); return }
            expect(centerLuma(gpu, amb5.textureId)).toBeGreaterThan(centerLuma(gpu, amb0.textureId) + 30)
            gpu.releaseTexture(amb0.textureId)
            gpu.releaseTexture(amb5.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(roughId)
            gpu.releaseTexture(metal1Id)
        }
    })

    test("dielectric (metallic=0) output is unchanged - byte-identity golden", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const albedoId = gpu.createBlankTexture(8, 8, 0.6, 0.6, 0.6, 1)
        const roughId = gpu.createBlankTexture(1, 1, 0.5, 0.5, 0.5, 1)
        const metal0Id = gpu.createBlankTexture(1, 1, 0, 0, 0, 1)
        const r = renderLitPreview(
            gpu, makeImageHandle(albedoId, 8, 8), undefined, (3 * Math.PI) / 4, Math.PI / 4,
            makeImageHandle(roughId, 1, 1), makeImageHandle(metal0Id, 1, 1), 1, 0.15,
        )
        try {
            if (!("textureId" in r)) { expect(false).toBe(true); return }
            const rb = gpu.readbackTexture(r.textureId)!
            const i = (4 * 8 + 4) * 4
            // GOLDEN. The invariant this guards is #431's: the ambient reformulation
            // adds ambient*albedo*metallic, which is exactly +0.0 at metallic=0, so a
            // drift here means dielectric lighting changed.
            //
            // Re-baselined 188 -> 143 for #580 (albedo is now sRGB-decoded before the
            // lighting maths, as the closing pow(1/2.2) encode always implied). That is
            // a deliberate colour-space change, separately pinned in
            // material-albedo-colorspace.test.tsx, not a #431 regression. Derivation:
            //   albedo 0.6 sRGB -> 0.6^2.2            = 0.3250 linear
            //   NdotL = sin(pi/4)                     = 0.7071
            //   shininess = 2^(10*(1-0.5)+1)          = 64,  spec = 0.9239^64 * 9 = 0.0567
            //   diffuse  = 0.3250 * (0.7071 + 0.15)   = 0.2786
            //   specular = 0.04 * 0.0567 * 0.7071     = 0.0016
            //   encode   = 0.2802^(1/2.2) * 255       = 143
            expect([rb.data[i], rb.data[i + 1], rb.data[i + 2]]).toEqual([143, 143, 143])
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(roughId)
            gpu.releaseTexture(metal0Id)
        }
    })
})

// #586 channel routing through the NODE EXECUTORS (review round, 2026-08-22)
//
// Every #586 test called renderLitPreview directly, so all four new channels
// looked wired while the two nodes whose entire job is to shade a material
// passed only seven arguments and stopped at `metallic`. The bundle's ao /
// emissive / opacity were silently replaced by renderLitPreview's own 1x1
// defaults - a whole feature that was a no-op in exactly the surfaces a user
// would look at to see it.
//
// The assertion is on the additional-texture slots the executor ends up
// dispatching: the bundle's own texture ids must reach slots 6..8, not a
// freshly-minted blank.

describe("material lighting nodes route the #586 channels (executor level)", () => {
    const AO = "bundle-ao"
    const EMISSIVE = "bundle-emissive"
    const OPACITY = "bundle-opacity"

    const bundle = (): Record<string, NodeOutput> => ({
        "in-material": {
            type: "material",
            albedo: makeImageHandle("bundle-albedo"),
            normal: makeImageHandle("bundle-normal"),
            roughness: makeImageHandle("bundle-roughness"),
            metallic: makeImageHandle("bundle-metallic"),
            ao: makeImageHandle(AO),
            emissive: makeImageHandle(EMISSIVE),
            opacity: makeImageHandle(OPACITY),
        },
    })

    // Slot order is fixed by litPreview's `additional` array:
    // [normal, roughness, metallic, ao, emissive, opacity].
    const assertChannelsReached = (additional: string[] | undefined) => {
        expect(additional).toBeTruthy()
        if (!additional) return
        // Liveness: the executor really dispatched the lit shader with a full
        // slot set, so an empty/short array cannot pass the checks below.
        expect(additional).toHaveLength(6)
        expect(additional[0]).toBe("bundle-normal")
        expect(additional[1]).toBe("bundle-roughness")
        expect(additional[2]).toBe("bundle-metallic")
        // The three that #586 added and the executors dropped.
        expect(additional[3]).toBe(AO)
        expect(additional[4]).toBe(EMISSIVE)
        expect(additional[5]).toBe(OPACITY)
    }

    test("Material Preview shades with the bundle's ao / emissive / opacity", async () => {
        const { gpu, stats } = createMockGpu()
        await materialPreviewNode.execute(
            lit(57, 29),
            makeContext(gpu, bundle()),
        )
        expect(stats.shaderCalls).toBe(1)
        assertChannelsReached(stats.shaderArgs[0].additional)
        // No 1x1 stand-in was minted: every channel came from the bundle.
        expect(stats.blankTextureCalls).toBe(0)
    })

    test("Material Preview with Strength and Ambient set shades with them too", async () => {
        const { gpu, stats } = createMockGpu()
        await materialPreviewNode.execute(
            { ...lit(45, 30), lightStrength: 1.4, ambient: 0.3 },
            makeContext(gpu, bundle()),
        )
        expect(stats.shaderCalls).toBe(1)
        assertChannelsReached(stats.shaderArgs[0].additional)
        expect(stats.blankTextureCalls).toBe(0)
    })

    test("a bundle that omits the channels still gets the neutral 1x1 defaults", async () => {
        // The other half of the contract: passing extras through must not make
        // an ao-less material fail or shade dark.
        const { gpu, stats } = createMockGpu()
        await materialPreviewNode.execute(
            lit(0, 0),
            makeContext(gpu, {
                "in-material": { type: "material", albedo: makeImageHandle("solo-albedo") },
            }),
        )
        expect(stats.shaderCalls).toBe(1)
        // normal, roughness, metallic, ao, emissive, opacity - all six defaulted.
        expect(stats.blankTextureCalls).toBe(6)
        expect(stats.shaderArgs[0].additional).toHaveLength(6)
        // And every temporary was released.
        for (const id of stats.allocations.filter(a => a.startsWith("blank-"))) {
            expect(stats.releaseCalls).toContain(id)
        }
    })
})
