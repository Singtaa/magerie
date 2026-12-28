// The texture-recipe nodes as script ops (texture-recipes.md section 4): the
// height-map filters, the warps and the material bake; and the props boards'
// Channel Shuffle, Distance and composite, Multi-Blend's stack (leaves,
// rock). Each dispatches
// through the node's own sync core (run<Node>GPU), the one its executor runs,
// so the copied OJPlay code and the board agree by construction.

import { runNormalMapGPU } from "../filters/normalMap/definition"
import { runSlopeBlurGPU } from "../filters/slopeBlur/definition"
import { runHistogramScanGPU } from "../filters/histogramScan/definition"
import { runCurvatureGPU } from "../filters/curvature/definition"
import { runAmbientOcclusionGPU } from "../filters/ambientOcclusion/definition"
import { runAutoLevelsGPU } from "../filters/autoLevels/definition"
import { runChannelMathGPU } from "../filters/channelMath/definition"
import { runDirectionalWarpGPU } from "../filters/directionalWarp/definition"
import { runPixelateGPU } from "../filters/pixelate/definition"
import { runAlphaMergeGPU } from "../filters/alphaMerge/definition"
import { runCurvesGPU } from "../filters/curves/definition"
import { runChannelShuffleGPU } from "../filters/channelShuffle/definition"
import { runDistanceGPU } from "../filters/distance/definition"
import { runMultiBlendGPU } from "../blend/multiBlend/definition"
import type { BlendMode } from "../blend/blendUtils"
import { renderLitPreview } from "../material/litPreview"
import { bakeEmissive, NO_EMISSIVE } from "../material/emissive"
import { createGPUImageHandle } from "../imageHandles"
import { markTiles, mixTiles } from "../_edges"
import { fitInputs } from "../_mixSize"
import type { GPUContext, GPUImageHandle } from "../../pipeline"
import type { GPUOpInput, GPUOpResult, NodeType } from "../types"
import type { OpSpec, ScriptImageLike, ScriptMaterial } from "./types"

const DEG2RAD = Math.PI / 180

/** A core's result as an op result; a failure throws with the core's reason. */
function opImage(name: string, r: GPUOpResult): ScriptImageLike {
    if ("error" in r) throw new Error(`magerie.ops.${name}: ${r.error}`)
    return r
}

/** A script image as a pipeline handle, its tiles flag kept. */
function scriptHandle(img: ScriptImageLike): GPUImageHandle {
    return markTiles(createGPUImageHandle("script", img.textureId, img.width, img.height), img.tiles === true)
}

/** One image in, through the node's core. */
function coreOp(
    name: string,
    nodeType: NodeType,
    core: (gpu: GPUContext, img: GPUOpInput, p: never) => GPUOpResult,
    extra?: Pick<OpSpec, "kindParam" | "primaryScalar">,
): OpSpec {
    return {
        name,
        namespace: "ops",
        nodeType,
        imageArity: 1,
        ...extra,
        run({ gpu }, images, p) {
            return opImage(name, core(gpu, images[0], p as never))
        },
    }
}

/** Two images in (a source and a map read beside it), through the core. */
function coreOp2(
    name: string,
    nodeType: NodeType,
    imageArgNames: [string, string],
    core: (gpu: GPUContext, a: GPUOpInput, b: GPUOpInput, p: never) => GPUOpResult,
    extra?: Pick<OpSpec, "kindParam" | "primaryScalar">,
): OpSpec {
    return {
        name,
        namespace: "ops",
        nodeType,
        imageArity: 2,
        imageArgNames,
        ...extra,
        run({ gpu }, images, p) {
            return opImage(name, core(gpu, images[0], images[1], p as never))
        },
    }
}

const channelMathSpec: OpSpec = {
    name: "channelMath",
    namespace: "ops",
    nodeType: "channelMath",
    imageArity: 2,
    kindParam: "operation",
    run({ gpu }, images, p) {
        // The executor's size rule: B fits A (_mixSize.ts).
        const fit = fitInputs(images.map(scriptHandle), gpu)!
        try {
            const [a, b] = fit.handles as GPUImageHandle[]
            // Tiles as the pipeline's keepsTiles reads them: from the inputs
            // as wired, not the fitted copy, which carries no flag (#1191 row 12).
            return { ...opImage("channelMath", runChannelMathGPU(gpu, a, b, p)), tiles: mixTiles(images) }
        } finally {
            fit.release()
        }
    },
}

/** composite(base, ...layers): Multi-Blend's stack, each layer over the
 *  ones before it, as the node's wired layers in order (Composite was
 *  folded into it). `mode2`, `opacity2` and on blend a layer some other way. */
const compositeSpec: OpSpec = {
    name: "composite",
    namespace: "ops",
    nodeType: "multiBlend",
    imageArity: 1,
    restImages: true,
    imageArgNames: ["base"],
    summary: "Stacks images in order, each over the ones before it (Multi-Blend): mode2..mode8 and opacity2..opacity8 blend a layer another way",
    // tex's composite is the stack at Normal 100%: no mode or opacity keys.
    emitResolve: params => Object.fromEntries(Object.entries(params).filter(([k]) => !/^(mode|opacity)[1-8]$/.test(k))),
    emitBlocked: params => {
        // The bottom layer's never draws; a value left on a layer unwired
        // now still blocks: the emitter does not say which are wired.
        for (let i = 2; i <= 8; i++) {
            const mode = params[`mode${i}`] ?? "normal", opacity = params[`opacity${i}`] ?? 1
            if (mode !== "normal" || opacity !== 1) return `OJPlay's tex composite stacks at Normal 100%, and Layer ${i} is ${String(mode)} at ${Math.round(Number(opacity) * 100)}%`
        }
        return undefined
    },
    run({ gpu }, images, params) {
        if (images.length > 8) throw new Error(`magerie.ops.composite: at most 8 images, as Multi-Blend's layers (got ${images.length})`)
        // The executor's size rule: every layer fits the first (_mixSize.ts).
        const fit = fitInputs(images.map(scriptHandle), gpu)!
        try {
            const handles = fit.handles as GPUImageHandle[]
            const { width, height } = handles[0]
            const r = handles.length === 1
                // One layer: an owned copy, as the node makes.
                ? (() => {
                    const id = gpu.blendTextures(handles[0].textureId, handles[0].textureId, 0, 0)
                    return id && id.length > 0 ? { textureId: id, width, height, tiles: false } : { error: "Multi-Blend: the copy failed" }
                })()
                : runMultiBlendGPU(gpu, handles.map((h, i) => ({
                    textureId: h.textureId,
                    mode: (params[`mode${i + 1}`] ?? "normal") as BlendMode,
                    opacity: (params[`opacity${i + 1}`] ?? 1) as number,
                })), width, height)
            // Per pixel (keepsTiles): tiles when every layer does.
            return { ...opImage("composite", r), tiles: mixTiles(images) }
        } finally {
            fit.release()
        }
    },
}

const MATERIAL_CHANNELS = ["albedo", "normal", "roughness", "metallic", "height", "ao", "emissive", "opacity"] as const

const materialSpec: OpSpec = {
    name: "material",
    namespace: "ops",
    nodeType: "material",
    imageArity: 0,
    imageOptions: MATERIAL_CHANNELS,
    returnsMaterial: true,
    summary: "Bundles texture maps into a material for materialLight: { albedo, normal, roughness, metallic, height, ao, emissive, opacity }; a channel given as a number, or left out, is that slider, and emissive takes a color too",
    // tex's material takes an Emissive map alone.
    emitResolve: params => {
        const { emissive: _emissive, ...rest } = params
        return rest
    },
    emitBlocked: params => typeof params.emissive === "string" && !/^#[0-9a-f]{6}00$/i.test(params.emissive)
        ? `OJPlay's tex material takes an Emissive map and no color, and this node's Emissive is ${params.emissive}`
        : undefined,
    run(_ctx, _images, p, _explicit, { named }): ScriptMaterial {
        if (!named.albedo) throw new Error(`magerie.ops.material: "albedo" (an image) is required`)
        return Object.freeze({
            kind: "material",
            albedo: named.albedo,
            normal: named.normal,
            roughness: named.roughness ?? (p.roughness as number),
            metallic: named.metallic ?? (p.metallic as number),
            height: named.height,
            ao: named.ao ?? (p.ao as number),
            emissive: named.emissive,
            emissiveColor: named.emissive ? undefined : (p.emissive as string),
            opacity: named.opacity ?? (p.opacity as number),
        })
    },
}

// magerie.ops.materialLight keeps its name: it is a Material Preview since
// Material Light was folded into it, and OJPlay's tex keeps the name too.
const materialLightSpec: OpSpec = {
    name: "materialLight",
    namespace: "ops",
    nodeType: "materialPreview",
    imageArity: 0,
    takesMaterial: true,
    imageArgNames: ["mat"],
    primaryScalar: "lightAngle",
    // OJPlay's tex materialLight follows the material's tiling (Auto) and
    // takes no Edges: Auto is not written, and a Clamp or Wrap is not drawn.
    emitResolve: params => {
        const { edges: _edges, ...rest } = params
        return rest
    },
    emitBlocked: params => params.edges === undefined || params.edges === "auto"
        ? undefined
        : `OJPlay's tex materialLight follows the material's tiling, and this node's Edges is ${String(params.edges)}`,
    run({ gpu }, _images, p, _explicit, { material }) {
        const m = material!
        const temps: string[] = []
        // As the Material node: a scalar channel is a 1x1 texture of it.
        const channel = (v: ScriptImageLike | number): GPUImageHandle => {
            if (typeof v !== "number") return scriptHandle(v)
            const c = Math.max(0, Math.min(1, v))
            const id = gpu.createBlankTexture(1, 1, c, c, c, 1.0)
            temps.push(id)
            return createGPUImageHandle("script-scalar", id, 1, 1)
        }
        try {
            const albedo = scriptHandle(m.albedo)
            const normal = m.normal ? scriptHandle(m.normal) : undefined
            const emissive = bakeEmissive(m.emissive ? scriptHandle(m.emissive) : undefined, m.emissiveColor ?? NO_EMISSIVE, gpu)
            if (emissive?.isGPU) temps.push(emissive.textureId)
            const roughness = channel(m.roughness)
            const metallic = channel(m.metallic)
            const ao = channel(m.ao)
            const opacity = channel(m.opacity)
            // As the executor: Auto when every sized map tiles (materialTiles).
            const edges = p.edges ?? "auto"
            const tiles = edges === "wrap" || (edges === "auto" && mixTiles([albedo, normal, roughness, metallic, ao, emissive, opacity]))
            const result = renderLitPreview(
                gpu, albedo, normal,
                (p.lightAngle as number) * DEG2RAD,
                (p.lightElevation as number) * DEG2RAD,
                roughness, metallic,
                p.lightStrength as number,
                p.ambient as number,
                { ao, emissive, opacity, wrap: tiles },
            )
            if ("error" in result) throw new Error(`magerie.ops.materialLight: ${result.error}`)
            return { textureId: result.textureId, width: result.width, height: result.height, tiles }
        } finally {
            for (const id of temps) gpu.releaseTexture(id)
        }
    },
}

export const TEXTURE_OP_SPECS: readonly OpSpec[] = [
    coreOp("normalMap", "normalMap", runNormalMapGPU, { primaryScalar: "strength" }),
    coreOp("curvature", "curvature", runCurvatureGPU, { kindParam: "mode", primaryScalar: "intensity" }),
    coreOp("ambientOcclusion", "ambientOcclusion", runAmbientOcclusionGPU, { primaryScalar: "radius" }),
    coreOp("histogramScan", "histogramScan", runHistogramScanGPU, { primaryScalar: "position" }),
    coreOp("autoLevels", "autoLevels", runAutoLevelsGPU, { kindParam: "mode" }),
    coreOp("curves", "curves", runCurvesGPU, { kindParam: "preset" }),
    coreOp("pixelate", "pixelate", runPixelateGPU, { primaryScalar: "blockSize" }),
    coreOp2("slopeBlur", "slopeBlur", ["src", "slope"], runSlopeBlurGPU, { kindParam: "mode", primaryScalar: "intensity" }),
    coreOp2("directionalWarp", "directionalWarp", ["src", "intensityMap"], runDirectionalWarpGPU, { primaryScalar: "angle" }),
    channelMathSpec,
    coreOp2("alphaMerge", "alphaMerge", ["rgb", "alpha"], runAlphaMergeGPU, { kindParam: "alphaChannel" }),
    coreOp("channelShuffle", "channelShuffle", runChannelShuffleGPU),
    coreOp("distance", "distance", runDistanceGPU, { kindParam: "mode", primaryScalar: "maxDistance" }),
    compositeSpec,
    materialSpec,
    materialLightSpec,
]
