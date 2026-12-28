import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SolidColorParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { markTiles } from "../../_edges"
import { toByteColor } from "../../colorUtils"
import { hexToRgba } from "../../../utils"
import { drawSize } from "../../_drawSize"

export const solidColorNode: NodeDefinition<"solidColor"> = {
    type: "solidColor",
    displayName: "Solid Color",
    searchAliases: ["fill", "flat color", "background"],
    description: "Fills the canvas with one color",
    category: "GENERATORS",

    ports: {
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        color: {
            type: "color",
            label: "Color",
            description: "Fill color",
            default: "#808080",
        },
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

    getDefaultParams(): SolidColorParams {
        return {
            color: "#808080",
            width: 1024,
            height: 1024,
        }
    },

    async execute(
        params: SolidColorParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const { width, height } = drawSize(params, context)
        const colorNorm = hexToRgba(params.color ?? "#808080")
        const { r, g, b, a } = toByteColor(colorNorm)

        if (context.gpu) {
            // Two identical stops: flat, so no dither. Stops are flat
            // [pos, r, g, b, a, ...].
            const textureId = context.gpu.createGradientTexture(
                width, height,
                0,      // linear gradient type
                0,      // angle doesn't matter for solid color
                0.5, 0.5, // center doesn't matter
                [0, colorNorm.r, colorNorm.g, colorNorm.b, colorNorm.a,
                 1, colorNorm.r, colorNorm.g, colorNorm.b, colorNorm.a]
            )

            if (textureId && textureId.length > 0) {
                // Uniform, so it tiles: a blend with a tiling image keeps tiling.
                const handle = markTiles(createGPUImageHandle("solid", textureId, width, height), true)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        const handle = markTiles(createCPUImageHandle("solid", width, height), true)

        if (handle.data) {
            for (let i = 0; i < handle.data.length; i += 4) {
                handle.data[i] = r
                handle.data[i + 1] = g
                handle.data[i + 2] = b
                handle.data[i + 3] = a
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
