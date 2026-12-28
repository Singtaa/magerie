import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { PatternParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { toByteColor } from "../../colorUtils"
import { hexToRgba } from "../../../utils"
import { defineFilterKernel } from "../../_kernel"
import { markTiles } from "../../_edges"
import { BIT_DEPTH_PARAM, generatorOutputFormat } from "../../_bitDepth"
import { drawSize } from "../../_drawSize"

// Colours arrive as userUniforms (2 float4 slots at buffer(1)/b1), so a colour
// drag reuses the cached pipeline instead of compiling per colour pair.

// Shared with magerie.generators.pattern.
export const PATTERN_TYPE_MAP: Record<string, number> = {
    checkerboard: 0, stripes: 1, dots: 2, grid: 3,
}

/** Slot 0 = colour A, slot 1 = colour B, 0..1 RGBA. */
export function patternColorUniforms(
    colorA: { r: number; g: number; b: number; a: number },
    colorB: { r: number; g: number; b: number; a: number },
): number[] {
    return [
        colorA.r / 255, colorA.g / 255, colorA.b / 255, colorA.a / 255,
        colorB.r / 255, colorB.g / 255, colorB.b / 255, colorB.a / 255,
    ]
}

export const PATTERN_KERNEL = defineFilterKernel({
    name: "pattern",
    uniforms: 2,
    body: `
    int type = int(params.x);      // 0=checker, 1=stripes, 2=dots, 3=grid
    float scale = params.y;
    float angle = params.z;         // radians
    float thickness = params.w;

    float4 cA = uniforms[0];
    float4 cB = uniforms[1];

    float u = float(gid.x) / float(OUT_W) * scale;
    float v = float(gid.y) / float(OUT_H) * scale;

    bool isA = false;

    if (type == 0) {
        // Checkerboard
        isA = (int(floor(u)) + int(floor(v))) % 2 == 0;
    } else if (type == 1) {
        // Stripes (rotated)
        float cosA = cos(angle);
        float sinA = sin(angle);
        float ru = u * cosA + v * sinA;
        float fru = fract(ru);
        fru = fru < 0.0 ? fru + 1.0 : fru;
        isA = fru < thickness;
    } else if (type == 2) {
        // Dots
        float cu = floor(u) + 0.5;
        float cv = floor(v) + 0.5;
        float dist = length(float2(u - cu, v - cv));
        isA = dist < thickness * 0.5;
    } else {
        // Grid
        float fu = fract(u);
        fu = fu < 0.0 ? fu + 1.0 : fu;
        float fv = fract(v);
        fv = fv < 0.0 ? fv + 1.0 : fv;
        float halfT = thickness * 0.5;
        isA = fu < halfT || fu > (1.0 - halfT) || fv < halfT || fv > (1.0 - halfT);
    }

    WRITE_OUTPUT(isA ? cA : cB);`,
})

/**
 * Does the pattern repeat seamlessly across the image edge? The kernel maps
 * the image to `scale` cells (`gid / OUT_W * scale`), so it does when the
 * cells come out whole: a whole Scale for dots and grid, an even one for the
 * checkerboard (odd and even cells alternate), and for stripes a whole
 * number of stripes along each axis at the Angle (0 and 90 degrees with a
 * whole Scale).
 */
export function patternTiles(type: string, scale: number, angleDeg: number): boolean {
    const whole = (v: number) => Math.abs(v - Math.round(v)) < 1e-4
    if (type === "checkerboard") return whole(scale) && Math.round(scale) % 2 === 0
    if (type === "stripes") {
        const rad = angleDeg * Math.PI / 180
        return whole(scale * Math.cos(rad)) && whole(scale * Math.sin(rad))
    }
    return whole(scale)
}

/** Colours go in via `patternColorUniforms`. */
export function patternShaderForPlatform(): string {
    return PATTERN_KERNEL.forPlatform()
}

export const patternNode: NodeDefinition<"pattern"> = {
    type: "pattern",
    displayName: "Pattern",
    searchAliases: ["stripes", "checker", "grid"],
    description: "Draws checkerboards, stripes, dots and grids",
    category: "GENERATORS",

    ports: {
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        type: {
            type: "select",
            label: "Type",
            hideLabel: true,
            description: "Pattern type to generate",
            default: "checkerboard",
            options: [
                { label: "Checkerboard", value: "checkerboard" },
                { label: "Stripes", value: "stripes" },
                { label: "Dots", value: "dots" },
                { label: "Grid", value: "grid" },
            ],
        },
        scale: {
            animatable: true,
            type: "slider",
            label: "Scale",
            description: "Pattern scale / repeat count",
            default: 8,
            min: 1,
            max: 32,
            step: 1,
        },
        angle: {
            animatable: true,
            type: "slider",
            label: "Angle",
            description: "Rotation in degrees",
            default: 0,
            min: 0,
            max: 360,
            step: 1,
            visibleWhen: { param: "type", values: ["stripes"] },
        },
        thickness: {
            animatable: true,
            type: "slider",
            label: "Thickness",
            description: "Line or dot thickness (0-1)",
            default: 0.5,
            min: 0.01,
            max: 0.99,
            step: 0.01,
            visibleWhen: { param: "type", values: ["stripes", "dots", "grid"] },
        },
        colorA: {
            type: "color",
            label: "Color A",
            description: "First color",
            default: "#ffffff",
        },
        colorB: {
            type: "color",
            label: "Color B",
            description: "Second color",
            default: "#000000",
        },
        bitDepth: BIT_DEPTH_PARAM,
        width: {
            type: "stepped",
            label: "W",
            description: "Output width in pixels (Auto uses document default)",
            default: null,
            steps: [null, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "height",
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
        },
    },

    getDefaultParams(): PatternParams {
        return {
            bitDepth: "8",
            type: "checkerboard",
            scale: 8,
            angle: 0,
            thickness: 0.5,
            colorA: "#ffffff",
            colorB: "#000000",
            width: null,
            height: null,
        }
    },

    async execute(
        params: PatternParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const { width: w, height: h } = drawSize(params, context)
        const scale = params.scale ?? 8
        const patternType = params.type ?? "checkerboard"
        const thickness = params.thickness ?? 0.5
        const angle = params.angle ?? 0
        const tiles = patternTiles(patternType, scale, angle)

        const cA = toByteColor(hexToRgba(params.colorA ?? "#ffffff"))
        const cB = toByteColor(hexToRgba(params.colorB ?? "#000000"))

        if (context.gpu && context.gpu.compileAndRunShader) {
            const rad = angle * Math.PI / 180
            const result = context.gpu.compileAndRunShader(
                patternShaderForPlatform(), "", w, h,
                PATTERN_TYPE_MAP[patternType] ?? 0, scale, rad, thickness,
                undefined, patternColorUniforms(cA, cB),
                generatorOutputFormat(params.bitDepth),
            )

            if (result && result.textureId && result.textureId.length > 0) {
                const handle = markTiles(createGPUImageHandle("pattern", result.textureId, w, h), tiles)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        const handle = markTiles(createCPUImageHandle("pattern", w, h), tiles)

        if (handle.data) {
            const rad = angle * Math.PI / 180

            for (let y = 0; y < h; y++) {
                if ((y & 63) === 0 && context.isCancelled()) {
                    return [{ portId: "out-image", output: { type: "empty" } }]
                }

                for (let x = 0; x < w; x++) {
                    const i = (y * w + x) * 4

                    const u = (x / w) * scale
                    const v = (y / h) * scale

                    let isA: boolean

                    switch (patternType) {
                        case "checkerboard": {
                            isA = (Math.floor(u) + Math.floor(v)) % 2 === 0
                            break
                        }
                        case "stripes": {
                            const ru = u * Math.cos(rad) + v * Math.sin(rad)
                            isA = (ru % 1 + 1) % 1 < thickness
                            break
                        }
                        case "dots": {
                            const cu = Math.floor(u) + 0.5
                            const cv = Math.floor(v) + 0.5
                            const dist = Math.sqrt((u - cu) ** 2 + (v - cv) ** 2)
                            isA = dist < thickness * 0.5
                            break
                        }
                        case "grid": {
                            const fu = ((u % 1) + 1) % 1
                            const fv = ((v % 1) + 1) % 1
                            const halfThick = thickness * 0.5
                            isA = fu < halfThick || fu > (1 - halfThick) || fv < halfThick || fv > (1 - halfThick)
                            break
                        }
                        default:
                            isA = true
                    }

                    const c = isA ? cA : cB
                    handle.data[i] = c.r
                    handle.data[i + 1] = c.g
                    handle.data[i + 2] = c.b
                    handle.data[i + 3] = c.a
                }
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
