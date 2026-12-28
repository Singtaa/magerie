// Picks the source of each output RGBA channel.

import type { NodeDefinition, GPUOpInput, GPUOpResult } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { ChannelShuffleParams } from "../../../node-types"
import { cloneHandle, createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

type ChannelSource = "r" | "g" | "b" | "a" | "0" | "1"

// CPU lookup (handles -1 = const 0, -2 = const 1).
const SOURCE_INDEX: Record<ChannelSource, number> = { r: 0, g: 1, b: 2, a: 3, "0": -1, "1": -2 }

// GPU shader selector enum: 0..3 = RGBA, 4 = const 0, 5 = const 1.
const GPU_SELECTOR: Record<ChannelSource, number> = { r: 0, g: 1, b: 2, a: 3, "0": 4, "1": 5 }

export const CHANNEL_SHUFFLE_KERNEL = defineFilterKernel({
    name: "channelShuffle",
    body: `
    float4 px = READ_INPUT(gid);
    float vals[6] = { px.r, px.g, px.b, px.a, 0.0, 1.0 };

    int sR = clamp(int(params.x + 0.5), 0, 5);
    int sG = clamp(int(params.y + 0.5), 0, 5);
    int sB = clamp(int(params.z + 0.5), 0, 5);
    int sA = clamp(int(params.w + 0.5), 0, 5);

    WRITE_OUTPUT(float4(vals[sR], vals[sG], vals[sB], vals[sA]));`,
})

/** The GPU path, shared by the executor and the script API. */
export function runChannelShuffleGPU(gpu: GPUContext, img: GPUOpInput, params: Partial<ChannelShuffleParams>): GPUOpResult {
    const sel = (v: unknown, d: ChannelSource) => GPU_SELECTOR[(v ?? d) as ChannelSource] ?? GPU_SELECTOR[d]
    const result = gpu.compileAndRunShader(
        CHANNEL_SHUFFLE_KERNEL.forPlatform(),
        img.textureId, img.width, img.height,
        sel(params.outR, "r"), sel(params.outG, "g"), sel(params.outB, "b"), sel(params.outA, "a"),
    )
    if (!result?.textureId || result.textureId.length === 0) return { error: result?.error || "Channel Shuffle shader failed" }
    // Per pixel (keepsTiles): tiles when the input does.
    return { textureId: result.textureId, width: img.width, height: img.height, tiles: img.tiles === true }
}

function getSourceValue(data: Uint8Array, pixelOffset: number, source: ChannelSource): number {
    const idx = SOURCE_INDEX[source]
    if (idx === -1) return 0
    if (idx === -2) return 255
    return data[pixelOffset + idx]
}

export const channelShuffleNode: NodeDefinition<"channelShuffle"> = {
    type: "channelShuffle",
    displayName: "Channel Shuffle",
    description: "Swaps, copies or fills an image's color channels",
    category: "FILTERS",
    family: "channels",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        outR: {
            type: "select",
            label: "Red",
            description: "Source channel for red output",
            default: "r",
            options: [
                { label: "Red", value: "r" },
                { label: "Green", value: "g" },
                { label: "Blue", value: "b" },
                { label: "Alpha", value: "a" },
                { label: "Zero", value: "0" },
                { label: "One", value: "1" },
            ],
        },
        outG: {
            type: "select",
            label: "Green",
            description: "Source channel for green output",
            default: "g",
            options: [
                { label: "Red", value: "r" },
                { label: "Green", value: "g" },
                { label: "Blue", value: "b" },
                { label: "Alpha", value: "a" },
                { label: "Zero", value: "0" },
                { label: "One", value: "1" },
            ],
        },
        outB: {
            type: "select",
            label: "Blue",
            description: "Source channel for blue output",
            default: "b",
            options: [
                { label: "Red", value: "r" },
                { label: "Green", value: "g" },
                { label: "Blue", value: "b" },
                { label: "Alpha", value: "a" },
                { label: "Zero", value: "0" },
                { label: "One", value: "1" },
            ],
        },
        outA: {
            type: "select",
            label: "Alpha",
            description: "Source channel for alpha output",
            default: "a",
            options: [
                { label: "Red", value: "r" },
                { label: "Green", value: "g" },
                { label: "Blue", value: "b" },
                { label: "Alpha", value: "a" },
                { label: "Zero", value: "0" },
                { label: "One", value: "1" },
            ],
        },
    },

    getDefaultParams(): ChannelShuffleParams {
        return { outR: "r", outG: "g", outB: "b", outA: "a" }
    },

    async execute(
        params: ChannelShuffleParams,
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
        const outR = (params.outR ?? "r") as ChannelSource
        const outG = (params.outG ?? "g") as ChannelSource
        const outB = (params.outB ?? "b") as ChannelSource
        const outA = (params.outA ?? "a") as ChannelSource

        if (context.gpu?.compileAndRunShader && inputHandle.isGPU && inputHandle.textureId) {
            const r = runChannelShuffleGPU(context.gpu, inputHandle, { outR, outG, outB, outA })
            if (!("error" in r)) {
                return [{
                    portId: "out-image",
                    output: { type: "image", handle: createGPUImageHandle("chShuffle", r.textureId, r.width, r.height) },
                }]
            }
        }

        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "ChannelShuffle: GPU input but GPU path unavailable" } }]
        }
        const handle = cloneHandle("chShuffle", inputHandle)

        const src = inputHandle.data
        for (let i = 0; i < handle.data.length; i += 4) {
            handle.data[i] = getSourceValue(src, i, outR)
            handle.data[i + 1] = getSourceValue(src, i, outG)
            handle.data[i + 2] = getSourceValue(src, i, outB)
            handle.data[i + 3] = getSourceValue(src, i, outA)
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
