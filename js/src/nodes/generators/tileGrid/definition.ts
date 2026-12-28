// Tile Grid: a grid of bricks, tiles, slabs or planks with joints, bevelled
// faces and per-cell variation, tiling by construction. Three outputs: Height
// (the face profile), Random (one grey per cell, the name and range of
// Scatter's Random) and UV (each face's own 0..1 coordinates in red and
// green). Maths and its JS twin: core.ts.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { TileGridParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { markTiles } from "../../_edges"
import {
    TILE_GRID_KERNEL, renderTileGridRGBA8, tileGridDispatchArgs, tileGridOutputFormat,
} from "./core"
import type { TileGridOutput } from "./types"
import { drawSize } from "../../_drawSize"

const OUTPUTS: { portId: string; output: TileGridOutput }[] = [
    { portId: "out-image", output: "height" },
    { portId: "out-random", output: "random" },
    { portId: "out-uv", output: "uv" },
]

const SIZE_STEPS = [null, 256, 512, 1024, 2048, 4096]

export const tileGridNode: NodeDefinition<"tileGrid"> = {
    type: "tileGrid",
    displayName: "Tile Grid",
    searchAliases: ["brick", "bricks", "tiles", "tile generator", "pavers", "slabs", "planks", "mortar", "running bond", "masonry"],
    description: "Bricks, tiles, slabs or planks: joints, bevels, per-piece variation. Always seamless.",
    category: "GENERATORS",

    ports: {
        inputs: [],
        outputs: [
            { id: "out-image", name: "Height", type: "image" },
            { id: "out-random", name: "Random", type: "image" },
            { id: "out-uv", name: "UV", type: "image" },
        ],
    },

    parameters: {
        columns: {
            animatable: true,
            type: "slider",
            label: "Columns",
            description: "How many pieces across the image. 4 columns by 8 rows on a square image makes classic bricks, twice as long as they are tall.",
            default: 4,
            min: 1,
            max: 64,
            step: 1,
        },
        rows: {
            animatable: true,
            type: "slider",
            label: "Rows",
            description: "How many rows down the image.",
            default: 8,
            min: 1,
            max: 64,
            step: 1,
        },
        rowOffset: {
            animatable: true,
            type: "slider",
            label: "Row Offset",
            description: "How far each row slides along from the one below, as a share of a piece. 50% is running bond (each joint over the middle of the brick below); 0 lines the joints up for square tiles; 33% steps them in thirds.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        jointWidth: {
            animatable: true,
            type: "slider",
            label: "Joint",
            description: "The gap between pieces (the mortar or grout), as a share of a piece's short side. 0 butts them together; around 6% reads as brick mortar.",
            default: 0.06,
            min: 0,
            max: 0.5,
            step: 0.005,
            display: "percent",
        },
        bevel: {
            animatable: true,
            type: "slider",
            label: "Bevel",
            description: "How wide the edge slopes from the joint up to the flat face, as a share of a piece's short side. 0 is a sharp step; 50% rises to a peak in the middle.",
            default: 0.08,
            min: 0,
            max: 0.5,
            step: 0.005,
            display: "percent",
        },
        round: {
            animatable: true,
            type: "slider",
            label: "Round",
            description: "Rounds the corners. 0 keeps them square; 100% gives fully round ends, like pebbles or capsules.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        seed: {
            type: "slider",
            label: "Seed",
            description: "Rolls a new set of random variations. Same seed, same grid.",
            default: 0,
            min: 0,
            max: 9999,
            step: 1,
        },
        offsetJitter: {
            animatable: true,
            type: "slider",
            label: "Offset Jitter",
            description: "Slides each row by a random extra amount, up to half a piece either way at 100%, so the joints stop lining up.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Variation",
        },
        lengthJitter: {
            animatable: true,
            type: "slider",
            label: "Length Jitter",
            description: "Makes pieces in a row longer and shorter than each other, the row staying whole. Good for old brick and stone courses.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Variation",
        },
        sizeJitter: {
            animatable: true,
            type: "slider",
            label: "Size Jitter",
            description: "Shrinks some pieces inside their place by up to half, so their joints open up. Good for cobbles and loose tiles.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Variation",
        },
        heightJitter: {
            animatable: true,
            type: "slider",
            label: "Height Jitter",
            description: "Sinks some pieces lower than others: each face's height drops by up to this much. Around 30% gives worn, uneven brick.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Variation",
        },
        bitDepth: {
            type: "select",
            label: "Bit Depth",
            description: "8-bit is fine for colour and masks. 32-bit float keeps a smooth bevel smooth when you light it, stretch its levels or take its AO.",
            default: "8",
            options: [
                { label: "8-bit", value: "8" },
                { label: "32-bit float", value: "32" },
            ],
            group: "Output",
        },
        width: {
            type: "stepped",
            label: "W",
            description: "Output width in pixels (Auto uses document default)",
            default: null,
            steps: SIZE_STEPS,
            min: 1,
            max: 8192,
            rowWith: "height",
            group: "Output",
        },
        height: {
            type: "stepped",
            label: "H",
            description: "Output height in pixels (Auto uses document default)",
            default: null,
            steps: SIZE_STEPS,
            min: 1,
            max: 8192,
            rowWith: "width",
            group: "Output",
        },
    },

    parameterGroups: {
        Variation: { collapsed: false },
        Output: { collapsed: true },
    },

    getDefaultParams(): TileGridParams {
        return {
            columns: 4,
            rows: 8,
            rowOffset: 0.5,
            offsetJitter: 0,
            lengthJitter: 0,
            sizeJitter: 0,
            jointWidth: 0.06,
            bevel: 0.08,
            round: 0,
            heightJitter: 0,
            seed: 0,
            bitDepth: "8",
            width: null,
            height: null,
        }
    },

    async execute(params: TileGridParams, context: ExecutionContext): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return OUTPUTS.map(o => ({ portId: o.portId, output: { type: "empty" as const } }))
        }
        const { width: w, height: h } = drawSize(params, context)
        const format = tileGridOutputFormat(params.bitDepth)

        const gpu = context.gpu
        if (gpu?.compileAndRunShader) {
            const source = TILE_GRID_KERNEL.forPlatform()
            const made: string[] = []
            for (const o of OUTPUTS) {
                const { params: p, uniforms } = tileGridDispatchArgs(params, o.output)
                const res = gpu.compileAndRunShader(source, "", w, h, p[0], p[1], p[2], p[3], undefined, uniforms, format)
                if (!res || !res.textureId) break
                made.push(res.textureId)
            }
            if (made.length === OUTPUTS.length) {
                return OUTPUTS.map((o, i) => ({
                    portId: o.portId,
                    output: { type: "image" as const, handle: markTiles(createGPUImageHandle(`tileGrid-${o.output}`, made[i], w, h), true) },
                }))
            }
            for (const id of made) gpu.releaseTexture(id)
        }

        // Unit tests with no GPU: the JS twin of the kernel, 8-bit.
        return OUTPUTS.map(o => {
            const handle = createCPUImageHandle(`tileGrid-${o.output}`, w, h)
            handle.data!.set(renderTileGridRGBA8(params, o.output, w, h))
            const out = uploadCPUHandleToGPU(`tileGrid-${o.output}`, handle, gpu)
            return { portId: o.portId, output: { type: "image" as const, handle: markTiles(out, true) } }
        })
    },
}
