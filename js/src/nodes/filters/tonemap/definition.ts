// ACES (Narkowicz + Hill), Reinhard, Filmic (Hable) and AgX. Per pixel:
//   1. optional sRGB -> linear decode (default on: board textures are sRGB 8-bit)
//   2. exposure, x 2^stops: gives an 8-bit source real highlights to compress;
//      a clamped LDR image has nothing to tonemap otherwise
//   3. operator curve (HDR linear -> display linear, 0..1)
//   4. optional linear -> sRGB encode

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { TonemapParams, TonemapOperator } from "../../../node-types"
import { createGPUImageHandle, createCPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"
import { KERNEL_SRGB_PRELUDE } from "../../_srgb"

// Operator -> shader index, for both JS and the kernel's switch.
const OPERATOR_INDEX: Record<TonemapOperator, number> = {
    none: 0,
    reinhard: 1,
    reinhardExtended: 2,
    acesNarkowicz: 3,
    acesHill: 4,
    hable: 5,
    agx: 6,
}

// SELECT3 / MUL_COLS3 keep each dialect's original spelling (byte parity):
// see the batch C section of _kernel.ts.
export const TONEMAP_KERNEL = defineFilterKernel({
    name: "tonemap",
    prelude: `
${KERNEL_SRGB_PRELUDE}
float3 tmReinhard(float3 c) {
    return c / (1.0 + c);
}

float3 tmReinhardExtended(float3 c, float w) {
    w = max(w, 1e-4);
    return c * (1.0 + c / (w * w)) / (1.0 + c);
}

// ACES filmic approximation (Krzysztof Narkowicz), the curve most people mean
// by "ACES tonemap". Operates on linear, returns display-linear 0..1.
float3 tmAcesNarkowicz(float3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return saturate((x * (a * x + b)) / (x * (c * x + d) + e));
}

float3 RRTAndODTFit(float3 v) {
    float3 a = v * (v + 0.0245786) - 0.000090537;
    float3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
}

// ACES fitted (Stephen Hill): RRT+ODT fit with input/output transform
// matrices. More accurate hue handling than Narkowicz. MUL_COLS3 takes
// columns; the column triplets below mirror the CPU path exactly (one source
// of truth).
float3 tmAcesHill(float3 color) {
    color = MUL_COLS3(float3(0.59719, 0.07600, 0.02840),
                      float3(0.35458, 0.90834, 0.13383),
                      float3(0.04823, 0.01566, 0.83777), color);
    color = RRTAndODTFit(color);
    color = MUL_COLS3(float3( 1.60475, -0.10208, -0.00327),
                      float3(-0.53108,  1.10813, -0.07276),
                      float3(-0.07367, -0.00605,  1.07602), color);
    return saturate(color);
}

float3 hablePartial(float3 x) {
    const float A = 0.15, B = 0.50, C = 0.10, D = 0.20, E = 0.02, F = 0.30;
    return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
}

// Filmic (John Hable / Uncharted 2). W = 11.2 linear white point (canonical).
float3 tmHable(float3 color) {
    const float W = 11.2;
    float3 curr = hablePartial(color * 2.0);
    float3 whiteScale = 1.0 / hablePartial(float3(W, W, W));
    return saturate(curr * whiteScale);
}

float3 agxContrastApprox(float3 x) {
    float3 x2 = x * x;
    float3 x4 = x2 * x2;
    return 15.5 * x4 * x2
         - 40.14 * x4 * x
         + 31.96 * x4
         - 6.868 * x2 * x
         + 0.4298 * x2
         + 0.1191 * x
         - 0.00232;
}

// AgX (minimal approximation, Benjamin Wrensch / Troy Sobotka). Matrices are
// column-major (copied straight from the reference GLSL). Ends with a 2.2 EOTF
// so the operator returns linear like the others; the shared sRGB encode then
// handles display output.
float3 tmAgx(float3 val) {
    const float minEv = -12.47393;
    const float maxEv = 4.026069;
    val = MUL_COLS3(float3(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
                    float3(0.0784335999999992, 0.878468636469772, 0.0784336),
                    float3(0.0792237451477643, 0.0791661274605434, 0.879142973793104), val);
    val = clamp(log2(max(val, 1e-10)), minEv, maxEv);
    val = (val - minEv) / (maxEv - minEv);
    val = agxContrastApprox(val);
    val = MUL_COLS3(float3(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
                    float3(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
                    float3(-0.0990297440797205, -0.0989611768448433, 1.15107367264116), val);
    val = pow(max(val, 0.0), float3(2.2, 2.2, 2.2));
    return saturate(val);
}`,
    body: `
    // params.x = operator index
    // params.y = exposure (stops; multiplier = 2^stops)
    // params.z = white point (Reinhard Extended)
    // params.w = linearize (0 = treat input/output as linear, 1 = sRGB)
    int op = int(params.x + 0.5);
    float exposureStops = params.y;
    float white = params.z;
    bool linearize = params.w > 0.5;

    float4 src = READ_INPUT(gid);
    float3 c = src.rgb;
    if (linearize) c = srgbToLinear(c);
    c *= exp2(exposureStops);

    float3 o = c;
    switch (op) {
        case 1:  o = tmReinhard(c); break;
        case 2:  o = tmReinhardExtended(c, white); break;
        case 3:  o = tmAcesNarkowicz(c); break;
        case 4:  o = tmAcesHill(c); break;
        case 5:  o = tmHable(c); break;
        case 6:  o = tmAgx(c); break;
        default: o = c; break;  // 0 = none (exposure + clamp only)
    }

    if (linearize) o = linearToSrgb(o);
    o = clamp(o, 0.0, 1.0);
    WRITE_OUTPUT(float4(o, src.a));`,
})

type Vec3 = [number, number, number]

function srgbToLinearC(x: number): number {
    return x <= 0.04045 ? x / 12.92 : Math.pow(Math.max((x + 0.055) / 1.055, 0), 2.4)
}

function linearToSrgbC(x: number): number {
    x = Math.max(0, x)
    return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055
}

// Column-major, as Metal's float3x3(col0, col1, col2) * v.
function colMul(c0: Vec3, c1: Vec3, c2: Vec3, v: Vec3): Vec3 {
    return [
        c0[0] * v[0] + c1[0] * v[1] + c2[0] * v[2],
        c0[1] * v[0] + c1[1] * v[1] + c2[1] * v[2],
        c0[2] * v[0] + c1[2] * v[1] + c2[2] * v[2],
    ]
}

const ACES_HILL_IN: [Vec3, Vec3, Vec3] = [
    [0.59719, 0.07600, 0.02840],
    [0.35458, 0.90834, 0.13383],
    [0.04823, 0.01566, 0.83777],
]
const ACES_HILL_OUT: [Vec3, Vec3, Vec3] = [
    [1.60475, -0.10208, -0.00327],
    [-0.53108, 1.10813, -0.07276],
    [-0.07367, -0.00605, 1.07602],
]
const AGX_IN: [Vec3, Vec3, Vec3] = [
    [0.842479062253094, 0.0423282422610123, 0.0423756549057051],
    [0.0784335999999992, 0.878468636469772, 0.0784336],
    [0.0792237451477643, 0.0791661274605434, 0.879142973793104],
]
const AGX_OUT: [Vec3, Vec3, Vec3] = [
    [1.19687900512017, -0.0528968517574562, -0.0529716355144438],
    [-0.0980208811401368, 1.15190312990417, -0.0980434501171241],
    [-0.0990297440797205, -0.0989611768448433, 1.15107367264116],
]

const clamp01 = (x: number) => Math.max(0, Math.min(1, x))

function reinhardExtendedC(v: Vec3, w: number): Vec3 {
    const ww = Math.max(w, 1e-4) ** 2
    return v.map(c => (c * (1 + c / ww)) / (1 + c)) as Vec3
}

function acesNarkowiczC(v: Vec3): Vec3 {
    const a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14
    return v.map(x => clamp01((x * (a * x + b)) / (x * (c * x + d) + e))) as Vec3
}

function rrtOdtFitC(v: Vec3): Vec3 {
    return v.map(x => {
        const a = x * (x + 0.0245786) - 0.000090537
        const b = x * (0.983729 * x + 0.4329510) + 0.238081
        return a / b
    }) as Vec3
}

function acesHillC(v: Vec3): Vec3 {
    let c = colMul(ACES_HILL_IN[0], ACES_HILL_IN[1], ACES_HILL_IN[2], v)
    c = rrtOdtFitC(c)
    c = colMul(ACES_HILL_OUT[0], ACES_HILL_OUT[1], ACES_HILL_OUT[2], c)
    return c.map(clamp01) as Vec3
}

function hablePartialC(x: number): number {
    const A = 0.15, B = 0.50, C = 0.10, D = 0.20, E = 0.02, F = 0.30
    return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F
}

function hableC(v: Vec3): Vec3 {
    const whiteScale = 1 / hablePartialC(11.2)
    return v.map(x => clamp01(hablePartialC(x * 2) * whiteScale)) as Vec3
}

function agxContrastC(x: number): number {
    const x2 = x * x, x4 = x2 * x2
    return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4
        - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232
}

function agxC(v: Vec3): Vec3 {
    const minEv = -12.47393, maxEv = 4.026069
    let c = colMul(AGX_IN[0], AGX_IN[1], AGX_IN[2], v)
    c = c.map(x => {
        const l = Math.max(0, Math.min(maxEv, Math.max(minEv, Math.log2(Math.max(x, 1e-10)))))
        return agxContrastC((l - minEv) / (maxEv - minEv))
    }) as Vec3
    c = colMul(AGX_OUT[0], AGX_OUT[1], AGX_OUT[2], c)
    return c.map(x => clamp01(Math.pow(Math.max(x, 0), 2.2))) as Vec3
}

function applyOperatorC(op: TonemapOperator, v: Vec3, white: number): Vec3 {
    switch (op) {
        case "reinhard": return v.map(c => c / (1 + c)) as Vec3
        case "reinhardExtended": return reinhardExtendedC(v, white)
        case "acesNarkowicz": return acesNarkowiczC(v)
        case "acesHill": return acesHillC(v)
        case "hable": return hableC(v)
        case "agx": return agxC(v)
        default: return v  // none
    }
}

function executeCPU(
    inputData: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    operator: TonemapOperator,
    exposureStops: number,
    white: number,
    linearize: boolean,
): Uint8Array {
    const out = new Uint8Array(width * height * 4)
    const expMul = Math.pow(2, exposureStops)

    for (let i = 0; i < width * height * 4; i += 4) {
        let v: Vec3 = [inputData[i] / 255, inputData[i + 1] / 255, inputData[i + 2] / 255]
        if (linearize) v = v.map(srgbToLinearC) as Vec3
        v = v.map(c => c * expMul) as Vec3

        let o = applyOperatorC(operator, v, white)
        if (linearize) o = o.map(linearToSrgbC) as Vec3

        out[i] = Math.round(clamp01(o[0]) * 255)
        out[i + 1] = Math.round(clamp01(o[1]) * 255)
        out[i + 2] = Math.round(clamp01(o[2]) * 255)
        out[i + 3] = inputData[i + 3]
    }

    return out
}

export const tonemapNode: NodeDefinition<"tonemap"> = {
    type: "tonemap",
    displayName: "Tonemap",
    description: "Brings very bright values back into range with a film look (ACES, AgX...)",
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
        operator: {
            type: "select",
            label: "Operator",
            description: "Tonemapping curve",
            default: "acesNarkowicz",
            options: [
                { label: "None (Clamp)", value: "none" },
                { label: "Reinhard", value: "reinhard" },
                { label: "Reinhard Extended", value: "reinhardExtended" },
                { label: "ACES (Narkowicz)", value: "acesNarkowicz" },
                { label: "ACES (Hill)", value: "acesHill" },
                { label: "Filmic (Hable)", value: "hable" },
                { label: "AgX", value: "agx" },
            ],
        },
        exposure: {
            animatable: true,
            type: "slider",
            label: "Exposure",
            description: "Pre-tonemap exposure in stops (multiplier = 2^stops)",
            default: 0,
            min: -8,
            max: 8,
            step: 0.1,
        },
        whitePoint: {
            type: "slider",
            label: "White Point",
            description: "Luminance that maps to white",
            default: 4,
            min: 1,
            max: 16,
            step: 0.1,
            visibleWhen: { param: "operator", values: ["reinhardExtended"] },
        },
        linearize: {
            type: "checkbox",
            label: "sRGB In/Out",
            description: "Decode sRGB to linear before tonemapping, re-encode after (correct for standard images)",
            default: true,
        },
    },

    getDefaultParams(): TonemapParams {
        return {
            operator: "acesNarkowicz",
            exposure: 0,
            whitePoint: 4,
            linearize: true,
        }
    },

    async execute(
        params: TonemapParams,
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
        const operator = params.operator ?? "acesNarkowicz"
        const exposure = params.exposure ?? 0
        const whitePoint = params.whitePoint ?? 4
        const linearize = params.linearize ?? true

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const result = gpu.compileAndRunShader(
                TONEMAP_KERNEL.forPlatform(),
                textureId,
                inputHandle.width,
                inputHandle.height,
                OPERATOR_INDEX[operator] ?? OPERATOR_INDEX.acesNarkowicz,
                exposure,
                whitePoint,
                linearize ? 1 : 0,
            )
            if (!result || !result.textureId || result.textureId.length === 0) return undefined
            const handle = createGPUImageHandle("tonemap", result.textureId, inputHandle.width, inputHandle.height)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        } : null

        return runKernelOrFallback(context, "Tonemap", kernel, () => {
            if (context.gpu && textureId) {
                const readback = context.gpu.readbackTexture(textureId)
                if (readback) {
                    const outData = executeCPU(readback.data, readback.width, readback.height, operator, exposure, whitePoint, linearize)
                    const handle = createCPUImageHandle("tonemap", readback.width, readback.height)
                    handle.data.set(outData)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
                return [{ portId: "out-image", output: { type: "error", message: "Tonemap: GPU shader failed" } }]
            }

            if (!inputHandle.isGPU) {
                const outData = executeCPU(inputHandle.data, inputHandle.width, inputHandle.height, operator, exposure, whitePoint, linearize)
                const handle = createCPUImageHandle("tonemap", inputHandle.width, inputHandle.height)
                handle.data.set(outData)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }

            return [{ portId: "out-image", output: { type: "error", message: "No image data available" } }]
        })
    },
}
