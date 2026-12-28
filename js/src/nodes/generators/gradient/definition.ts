import type { NodeDefinition, GradientStop } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { GradientParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { hexToRgba } from "../../../utils"
import { BIT_DEPTH_PARAM, isFloat32 } from "../../_bitDepth"
import { drawSize } from "../../_drawSize"

// Matches IRenderer.h; shared with magerie.generators.gradient.
export const GRADIENT_TYPE_MAP: Record<string, number> = {
    linear: 0,
    radial: 1,
    angular: 2,
}

// Mirrors kMaxGradientStops in MetalRenderer.mm and the D2D twin.
const MAX_GRADIENT_STOPS = 16

// [pos, r, g, b, a] x N for `createGradientTexture`: positions clamped and
// sorted, straight 0..1 colours, at most MAX_GRADIENT_STOPS.
export function packGradientStops(colors: GradientStop[]): number[] {
    const sorted = colors
        .map(s => ({ position: Math.max(0, Math.min(1, s.position)), color: s.color }))
        .sort((a, b) => a.position - b.position)
        .slice(0, MAX_GRADIENT_STOPS)
    const out: number[] = []
    for (const s of sorted) {
        const c = hexToRgba(s.color)
        out.push(s.position, c.r, c.g, c.b, c.a)
    }
    return out
}

// Interpolates PREMULTIPLIED, then unpremultiplies, like the GPU kernels.
// Straight rgba 0..255.
export function sampleGradientStops(stops: number[], t: number): [number, number, number, number] {
    const n = Math.max(1, Math.floor(stops.length / 5))
    const at = (i: number) => stops.slice(i * 5, i * 5 + 5) // [pos,r,g,b,a] 0..1
    let a = at(0)
    let b = at(n - 1)
    if (n === 1 || t <= a[0]) { b = a }
    else if (t >= b[0]) { a = b }
    else {
        for (let i = 0; i < n - 1; i++) {
            const s0 = at(i), s1 = at(i + 1)
            if (t >= s0[0] && t <= s1[0]) { a = s0; b = s1; break }
        }
    }
    const range = b[0] - a[0]
    const tt = range > 0 ? (t - a[0]) / range : 0
    const ca = a[4] + (b[4] - a[4]) * tt
    const pr = a[1] * a[4] + (b[1] * b[4] - a[1] * a[4]) * tt
    const pg = a[2] * a[4] + (b[2] * b[4] - a[2] * a[4]) * tt
    const pb = a[3] * a[4] + (b[3] * b[4] - a[3] * a[4]) * tt
    const inv = ca > 0 ? 1 / ca : 0
    return [
        Math.round(pr * inv * 255),
        Math.round(pg * inv * 255),
        Math.round(pb * inv * 255),
        Math.round(ca * 255),
    ]
}

const DEFAULT_STOPS: GradientStop[] = [
    { position: 0, color: "#000000" },
    { position: 1, color: "#ffffff" },
]

export const gradientNode: NodeDefinition<"gradient"> = {
    type: "gradient",
    displayName: "Gradient",
    searchAliases: ["ramp", "fade"],
    description: "Draws a color gradient: linear, radial and more",
    category: "GENERATORS",

    ports: {
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        type: {
            type: "select",
            label: "Type",
            description: "Gradient style",
            default: "linear",
            options: [
                { label: "Linear", value: "linear" },
                { label: "Radial", value: "radial" },
                { label: "Angular", value: "angular" },
            ],
        },
        colors: {
            type: "gradient",
            label: "Colors",
            description: "The gradient's colours and where they sit. Drag a stop to move it, double-click the strip to add one, up to 16.",
            default: DEFAULT_STOPS,
            // = MAX_GRADIENT_STOPS, what native GradientParams carries.
            maxStops: 16,
        },
        angle: {
            animatable: true,
            type: "slider",
            label: "Angle",
            description: "Gradient angle in degrees (for linear)",
            default: 0,
            min: 0,
            max: 360,
            step: 1,
        },
        centerX: {
            animatable: true,
            type: "slider",
            label: "Center X",
            description: "Horizontal center position (for radial/angular)",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        centerY: {
            animatable: true,
            type: "slider",
            label: "Center Y",
            description: "Vertical center position (for radial/angular)",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        bitDepth: BIT_DEPTH_PARAM,
        width: {
            type: "number",
            label: "Width",
            description: "Output width in pixels",
            default: 1024,
            min: 1,
            max: 8192,
        },
        height: {
            type: "number",
            label: "Height",
            description: "Output height in pixels",
            default: 1024,
            min: 1,
            max: 8192,
        },
    },

    getDefaultParams(): GradientParams {
        return {
            bitDepth: "8",
            type: "linear",
            colors: DEFAULT_STOPS,
            angle: 0,
            centerX: 0.5,
            centerY: 0.5,
            width: 1024,
            height: 1024,
        }
    },

    async execute(
        params: GradientParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const { width, height } = drawSize(params, context)

        if (params.colors.length < 2) {
            return [{ portId: "out-image", output: { type: "error", message: "At least 2 colors required" } }]
        }

        const gradientType = params.type ?? "linear"
        const angle = ((params.angle ?? 0) * Math.PI) / 180
        const centerX = params.centerX ?? 0.5
        const centerY = params.centerY ?? 0.5

        if (context.gpu) {
            const gradientTypeNum = GRADIENT_TYPE_MAP[gradientType] ?? 0
            const stops = packGradientStops(params.colors)

            const textureId = context.gpu.createGradientTexture(
                width, height, gradientTypeNum, angle, centerX, centerY, stops,
                undefined, isFloat32(params.bitDepth),
            )

            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("gradient", textureId, width, height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        const handle = createCPUImageHandle("gradient", width, height)

        if (handle.data) {
            const stops = packGradientStops(params.colors)

            for (let y = 0; y < height; y++) {
                if ((y & 63) === 0 && context.isCancelled()) {
                    return [{ portId: "out-image", output: { type: "empty" } }]
                }
                for (let x = 0; x < width; x++) {
                    const i = (y * width + x) * 4

                    let t: number
                    if (gradientType === "radial") {
                        const cx = centerX * width
                        const cy = centerY * height
                        const dx = x - cx
                        const dy = y - cy
                        const maxR = Math.sqrt(cx * cx + cy * cy)
                        t = Math.min(1, Math.sqrt(dx * dx + dy * dy) / maxR)
                    } else if (gradientType === "angular") {
                        const cx = centerX * width
                        const cy = centerY * height
                        const a = Math.atan2(y - cy, x - cx)
                        t = (a + Math.PI) / (2 * Math.PI)
                    } else {
                        // Pixel centre, as the GPU kernels.
                        const nx = (x + 0.5) / width - 0.5
                        const ny = (y + 0.5) / height - 0.5
                        t = 0.5 + nx * Math.cos(angle) + ny * Math.sin(angle)
                        t = Math.max(0, Math.min(1, t))
                    }

                    const [r, g, b, a] = sampleGradientStops(stops, t)
                    handle.data[i] = r
                    handle.data[i + 1] = g
                    handle.data[i + 2] = b
                    handle.data[i + 3] = a
                }
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
