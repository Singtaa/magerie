// Remaps luminance onto a user-defined gradient.

import type { NodeDefinition, GradientStop, GPUOpInput, GPUOpResult } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { GradientMapParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { hexToRgba, parseHex, rgbToHex } from "../../../utils"
import { defineFilterKernel, SET_LUMA_HELPER } from "../../_kernel"
import { waitingFor } from "../../_waiting"

// Takes the output alpha from the ORIGINAL input, so the ramp foot outside a
// shape (a bevel height of 0 there) goes transparent instead of flooding the
// canvas with the position-0 colour. params.x: 0 = luma, 1 = alpha.
export const GRADIENT_ALPHA_KERNEL = defineFilterKernel({
    name: "gradientMapAlpha",
    extraInputs: 1,   // t3 = the ORIGINAL input (silhouette source)
    body: `
    float4 g = READ_INPUT(gid);
    float4 s = READ_INPUT_N(3, gid);
    float a = (params.x < 0.5) ? dot(s.rgb, float3(0.299, 0.587, 0.114)) : s.a;
    // Premultiplied out: the compositor (Blend normal, the board) reads every
    // image as premultiplied, so a straight (g.rgb, 0) foot bled the ramp's
    // low colour through as a flood - the dark-red matte of the fire fixture.
    WRITE_OUTPUT(float4(g.rgb * a, a));`,
})

// Luma "keep": the ramp gives the hue and saturation, the input its luma back
// (setLuma, so each pixel keeps the ramp's colour as far as it can at that
// luma), and Alpha From Input in the same pass. Straight colour in the maths,
// premultiplied out; with Alpha From Input off, the ramp's own alpha stays.
// params.x: 0 = alpha off, 1 = luma, 2 = alpha.
const GRADIENT_KEEP_LUMA_KERNEL = defineFilterKernel({
    name: "gradientMapKeepLuma",
    extraInputs: 1,   // t3 = the ORIGINAL input
    prelude: SET_LUMA_HELPER,
    body: `
    float4 g = READ_INPUT(gid);
    float4 s = READ_INPUT_N(3, gid);
    float3 one = float3(1.0, 1.0, 1.0);
    float3 zero = float3(0.0, 0.0, 0.0);
    float3 c = g.rgb;
    if (g.a > 0.5 / 255.0 && s.a > 0.5 / 255.0) {
        float3 sc = clamp(s.rgb / s.a, zero, one);
        float3 gc = clamp(g.rgb / g.a, zero, one);
        c = clamp(setLuma(gc, luma(sc)), zero, one) * g.a;
    }
    if (params.x < 0.5) {
        WRITE_OUTPUT(float4(c, g.a));
        return;
    }
    float a = (params.x < 1.5) ? dot(s.rgb, float3(0.299, 0.587, 0.114)) : s.a;
    WRITE_OUTPUT(float4(c * a, a));`,
})

/** The ramp's luma weights, as applyGradientMap reads the input. */
const lumaOf = (hex: string): number => {
    const c = hexToRgba(hex)
    return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b
}

// One default for the schema, getDefaultParams() and execute()'s fallback.
const DEFAULT_STOPS: GradientStop[] = [
    { position: 0, color: "#000000" },
    { position: 1, color: "#ffffff" },
]

/** Sorted, as applyGradientMap takes them: the flat 0-1 [pos, r, g, b, ...]
 *  and one alpha per stop (#1212). `atLuma`: each stop sits at its colour's
 *  own luma, not its position, so the ramp gives back the value it reads. */
function flattenGradientStops(colors: GradientStop[], atLuma = false): { stops: number[]; alphas: number[] } {
    const placed = atLuma ? colors.map(stop => ({ ...stop, position: lumaOf(stop.color) })) : colors
    const sorted = [...placed].sort((a, b) => a.position - b.position)
    const stops: number[] = []
    const alphas: number[] = []
    for (const stop of sorted) {
        const c = hexToRgba(stop.color)
        stops.push(stop.position, c.r, c.g, c.b)
        alphas.push(c.a)
    }
    return { stops, alphas }
}

/** v2 (#1212): a stop's alpha reaches the output. v1 dropped it, so a v1
 *  stop with an alpha is written opaque, and an old board keeps its pixels. */
function opaqueStops(colors: unknown): unknown {
    if (!Array.isArray(colors)) return colors
    return colors.map(stop => {
        if (!stop || typeof stop !== "object" || typeof stop.color !== "string") return stop
        const c = parseHex(stop.color)
        if (!c || c.a >= 1) return stop
        return { ...stop, color: rgbToHex(c.r, c.g, c.b) }
    })
}

/** The GPU path, shared by the executor and magerie.ops.gradientMap (#1191):
 *  the ramp, then Alpha From Input's key. No stops: the default ramp. */
export function runGradientMapGPU(gpu: GPUContext, img: GPUOpInput, params: Partial<GradientMapParams>): GPUOpResult {
    const colors = params.colors && params.colors.length > 0 ? params.colors : DEFAULT_STOPS
    const luma = params.luma ?? "gradient"
    const flat = flattenGradientStops(colors, luma === "stops")
    let textureId = gpu.applyGradientMap(img.textureId, flat.stops, flat.alphas)
    if (!textureId || textureId.length === 0) return { error: "Gradient Map shader failed" }
    const alphaMode = params.alphaFromInput ?? "off"
    if (luma === "keep") {
        // The input's luma back, and Alpha From Input with it: one pass.
        const kept = gpu.compileAndRunShader(
            GRADIENT_KEEP_LUMA_KERNEL.forPlatform(),
            textureId, img.width, img.height,
            alphaMode === "alpha" ? 2 : alphaMode === "luma" ? 1 : 0, 0, 0, 0, [img.textureId],
        )
        gpu.releaseTexture(textureId)
        if (!kept?.textureId) return { error: `Gradient Map: the keep-luma pass failed${kept?.error ? ` (${kept.error})` : ""}` }
        return { textureId: kept.textureId, width: img.width, height: img.height, tiles: img.tiles === true }
    }
    // Optionally carry the input's silhouette into the output alpha.
    if (alphaMode !== "off" && gpu.compileAndRunShader) {
        const keyed = gpu.compileAndRunShader(
            GRADIENT_ALPHA_KERNEL.forPlatform(),
            textureId, img.width, img.height,
            alphaMode === "alpha" ? 1 : 0, 0, 0, 0, [img.textureId],
        )
        if (keyed?.textureId) { gpu.releaseTexture(textureId); textureId = keyed.textureId }
    }
    // Per pixel (keepsTiles): tiles when the input does.
    return { textureId, width: img.width, height: img.height, tiles: img.tiles === true }
}

export const gradientMapNode: NodeDefinition<"gradientMap"> = {
    type: "gradientMap",
    displayName: "Gradient Map",
    searchAliases: ["colorize", "tint", "duotone", "false color", "palette", "luma ramp", "hue ramp"],
    description: "Recolors the image by brightness through a gradient, like Photoshop's Gradient Map",
    category: "FILTERS",
    family: "adjustments",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        colors: {
            type: "gradient",
            label: "Gradient",
            default: DEFAULT_STOPS,
        },
        luma: {
            type: "select",
            label: "Luma",
            description: "Where the light and dark come from. From the gradient: each stop's colour as painted. Stops at their luma: each stop moves to its own colour's brightness, so a palette keeps the picture's values. Keep the input's: the gradient gives only the hue and saturation, the picture keeps its exact brightness",
            default: "gradient",
            options: [
                { label: "From the gradient", value: "gradient" },
                { label: "Stops at their luma", value: "stops" },
                { label: "Keep the input's", value: "keep" },
            ],
        },
        alphaFromInput: {
            type: "select",
            label: "Alpha From Input",
            description: "Take the output alpha from the input so the ramp foot outside a shape goes transparent instead of flooding the canvas. Off = opaque (default).",
            default: "off",
            options: [
                { label: "Off (opaque)", value: "off" },
                { label: "Luminance", value: "luma" },
                { label: "Alpha", value: "alpha" },
            ],
        },
    },

    paramsVersion: 2,
    migrateParams(fromVersion: number, params: Record<string, unknown>): Record<string, unknown> {
        if (fromVersion < 2) params.colors = opaqueStops(params.colors)
        return params
    },

    getDefaultParams(): GradientMapParams {
        return { colors: DEFAULT_STOPS, luma: "gradient", alphaFromInput: "off" }
    },

    async execute(
        params: GradientMapParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const inputHandle = input.handle
        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const r = runGradientMapGPU(context.gpu, inputHandle, params)
            if (!("error" in r)) {
                const handle = createGPUImageHandle("gradMap", r.textureId, r.width, r.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        return [{
            portId: "out-image",
            output: { type: "error", message: "GPU unavailable for gradient map processing" },
        }]
    },
}
