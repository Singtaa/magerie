// Each entry exposes a node type as a magerie.generators / magerie.ops
// function, dispatching through the cores the executors use, so the two agree
// by construction. Defaults and select validation come from the node's
// parameter schemas; a number passes as given past the slider, except
// limits.ts's (params.ts). A node whose executor massages GPU
// calls inline needs that extracted to a shared core first (as noise/core.ts).

import { runNoiseGPU, noiseScaleY } from "../generators/noise/core"
import { GRADIENT_TYPE_MAP, packGradientStops } from "../generators/gradient"
import { PATTERN_TYPE_MAP, patternShaderForPlatform, patternColorUniforms, patternTiles } from "../generators/pattern/definition"
import { tileOutputTiles } from "../filters/tile/definition"
import { resolveEdges } from "../_edges"
import { generatorOutputFormat, isFloat32 } from "../_bitDepth"
import { TEXTURE_OP_SPECS } from "./textureSpecs"
import { SHAPE_TYPE_MAP, packShapeParams } from "../generators/sdfShape/sdf"
import { TILE_GRID_KERNEL, tileGridDispatchArgs, tileGridOutputFormat } from "../generators/tileGrid/core"
import type { TileGridOutput } from "../generators/tileGrid/types"
import { runScatterGPU } from "../generators/scatter"
import { BLEND_MODE_MAP, type BlendMode } from "../blend/blendUtils"
import { BLUR_QUALITY_MAP } from "../filters/blur/definition"
import {
    COLOR_SPACE_DECOMPOSE_KERNEL,
    COLOR_SPACE_INDEX,
} from "../filters/colorSpaceDecompose/definition"
import { INVERT_CHANNEL_MAP } from "../filters/invert/definition"
import { runGradientMapGPU } from "../filters/gradientMap/definition"
import { toByteColor } from "../colorUtils"
import { hexToRgba } from "../../utils"
import { createGPUImageHandle } from "../imageHandles"
import { fitInputs } from "../_mixSize"
import type { GPUContext, GPUImageHandle } from "../../pipeline"
import type { GradientStop, NodeType } from "../types"
import type { GradientMapParams, ScatterParams, SDFShapeParams } from "../../node-types"
import type { OpRunContext, OpSpec, ScriptImageLike } from "./types"

const noiseSpec: OpSpec = {
    name: "noise",
    namespace: "generators",
    nodeType: "noise",
    imageArity: 0,
    kindParam: "type",
    primaryScalar: "seed",
    nodeParams: (p, explicit) => explicit.has("scaleY") && !explicit.has("scaleLock") ? { ...p, scaleLock: false } : p,
    // Left out, scaleY is what the script and tex both draw locked with
    // Aspect "square": scale squared to the picture.
    derived: { scaleY: (p, size) => (p.scale as number) * (size.height / size.width) },
    // The emitted call names no lock or Aspect: scaleY as the node draws it.
    emitResolve(p, size) {
        const scale = p.scale as number
        const scaleY = noiseScaleY(p as { scaleY?: number; scaleLock?: boolean; aspect?: string }, scale, size.width, size.height)
        const { scaleLock: _lock, aspect: _aspect, ...rest } = p
        return { ...rest, scaleY }
    },
    run({ gpu, defaultSize }, _images, p, explicit) {
        const width = (p.width as number | null) ?? defaultSize.width
        const height = (p.height as number | null) ?? defaultSize.height
        // As the node (#1191 row 2): its lock and Aspect, defaults locked and
        // "square". A script that writes scaleY and no lock means that Y.
        const scaleLock = explicit.has("scaleLock") ? p.scaleLock === true : !explicit.has("scaleY")
        const scaleY = noiseScaleY({ scaleY: p.scaleY as number, scaleLock, aspect: p.aspect as string }, p.scale as number, width, height)
        const textureId = runNoiseGPU(gpu, {
            type: p.type as string,
            scale: p.scale as number,
            scaleY,
            voronoiMode: p.voronoiMode as string,
            seed: p.seed as number,
            octaves: p.octaves as number,
            persistence: p.persistence as number,
            offsetX: p.offsetX as number,
            offsetY: p.offsetY as number,
            // Schema defaults when the script omits them.
            lacunarity: p.lacunarity as number,
            warp: p.warp as number,
            fractal: p.fractal as string,
            tile: p.tile as boolean,
            // Bit Depth, as the node (#1191).
            float32: isFloat32(p.bitDepth as never),
        }, width, height)
        return { textureId, width, height, tiles: p.tile === true }
    },
}

function runBlend(
    ctx: OpRunContext,
    images: ScriptImageLike[],
    p: Record<string, unknown>,
): ScriptImageLike {
    const modeNum = BLEND_MODE_MAP[p.mode as BlendMode] ?? 0
    return mixFitted(ctx.gpu, images, (a, b) => ctx.gpu.blendTextures(a, b, modeNum, p.opacity as number))
}

/** Two images under the mix size rule (_mixSize.ts): `run` gets their
 *  texture ids at one size. */
function mixFitted(gpu: GPUContext, images: ScriptImageLike[], run: (a: string, b: string) => string): ScriptImageLike {
    const fit = fitInputs(images.map(i => createGPUImageHandle("script", i.textureId, i.width, i.height)), gpu)!
    try {
        const [a, b] = fit.handles as GPUImageHandle[]
        return { textureId: run(a.textureId, b.textureId), width: fit.width, height: fit.height }
    } finally {
        fit.release()
    }
}

const blendSpec: OpSpec = {
    name: "blend",
    namespace: "ops",
    nodeType: "blend",
    imageArity: 2,
    kindParam: "mode",
    primaryScalar: "opacity",
    run(ctx, images, p) {
        return runBlend(ctx, images, p)
    },
}

// mul(a, b, opacity?) etc.; every mode stays reachable via blend(a, b, "<mode>").
const BLEND_ALIASES: ReadonlyArray<[name: string, mode: BlendMode]> = [
    ["mul", "multiply"],
    ["add", "add"],
    ["sub", "subtract"],
    ["screen", "screen"],
    ["overlay", "overlay"],
    ["darken", "darken"],
    ["lighten", "lighten"],
    ["difference", "difference"],
]

const blendAliasSpecs: OpSpec[] = BLEND_ALIASES.map(([name, mode]) => ({
    name,
    namespace: "ops",
    nodeType: "blend",
    imageArity: 2,
    primaryScalar: "opacity",
    pinned: { mode },
    summary: `Blend a and b with mode "${mode}"`,
    run(ctx, images, p) {
        return runBlend(ctx, images, p)
    },
}))

const blurSpec: OpSpec = {
    name: "blur",
    namespace: "ops",
    nodeType: "blur",
    imageArity: 1,
    primaryScalar: "radius",
    run({ gpu }, images, p) {
        const [img] = images
        const quality = BLUR_QUALITY_MAP[p.quality as string] ?? 1
        const wrap = resolveEdges(p.edges as never, img)
        const textureId = gpu.applyBlur(img.textureId, p.radius as number, quality, wrap)
        return { textureId, width: img.width, height: img.height, tiles: wrap }
    },
}

function requireStops(label: string, raw: unknown, minStops: number): GradientStop[] {
    const stops = Array.isArray(raw) ? (raw as GradientStop[]) : []
    const valid = stops.filter(s => s && typeof s.position === "number" && typeof s.color === "string")
    if (valid.length < minStops) {
        throw new Error(`${label}: "colors" needs at least ${minStops} stops of { position, color }`)
    }
    return valid
}

const gradientSpec: OpSpec = {
    name: "gradient",
    namespace: "generators",
    nodeType: "gradient",
    imageArity: 0,
    kindParam: "type",
    run({ gpu, defaultSize }, _images, p) {
        const width = (p.width as number | undefined) ?? defaultSize.width
        const height = (p.height as number | undefined) ?? defaultSize.height
        // As the node's executor (ExecuteGradient): no stops draw black to
        // white, one stop draws that colour (#1191 row 14).
        const given = requireStops("magerie.generators.gradient", p.colors, 0)
        const colors = given.length > 0 ? given : [{ position: 0, color: "#000000" }, { position: 1, color: "#ffffff" }]
        const textureId = gpu.createGradientTexture(
            width, height,
            GRADIENT_TYPE_MAP[(p.type as string) ?? "linear"] ?? 0,
            // Degrees, as the node; the kernel takes radians.
            (((p.angle as number) ?? 0) * Math.PI) / 180,
            (p.centerX as number | undefined) ?? 0.5,
            (p.centerY as number | undefined) ?? 0.5,
            packGradientStops(colors),
            undefined, isFloat32(p.bitDepth as never),
        )
        return { textureId, width, height }
    },
}

const solidColorSpec: OpSpec = {
    name: "solidColor",
    namespace: "generators",
    nodeType: "solidColor",
    imageArity: 0,
    kindParam: "color",
    run({ gpu, defaultSize }, _images, p) {
        const width = (p.width as number | undefined) ?? defaultSize.width
        const height = (p.height as number | undefined) ?? defaultSize.height
        const colorNorm = hexToRgba((p.color as string) ?? "#808080")
        // Identical stops = a solid fill (isFlat, no dither).
        const textureId = gpu.createGradientTexture(width, height, 0, 0, 0.5, 0.5,
            [0, colorNorm.r, colorNorm.g, colorNorm.b, colorNorm.a,
             1, colorNorm.r, colorNorm.g, colorNorm.b, colorNorm.a])
        return { textureId, width, height, tiles: true }
    },
}

/** sdfShape's Distance member, named as OJPlay tex names it:
 *  not "distance", which would shadow tex's published img.distance() (the
 *  Distance filter). */
export const SDF_SHAPE_DISTANCE = "sdf"

const sdfShapeSpec: OpSpec = {
    name: "sdfShape",
    namespace: "generators",
    nodeType: "sdfShape",
    imageArity: 0,
    kindParam: "shape",
    primaryScalar: "size",
    // The node's two ports: the picture, and the exact signed distance
    // (16F, pixels, positive inside) Bevel's in-distance reads. Published as
    // an image, so it stays one carrying both (#1191 row 5).
    outputs: ["image", SDF_SHAPE_DISTANCE],
    outputPorts: { [SDF_SHAPE_DISTANCE]: "out-distance" },
    imageWithMembers: true,
    // #1213: a tex whose table has `stretch` draws both spaces, and gets the
    // flag only where it is set. One without it lays each axis -1..1 across
    // its own side, the space an older node keeps through the flag: such a
    // node is written without it, and a newer one off square, which keeps its
    // proportions, is a comment.
    emitResolve(p, _size, texOptions) {
        const { stretch, ...rest } = p
        return texOptions && "stretch" in texOptions && stretch === true ? p : rest
    },
    emitBlocked(p, size, texOptions) {
        if (texOptions && "stretch" in texOptions) return undefined
        return p.stretch !== true && size.width !== size.height
            ? "OJPlay's tex stretches a shape on a canvas that is not square; this one keeps its proportions (#1213)"
            : undefined
    },
    run({ gpu, defaultSize }, _images, p) {
        if (!gpu.createSDFShapeTexture) {
            throw new Error("magerie.generators.sdfShape: createSDFShapeTexture unavailable on this GPU context")
        }
        const width = (p.width as number | null) ?? defaultSize.width
        const height = (p.height as number | null) ?? defaultSize.height
        const shape = (p.shape as string) ?? "circle"
        const rotationRad = (((p.rotation as number) ?? 0) * Math.PI) / 180
        // As the executor: transparentBackground forces bg alpha 0.
        const bgColRaw = hexToRgba((p.backgroundColor as string) ?? "#000000")
        const bgCol = p.transparentBackground ? { ...bgColRaw, a: 0 } : bgColRaw
        const [paramA, paramB, paramC, paramD] = packShapeParams(shape, p as unknown as SDFShapeParams)
        const result = gpu.createSDFShapeTexture(
            width, height,
            SHAPE_TYPE_MAP[shape] ?? 0,
            (p.size as number) ?? 0.5,
            (p.edgeBand as number) ?? 0,
            rotationRad,
            (p.offsetX as number) ?? 0,
            (p.offsetY as number) ?? 0,
            paramA, paramB, paramC, paramD,
            hexToRgba((p.fillColor as string) ?? "#ffffff"),
            hexToRgba((p.edgeColor as string) ?? "#ff6b6b"),
            bgCol,
            isFloat32(p.bitDepth as never),
            p.stretch === true,
        )
        const distanceId = result?.sdfTextureId && result.sdfTextureId !== result.imageTextureId ? result.sdfTextureId : ""
        // An empty member fails the call (api.ts frees the other).
        return {
            image: { textureId: result?.imageTextureId ?? "", width, height },
            [SDF_SHAPE_DISTANCE]: { textureId: distanceId, width, height },
        }
    },
}

const patternSpec: OpSpec = {
    name: "pattern",
    namespace: "generators",
    nodeType: "pattern",
    imageArity: 0,
    kindParam: "type",
    primaryScalar: "scale",
    run({ gpu, defaultSize }, _images, p) {
        if (!gpu.compileAndRunShader) {
            throw new Error("magerie.generators.pattern: compileAndRunShader unavailable on this GPU context")
        }
        const width = (p.width as number | null) ?? defaultSize.width
        const height = (p.height as number | null) ?? defaultSize.height
        const cA = toByteColor(hexToRgba((p.colorA as string) ?? "#ffffff"))
        const cB = toByteColor(hexToRgba((p.colorB as string) ?? "#000000"))
        const rad = (((p.angle as number) ?? 0) * Math.PI) / 180
        const result = gpu.compileAndRunShader(
            patternShaderForPlatform(), "", width, height,
            PATTERN_TYPE_MAP[(p.type as string) ?? "checkerboard"] ?? 0,
            (p.scale as number) ?? 8,
            rad,
            (p.thickness as number) ?? 0.5,
            undefined, patternColorUniforms(cA, cB),
            // Bit Depth, as the node (#1191).
            generatorOutputFormat(p.bitDepth as never),
        )
        const tiles = patternTiles((p.type as string) ?? "checkerboard", (p.scale as number) ?? 8, (p.angle as number) ?? 0)
        return { textureId: result?.textureId ?? "", width, height, tiles }
    },
}

const scatterSpec: OpSpec = {
    name: "scatter",
    namespace: "generators",
    nodeType: "scatter",
    imageArity: 1,
    edgesFrom: "in-mask",
    imageArgNames: ["stamp"],
    kindParam: "layout",
    primaryScalar: "count",
    // `id`: the per-instance RGB map, FloodFill's contract; `random`: one
    // grey per copy. `mask` keeps copies as the node's Mask input (#1155);
    // `angle` turns them as its Angle input (#1396).
    outputs: ["image", "id", "random"],
    imageOptions: ["mask", "angle"],
    // Under Random, Rotation and Map Turn draw nothing (#1396), nor does a
    // 1 x 1 Atlas: OJPlay's tex has none of them, so they are left out. A
    // wired Angle or a cut atlas stays an option tex lacks, and the node a
    // comment saying so.
    emitResolve(p) {
        let rest = p
        if ((p.rotationMode ?? "random") === "random") {
            const { rotationMode: _mode, mapTurn: _turn, ...r } = rest
            rest = r
        }
        if ((p.atlasCols ?? 1) === 1 && (p.atlasRows ?? 1) === 1) {
            const { atlasCols: _cols, atlasRows: _rows, ...r } = rest
            rest = r
        }
        return rest
    },
    run({ gpu, defaultSize }, images, p, _explicit, { named }) {
        const width = (p.width as number | null) ?? defaultSize.width
        const height = (p.height as number | null) ?? defaultSize.height
        // The node's own core: the keep rule, Edges Auto from the mask, the three maps.
        const res = runScatterGPU(gpu, images[0], named.mask, p as Partial<ScatterParams>, width, height, named.angle)
        if ("error" in res) throw new Error(`magerie.generators.scatter: ${res.error}`)
        return {
            image: { textureId: res.image, width, height, tiles: res.tiles },
            id: { textureId: res.id, width, height, tiles: res.tiles },
            random: { textureId: res.random, width, height, tiles: res.tiles },
        }
    },
}

const TILE_GRID_SCRIPT_OUTPUTS: { name: string; output: TileGridOutput }[] = [
    { name: "image", output: "height" }, { name: "random", output: "random" }, { name: "uv", output: "uv" },
]

const tileGridSpec: OpSpec = {
    name: "tileGrid",
    namespace: "generators",
    nodeType: "tileGrid",
    imageArity: 0,
    primaryScalar: "columns",
    // The node's ports without "out-": Height is out-image.
    outputs: ["image", "random", "uv"],
    run({ gpu, defaultSize }, _images, p) {
        if (!gpu.compileAndRunShader) {
            throw new Error("magerie.generators.tileGrid: compileAndRunShader unavailable on this GPU context")
        }
        const width = (p.width as number | null) ?? defaultSize.width
        const height = (p.height as number | null) ?? defaultSize.height
        const format = tileGridOutputFormat(p.bitDepth as "8" | "32" | undefined)
        const source = TILE_GRID_KERNEL.forPlatform()
        const out: Record<string, ScriptImageLike> = {}
        for (const o of TILE_GRID_SCRIPT_OUTPUTS) {
            const { params: q, uniforms } = tileGridDispatchArgs(p, o.output)
            const res = gpu.compileAndRunShader(source, "", width, height, q[0], q[1], q[2], q[3], undefined, uniforms, format)
            if (!res?.textureId) {
                for (const made of Object.values(out)) gpu.releaseTexture(made.textureId)
                throw new Error("magerie.generators.tileGrid: the GPU dispatch failed")
            }
            // Always seamless: the node marks all three outputs tiling (#1191).
            out[o.name] = { textureId: res.textureId, width, height, tiles: true }
        }
        return out
    },
}

/** Output keeps the input's size. */
function imageOp(
    name: string,
    nodeType: NodeType,
    dispatch: (
        ctx: OpRunContext,
        img: ScriptImageLike,
        p: Record<string, unknown>,
        explicit: ReadonlySet<string>,
    ) => string,
    extra?: Pick<OpSpec, "kindParam" | "primaryScalar" | "pinned">,
): OpSpec {
    return {
        name,
        namespace: "ops",
        nodeType,
        imageArity: 1,
        ...extra,
        run(ctx, images, p, explicit) {
            const [img] = images
            const textureId = dispatch(ctx, img, p, explicit)
            return { textureId, width: img.width, height: img.height }
        },
    }
}

const levelsSpec = imageOp("levels", "levels", ({ gpu }, img, p) =>
    gpu.applyLevels(
        img.textureId,
        (p.inputBlack as number) ?? 0,
        (p.inputWhite as number) ?? 1,
        (p.gamma as number) ?? 1,
        (p.outputBlack as number) ?? 0,
        (p.outputWhite as number) ?? 1,
    ), { primaryScalar: "gamma" })

const colorAdjustSpec = imageOp("colorAdjust", "colorAdjust", ({ gpu }, img, p) =>
    gpu.applyColorAdjust(
        img.textureId,
        (p.brightness as number) ?? 0,
        (p.contrast as number) ?? 1,
        (p.saturation as number) ?? 1,
        (p.hue as number) ?? 0,
    ))

const sharpenSpec: OpSpec = {
    name: "sharpen",
    namespace: "ops",
    nodeType: "sharpen",
    imageArity: 1,
    primaryScalar: "amount",
    run({ gpu }, images, p) {
        const [img] = images
        const wrap = resolveEdges(p.edges as never, img)
        const textureId = gpu.applySharpen(img.textureId, (p.amount as number) ?? 0.5, (p.radius as number) ?? 1, wrap)
        return { textureId, width: img.width, height: img.height, tiles: wrap }
    },
}

const transformSpec = imageOp("transform", "transform", ({ gpu }, img, p) =>
    gpu.applyTransform(
        img.textureId,
        (p.translateX as number) ?? 0,
        (p.translateY as number) ?? 0,
        (p.scale as number) ?? 1,
        (p.rotation as number) ?? 0,
        (p.flipX as boolean) ?? false,
        (p.flipY as boolean) ?? false,
    ))

const invertSpec = imageOp("invert", "invert", ({ gpu }, img, p) =>
    gpu.applyInvert(img.textureId, INVERT_CHANNEL_MAP[(p.channels as string) ?? "rgb"] ?? 0),
    { kindParam: "channels" })

const thresholdSpec = imageOp("threshold", "threshold", ({ gpu }, img, p) => {
    // As the executor: 0 is a hard step.
    const smoothness = ((p.smooth as boolean) ?? false) ? ((p.smoothness as number) ?? 0.02) : 0
    return gpu.applyThreshold(img.textureId, (p.threshold as number) ?? 0.5, smoothness)
}, { primaryScalar: "threshold" })

const gradientMapSpec: OpSpec = {
    name: "gradientMap",
    namespace: "ops",
    nodeType: "gradientMap",
    imageArity: 1,
    run({ gpu }, images, p) {
        // The node's core: the ramp and Alpha From Input (#1191); no stops
        // is the node's default ramp (#1191 row 14).
        const colors = requireStops("magerie.ops.gradientMap", p.colors, 0)
        const r = runGradientMapGPU(gpu, images[0], { ...p, colors } as Partial<GradientMapParams>)
        if ("error" in r) throw new Error(`magerie.ops.gradientMap: ${r.error}`)
        return r
    },
}

const hslAdjustSpec = imageOp("hslAdjust", "hslAdjust", ({ gpu }, img, p) => {
    const hue = (p.hue as number) ?? 0
    const saturation = (p.saturation as number) ?? 0
    const lightness = (p.lightness as number) ?? 0
    // As the executor, a no-op is an owned copy, keeping the surfaces byte-equal.
    if (hue === 0 && saturation === 0 && lightness === 0) {
        return gpu.blendTextures(img.textureId, img.textureId, 0, 0)
    }
    return gpu.applyHSLAdjust(
        img.textureId, hue, saturation, lightness,
        (p.targetHue as number) ?? 0,
        (p.targetRange as number) ?? 180,
        (p.targetFalloff as number) ?? 0.5,
    )
}, { primaryScalar: "hue" })

const tileSpec: OpSpec = {
    name: "tile",
    namespace: "ops",
    nodeType: "tile",
    imageArity: 1,
    primaryScalar: "repeatX",
    // Each count on its own, as the node and tex (#1191 row 15).
    run({ gpu }, images, p) {
        const [img] = images
        const repeatX = (p.repeatX as number) ?? 2
        const repeatY = (p.repeatY as number) ?? 2
        const mirror = (p.mirror as boolean) ?? false
        const textureId = gpu.applyTile(
            img.textureId, repeatX, repeatY,
            (p.offsetX as number) ?? 0,
            (p.offsetY as number) ?? 0,
            mirror,
        )
        const tiles = tileOutputTiles(repeatX, repeatY, mirror, img.tiles === true)
        return { textureId, width: img.width, height: img.height, tiles }
    },
}

const cropSpec: OpSpec = {
    name: "crop",
    namespace: "ops",
    nodeType: "crop",
    imageArity: 1,
    run({ gpu }, images, p) {
        const [img] = images
        const left = Math.max(0, Math.min(1, (p.left as number) ?? 0))
        const top = Math.max(0, Math.min(1, (p.top as number) ?? 0))
        const right = Math.max(0, Math.min(1, (p.right as number) ?? 1))
        const bottom = Math.max(0, Math.min(1, (p.bottom as number) ?? 1))
        if (right <= left || bottom <= top) {
            throw new Error("magerie.ops.crop: invalid region (right must be > left, bottom must be > top)")
        }
        const result = gpu.applyCrop(img.textureId, left, top, right, bottom)
        if (!result) return { textureId: "", width: img.width, height: img.height }
        return { textureId: result.textureId, width: result.width, height: result.height }
    },
}

const warpSpec: OpSpec = {
    name: "warp",
    namespace: "ops",
    nodeType: "warp",
    imageArity: 2,
    imageArgNames: ["src", "displacement"],
    primaryScalar: "strength",
    run({ gpu }, images, p) {
        const [source, displacement] = images
        // The source decides Auto, as the executor.
        const wrap = resolveEdges(p.edges as never, source)
        const textureId = gpu.applyWarp(
            source.textureId, displacement.textureId, (p.strength as number) ?? 10, wrap,
        )
        return { textureId, width: source.width, height: source.height, tiles: wrap }
    },
}

const maskSpec: OpSpec = {
    name: "mask",
    namespace: "ops",
    nodeType: "mask",
    imageArity: 2,
    imageArgNames: ["img", "mask"],
    run({ gpu }, images, p) {
        return mixFitted(gpu, images, (img, mask) => gpu.applyMask(img, mask, (p.invert as boolean) ?? false))
    },
}

const channelSplitSpec: OpSpec = {
    name: "channelSplit",
    namespace: "ops",
    nodeType: "channelSplit",
    imageArity: 1,
    outputs: ["r", "g", "b", "a"],
    run({ gpu }, images) {
        const [img] = images
        const { width, height } = img
        const res = gpu.splitChannels(img.textureId)
        const empty = { textureId: "", width, height }
        if (!res) return { r: empty, g: empty, b: empty, a: empty }
        return {
            r: { textureId: res.r, width, height },
            g: { textureId: res.g, width, height },
            b: { textureId: res.b, width, height },
            a: { textureId: res.a, width, height },
        }
    },
}

const colorSpaceDecomposeSpec: OpSpec = {
    name: "colorSpaceDecompose",
    namespace: "ops",
    nodeType: "colorSpaceDecompose",
    imageArity: 1,
    kindParam: "colorSpace",
    outputs: ["c1", "c2", "c3", "a"],
    run({ gpu }, images, p) {
        if (!gpu.compileAndRunShader) {
            throw new Error("magerie.ops.colorSpaceDecompose: compileAndRunShader unavailable on this GPU context")
        }
        const [img] = images
        const { width, height } = img
        const cs = COLOR_SPACE_INDEX[(p.colorSpace as keyof typeof COLOR_SPACE_INDEX) ?? "hsl"] ?? 0
        // The shader is cached by source hash: only the first call compiles.
        const ids = [0, 1, 2, 3].map(channel => {
            const r = gpu.compileAndRunShader!(
                COLOR_SPACE_DECOMPOSE_KERNEL.forPlatform(), img.textureId, width, height,
                cs, channel, 0, 0,
            )
            return r?.textureId && r.textureId.length > 0 ? r.textureId : null
        })
        if (ids.some(id => id === null)) {
            for (const id of ids) {
                if (id) gpu.releaseTexture(id)
            }
            const empty = { textureId: "", width, height }
            return { c1: empty, c2: empty, c3: empty, a: empty }
        }
        const [c1, c2, c3, a] = ids as string[]
        return {
            c1: { textureId: c1, width, height },
            c2: { textureId: c2, width, height },
            c3: { textureId: c3, width, height },
            a: { textureId: a, width, height },
        }
    },
}

export const SCRIPT_OP_SPECS: readonly OpSpec[] = [
    // generators
    noiseSpec,
    gradientSpec,
    solidColorSpec,
    sdfShapeSpec,
    patternSpec,
    scatterSpec,
    tileGridSpec,
    // ops
    blendSpec,
    ...blendAliasSpecs,
    blurSpec,
    levelsSpec,
    colorAdjustSpec,
    sharpenSpec,
    transformSpec,
    invertSpec,
    thresholdSpec,
    gradientMapSpec,
    hslAdjustSpec,
    tileSpec,
    cropSpec,
    warpSpec,
    maskSpec,
    channelSplitSpec,
    colorSpaceDecomposeSpec,
    ...TEXTURE_OP_SPECS,
]
