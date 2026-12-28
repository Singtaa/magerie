// Four dispatches, one per channel: compileAndRunShader has one output.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { ColorSpaceDecomposeParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"
import { rgbToHsl, rgbToHsv } from "../../../utils"
import type { HSL, HSV } from "../../../utils"

type ColorSpace = "hsl" | "hsv" | "lab" | "oklch"

// Shared with magerie.ops.colorSpaceDecompose.
export const COLOR_SPACE_INDEX: Record<ColorSpace, number> = { hsl: 0, hsv: 1, lab: 2, oklch: 3 }

// params.x = colorSpace enum (0=hsl, 1=hsv, 2=lab, 3=oklch)
// params.y = channel index (0=c1, 1=c2, 2=c3, 3=alpha)
export const COLOR_SPACE_DECOMPOSE_KERNEL = defineFilterKernel({
    name: "colorSpaceDecompose",
    prelude: `
float3 rgbToHsl(float3 c) {
    float mx = max(max(c.r, c.g), c.b);
    float mn = min(min(c.r, c.g), c.b);
    float l = (mx + mn) * 0.5;
    if (abs(mx - mn) < 1e-6) return float3(0.0, 0.0, l);
    float d = mx - mn;
    float s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
    float h;
    if (mx == c.r)      h = ((c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)) / 6.0;
    else if (mx == c.g) h = ((c.b - c.r) / d + 2.0) / 6.0;
    else                h = ((c.r - c.g) / d + 4.0) / 6.0;
    return float3(h, s, l);
}

float3 rgbToHsv(float3 c) {
    float mx = max(max(c.r, c.g), c.b);
    float mn = min(min(c.r, c.g), c.b);
    float v = mx;
    if (mx < 1e-6) return float3(0.0, 0.0, v);
    float d = mx - mn;
    float s = d / mx;
    if (d < 1e-6) return float3(0.0, 0.0, v);
    float h;
    if (mx == c.r)      h = ((c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)) / 6.0;
    else if (mx == c.g) h = ((c.b - c.r) / d + 2.0) / 6.0;
    else                h = ((c.r - c.g) / d + 4.0) / 6.0;
    return float3(h, s, v);
}

float linearize(float c) {
    return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}

float fLab(float t) {
    return t > 0.008856 ? pow(t, 1.0 / 3.0) : 7.787 * t + 16.0 / 116.0;
}

float3 rgbToLab(float3 c) {
    float rl = linearize(c.r);
    float gl = linearize(c.g);
    float bl = linearize(c.b);

    float x = 0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl;
    float y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
    float z = 0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl;

    x /= 0.95047;
    z /= 1.08883;

    float fx = fLab(x), fy = fLab(y), fz = fLab(z);
    float L = (116.0 * fy - 16.0) / 100.0;
    float a = ((500.0 * (fx - fy)) + 128.0) / 255.0;
    float bChan = ((200.0 * (fy - fz)) + 128.0) / 255.0;
    return float3(L, a, bChan);
}

float3 rgbToOklch(float3 c) {
    float rl = linearize(c.r);
    float gl = linearize(c.g);
    float bl = linearize(c.b);

    float l_ = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
    float m_ = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
    float s_ = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;

    // cbrt: sign-preserving via abs() + sign().
    float l3 = sign(l_) * pow(abs(l_), 1.0 / 3.0);
    float m3 = sign(m_) * pow(abs(m_), 1.0 / 3.0);
    float s3 = sign(s_) * pow(abs(s_), 1.0 / 3.0);

    float L = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3;
    float a = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3;
    float bChan = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3;

    float C = sqrt(a * a + bChan * bChan);
    float h = fract(atan2(bChan, a) / (2.0 * 3.14159265359) + 1.0);
    return float3(L, min(C / 0.4, 1.0), h);
}`,
    body: `
    float4 px = READ_INPUT(gid);
    int colorSpace = int(params.x + 0.5);
    int channel    = int(params.y + 0.5);

    float v;
    if (channel == 3) {
        v = px.a;
    } else {
        float3 conv;
        if (colorSpace == 0)      conv = rgbToHsl(px.rgb);
        else if (colorSpace == 1) conv = rgbToHsv(px.rgb);
        else if (colorSpace == 2) conv = rgbToLab(px.rgb);
        else                       conv = rgbToOklch(px.rgb);
        v = (channel == 0) ? conv.x : (channel == 1) ? conv.y : conv.z;
    }

    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})

// RGB 0-255 in, 0-1 ranges out. One scratch object per space for the
// per-pixel loop.
const hslScratch: HSL = { h: 0, s: 0, l: 0 }
const hsvScratch: HSV = { h: 0, s: 0, v: 0 }


function linearize(c: number): number {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
    // sRGB -> linear -> XYZ (D65) -> Lab
    const rl = linearize(r / 255), gl = linearize(g / 255), bl = linearize(b / 255)
    let x = 0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl
    let y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl
    let z = 0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl
    x /= 0.95047; y /= 1.0; z /= 1.08883
    const f = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116
    const fx = f(x), fy = f(y), fz = f(z)
    const L = (116 * fy - 16) / 100
    const a = ((500 * (fx - fy)) + 128) / 255  // remap -128..127 to 0..1
    const bVal = ((200 * (fy - fz)) + 128) / 255
    return [L, a, bVal]
}

function rgbToOklch(r: number, g: number, b: number): [number, number, number] {
    // sRGB -> linear -> Oklab -> Oklch
    const rl = linearize(r / 255), gl = linearize(g / 255), bl = linearize(b / 255)
    const l_ = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl
    const m_ = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl
    const s_ = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl
    const l3 = Math.cbrt(l_), m3 = Math.cbrt(m_), s3 = Math.cbrt(s_)
    const L = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3
    const a = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3
    const bVal = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3
    const C = Math.sqrt(a * a + bVal * bVal)
    const h = (Math.atan2(bVal, a) / (2 * Math.PI) + 1) % 1 // 0-1
    return [L, Math.min(C / 0.4, 1), h] // C normalized to ~0-1
}

const CONVERTERS: Record<ColorSpace, (r: number, g: number, b: number) => [number, number, number]> = {
    hsl: (r, g, b) => {
        const c = rgbToHsl(r / 255, g / 255, b / 255, hslScratch)
        return [c.h, c.s, c.l]
    },
    hsv: (r, g, b) => {
        const c = rgbToHsv(r / 255, g / 255, b / 255, hsvScratch)
        return [c.h, c.s, c.v]
    },
    lab: rgbToLab,
    oklch: rgbToOklch,
}

const CHANNEL_NAMES: Record<ColorSpace, [string, string, string]> = {
    hsl: ["H", "S", "L"],
    hsv: ["H", "S", "V"],
    lab: ["L", "a", "b"],
    oklch: ["L", "C", "H"],
}

export const colorSpaceDecomposeNode: NodeDefinition<"colorSpaceDecompose"> = {
    type: "colorSpaceDecompose",
    displayName: "Color Space Decompose",
    description: "Splits an image into HSL, HSV, LAB or OKLCH channels",
    category: "FILTERS",
    family: "channels",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [
            { id: "out-c1", name: "Ch 1", type: "image" },
            { id: "out-c2", name: "Ch 2", type: "image" },
            { id: "out-c3", name: "Ch 3", type: "image" },
            { id: "out-a", name: "A", type: "image" },
        ],
    },

    parameters: {
        colorSpace: {
            type: "select",
            label: "Color Space",
            description: "Color space to decompose into",
            default: "hsl",
            options: [
                { label: "HSL", value: "hsl" },
                { label: "HSV", value: "hsv" },
                { label: "LAB", value: "lab" },
                { label: "OKLCH", value: "oklch" },
            ],
        },
    },

    getDefaultParams(): ColorSpaceDecomposeParams {
        return { colorSpace: "hsl" }
    },

    async execute(
        params: ColorSpaceDecomposeParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        const errOut = (msg: string): PortOutput[] => [
            { portId: "out-c1", output: { type: "error", message: msg } },
            { portId: "out-c2", output: { type: "error", message: msg } },
            { portId: "out-c3", output: { type: "error", message: msg } },
            { portId: "out-a", output: { type: "error", message: msg } },
        ]

        if (!input || input.type !== "image") return waitingFor("in-image", ["out-c1", "out-c2", "out-c3", "out-a"])
        if (context.isCancelled()) return [
            { portId: "out-c1", output: { type: "empty" } },
            { portId: "out-c2", output: { type: "empty" } },
            { portId: "out-c3", output: { type: "empty" } },
            { portId: "out-a", output: { type: "empty" } },
        ]

        const colorSpace = (params.colorSpace ?? "hsl") as ColorSpace
        const convert = CONVERTERS[colorSpace]
        if (!convert) return errOut(`Unknown color space: ${colorSpace}`)

        const inputHandle = input.handle
        const { width, height } = inputHandle

        // Cached by source hash: only the first dispatch compiles.
        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const cs = COLOR_SPACE_INDEX[colorSpace]
            const runChannel = (channel: number) => gpu.compileAndRunShader(
                COLOR_SPACE_DECOMPOSE_KERNEL.forPlatform(),
                textureId,
                width, height,
                cs, channel, 0, 0,
            )
            const results = [runChannel(0), runChannel(1), runChannel(2), runChannel(3)]
            const ids = results.map(r => r?.textureId && r.textureId.length > 0 ? r.textureId : null)
            if (ids.every(id => id !== null)) {
                const [id1, id2, id3, idA] = ids as string[]
                return [
                    { portId: "out-c1", output: { type: "image", handle: createGPUImageHandle("csDecomp", id1, width, height) } },
                    { portId: "out-c2", output: { type: "image", handle: createGPUImageHandle("csDecomp", id2, width, height) } },
                    { portId: "out-c3", output: { type: "image", handle: createGPUImageHandle("csDecomp", id3, width, height) } },
                    { portId: "out-a",  output: { type: "image", handle: createGPUImageHandle("csDecomp", idA, width, height) } },
                ]
            }
            for (const id of ids) {
                if (id) gpu.releaseTexture(id)
            }
            return undefined
        } : null

        return runKernelOrFallback(context, "Color Space Decompose", kernel, () => {
            let srcData: Uint8Array | undefined
            if (context.gpu && inputHandle.isGPU) {
                const readback = context.gpu.readbackTexture(inputHandle.textureId)
                if (readback) srcData = readback.data
            }
            if (!srcData && !inputHandle.isGPU) srcData = inputHandle.data
            if (!srcData) return errOut("No pixel data available")

            const c1 = createCPUImageHandle("csDecomp", width, height)
            const c2 = createCPUImageHandle("csDecomp", width, height)
            const c3 = createCPUImageHandle("csDecomp", width, height)
            const alpha = createCPUImageHandle("csDecomp", width, height)

            for (let i = 0; i < srcData.length; i += 4) {
                const [v1, v2, v3] = convert(srcData[i], srcData[i + 1], srcData[i + 2])
                const a = srcData[i + 3]
                const val1 = Math.round(v1 * 255)
                const val2 = Math.round(v2 * 255)
                const val3 = Math.round(v3 * 255)

                c1.data![i] = val1; c1.data![i + 1] = val1; c1.data![i + 2] = val1; c1.data![i + 3] = 255
                c2.data![i] = val2; c2.data![i + 1] = val2; c2.data![i + 2] = val2; c2.data![i + 3] = 255
                c3.data![i] = val3; c3.data![i + 1] = val3; c3.data![i + 2] = val3; c3.data![i + 3] = 255
                alpha.data![i] = a; alpha.data![i + 1] = a; alpha.data![i + 2] = a; alpha.data![i + 3] = 255
            }

            const names = CHANNEL_NAMES[colorSpace]
            void names

            // A raw CPU handle would pin every downstream node to CPU.
            return [
                { portId: "out-c1", output: { type: "image", handle: uploadCPUHandleToGPU("csDecomp", c1, context.gpu) } },
                { portId: "out-c2", output: { type: "image", handle: uploadCPUHandleToGPU("csDecomp", c2, context.gpu) } },
                { portId: "out-c3", output: { type: "image", handle: uploadCPUHandleToGPU("csDecomp", c3, context.gpu) } },
                { portId: "out-a", output: { type: "image", handle: uploadCPUHandleToGPU("csDecomp", alpha, context.gpu) } },
            ]
        })
    },
}
