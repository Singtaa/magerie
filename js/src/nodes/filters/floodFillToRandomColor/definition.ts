// Consumes a FloodFill output (per-component RGB) and gives each component a
// deterministic random HSL, each channel in (bias - range/2)..(bias +
// range/2): per-stone cobble, per-brick tint, per-leaf colour. HSL because
// bias/range map onto what artists think in (centre on red-brown, jitter hue
// a little and lightness more). HSL-to-RGB matches `filters/colorSpaceCompose`.
//
// The GPU and CPU (mocked-gpu tests) paths are deterministic per input but
// not bit-identical.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { FloodFillToRandomColorParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { hslToRgb, mulberry32 } from "../../../utils"
import { waitingFor } from "../../_waiting"

// params: (hueBias, satBias, lightBias, seed)
// userUniforms[0]: (hueRange, satRange, lightRange, _)
export const FF_RANDOM_COLOR_KERNEL = defineFilterKernel({
    name: "floodFillToRandomColor",
    uniforms: 1,
    prelude: `
uint mulberry32_next(INOUT(uint) s) {
    s = s + 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return t ^ (t >> 14);
}

float hue2rgb(float p, float q, float t) {
    t = fract(t + 1.0);
    if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
    if (t < 0.5)     return q;
    if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
    return p;
}

float3 hslToRgb(float h, float s, float l) {
    if (s < 1e-6) return float3(l, l, l);
    float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
    float p = 2.0 * l - q;
    return float3(
        hue2rgb(p, q, h + 1.0/3.0),
        hue2rgb(p, q, h),
        hue2rgb(p, q, h - 1.0/3.0)
    );
}
`,
    body: `
    float4 pixel = READ_INPUT(gid);
    if (pixel.a < (0.5 / 255.0)) {
        WRITE_OUTPUT(float4(0.0, 0.0, 0.0, 0.0));
        return;
    }

    uint r = uint(pixel.r * 255.0 + 0.5);
    uint g = uint(pixel.g * 255.0 + 0.5);
    uint b = uint(pixel.b * 255.0 + 0.5);
    uint key = (r << 16) | (g << 8) | b;
    uint seed = uint(params.w + 0.5);

    uint state = (seed * 0xF3A1u) ^ (key * 0x9E3779B1u);
    mulberry32_next(state);

    float u1 = float(mulberry32_next(state)) / 4294967296.0;
    float u2 = float(mulberry32_next(state)) / 4294967296.0;
    float u3 = float(mulberry32_next(state)) / 4294967296.0;

    float hueRange   = uniforms[0].x;
    float satRange   = uniforms[0].y;
    float lightRange = uniforms[0].z;

    // Hue wraps modulo 1; saturation / lightness clamp to [0,1].
    float hh = fract(params.x - hueRange * 0.5 + u1 * hueRange + 1.0);
    float ss = clamp(params.y - satRange   * 0.5 + u2 * satRange,   0.0, 1.0);
    float ll = clamp(params.z - lightRange * 0.5 + u3 * lightRange, 0.0, 1.0);

    float3 rgb = hslToRgb(hh, ss, ll);
    WRITE_OUTPUT(float4(rgb, 1.0));`,
})


/** Clamped to [0, 1]; hue wraps modulo 1 instead. */
function sample(bias: number, range: number, rand01: number, wrap: boolean): number {
    const lo = bias - range / 2
    const v = lo + rand01 * range
    if (wrap) {
        const m = v % 1
        return m < 0 ? m + 1 : m
    }
    return Math.max(0, Math.min(1, v))
}

export const floodFillToRandomColorNode: NodeDefinition<"floodFillToRandomColor"> = {
    type: "floodFillToRandomColor",
    displayName: "Flood Fill to Random Color",
    description: "Fills each separate shape (brick, stone, tile) with its own random color",
    category: "FILTERS",
    family: "floodFill",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Flood Fill", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        hueBias: {
            type: "slider",
            label: "Hue",
            description: "Hue centre, 0..1 (0 = red, 0.33 = green, 0.66 = blue).",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
        },
        hueRange: {
            type: "slider",
            label: "Hue Range",
            description: "Hue jitter range. 0 = locked to bias; 1 = full spectrum random per component.",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        saturationBias: {
            type: "slider",
            label: "Saturation",
            description: "Saturation centre, 0..1.",
            default: 0.6,
            min: 0,
            max: 1,
            step: 0.01,
        },
        saturationRange: {
            type: "slider",
            label: "Sat Range",
            description: "Saturation jitter range.",
            default: 0.3,
            min: 0,
            max: 1,
            step: 0.01,
        },
        lightnessBias: {
            type: "slider",
            label: "Lightness",
            description: "Lightness centre, 0..1.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        lightnessRange: {
            type: "slider",
            label: "Light Range",
            description: "Lightness jitter range.",
            default: 0.3,
            min: 0,
            max: 1,
            step: 0.01,
        },
        seed: {
            type: "number",
            label: "Seed",
            description: "Random seed for the per-component hash.",
            default: 42,
            min: 0,
            max: 99999,
            step: 1,
        },
    },

    getDefaultParams(): FloodFillToRandomColorParams {
        return {
            hueBias: 0,
            hueRange: 1,
            saturationBias: 0.6,
            saturationRange: 0.3,
            lightnessBias: 0.5,
            lightnessRange: 0.3,
            seed: 42,
        }
    },

    async execute(
        params: FloodFillToRandomColorParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const input = context.getInput("in-image")
        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        const handle = input.handle
        const w = handle.width
        const h = handle.height

        const hueBias = params.hueBias ?? 0
        const hueRange = Math.max(0, Math.min(1, params.hueRange ?? 1))
        const saturationBias = Math.max(0, Math.min(1, params.saturationBias ?? 0.6))
        const saturationRange = Math.max(0, Math.min(1, params.saturationRange ?? 0.3))
        const lightnessBias = Math.max(0, Math.min(1, params.lightnessBias ?? 0.5))
        const lightnessRange = Math.max(0, Math.min(1, params.lightnessRange ?? 0.3))
        const seed = params.seed ?? 42

        const textureId = gpuTextureId(handle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const result = gpu.compileAndRunShader(
                FF_RANDOM_COLOR_KERNEL.forPlatform(),
                textureId,
                w, h,
                hueBias, saturationBias, lightnessBias, seed,
                undefined,
                [hueRange, saturationRange, lightnessRange, 0],
            )
            if (result && result.textureId && result.textureId.length > 0) {
                return [{
                    portId: "out-image",
                    output: { type: "image", handle: createGPUImageHandle("ffRandomColor", result.textureId, w, h) },
                }]
            }
            return undefined
        } : null

        return runKernelOrFallback(context, "Flood Fill to Random Color", kernel, () => {
            // CPU fallback
            let src: Uint8Array | undefined
            if (context.gpu && handle.isGPU && handle.textureId) {
                const readback = context.gpu.readbackTexture(handle.textureId)
                if (readback) src = readback.data
            }
            if (!src && !handle.isGPU) src = handle.data
            if (!src) {
                return [{
                    portId: "out-image",
                    output: { type: "error", message: "FloodFillToRandomColor could not access input pixels" },
                }]
            }

            // Key = packed input RGB.
            const cache = new Map<number, [number, number, number]>()
            const out = createCPUImageHandle("floodFillToRandomColor", w, h)
            const outData = out.data!

            for (let y = 0; y < h; y++) {
                if ((y & 63) === 0 && context.isCancelled()) {
                    return [{ portId: "out-image", output: { type: "empty" } }]
                }
                for (let x = 0; x < w; x++) {
                    const i = (y * w + x) * 4
                    const a = src[i + 3]
                    if (a === 0) {
                        outData[i] = 0
                        outData[i + 1] = 0
                        outData[i + 2] = 0
                        outData[i + 3] = 0
                        continue
                    }
                    const key = (src[i] << 16) | (src[i + 1] << 8) | src[i + 2]
                    let rgb = cache.get(key)
                    if (!rgb) {
                        const rand = mulberry32((seed * 0xF3A1) ^ (key * 0x9E3779B1))
                        rand()
                        const hh = sample(hueBias, hueRange, rand(), true)
                        const ss = sample(saturationBias, saturationRange, rand(), false)
                        const ll = sample(lightnessBias, lightnessRange, rand(), false)
                        const c = hslToRgb(hh, ss, ll)
                        rgb = [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)]
                        cache.set(key, rgb)
                    }
                    outData[i] = rgb[0]
                    outData[i + 1] = rgb[1]
                    outData[i + 2] = rgb[2]
                    outData[i + 3] = 255
                }
            }

            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("ffRandomColor", out, context.gpu) } }]
        })
    },
}
