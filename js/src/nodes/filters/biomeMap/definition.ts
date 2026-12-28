// Biome Map: a colour from two greys, height and wetness, through a 2D chart.
// Gradient Map picks a colour by one grey; this picks it by two, so a beach
// and a marsh at the same height can differ by how wet the ground is.

import type { NodeDefinition, GPUOpResult } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext, ImageHandle } from "../../../pipeline"
import type { BiomeMapParams } from "../../../node-types"
import { createCPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { gpuOpOutputs } from "../../_gpuOp"
import { mixTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"
import {
    BIOME_CHART_WIDTH, BIOME_DRY_STOPS, BIOME_DAMP_STOPS, BIOME_WET_STOPS,
    buildBiomeChart, renderBiomeMapCPU,
} from "./core"
import type { BiomePixels } from "./core"

// Each pixel: its height picks the column, its wetness the row, and the chart
// gives the colour. The chart is a picture stretched over the unit square:
// height 0 at the left edge, 1 at the right; wetness 0 at the bottom, 1 at
// the top. t3 = wetness (the height again when none is wired; params.y says
// which), t4 = the chart. params.x: 0 blend (linear read), 1 sharp (the
// chart texel the point falls in, so each cell is one flat colour).
const BIOME_MAP_KERNEL = defineFilterKernel({
    name: "biomeMap",
    extraInputs: 2,
    prelude: LUMA_HELPER,
    body: `
    float4 hs = READ_INPUT(gid);
    float h = hs.a > 0.0 ? clamp(luma(hs.rgb / hs.a), 0.0, 1.0) : 0.0;
    float wet = 0.0;
    if (params.y > 0.5) {
        // Wetness may be another size: read it where this pixel falls.
        float2 uv = (float2(gid) + float2(0.5, 0.5)) / float2(OUT_W, OUT_H);
        float4 ws = SAMPLE_INPUT_N(3, uv);
        wet = ws.a > 0.0 ? clamp(luma(ws.rgb / ws.a), 0.0, 1.0) : 0.0;
    }
    float2 at = float2(h, 1.0 - wet);
    float4 col;
    if (params.x > 0.5) {
        INPUT_N_DIMS(4, cw, ch);
        float2 cell = min(floor(at * float2(cw, ch)), float2(cw - 1u, ch - 1u));
        col = READ_INPUT_N(4, uint2(cell));
    } else {
        col = SAMPLE_INPUT_N(4, at);
    }
    // Premultiplied out; clear where the height is clear.
    WRITE_OUTPUT(col * hs.a);`,
})

type BiomeInput = { textureId: string; width: number; height: number; tiles?: boolean }

/** The GPU path: one pass. With no Chart wired, the three rows are built into
 *  a 256 x 3 chart and uploaded for this run (a few KB). */
function runBiomeMapGPU(
    gpu: GPUContext, height: BiomeInput, wetness: BiomeInput | null, chart: BiomeInput | null,
    params: Partial<BiomeMapParams>,
): GPUOpResult {
    const sharp = params.borders === "sharp"
    let chartId = chart?.textureId ?? ""
    let ownChart = false
    if (!chartId) {
        chartId = gpu.createTextureFromRGBA(buildBiomeChart(biomeRows(params), sharp), BIOME_CHART_WIDTH, 3)
        if (!chartId) return { error: "Biome Map: no chart texture" }
        ownChart = true
    }
    const r = gpu.compileAndRunShader(
        BIOME_MAP_KERNEL.forPlatform(),
        height.textureId, height.width, height.height,
        sharp ? 1 : 0, wetness ? 1 : 0, 0, 0,
        [wetness?.textureId ?? height.textureId, chartId],
    )
    if (ownChart) gpu.releaseTexture(chartId)
    if (!r?.textureId) return { error: `Biome Map shader failed${r?.error ? ` (${r.error})` : ""}` }
    return { textureId: r.textureId, width: height.width, height: height.height, tiles: mixTiles([height, wetness]) }
}

function biomeRows(params: Partial<BiomeMapParams>) {
    const row = (v: BiomeMapParams["dry"] | undefined, d: BiomeMapParams["dry"]) => (v && v.length > 0 ? v : d)
    return {
        dry: row(params.dry, BIOME_DRY_STOPS),
        damp: row(params.damp, BIOME_DAMP_STOPS),
        wet: row(params.wet, BIOME_WET_STOPS),
    }
}

/** A handle's pixels for the CPU path: read back a GPU one. */
function pixelsOf(handle: ImageHandle, context: ExecutionContext): BiomePixels | null {
    if (!handle.isGPU) return handle.data ? { data: handle.data, width: handle.width, height: handle.height } : null
    const rb = context.gpu && handle.textureId ? context.gpu.readbackTexture(handle.textureId) : null
    return rb ? { data: rb.data, width: rb.width, height: rb.height } : null
}

export const biomeMapNode: NodeDefinition<"biomeMap"> = {
    type: "biomeMap",
    displayName: "Biome Map",
    searchAliases: ["biome", "whittaker", "terrain colour", "terrain color", "2d gradient map", "lookup", "climate"],
    description: "Colours a map by height and wetness at once: wet lowland marsh, dry lowland desert",
    category: "FILTERS",
    capabilities: { followsInput: true },
    // Reads only its own pixel: tiling inputs keep tiling (mixTiles).
    keepsTiles: true,

    ports: {
        inputs: [
            { id: "in-height", name: "Height", type: "image" },
            { id: "in-wetness", name: "Wetness", type: "image" },
            { id: "in-chart", name: "Chart", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        dry: {
            type: "gradient",
            label: "Dry",
            description: "Colours by height where the ground is driest (Wetness black): low ground on the left, peaks on the right. A picture wired to Chart replaces all three rows",
            default: BIOME_DRY_STOPS,
        },
        damp: {
            type: "gradient",
            label: "Damp",
            description: "Colours by height at middling wetness (Wetness mid grey)",
            default: BIOME_DAMP_STOPS,
        },
        wet: {
            type: "gradient",
            label: "Wet",
            description: "Colours by height where the ground is wettest (Wetness white): marsh, forest, rainforest",
            default: BIOME_WET_STOPS,
        },
        borders: {
            type: "select",
            label: "Borders",
            description: "Blend: neighbouring biomes shade into each other. Sharp: each biome is one flat colour with a crisp edge, like a printed atlas",
            default: "blend",
            options: [
                { label: "Blend", value: "blend" },
                { label: "Sharp", value: "sharp" },
            ],
        },
    },

    getDefaultParams(): BiomeMapParams {
        return { dry: BIOME_DRY_STOPS, damp: BIOME_DAMP_STOPS, wet: BIOME_WET_STOPS, borders: "blend" }
    },

    async execute(params: BiomeMapParams, context: ExecutionContext): Promise<PortOutput[]> {
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]
        const heightIn = context.getInput("in-height")
        if (!heightIn || heightIn.type !== "image") return waitingFor("in-height")
        const wetIn = context.getInput("in-wetness")
        const chartIn = context.getInput("in-chart")
        const height = heightIn.handle
        const wetness = wetIn?.type === "image" ? wetIn.handle : null
        const chart = chartIn?.type === "image" ? chartIn.handle : null

        const heightTex = gpuTextureId(height)
        const wetTex = wetness ? gpuTextureId(wetness) : ""
        const chartTex = chart ? gpuTextureId(chart) : ""
        const allGPU = heightTex && (!wetness || wetTex) && (!chart || chartTex)
        const kernel = allGPU ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const r = runBiomeMapGPU(
                gpu, { ...height, textureId: heightTex },
                wetness ? { ...wetness, textureId: wetTex } : null,
                chart ? { ...chart, textureId: chartTex } : null, params,
            )
            return "error" in r ? undefined : gpuOpOutputs("biomeMap", r)
        } : null

        return runKernelOrFallback(context, "Biome Map", kernel, () => {
            const hp = pixelsOf(height, context)
            const wp = wetness ? pixelsOf(wetness, context) : null
            const sharp = params.borders === "sharp"
            const cp = chart
                ? pixelsOf(chart, context)
                : { data: buildBiomeChart(biomeRows(params), sharp), width: BIOME_CHART_WIDTH, height: 3 }
            if (!hp || !cp || (wetness && !wp)) {
                return [{ portId: "out-image", output: { type: "error", message: "Biome Map requires readable inputs" } }]
            }
            const out = createCPUImageHandle("biomeMap", hp.width, hp.height)
            out.data!.set(renderBiomeMapCPU(hp, wp, cp, sharp))
            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("biomeMap", out, context.gpu) } }]
        })
    },
}
