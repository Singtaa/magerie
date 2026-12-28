// Turns one colour into transparency: "drop the white background" on
// scanned art, or a green / blue screen chroma keyer via the `chroma` metric.
//
// Alpha ramps on the distance to the key: d <= tolerance -> transparent,
// opaque across `softness`. `despill` unmixes the residual key from the
// fringe by inverting c = a*subject + (1-a)*key.
//
// Input is unpremultiplied on read and the output re-PREMULTIPLIED by the new
// alpha (the pipeline convention). Keying straight colour is what makes an
// antialiased edge key cleanly instead of as a darkened fringe, and keeps the
// node chainable. The input's own alpha multiplies in, so a transparent pixel
// is never resurrected.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { ColorKeyParams } from "../../../node-types"
import { createGPUImageHandle, createCPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { LUMINANCE_R, LUMINANCE_G, LUMINANCE_B } from "../../colorUtils"
import { hexToRgba } from "../../../utils"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"

const METRIC_INDEX: Record<string, number> = { rgb: 0, max: 1, chroma: 2 }

const clamp01 = (v: number): number => (v < 0 ? 0 : (v > 1 ? 1 : v))

// 1/sqrt(3) normalizes the RGB-cube diagonal to 1.0, so `tolerance` carries
// over between `rgb` and `max`. Not to `chroma`: a Cr/Cb-plane distance on
// its own 0..1.79 scale, degenerate for an achromatic key.
const INV_SQRT3 = 0.57735027

// params  (b0): x = tolerance, y = softness, z = metric, w = despill
// keyU[0] (b1): xyz = key color (0..1), w = invert
// keyU[1] (b1): x = output mode (0 = image, 1 = matte)
export const COLOR_KEY_KERNEL = defineFilterKernel({
    name: "colorKey",
    uniforms: 2,
    prelude: LUMA_HELPER,
    body: `
    float tolerance = params.x;
    float softness  = params.y;
    int   metric    = int(params.z + 0.5);
    float despill   = params.w;
    float3 key      = uniforms[0].xyz;
    float  invert   = uniforms[0].w;
    int    outMode  = int(uniforms[1].x + 0.5);

    float4 px = READ_INPUT(gid);
    // Stored RGB is PREMULTIPLIED (the pipeline's image convention), but both
    // the key distance and the despill unmix are defined on straight color.
    // No-op at alpha 1; the write below re-premultiplies.
    float3 c = px.a > 0.0 ? clamp(px.rgb / px.a, 0.0, 1.0) : float3(0.0, 0.0, 0.0);

    float d;
    if (metric == 1) {
        float3 ad = abs(c - key);
        d = max(max(ad.r, ad.g), ad.b);
    } else if (metric == 2) {
        float cy = luma(c);
        float ky = luma(key);
        d = length(float2(c.r - cy, c.b - cy) - float2(key.r - ky, key.b - ky));
    } else {
        d = length(c - key) * ${INV_SQRT3};
    }

    float a = clamp((d - tolerance) / max(softness, 1e-5), 0.0, 1.0);
    if (invert > 0.5) a = 1.0 - a;

    // Despill: the fringe is key composited over the subject, so recovering the
    // subject is (c - (1-a)*key) / a. Blend by the despill amount. Skipped under
    // invert, where the kept region IS the key color and the unmix is meaningless.
    float3 rgb = c;
    if (despill > 0.0 && invert < 0.5 && a > 0.0039) {
        float3 unmixed = clamp((c - (1.0 - a) * key) / a, 0.0, 1.0);
        rgb = mix(c, unmixed, despill);
    }

    a *= px.a;
    if (outMode == 1) {
        WRITE_OUTPUT(float4(a, a, a, 1.0));
    } else {
        WRITE_OUTPUT(float4(rgb * a, a));
    }`,
})

export const colorKeyNode: NodeDefinition<"colorKey"> = {
    type: "colorKey",
    displayName: "Color Key",
    // People search for what they want to DO, not the operation's name.
    // "remove black" .. "luma key": smoke, fire or glow shot on black wants a
    // black key with alpha following brightness (After Effects' Unmult).
    searchAliases: [
        "remove background", "transparent", "chroma key", "green screen", "matte", "erase white",
        "remove black", "black background", "unmultiply", "unmult", "luma key",
    ],
    description: "Turns one color transparent: drops a white background or keys a green screen",
    category: "FILTERS",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
            { id: "out-matte", name: "Matte", type: "image" },
        ],
    },

    parameters: {
        keyColor: {
            type: "color",
            label: "Key Color",
            description: "The color that becomes transparent.",
            default: "#ffffff",
        },
        metric: {
            type: "select",
            label: "Match By",
            description: "How the distance from the key color is measured. Chroma needs a saturated key color.",
            default: "max",
            options: [
                { value: "max", label: "Per-Channel Max" },
                { value: "rgb", label: "RGB Distance" },
                { value: "chroma", label: "Chroma" },
            ],
        },
        tolerance: {
            type: "slider",
            label: "Tolerance",
            description: "Distance within which a pixel is fully transparent.",
            default: 0.05,
            min: 0,
            max: 1,
            step: 0.005,
            animatable: true,
        },
        softness: {
            type: "slider",
            label: "Softness",
            description: "Ramp width from transparent to opaque. 0 is a hard cut.",
            default: 0.05,
            min: 0,
            max: 1,
            step: 0.005,
            animatable: true,
        },
        despill: {
            type: "slider",
            label: "Despill",
            description: "Remove the key color's tint from partially transparent edges. Ignored when Invert is on.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            animatable: true,
        },
        invert: {
            type: "checkbox",
            label: "Invert",
            description: "Keep the keyed color instead, and drop everything else.",
            default: false,
        },
        output: {
            type: "select",
            label: "Output",
            description: "Show the keyed image, or the matte for tuning the key.",
            default: "image",
            options: [
                { value: "image", label: "Keyed Image" },
                { value: "matte", label: "Matte" },
            ],
        },
    },

    getDefaultParams(): ColorKeyParams {
        return {
            keyColor: "#ffffff",
            metric: "max",
            tolerance: 0.05,
            softness: 0.05,
            despill: 0,
            invert: false,
            output: "image",
        }
    },

    async execute(
        params: ColorKeyParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [
                { portId: "out-image", output: { type: "empty" } },
                { portId: "out-matte", output: { type: "empty" } },
            ]
        }

        const input = context.getInput("in-image")
        if (!input || input.type !== "image") {
            return waitingFor("in-image", ["out-image", "out-matte"])
        }

        const handle = input.handle
        const w = handle.width
        const h = handle.height

        const key = hexToRgba(params.keyColor ?? "#ffffff")
        const metric = METRIC_INDEX[params.metric ?? "max"] ?? 1
        // Clamp at the read site: these are `animatable`, and a driven
        // `in-param-*` wire bypasses the slider's min/max. An out-of-range despill
        // would extrapolate and diverge between the paths (the GPU clamps on the
        // UNORM write, the CPU's Uint8Array wraps a negative byte).
        const tolerance = clamp01(params.tolerance ?? 0.05)
        const softness = clamp01(params.softness ?? 0.05)
        const despill = clamp01(params.despill ?? 0)
        const invert = params.invert ? 1 : 0
        const outMode = params.output === "matte" ? 1 : 0

        // Two dispatches of the same cheap kernel: out-image honours `output`,
        // out-matte always carries the matte.
        const textureId = gpuTextureId(handle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const result = gpu.compileAndRunShader(
                COLOR_KEY_KERNEL.forPlatform(),
                textureId, w, h,
                tolerance, softness, metric, despill,
                undefined,
                [key.r, key.g, key.b, invert, outMode, 0, 0, 0],
            )
            if (result?.textureId && result.textureId.length > 0) {
                const outputs: PortOutput[] = [{
                    portId: "out-image",
                    output: { type: "image", handle: createGPUImageHandle("colorKey", result.textureId, w, h) },
                }]
                const matte = gpu.compileAndRunShader(
                    COLOR_KEY_KERNEL.forPlatform(),
                    textureId, w, h,
                    tolerance, softness, metric, despill,
                    undefined,
                    [key.r, key.g, key.b, invert, 1, 0, 0, 0],
                )
                if (matte?.textureId && matte.textureId.length > 0) {
                    outputs.push({
                        portId: "out-matte",
                        output: { type: "image", handle: createGPUImageHandle("colorKey-matte", matte.textureId, w, h) },
                    })
                } else {
                    outputs.push({ portId: "out-matte", output: { type: "empty" } })
                }
                return outputs
            }
            return undefined
        } : null

        return runKernelOrFallback(context, "Color Key", kernel, () => {
            // CPU fallback (mocked gpu); mirrors the shader math.
            let src: Uint8Array | Uint8ClampedArray | undefined
            if (context.gpu && handle.isGPU && handle.textureId) {
                src = context.gpu.readbackTexture(handle.textureId)?.data
            } else if (!handle.isGPU) {
                src = handle.data
            }
            if (!src) {
                return [
                    { portId: "out-image", output: { type: "error", message: "Color Key requires a readable input" } },
                    { portId: "out-matte", output: { type: "empty" } },
                ]
            }

            const keyLuma = LUMINANCE_R * key.r + LUMINANCE_G * key.g + LUMINANCE_B * key.b
            const out = createCPUImageHandle("colorKey", w, h)
            const outData = out.data!
            const matteOut = createCPUImageHandle("colorKey-matte", w, h)
            const matteData = matteOut.data!
            for (let i = 0; i < w * h * 4; i += 4) {
                const pa = src[i + 3] / 255
                const inv = pa > 0 ? 1 / (pa * 255) : 0
                const r = clamp01(src[i] * inv), g = clamp01(src[i + 1] * inv), b = clamp01(src[i + 2] * inv)

                let d: number
                if (metric === 1) {
                    d = Math.max(Math.abs(r - key.r), Math.abs(g - key.g), Math.abs(b - key.b))
                } else if (metric === 2) {
                    const cy = LUMINANCE_R * r + LUMINANCE_G * g + LUMINANCE_B * b
                    const dCr = (r - cy) - (key.r - keyLuma)
                    const dCb = (b - cy) - (key.b - keyLuma)
                    d = Math.sqrt(dCr * dCr + dCb * dCb)
                } else {
                    const dr = r - key.r, dg = g - key.g, db = b - key.b
                    d = Math.sqrt(dr * dr + dg * dg + db * db) * INV_SQRT3
                }

                let a = (d - tolerance) / Math.max(softness, 1e-5)
                a = a < 0 ? 0 : (a > 1 ? 1 : a)
                if (invert) a = 1 - a

                let orr = r, og = g, ob = b
                if (despill > 0 && !invert && a > 0.0039) {
                    orr = r + despill * (clamp01((r - (1 - a) * key.r) / a) - r)
                    og = g + despill * (clamp01((g - (1 - a) * key.g) / a) - g)
                    ob = b + despill * (clamp01((b - (1 - a) * key.b) / a) - b)
                }

                a *= pa
                const mv = Math.round(a * 255)
                matteData[i] = mv; matteData[i + 1] = mv; matteData[i + 2] = mv; matteData[i + 3] = 255
                if (outMode === 1) {
                    outData[i] = mv; outData[i + 1] = mv; outData[i + 2] = mv; outData[i + 3] = 255
                } else {
                    outData[i] = Math.round(orr * a * 255)
                    outData[i + 1] = Math.round(og * a * 255)
                    outData[i + 2] = Math.round(ob * a * 255)
                    outData[i + 3] = Math.round(a * 255)
                }
            }
            return [
                { portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("colorKey", out, context.gpu) } },
                { portId: "out-matte", output: { type: "image", handle: uploadCPUHandleToGPU("colorKey-matte", matteOut, context.gpu) } },
            ]
        })
    },
}
