// Stamps copies of an input image across the output (after Substance
// Designer's Tile Sampler). Layouts: "random" (N stamps at uniform positions)
// and "grid" (gridX*gridY on a centred grid with per-cell jitter: brick,
// cobblestone, tiles, rivets).
//
// Outputs:
//   - "out-image": alpha-over composite, latest stamp on top.
//   - "out-id": a unique RGB per instance wherever its stamp's alpha passes a
//     cutoff, transparent elsewhere: the FloodFill contract (same RGB = same
//     instance), so the Flood Fill consumers chain straight off it.
//   - "out-random": one grey per instance (the ID's red byte) on the same
//     coverage, transparent elsewhere: per-stone tone or lift with no Flood
//     Fill, which cannot follow a copy round a wrapped edge.
//
// Edges Wrap: a copy off one edge comes back in at the other, so the result
// tiles; Auto wraps when the Mask tiles. Mask "Thin": a copy stays where the
// Mask's luma beats its own random (scatterKeepRand). "Place": every copy
// lands where the Mask is light (scatterPlaceCentre). The Angle input turns
// each copy by the map's value or along its lines (#1396).
//
// GPU: the layout recipe is built natively (ScatterLayout.cpp, byte for byte
// computeScatterPlacements), one dispatch draws it (#1146). The CPU path is
// for tests (`gpu: undefined`): visually equivalent, not bit-identical.

import type { GPUOpInput, NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { ScatterParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { toByteColor } from "../../colorUtils"
import { hexToRgba } from "../../../utils"

import {
    computeScatterPlacements, instanceColor, scatterAngleMode, scatterAtlasGrid, scatterKeepRand, scatterLayoutRecipe,
    scatterMapAngle, scatterPlaceCentre, SCATTER_ATLAS_MAX, SCATTER_COUNT_ENTRY_MAX, SCATTER_MAX_COUNT,
} from "./core"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { drawSize } from "../../_drawSize"

/** The ID map's red byte as grey, its alpha kept: one value per copy. Two
 *  dispatches, no readback. Undefined on failure (nothing left allocated). */
function randomFromId(gpu: GPUContext, idId: string, w: number, h: number): string | undefined {
    const split = gpu.splitChannels(idId)
    if (!split) return undefined
    const out = gpu.mergeChannels(split.r, split.r, split.r, split.a, w, h)
    gpu.releaseTexture(split.r)
    gpu.releaseTexture(split.g)
    gpu.releaseTexture(split.b)
    gpu.releaseTexture(split.a)
    return out && out.length > 0 ? out : undefined
}

/** Scatter's three maps as texture ids, all `tiles` when the copies wrap. */
type ScatterGPUResult =
    | { image: string; id: string; random: string; width: number; height: number; tiles: boolean }
    | { error: string }

/** The GPU path, shared by the executor and the script API (#1155): the
 *  layout recipe (the copies built natively), the optional Mask (Thin: the
 *  kernel's keep rule, scatterKeepRand; Place: the kernels' place pass), the
 *  optional Angle map (#1396, the kernels' angle pass), Edges (Auto from the
 *  Mask's tiles, clamp with none) and the three outputs. */
export function runScatterGPU(
    gpu: GPUContext,
    stamp: GPUOpInput,
    mask: GPUOpInput | undefined,
    params: Partial<ScatterParams>,
    width: number,
    height: number,
    angle?: GPUOpInput,
): ScatterGPUResult {
    const bg = hexToRgba(params.bgColor ?? "#00000000")
    const tiles = resolveEdges(params.edges, mask)
    const angleMode = scatterAngleMode(params, !!angle)
    // Always at least one copy (Count and Grid floor at 1).
    const recipe = scatterLayoutRecipe({ ...(params as ScatterParams), rotationCentred: !!angleMode, spacingWraps: tiles })
    const angleArg = angleMode && angle ? { angleId: angle.textureId, angleMode, angleTurn: params.mapTurn ?? 90 } : undefined
    const [cols, rows] = scatterAtlasGrid(params)
    const res = gpu.applyScatter(stamp.textureId, width, height, recipe, bg.r, bg.g, bg.b, bg.a, 0, tiles, mask?.textureId, angleArg, { cols, rows })
    if (!res) return { error: "Scatter: the GPU dispatch failed" }
    const random = randomFromId(gpu, res.idId, width, height)
    if (!random) {
        gpu.releaseTexture(res.imageId)
        gpu.releaseTexture(res.idId)
        return { error: "Scatter: the Random map failed" }
    }
    return { image: res.imageId, id: res.idId, random, width, height, tiles }
}

export const scatterNode: NodeDefinition<"scatter"> = {
    type: "scatter",
    displayName: "Scatter",
    searchAliases: ["stamp", "instances", "spray"],
    description: "Stamps copies of an image across the canvas, with random size, rotation and opacity",
    category: "GENERATORS",
    // Not a follower: its image inputs are stamps, not the picture it makes.
    capabilities: { followsInput: false },

    // The stamp is data, not a dimension template: inheriting its size (often
    // 128x128) would give a tiny canvas of overlapping stamps.
    outputSizeMode: "canvas",

    ports: {
        inputs: [
            { id: "in-image", name: "Stamp", type: "image" },
            { id: "in-mask", name: "Mask", type: "image" },
            { id: "in-angle", name: "Angle", type: "image" },
        ],
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
            { id: "out-id", name: "ID", type: "image" },
            { id: "out-random", name: "Random", type: "image" },
        ],
    },

    parameters: {
        layout: {
            type: "select",
            label: "Layout",
            description: "Where the copies land. Random: scattered anywhere, like thrown confetti. Grid: on a regular grid you can jitter, for bricks, tiles, rivets.",
            default: "random",
            options: [
                { label: "Random", value: "random" },
                { label: "Grid", value: "grid" },
            ],
        },
        count: {
            animatable: true,
            type: "slider",
            label: "Count",
            description: "How many copies to place. The slider goes to 4096; type a number for up to 65536, a forest on a big map. Grid layout uses Grid X and Grid Y instead.",
            default: 20,
            min: 1,
            max: SCATTER_MAX_COUNT,
            allowUnbounded: "above",
            entryMax: SCATTER_COUNT_ENTRY_MAX,
            step: 1,
            // Linear, a point of track was 20 copies, the whole default.
            curve: "log",
            visibleWhen: { param: "layout", values: ["random"] },
        },
        gridX: {
            type: "slider",
            label: "Grid X",
            description: "Number of columns.",
            default: 8,
            min: 1,
            max: 64,
            step: 1,
            visibleWhen: { param: "layout", values: ["grid"] },
        },
        gridY: {
            type: "slider",
            label: "Grid Y",
            description: "Number of rows.",
            default: 8,
            min: 1,
            max: 64,
            step: 1,
            visibleWhen: { param: "layout", values: ["grid"] },
        },
        positionJitter: {
            animatable: true,
            type: "slider",
            label: "Jitter",
            description: "Random nudge off each grid cell's centre. 0 keeps a perfect grid; 100% lets a copy wander up to half a cell.",
            display: "percent",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
            visibleWhen: { param: "layout", values: ["grid"] },
        },
        seed: {
            type: "number",
            label: "Seed",
            description: "Changes which random layout you get. Same seed, same result; try a few to find the arrangement you like.",
            default: 42,
            min: 0,
            max: 99999,
            step: 1,
        },
        scaleMin: {
            type: "slider",
            label: "Scale Min",
            description: "Smallest copy, as a multiple of the stamp's own size (100% = the stamp as-is).",
            display: "percent",
            rangeWith: "scaleMax",
            rangeLabel: "Scale",
            default: 0.5,
            min: 0.1,
            max: 2,
            step: 0.01,
            group: "Variation",
        },
        scaleMax: {
            type: "slider",
            label: "Scale Max",
            description: "Largest copy, as a multiple of the stamp's own size.",
            display: "percent",
            default: 1.0,
            min: 0.1,
            max: 2,
            step: 0.01,
            group: "Variation",
        },
        rotationMode: {
            type: "select",
            label: "Rotation",
            description: "How each copy turns. Random: by Rotation Range alone. From Map: by the Angle input's brightness under it, black upright, white by Map Turn (grass leaning in a field). Along Map: along the Angle input's lines under it (bark plates following grooves). With no Angle wired, both act as Random.",
            default: "random",
            options: [
                { label: "Random", value: "random" },
                { label: "From Map", value: "map" },
                { label: "Along Map", value: "along" },
            ],
            group: "Variation",
        },
        mapTurn: {
            type: "slider",
            label: "Map Turn",
            description: "How far a copy turns where the Angle map is white, in degrees, clockwise. Grey turns it part way; negative turns the other way.",
            unit: "°",
            default: 90,
            min: -360,
            max: 360,
            step: 1,
            visibleWhen: { param: "rotationMode", values: ["map"] },
            group: "Variation",
        },
        rotationRange: {
            type: "slider",
            label: "Rotation Range",
            description: "Each copy gets a random spin up to this many degrees. 0 keeps every copy upright; 360 is fully random. With an Angle map, the spin goes either side of the map's angle.",
            unit: "°",
            default: 360,
            min: 0,
            max: 360,
            step: 1,
            group: "Variation",
        },
        opacityMin: {
            type: "slider",
            label: "Opacity Min",
            description: "Faintest copy.",
            display: "percent",
            rangeWith: "opacityMax",
            rangeLabel: "Opacity",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Variation",
        },
        opacityMax: {
            type: "slider",
            label: "Opacity Max",
            description: "Strongest copy. Each copy gets a random opacity between the two.",
            display: "percent",
            default: 1.0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Variation",
        },
        // The stamp is sampled from its mip chain at a fractional LOD per instance,
        // so one dispatch mixes crisp and blurred copies. 0..0 is the exact
        // point-read path, byte-identical to no softness.
        softnessMin: {
            type: "slider",
            label: "Softness Min",
            description: "Least blur any copy gets. 0 keeps the stamp crisp.",
            display: "percent",
            rangeWith: "softnessMax",
            rangeLabel: "Softness",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Variation",
        },
        softnessMax: {
            type: "slider",
            label: "Softness Max",
            description: "Most blur any copy gets; each copy lands somewhere in between. Works best in the lower half: past the middle a bitmap stamp turns blocky. For strong, clean blur use the Particles node.",
            display: "percent",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Variation",
        },
        atlasCols: {
            type: "slider",
            label: "Atlas Columns",
            description: "Cuts the Stamp into this many equal columns, a sheet of separate shapes (leaves, pebbles), and each copy draws one cell at random. 1 uses the whole stamp.",
            default: 1,
            min: 1,
            max: SCATTER_ATLAS_MAX,
            step: 1,
            group: "Atlas",
        },
        atlasRows: {
            type: "slider",
            label: "Atlas Rows",
            description: "Cuts the Stamp into this many equal rows. With Atlas Columns: a 4 x 2 sheet holds 8 shapes, each copy one of them.",
            default: 1,
            min: 1,
            max: SCATTER_ATLAS_MAX,
            step: 1,
            group: "Atlas",
        },
        edges: {
            ...EDGES_PARAM,
            description: "Copies near the image's edge. Wrap carries a copy that runs off one edge round to the other, so the result tiles. Clamp cuts it at the edge. Auto wraps when the Mask repeats seamlessly (a Noise with Tileable on)",
            // In Output with the picture's own settings, so the Atlas header
            // keeps the node inside the default window (#1352).
            group: "Output",
        },
        spacing: {
            type: "slider",
            label: "Spacing",
            display: "percent",
            description: "The least room between two copies' centres, as a share of the picture's longer side, so trees in a wood never stand in each other. A crowded copy looks for room nearby, and one that finds none is left out, so a big Spacing gives fewer than Count. 0 lets copies fall anywhere. Mask Use Place keeps no spacing",
            default: 0,
            min: 0,
            max: 0.2,
            step: 0.001,
            visibleWhen: { param: "layout", values: ["random"] },
            // Folded beside Mask Use, which it works with, so the node keeps
            // inside the default window (#1352).
            group: "Output",
        },
        maskMode: {
            type: "select",
            label: "Mask Use",
            description: "What the Mask does. Thin: copies fall anywhere and the Mask removes those on dark ground, so grey thins them. Place: every copy lands where the Mask is light, so the whole Count fills it (Random layout)",
            default: "thin",
            options: [
                { label: "Thin", value: "thin" },
                { label: "Place", value: "place" },
            ],
            visibleWhen: { param: "layout", values: ["random"] },
            // Folded, so the node keeps inside the default window (#1352).
            group: "Output",
        },
        bgColor: {
            type: "color",
            // "Background" truncates beside a hex in a 220 px node.
            label: "BG",
            description: "What fills the empty space between copies. Transparent by default so the scatter layers over anything.",
            default: "#00000000",
            allowNone: true,
            group: "Output",
        },
        width: {
            type: "stepped",
            label: "W",
            description: "Output width in pixels (Auto uses document default)",
            default: null,
            steps: [null, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "height",
            group: "Output",
        },
        height: {
            type: "stepped",
            label: "H",
            description: "Output height in pixels (Auto uses document default)",
            default: null,
            steps: [null, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "width",
            group: "Output",
        },
    },

    // Variation is the point of a scatter, so it opens expanded; Atlas (a
    // sheet stamp) and Output (background + size) stay folded.
    parameterGroups: {
        Variation: { collapsed: false },
        Atlas: { collapsed: true },
        Output: { collapsed: true },
    },

    getDefaultParams(): ScatterParams {
        return {
            layout: "random",
            count: 20,
            gridX: 8,
            gridY: 8,
            positionJitter: 0.5,
            seed: 42,
            scaleMin: 0.5,
            scaleMax: 1.0,
            rotationRange: 360,
            rotationMode: "random",
            mapTurn: 90,
            opacityMin: 0.5,
            opacityMax: 1.0,
            softnessMin: 0,
            softnessMax: 0,
            atlasCols: 1,
            atlasRows: 1,
            maskMode: "thin",
            spacing: 0,
            edges: EDGES_DEFAULT,
            bgColor: "#00000000",
            width: null,
            height: null,
        }
    },

    async execute(
        params: ScatterParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const emptyOuts = (): PortOutput[] => [
            { portId: "out-image", output: { type: "empty" } },
            { portId: "out-id", output: { type: "empty" } },
            { portId: "out-random", output: { type: "empty" } },
        ]
        if (context.isCancelled()) return emptyOuts()

        const { width: outW, height: outH } = drawSize(params, context)
        const bg = hexToRgba(params.bgColor ?? "#00000000")
        const bg8 = toByteColor(bg)

        const stampInput = context.getInput("in-image")
        const stampHandle = stampInput && stampInput.type === "image" ? stampInput.handle : undefined
        const stampW = stampHandle?.width ?? 0
        const stampH = stampHandle?.height ?? 0
        const maskInput = context.getInput("in-mask")
        const maskHandle = maskInput && maskInput.type === "image" ? maskInput.handle : undefined
        const wrap = resolveEdges(params.edges, maskHandle)
        const angleInput = context.getInput("in-angle")
        const angleHandle = angleInput && angleInput.type === "image" ? angleInput.handle : undefined
        const angleMode = scatterAngleMode(params, !!angleHandle)
        const image = (id: string, tex: string): PortOutput["output"] =>
            ({ type: "image", handle: markTiles(createGPUImageHandle(id, tex, outW, outH), wrap) })

        // For the no-stamp / no-placement cases on both paths; not worth a dispatch.
        const emitBgAndEmpty = (): PortOutput[] => {
            // One native blank fill instead of a QuickJS fill + upload. Straight, as
            // the CPU buffer is: the fill premultiplies once, as the upload does (#1147).
            if (context.gpu?.createBlankTexture) {
                const bgId = context.gpu.createBlankTexture(outW, outH, bg.r, bg.g, bg.b, bg.a)
                const idId = context.gpu.createBlankTexture(outW, outH, 0, 0, 0, 0)
                const rndId = context.gpu.createBlankTexture(outW, outH, 0, 0, 0, 0)
                if (bgId && bgId.length > 0 && idId && idId.length > 0 && rndId && rndId.length > 0) {
                    return [
                        { portId: "out-image",  output: image("scatter", bgId) },
                        { portId: "out-id",     output: image("scatter-id", idId) },
                        { portId: "out-random", output: image("scatter-random", rndId) },
                    ]
                }
                for (const t of [bgId, idId, rndId]) if (t && t.length > 0) context.gpu.releaseTexture(t)
            }
            const outHandle = createCPUImageHandle("scatter", outW, outH)
            const out = outHandle.data!
            for (let i = 0; i < out.length; i += 4) {
                out[i] = bg8.r
                out[i + 1] = bg8.g
                out[i + 2] = bg8.b
                out[i + 3] = bg8.a
            }
            const idHandle = createCPUImageHandle("scatter-id", outW, outH)
            const rndHandle = createCPUImageHandle("scatter-random", outW, outH)
            return [
                { portId: "out-image",  output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("scatter", outHandle, context.gpu), wrap) } },
                { portId: "out-id",     output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("scatter-id", idHandle, context.gpu), wrap) } },
                { portId: "out-random", output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("scatter-random", rndHandle, context.gpu), wrap) } },
            ]
        }

        // One cell of the atlas is the stamp each copy draws.
        const [atlasCols, atlasRows] = scatterAtlasGrid(params)
        const cellW = Math.floor(stampW / atlasCols)
        const cellH = Math.floor(stampH / atlasRows)
        if (!stampHandle || cellW === 0 || cellH === 0) {
            return emitBgAndEmpty()
        }

        const seed = params.seed ?? 42

        // GPU path: the copies built natively from the layout recipe, one
        // dispatch, no readback of the stamp.
        const stampTex = gpuTextureId(stampHandle)
        // A mask the GPU cannot read (a CPU-only handle) sends the whole run to
        // the CPU path, which reads it back.
        const maskTex = maskHandle ? gpuTextureId(maskHandle) : undefined
        const angleTex = angleMode && angleHandle ? gpuTextureId(angleHandle) : undefined
        const kernelReady = stampTex && (!maskHandle || maskTex) && (!angleMode || angleTex)
        const kernel = kernelReady ? (gpu: GPUContext): PortOutput[] | undefined => {
            const mask = maskHandle ? { textureId: maskTex!, width: maskHandle.width, height: maskHandle.height, tiles: maskHandle.tiles } : undefined
            const angle = angleMode && angleHandle ? { textureId: angleTex!, width: angleHandle.width, height: angleHandle.height } : undefined
            const res = runScatterGPU(gpu, { textureId: stampTex, width: stampW, height: stampH }, mask, params, outW, outH, angle)
            if ("error" in res) return undefined
            return [
                { portId: "out-image",  output: image("scatter", res.image) },
                { portId: "out-id",     output: image("scatter-id", res.id) },
                { portId: "out-random", output: image("scatter-random", res.random) },
            ]
        } : null

        return runKernelOrFallback(context, "Scatter", kernel, () => {
            let stampData: Uint8Array | undefined = stampHandle.isGPU ? undefined : stampHandle.data
            if (!stampData && context.gpu && stampHandle.isGPU) {
                const readback = context.gpu.readbackTexture(stampHandle.textureId)
                if (readback) stampData = readback.data
            }
            if (!stampData) {
                return emitBgAndEmpty()
            }

            // The JS twin of the native layout (core.ts, the script API's too).
            const recipe = scatterLayoutRecipe({ ...params, rotationCentred: !!angleMode, spacingWraps: wrap })
            const placements = computeScatterPlacements({ ...params, rotationCentred: !!angleMode, spacingWraps: wrap }, outW, outH)

            const outHandle = createCPUImageHandle("scatter", outW, outH)
            const out = outHandle.data!
            for (let i = 0; i < out.length; i += 4) {
                out[i] = bg8.r
                out[i + 1] = bg8.g
                out[i + 2] = bg8.b
                out[i + 3] = bg8.a
            }

            // Transparent black = background (the FloodFill contract: alpha 0 means no
            // component). Random: the ID's red byte as grey on the same coverage.
            const idHandle = createCPUImageHandle("scatter-id", outW, outH)
            const idBuf = idHandle.data!
            const rndHandle = createCPUImageHandle("scatter-random", outW, outH)
            const rndBuf = rndHandle.data!

            // The mask, read back once (this is the CPU path), and the keep test
            // of the kernels' scatterKeep: luma at the wrapped centre > keepRand.
            let maskData: Uint8Array | undefined
            let maskW = 0, maskH = 0
            if (maskHandle) {
                maskW = maskHandle.width
                maskH = maskHandle.height
                maskData = maskHandle.isGPU ? context.gpu?.readbackTexture(maskHandle.textureId)?.data : maskHandle.data
                if (!maskData) return emitBgAndEmpty()
            }
            // The angle map, read back once, and the kernels' angle rule.
            let angleData: Uint8Array | undefined
            if (angleMode && angleHandle) {
                angleData = angleHandle.isGPU ? context.gpu?.readbackTexture(angleHandle.textureId)?.data : angleHandle.data
                if (!angleData) return emitBgAndEmpty()
            }
            const turnRad = (params.mapTurn ?? 90) * Math.PI / 180
            // Mask "Place": each copy moved to where the mask is light (the
            // kernels' place pass), or dropped; the keep test is then off.
            const placing = recipe.place && !!maskData
            if (placing) {
                for (let p = 0; p < placements.length; p++) {
                    const at = scatterPlaceCentre(seed, p, maskData!, maskW, maskH, outW, outH)
                    placements[p] = at ? { ...placements[p], ...at } : { ...placements[p], opacity: 0 }
                }
            }
            const kept = (cx: number, cy: number, idx: number): boolean => {
                if (!maskData || placing) return true
                const wx = cx - outW * Math.floor(cx / outW)
                const wy = cy - outH * Math.floor(cy / outH)
                const mx = Math.min(maskW - 1, Math.max(0, Math.floor(wx * maskW / outW)))
                const my = Math.min(maskH - 1, Math.max(0, Math.floor(wy * maskH / outH)))
                const mi = (my * maskW + mx) * 4
                const luma = (0.2126 * maskData[mi] + 0.7152 * maskData[mi + 1] + 0.0722 * maskData[mi + 2]) / 255
                return luma > scatterKeepRand(seed, idx)
            }

            for (let p = 0; p < placements.length; p++) {
                if ((p & 15) === 0 && context.isCancelled()) return emptyOuts()
                const { cx, cy, scale, opacity, idx } = placements[p]
                if (opacity <= 0 || !kept(cx, cy, idx)) continue
                const rotation = placements[p].rotation + (angleData && angleMode
                    ? scatterMapAngle(angleData, angleHandle!.width, angleHandle!.height, outW, outH, placements[p], cellW, cellH, angleMode, turnRad, wrap)
                    : 0)
                const cell = Math.min(atlasCols * atlasRows - 1, Math.max(0, placements[p].cell ?? 0))
                const cellX = (cell % atlasCols) * cellW
                const cellY = Math.floor(cell / atlasCols) * cellH
                const [ir, ig, ib] = instanceColor(seed, idx)

                const halfW = (cellW * scale) / 2
                const halfH = (cellH * scale) / 2
                const cosAbs = Math.abs(Math.cos(rotation))
                const sinAbs = Math.abs(Math.sin(rotation))
                const bbHalfW = halfW * cosAbs + halfH * sinAbs
                const bbHalfH = halfW * sinAbs + halfH * cosAbs

                // Wrap: the box runs past the edge and each pixel lands on the
                // other side; otherwise it is cut at the edge.
                const xMin = wrap ? Math.floor(cx - bbHalfW) : Math.max(0, Math.floor(cx - bbHalfW))
                const xMax = wrap ? Math.ceil(cx + bbHalfW) : Math.min(outW - 1, Math.ceil(cx + bbHalfW))
                const yMin = wrap ? Math.floor(cy - bbHalfH) : Math.max(0, Math.floor(cy - bbHalfH))
                const yMax = wrap ? Math.ceil(cy + bbHalfH) : Math.min(outH - 1, Math.ceil(cy + bbHalfH))

                const cosR = Math.cos(-rotation)
                const sinR = Math.sin(-rotation)
                const invScale = 1 / scale
                const stampHalfW = cellW / 2
                const stampHalfH = cellH / 2

                for (let oy = yMin; oy <= yMax; oy++) {
                    for (let ox = xMin; ox <= xMax; ox++) {
                        const dx = ox - cx
                        const dy = oy - cy
                        const sx = (dx * cosR - dy * sinR) * invScale + stampHalfW
                        const sy = (dx * sinR + dy * cosR) * invScale + stampHalfH

                        const ix = Math.floor(sx)
                        const iy = Math.floor(sy)
                        if (ix < 0 || ix >= cellW || iy < 0 || iy >= cellH) continue

                        const si = ((iy + cellY) * stampW + ix + cellX) * 4
                        const sr = stampData[si]
                        const sg = stampData[si + 1]
                        const sb = stampData[si + 2]
                        const sa = stampData[si + 3]

                        const srcAraw = sa / 255
                        const srcA = srcAraw * opacity
                        if (srcA <= 0) continue

                        const wy = ((oy % outH) + outH) % outH
                        const wx = ((ox % outW) + outW) % outW
                        const oi = (wy * outW + wx) * 4
                        const dstA = out[oi + 3] / 255
                        const outA = srcA + dstA * (1 - srcA)

                        if (outA > 0) {
                            const invOutA = 1 / outA
                            out[oi] = Math.round((sr * srcA + out[oi] * dstA * (1 - srcA)) * invOutA)
                            out[oi + 1] = Math.round((sg * srcA + out[oi + 1] * dstA * (1 - srcA)) * invOutA)
                            out[oi + 2] = Math.round((sb * srcA + out[oi + 2] * dstA * (1 - srcA)) * invOutA)
                            out[oi + 3] = Math.round(outA * 255)
                        }

                        // Write wherever the underlying stamp (ignoring per-instance opacity)
                        // passes 0.5, so feathered edges claim no territory and Flood Fill consumers
                        // get clean boundaries. Latest stamp on top, as in the composite.
                        if (srcAraw >= 0.5) {
                            idBuf[oi] = ir
                            idBuf[oi + 1] = ig
                            idBuf[oi + 2] = ib
                            idBuf[oi + 3] = 255
                            rndBuf[oi] = ir
                            rndBuf[oi + 1] = ir
                            rndBuf[oi + 2] = ir
                            rndBuf[oi + 3] = 255
                        }
                    }
                }
            }

            return [
                { portId: "out-image",  output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("scatter", outHandle, context.gpu), wrap) } },
                { portId: "out-id",     output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("scatter-id", idHandle, context.gpu), wrap) } },
                { portId: "out-random", output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("scatter-random", rndHandle, context.gpu), wrap) } },
            ]
        })
    },
}
