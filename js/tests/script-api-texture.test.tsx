// The texture-recipe script ops (scriptapi/textureSpecs.ts): each must give
// the bytes and the tiles flag its node gives on the same inputs, since the
// OJPlay copy (order 3) emits these calls for a board's nodes. Edges Auto
// reads a script image's tiles, as the pipeline reads a handle's.

import { describe, describeIf, test, expect, diffTextures } from "./framework"
import { getNodeRegistry } from "../src/nodes"
import { buildScriptAPI, ScriptResourceArena, type ScriptAPI, type ScriptImage } from "../src/nodes/scriptapi"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable, type GPUContext, type NodeOutput } from "../src/pipeline"

type Op = (...args: unknown[]) => ScriptImage
interface API { generators: Record<string, Op>; ops: Record<string, Op> }

const SIZE = 64

function setup(): { gpu: GPUContext; api: API; arena: ScriptResourceArena } {
    const gpu = createGPUContext()!
    const arena = new ScriptResourceArena(gpu)
    const api = buildScriptAPI({ gpu, defaultSize: { width: SIZE, height: SIZE }, arena }) as unknown as ScriptAPI as unknown as API
    return { gpu, api, arena }
}

function asInput(img: ScriptImage): NodeOutput {
    return {
        type: "image",
        handle: {
            id: `script-in-${img.textureId}`, width: img.width, height: img.height, refCount: 1,
            textureId: img.textureId, isGPU: true, ...(img.tiles ? { tiles: true } : {}),
        },
    }
}

/** The node's image output on these inputs, with the pipeline's keepsTiles
 *  rule applied (a direct execute() skips applyKeepsTiles). */
async function runNode(gpu: GPUContext, nodeType: string, params: Record<string, unknown>, inputs: Record<string, NodeOutput>, port = "out-image") {
    const def = getNodeRegistry().get(nodeType as never)!
    const merged = { ...(def.getDefaultParams() as Record<string, unknown>), ...params }
    const outs = await def.execute(merged as never, createMockContext({ gpu, nodeId: `tex-${nodeType}`, getInput: (p: string) => inputs[p] ?? null }))
    const o = outs.find(r => r.portId === port)?.output
    if (!o) throw new Error(`${nodeType}: no ${port}`)
    return o
}

function imageOf(o: NodeOutput): { textureId: string; tiles: boolean } {
    if (o.type !== "image" || !o.handle.isGPU) throw new Error(`expected a GPU image, got ${o.type}`)
    return { textureId: o.handle.textureId, tiles: o.handle.tiles === true }
}

interface Case {
    name: string
    nodeType: string
    params: Record<string, unknown>
    /** Inputs by port, made with the script API. */
    inputs: Record<string, (api: API) => ScriptImage>
    script: (api: API, ins: ScriptImage[]) => ScriptImage
}

const wavy = (api: API) => api.generators.noise("perlin", 7, { scale: 4, tile: true })
const blobs = (api: API) => api.generators.noise("voronoi", 3, { scale: 5 })

const CASES: Case[] = [
    { name: "normalMap, tiling height, Auto edges", nodeType: "normalMap", params: { strength: 3, smoothRadius: 2 }, inputs: { "in-image": wavy },
      script: (api, [h]) => api.ops.normalMap(h, 3, { smoothRadius: 2 }) },
    { name: "normalMap, clamp", nodeType: "normalMap", params: { strength: 2, edges: "clamp" }, inputs: { "in-image": blobs },
      script: (api, [h]) => api.ops.normalMap(h, { strength: 2, edges: "clamp" }) },
    { name: "curvature convex", nodeType: "curvature", params: { mode: "convex", intensity: 2 }, inputs: { "in-image": wavy },
      script: (api, [h]) => api.ops.curvature(h, "convex", 2) },
    { name: "ambientOcclusion", nodeType: "ambientOcclusion", params: { radius: 6, samples: 12 }, inputs: { "in-image": blobs },
      script: (api, [h]) => api.ops.ambientOcclusion(h, 6, { samples: 12 }) },
    { name: "histogramScan keeps tiles", nodeType: "histogramScan", params: { position: 0.4, contrast: 0.6 }, inputs: { "in-image": wavy },
      script: (api, [h]) => api.ops.histogramScan(h, 0.4, { contrast: 0.6 }) },
    { name: "autoLevels per channel", nodeType: "autoLevels", params: { mode: "perChannel" }, inputs: { "in-image": blobs },
      script: (api, [h]) => api.ops.autoLevels(h, "perChannel") },
    { name: "pixelate", nodeType: "pixelate", params: { blockSize: 5 }, inputs: { "in-image": wavy },
      script: (api, [h]) => api.ops.pixelate(h, 5) },
    { name: "slopeBlur min", nodeType: "slopeBlur", params: { mode: "min", intensity: 10, samples: 8 }, inputs: { "in-image": blobs, "in-slope": wavy },
      script: (api, [s, m]) => api.ops.slopeBlur(s, m, "min", 10, { samples: 8 }) },
    { name: "directionalWarp both ways, tiling source", nodeType: "directionalWarp", params: { angle: 45, intensity: 8, bothWays: true }, inputs: { "in-image": wavy, "in-intensity": blobs },
      script: (api, [s, m]) => api.ops.directionalWarp(s, m, 45, { intensity: 8, bothWays: true }) },
    { name: "channelMath subtract, mixed tiling", nodeType: "channelMath", params: { operation: "subtract" }, inputs: { "in-a": wavy, "in-b": blobs },
      script: (api, [a, b]) => api.ops.channelMath(a, b, "subtract") },
    { name: "channelMath multiply, both tile", nodeType: "channelMath", params: { operation: "multiply" }, inputs: { "in-a": wavy, "in-b": wavy },
      script: (api, [a, b]) => api.ops.channelMath(a, b, "multiply") },
    { name: "curves points, red only", nodeType: "curves", params: { preset: "custom", channel: "red", points: [[0, 0.1], [0.4, 0.7], [1, 0.9]] }, inputs: { "in-image": wavy },
      script: (api, [h]) => api.ops.curves(h, "custom", { channel: "red", points: [[0, 0.1], [0.4, 0.7], [1, 0.9]] }) },
    { name: "curves preset", nodeType: "curves", params: { preset: "s-curve" }, inputs: { "in-image": blobs },
      script: (api, [h]) => api.ops.curves(h, "s-curve") },
    { name: "alphaMerge red, mixed tiling", nodeType: "alphaMerge", params: { alphaChannel: "red" }, inputs: { "in-rgb": wavy, "in-alpha": blobs },
      script: (api, [rgb, alpha]) => api.ops.alphaMerge(rgb, alpha, "red") },
    { name: "alphaMerge luma, both tile", nodeType: "alphaMerge", params: {}, inputs: { "in-rgb": wavy, "in-alpha": wavy },
      script: (api, [rgb, alpha]) => api.ops.alphaMerge(rgb, alpha) },
    { name: "blur, tiling input, Auto edges", nodeType: "blur", params: { radius: 5 }, inputs: { "in-image": wavy },
      script: (api, [h]) => api.ops.blur(h, 5) },
    { name: "warp, tiling source", nodeType: "warp", params: { strength: 12 }, inputs: { "in-image": wavy, "in-displacement": blobs },
      script: (api, [s, d]) => api.ops.warp(s, d, 12) },
    { name: "sharpen, wrap", nodeType: "sharpen", params: { amount: 0.7, edges: "wrap" }, inputs: { "in-image": blobs },
      script: (api, [h]) => api.ops.sharpen(h, 0.7, { edges: "wrap" }) },
]

describeIf(isGPUAvailable(), "script API texture ops: bytes and tiles as their nodes", () => {
    for (const c of CASES) {
        test(c.name, async () => {
            const { gpu, api, arena } = setup()
            const ports = Object.keys(c.inputs)
            const ins = ports.map(p => c.inputs[p](api))
            const scripted = c.script(api, ins)
            const node = imageOf(await runNode(gpu, c.nodeType, c.params, Object.fromEntries(ports.map((p, i) => [p, asInput(ins[i])]))))
            const def = getNodeRegistry().get(c.nodeType as never)!
            const nodeTiles = node.tiles || (def.keepsTiles === true && ins.every(i => i.tiles === true))
            expect({ diff: diffTextures(scripted.textureId, node.textureId).count, tiles: scripted.tiles === true })
                .toEqual({ diff: 0, tiles: nodeTiles })
            gpu.releaseTexture(node.textureId)
            arena.releaseAll()
        })
    }

    test("liveness: the cases cover both a tiling and a non-tiling result", async () => {
        const { api, arena } = setup()
        const seen = new Set<boolean>()
        for (const c of CASES) {
            const ports = Object.keys(c.inputs)
            seen.add(c.script(api, ports.map(p => c.inputs[p](api))).tiles === true)
        }
        expect([...seen].sort()).toEqual([false, true])
        arena.releaseAll()
    })

    test("material then materialLight is the Material and Material Preview nodes", async () => {
        const { gpu, api, arena } = setup()
        const albedo = api.generators.noise("perlin", 2, { scale: 3, tile: true })
        const height = api.generators.noise("perlin", 9, { scale: 6, tile: true })
        const normal = api.ops.normalMap(height, 2)
        const ao = api.ops.ambientOcclusion(height, 5)
        const mat = (api.ops.material as unknown as (o: object) => unknown)({ albedo, normal, ao, roughness: 0.3 })
        const lit = api.ops.materialLight(mat, 120, { lightElevation: 35, ambient: 0.2 })

        const matOut = await runNode(gpu, "material", { roughness: 0.3 }, { "in-albedo": asInput(albedo), "in-normal": asInput(normal), "in-ao": asInput(ao) }, "out-material")
        const node = imageOf(await runNode(gpu, "materialPreview", { lightAngle: 120, lightElevation: 35, ambient: 0.2 }, { "in-material": matOut }))
        expect({ diff: diffTextures(lit.textureId, node.textureId).count, tiles: lit.tiles === true }).toEqual({ diff: 0, tiles: node.tiles })
        expect(node.tiles).toBe(true)
        gpu.releaseTexture(node.textureId)
        arena.releaseAll()
    })
})

describeIf(isGPUAvailable(), "script API material: a colour as emissive (#1483)", () => {
    test("is the Material node's Emissive colour, pixel for pixel, and the memo tells two colours apart", async () => {
        const { gpu, api, arena } = setup()
        const albedo = api.generators.noise("perlin", 2, { scale: 3 })
        const lit = (emissive: string) => api.ops.materialLight((api.ops.material as unknown as (o: object) => unknown)({ albedo, emissive }), 120)
        const matOut = await runNode(gpu, "material", { emissive: "#ff8000" }, { "in-albedo": asInput(albedo) }, "out-material")
        const node = imageOf(await runNode(gpu, "materialPreview", { lightAngle: 120 }, { "in-material": matOut }))
        const orange = lit("#ff8000")
        expect(diffTextures(orange.textureId, node.textureId).count).toBe(0)
        expect(diffTextures(orange.textureId, lit("#0080ff").textureId).count).toBeGreaterThan(0)
        gpu.releaseTexture(node.textureId)
        arena.releaseAll()
    })
})

describeIf(isGPUAvailable(), "script API material: the call checks", () => {
    const material = (api: API) => api.ops.material as unknown as (o?: object) => { kind: string; roughness: unknown }

    test("albedo is required; a scalar channel is held as given (the lit kernel clamps it)", () => {
        const { api, arena } = setup()
        expect(() => material(api)({ roughness: 0.2 })).toThrow("\"albedo\" (an image) is required")
        const m = material(api)({ albedo: api.generators.solidColor("#808080"), roughness: 4 })
        expect([m.kind, m.roughness]).toEqual(["material", 4])
        arena.releaseAll()
    })

    test("a channel that is only a map rejects a number; an unknown key names the channels", () => {
        const { api, arena } = setup()
        const albedo = api.generators.solidColor("#808080")
        expect(() => material(api)({ albedo, normal: 0.5 })).toThrow("option \"normal\" must be an image")
        expect(() => material(api)({ albedo, gloss: 1 })).toThrow("unknown option \"gloss\" (valid: albedo, normal,")
        arena.releaseAll()
    })

    test("materialLight takes a material, not an image", () => {
        const { api, arena } = setup()
        const img = api.generators.solidColor("#808080")
        expect(() => api.ops.materialLight(img)).toThrow("argument 1 must be a material")
        arena.releaseAll()
    })
})

describe("script API texture ops: registered", () => {
    test("each recipe op names a registered node", () => {
        const names = ["normalMap", "curvature", "ambientOcclusion", "histogramScan", "autoLevels", "pixelate", "slopeBlur", "directionalWarp", "channelMath", "alphaMerge", "curves", "material"]
        for (const n of names) expect({ n, registered: getNodeRegistry().get(n as never) !== undefined }).toEqual({ n, registered: true })
        // materialLight keeps its op name; its node was folded into Material Preview.
        expect([getNodeRegistry().has("materialLight"), getNodeRegistry().formerType("materialLight")?.type]).toEqual([false, "materialPreview"])
    })
})
