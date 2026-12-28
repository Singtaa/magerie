// Curve math is in ./toneCurve.ts, shared with ToneCurveEditor so display and
// applied LUT never drift. The GPU shader is STATIC and samples a 256x1 LUT
// texture: baking the LUT into the source compiled a pipeline per curve,
// which stutters at drag rate.

import type { NodeDefinition, GPUOpInput, GPUOpResult } from "../../types"
import type { GPUContext } from "../../../pipeline"
import { gpuOpOutputs } from "../../_gpuOp"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import type { CurvesParams } from "../../../node-types"
import { cloneHandle, createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { TONE_CURVE_DEFAULT_POINTS, parseTonePoints, sanitizeTonePoints, buildToneLUT } from "./toneCurve"
import { waitingFor } from "../../_waiting"

const PRESET_POINTS: Record<string, number[][]> = {
    "linear": [[0, 0], [1, 1]],
    "increase-contrast": [[0, 0], [0.25, 0.15], [0.5, 0.5], [0.75, 0.85], [1, 1]],
    "decrease-contrast": [[0, 0], [0.25, 0.35], [0.5, 0.5], [0.75, 0.65], [1, 1]],
    "brighten": [[0, 0], [0.25, 0.35], [0.5, 0.6], [0.75, 0.8], [1, 1]],
    "darken": [[0, 0], [0.25, 0.15], [0.5, 0.4], [0.75, 0.65], [1, 1]],
    "s-curve": [[0, 0], [0.25, 0.1], [0.5, 0.5], [0.75, 0.9], [1, 1]],
    "inverse": [[0, 1], [1, 0]],
}

// A preset's points go into the editor in the same commit, so Custom starts
// from that shape.
const PRESET_ALSO_SET = Object.fromEntries(
    Object.entries(PRESET_POINTS).map(([value, pts]) => [value, { points: pts.map(p => [...p]) }])
)

// LUT texture: 256x1 RGBA8, mapped value replicated across R/G/B (A = 255).
// Bound via additionalTextureIds -> texture(3) / t3. params.x = channel mode
// (0 = rgb, 1 = red, 2 = green, 3 = blue).

export const CURVES_LUT_KERNEL = defineFilterKernel({
    name: "curvesLut",
    extraInputs: 1,
    body: `
    int mode = int(params.x);
    float4 color = READ_INPUT(gid);

    uint ir = uint(clamp(color.r * 255.0, 0.0, 255.0));
    uint ig = uint(clamp(color.g * 255.0, 0.0, 255.0));
    uint ib = uint(clamp(color.b * 255.0, 0.0, 255.0));
    if (mode == 0 || mode == 1) color.r = READ_INPUT_N(3, uint2(ir, 0u)).r;
    if (mode == 0 || mode == 2) color.g = READ_INPUT_N(3, uint2(ig, 0u)).r;
    if (mode == 0 || mode == 3) color.b = READ_INPUT_N(3, uint2(ib, 0u)).r;

    WRITE_OUTPUT(color);`,
})

const CHANNEL_MODE: Record<string, number> = { rgb: 0, red: 1, green: 2, blue: 3 }

/** The curve's points: a named preset wins (older docs rely on it). */
function curvePoints(params: Partial<CurvesParams>): number[][] {
    return PRESET_POINTS[params.preset ?? "linear"] ?? parseTonePoints(params.points) ?? [[0, 0], [1, 1]]
}

/** The GPU path, shared by the executor and the script API. */
export function runCurvesGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<CurvesParams>): GPUOpResult {
    const lut = buildToneLUT(curvePoints(params))
    const lutBytes = new Uint8Array(256 * 4)
    for (let i = 0; i < 256; i++) {
        const v = lut[i]
        lutBytes[i * 4] = v
        lutBytes[i * 4 + 1] = v
        lutBytes[i * 4 + 2] = v
        lutBytes[i * 4 + 3] = 255
    }
    const lutTexId = gpu.createTextureFromRGBA(lutBytes, 256, 1)
    if (!lutTexId || lutTexId.length === 0) return { error: "Curves: no lookup texture" }
    // Matches the input format: between a 16F bevel and normalMap, 8-bit
    // would collapse the height ramp.
    const result = gpu.compileAndRunShader(
        CURVES_LUT_KERNEL.forPlatform(),
        input.textureId, input.width, input.height,
        CHANNEL_MODE[params.channel ?? "rgb"] ?? 0, 0, 0, 0,
        [lutTexId], undefined, ShaderOutputFormat.MatchInput,
    )
    gpu.releaseTexture(lutTexId)
    if (!result?.textureId || result.textureId.length === 0) return { error: result?.error || "Curves shader failed" }
    // Per pixel (keepsTiles).
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: input.tiles === true }
}

export const curvesNode: NodeDefinition<"curves"> = {
    type: "curves",
    displayName: "Curves",
    description: "Reshapes the image's tones with a curve, as in Photoshop's Curves",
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
        channel: {
            type: "select",
            label: "Channel",
            description: "Which channel(s) the curve applies to",
            default: "rgb",
            options: [
                { label: "RGB", value: "rgb" },
                { label: "Red", value: "red" },
                { label: "Green", value: "green" },
                { label: "Blue", value: "blue" },
            ],
        },
        preset: {
            type: "select",
            label: "Preset",
            description: "Curve shape; pick Custom to edit the curve directly",
            default: "linear",
            options: [
                { label: "Linear", value: "linear" },
                { label: "Increase Contrast", value: "increase-contrast" },
                { label: "Decrease Contrast", value: "decrease-contrast" },
                { label: "Brighten", value: "brighten" },
                { label: "Darken", value: "darken" },
                { label: "S-Curve", value: "s-curve" },
                { label: "Inverse", value: "inverse" },
                { label: "Custom", value: "custom" },
            ],
            alsoSet: PRESET_ALSO_SET,
        },
        points: {
            type: "toneCurve",
            label: "Curve",
            hideLabel: true,
            default: TONE_CURVE_DEFAULT_POINTS.map(p => [...p]),
            description: "Tone-curve control points over the 0..1 square",
            visibleWhen: { param: "preset", values: ["custom"] },
        },
    },

    paramsVersion: 2,
    migrateParams(fromVersion: number, params: Record<string, unknown>): Record<string, unknown> {
        if (fromVersion < 2) {
            // v1 stored a JSON string.
            const parsed = parseTonePoints(params.points)
            params.points = parsed ? sanitizeTonePoints(parsed) : TONE_CURVE_DEFAULT_POINTS.map(p => [...p])
        }
        return params
    },

    getDefaultParams(): CurvesParams {
        return {
            channel: "rgb",
            preset: "linear",
            points: TONE_CURVE_DEFAULT_POINTS.map(p => [...p]),
        }
    },

    async execute(
        params: CurvesParams,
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
        const channel = params.channel ?? "rgb"
        const lut = buildToneLUT(curvePoints(params))

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const r = runCurvesGPU(context.gpu, inputHandle, params)
            if (!("error" in r)) return gpuOpOutputs("curves", r)
        }

        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Curves: GPU input but GPU path unavailable" } }]
        }
        const handle = cloneHandle("curves", inputHandle)

        const applyR = channel === "rgb" || channel === "red"
        const applyG = channel === "rgb" || channel === "green"
        const applyB = channel === "rgb" || channel === "blue"

        for (let i = 0; i < handle.data.length; i += 4) {
            if (applyR) handle.data[i] = lut[handle.data[i]]
            if (applyG) handle.data[i + 1] = lut[handle.data[i + 1]]
            if (applyB) handle.data[i + 2] = lut[handle.data[i + 2]]
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
