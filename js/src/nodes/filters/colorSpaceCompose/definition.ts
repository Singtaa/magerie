// Combines HSL, HSV, LAB or OKLCH channels back into RGBA.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle, GPUContext } from "../../../pipeline"
import type { ColorSpaceComposeParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { fitInputs } from "../../_mixSize"
import { runKernelOrFallback } from "../../_kernelFallback"
import { hslToRgb, hsvToRgb } from "../../../utils"
import type { RGB } from "../../../utils"
import { waitingFor } from "../../_waiting"

type ColorSpace = "hsl" | "hsv" | "lab" | "oklch"

const COLOR_SPACE_INDEX: Record<ColorSpace, number> = { hsl: 0, hsv: 1, lab: 2, oklch: 3 }

// in-c1 -> texture(0); in-c2/c3/a -> additionalTextureIds[0..2] (slots 3-5).
// params.x = colorSpace enum.
export const COLOR_SPACE_COMPOSE_KERNEL = defineFilterKernel({
    name: "colorSpaceCompose",
    extraInputs: 3,
    prelude: `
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

float3 hsvToRgb(float h, float s, float v) {
    int i = int(floor(h * 6.0));
    float f = h * 6.0 - float(i);
    float p = v * (1.0 - s);
    float q = v * (1.0 - f * s);
    float t = v * (1.0 - (1.0 - f) * s);
    int idx = ((i % 6) + 6) % 6;  // safe modulo for negative i
    if (idx == 0) return float3(v, t, p);
    if (idx == 1) return float3(q, v, p);
    if (idx == 2) return float3(p, v, t);
    if (idx == 3) return float3(p, q, v);
    if (idx == 4) return float3(t, p, v);
    return float3(v, p, q);
}

float delinearize(float c) {
    return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

float3 labToRgb(float L, float a, float bChan) {
    float Lscaled = L * 100.0;
    float aScaled = a * 255.0 - 128.0;
    float bScaled = bChan * 255.0 - 128.0;

    float fy = (Lscaled + 16.0) / 116.0;
    float fx = aScaled / 500.0 + fy;
    float fz = fy - bScaled / 200.0;

    float invFx = fx > 0.206897 ? fx*fx*fx : (fx - 16.0/116.0) / 7.787;
    float invFy = fy > 0.206897 ? fy*fy*fy : (fy - 16.0/116.0) / 7.787;
    float invFz = fz > 0.206897 ? fz*fz*fz : (fz - 16.0/116.0) / 7.787;

    float x = 0.95047 * invFx;
    float y = 1.0     * invFy;
    float z = 1.08883 * invFz;

    float rl =  3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
    float gl = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
    float bl =  0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

    return float3(delinearize(rl), delinearize(gl), delinearize(bl));
}

float3 oklchToRgb(float L, float C, float H) {
    float Cscaled = C * 0.4;
    float angle = H * 2.0 * 3.14159265359;
    float a = Cscaled * cos(angle);
    float b = Cscaled * sin(angle);

    float l3 = L + 0.3963377774 * a + 0.2158037573 * b;
    float m3 = L - 0.1055613458 * a - 0.0638541728 * b;
    float s3 = L - 0.0894841775 * a - 1.2914855480 * b;

    float l_ = l3*l3*l3, m_ = m3*m3*m3, s_ = s3*s3*s3;

    float rl =  4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_;
    float gl = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_;
    float bl = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_;

    return float3(delinearize(rl), delinearize(gl), delinearize(bl));
}`,
    body: `
    // Channel inputs are grayscale; read .r from each.
    float v1 = READ_INPUT(gid).r;
    float v2 = READ_INPUT_N(3, gid).r;
    float v3 = READ_INPUT_N(4, gid).r;
    float alpha = READ_INPUT_N(5, gid).r;

    int cs = int(params.x + 0.5);
    float3 rgb;
    if (cs == 0)      rgb = hslToRgb(v1, v2, v3);
    else if (cs == 1) rgb = hsvToRgb(v1, v2, v3);
    else if (cs == 2) rgb = labToRgb(v1, v2, v3);
    else              rgb = oklchToRgb(v1, v2, v3);

    WRITE_OUTPUT(float4(clamp(rgb, 0.0, 1.0), alpha));`,
})

// Space-specific 0-1 -> RGB 0-255. One scratch object serves the per-pixel loop.

const rgbScratch: RGB = { r: 0, g: 0, b: 0 }
const toBytes = (c: RGB): [number, number, number] =>
    [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)]



function delinearize(c: number): number {
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
}

function labToRgb(L: number, a: number, bVal: number): [number, number, number] {
    // Lab -> XYZ -> linear RGB -> sRGB
    const Lscaled = L * 100
    const aScaled = a * 255 - 128
    const bScaled = bVal * 255 - 128

    const fy = (Lscaled + 16) / 116
    const fx = aScaled / 500 + fy
    const fz = fy - bScaled / 200

    const invF = (t: number) => t > 0.206897 ? t * t * t : (t - 16 / 116) / 7.787
    const x = 0.95047 * invF(fx)
    const y = 1.0 * invF(fy)
    const z = 1.08883 * invF(fz)

    const rl = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z
    const gl = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z
    const bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z

    const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)))
    return [clamp(delinearize(rl)), clamp(delinearize(gl)), clamp(delinearize(bl))]
}

function oklchToRgb(L: number, C: number, H: number): [number, number, number] {
    const Cscaled = C * 0.4 // denormalize chroma
    const angle = H * 2 * Math.PI
    const a = Cscaled * Math.cos(angle)
    const b = Cscaled * Math.sin(angle)

    const l3 = L + 0.3963377774 * a + 0.2158037573 * b
    const m3 = L - 0.1055613458 * a - 0.0638541728 * b
    const s3 = L - 0.0894841775 * a - 1.2914855480 * b

    const l_ = l3 * l3 * l3, m_ = m3 * m3 * m3, s_ = s3 * s3 * s3

    const rl = 4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_
    const gl = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_
    const bl = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_

    const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)))
    return [clamp(delinearize(rl)), clamp(delinearize(gl)), clamp(delinearize(bl))]
}

const CONVERTERS: Record<ColorSpace, (c1: number, c2: number, c3: number) => [number, number, number]> = {
    hsl: (h, s, l) => toBytes(hslToRgb(h, s, l, rgbScratch)),
    hsv: (h, s, v) => toBytes(hsvToRgb(h, s, v, rgbScratch)),
    lab: labToRgb,
    oklch: oklchToRgb,
}

export const colorSpaceComposeNode: NodeDefinition<"colorSpaceCompose"> = {
    type: "colorSpaceCompose",
    displayName: "Color Space Compose",
    description: "Rebuilds a color image from HSL, HSV, LAB or OKLCH channels",
    category: "FILTERS",
    family: "channels",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [
            { id: "in-c1", name: "Ch 1", type: "image" },
            { id: "in-c2", name: "Ch 2", type: "image" },
            { id: "in-c3", name: "Ch 3", type: "image" },
            { id: "in-a", name: "A", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        colorSpace: {
            type: "select",
            label: "Color Space",
            description: "Color space to compose from",
            default: "hsl",
            options: [
                { label: "HSL", value: "hsl" },
                { label: "HSV", value: "hsv" },
                { label: "LAB", value: "lab" },
                { label: "OKLCH", value: "oklch" },
            ],
        },
    },

    getDefaultParams(): ColorSpaceComposeParams {
        return { colorSpace: "hsl" }
    },

    async execute(
        params: ColorSpaceComposeParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const colorSpace = (params.colorSpace ?? "hsl") as ColorSpace
        const convert = CONVERTERS[colorSpace]
        if (!convert) {
            return [{ portId: "out-image", output: { type: "error", message: `Unknown color space: ${colorSpace}` } }]
        }

        // The GPU runs for ANY combination of connected channels: a disconnected one
        // becomes a blank texture holding the CPU default (.r = 0, alpha .r = 1),
        // CPU-handle channels upload on demand, and temps are released after the
        // dispatch.
        const portIds = ["in-c1", "in-c2", "in-c3", "in-a"] as const
        const fit = fitInputs(portIds.map(id => {
            const inp = context.getInput(id)
            return inp && inp.type === "image" ? inp.handle : null
        }), context.gpu)
        if (!fit) {
            return waitingFor(portIds)
        }
        try {
            return composeFitted(fit.handles, fit.width, fit.height, colorSpace, convert, context)
        } finally {
            fit.release()
        }
    },
}

function composeFitted(
    inputHandles: Array<ImageHandle | null>,
    outW: number,
    outH: number,
    colorSpace: ColorSpace,
    convert: (typeof CONVERTERS)[ColorSpace],
    context: ExecutionContext,
): PortOutput[] {
    const kernel = (gpu: GPUContext): PortOutput[] | undefined => {
        if (!gpu.compileAndRunShader) return undefined
        const tempIds: string[] = []
        const releaseTemps = () => { for (const id of tempIds) gpu.releaseTexture(id) }
        const texIdFor = (h: (typeof inputHandles)[number], defaultVal: number): string | null => {
            if (h) {
                if (h.isGPU) return h.textureId || null
                const up = gpu.createTextureFromRGBA(h.data, h.width, h.height)
                if (up && up.length > 0) { tempIds.push(up); return up }
                return null
            }
            const blank = gpu.createBlankTexture(outW, outH, defaultVal, defaultVal, defaultVal, 1)
            if (blank && blank.length > 0) { tempIds.push(blank); return blank }
            return null
        }
        const t1 = texIdFor(inputHandles[0], 0)
        const t2 = texIdFor(inputHandles[1], 0)
        const t3 = texIdFor(inputHandles[2], 0)
        const ta = texIdFor(inputHandles[3], 1)
        if (t1 && t2 && t3 && ta) {
            const result = gpu.compileAndRunShader(
                COLOR_SPACE_COMPOSE_KERNEL.forPlatform(),
                t1,
                outW, outH,
                COLOR_SPACE_INDEX[colorSpace], 0, 0, 0,
                [t2, t3, ta],
            )
            releaseTemps()
            if (result && result.textureId && result.textureId.length > 0) {
                return [{
                    portId: "out-image",
                    output: { type: "image", handle: createGPUImageHandle("csComp", result.textureId, outW, outH) },
                }]
            }
        } else {
            releaseTemps()
        }
        return undefined
    }

    return runKernelOrFallback(context, "Color Space Compose", kernel, () => {
        // CPU fallback
        const readChannel = (handle: ImageHandle | null): { data: Uint8Array; width: number; height: number } | null => {
            if (!handle) return null
            if (context.gpu && handle.isGPU) {
                const rb = context.gpu.readbackTexture(handle.textureId)
                if (rb) return rb
            }
            if (!handle.isGPU) return { data: handle.data, width: handle.width, height: handle.height }
            return null
        }

        const [c1Data, c2Data, c3Data, aData] = inputHandles.map(readChannel)

        const handle = createCPUImageHandle("csComp", outW, outH)
        const pixelCount = outW * outH * 4

        for (let i = 0; i < pixelCount; i += 4) {
            const v1 = (c1Data ? c1Data.data[i] : 0) / 255
            const v2 = (c2Data ? c2Data.data[i] : 0) / 255
            const v3 = (c3Data ? c3Data.data[i] : 0) / 255
            const alpha = aData ? aData.data[i] : 255

            const [r, g, b] = convert(v1, v2, v3)
            handle.data![i] = r
            handle.data![i + 1] = g
            handle.data![i + 2] = b
            handle.data![i + 3] = alpha
        }

        // Re-upload when a GPU exists: a raw CPU handle pins every downstream node
        // to CPU.
        return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("csComp", handle, context.gpu) } }]
    })
}
