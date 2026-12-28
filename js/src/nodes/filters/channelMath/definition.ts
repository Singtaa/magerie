import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle, GPUContext } from "../../../pipeline"
import type { ChannelMathParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { mixTiles } from "../../_edges"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { fitInputs } from "../../_mixSize"
import { runKernelOrFallback } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"

type BlendOp = "add" | "subtract" | "multiply" | "screen" | "overlay" | "difference" | "divide"

const OP_INDEX: Record<BlendOp, number> = {
    add: 0, subtract: 1, multiply: 2, screen: 3, overlay: 4, difference: 5, divide: 6,
}

// params.x   = op enum (0..6)
// userUniforms[0] = per-channel mask (1 = process, 0 = pass A through)
export const CHANNEL_MATH_KERNEL = defineFilterKernel({
    name: "channelMath",
    extraInputs: 1,
    uniforms: 1,
    body: `
    int op = int(params.x + 0.5);
    float4 one = float4(1.0, 1.0, 1.0, 1.0);

    float4 a = READ_INPUT(gid);
    // Clamp B's coords so mismatched sizes don't read out of bounds.
    INPUT_N_DIMS(3, bw, bh);
    float4 b = READ_INPUT_N(3, uint2(min(gid.x, bw - 1u), min(gid.y, bh - 1u)));

    float4 r;
    if (op == 0)      r = a + b;
    else if (op == 1) r = a - b;
    else if (op == 2) r = a * b;
    else if (op == 3) r = one - (one - a) * (one - b);
    else if (op == 4) r = mix(2.0 * a * b,
                              one - 2.0 * (one - a) * (one - b),
                              step(0.5, a));
    else if (op == 5) r = abs(a - b);
    else /* divide */ r = SELECT(min(a / max(b, float4(1.0/255.0, 1.0/255.0, 1.0/255.0, 1.0/255.0)), one),
                                 one, b < float4(0.5/255.0, 0.5/255.0, 0.5/255.0, 0.5/255.0));

    r = clamp(r, 0.0, 1.0);

    // mask = (1,1,1,0) for "rgb", (1,1,1,1) for "rgba", etc.
    WRITE_OUTPUT(mix(a, r, uniforms[0]));`,
})

function channelsMask(channels: string): [number, number, number, number] {
    switch (channels) {
        case "rgba": return [1, 1, 1, 1]
        case "rgb":  return [1, 1, 1, 0]
        case "r":    return [1, 0, 0, 0]
        case "g":    return [0, 1, 0, 0]
        case "b":    return [0, 0, 1, 0]
        case "a":    return [0, 0, 0, 1]
        default:     return [1, 1, 1, 0]
    }
}

function applyOp(a: number, b: number, op: BlendOp): number {
    // 0-255
    switch (op) {
        case "add":
            return Math.min(255, a + b)
        case "subtract":
            return Math.max(0, a - b)
        case "multiply":
            return Math.round(a * b / 255)
        case "screen":
            return 255 - Math.round((255 - a) * (255 - b) / 255)
        case "overlay":
            return a < 128
                ? Math.round(2 * a * b / 255)
                : 255 - Math.round(2 * (255 - a) * (255 - b) / 255)
        case "difference":
            return Math.abs(a - b)
        case "divide":
            return b === 0 ? 255 : Math.min(255, Math.round(a * 255 / b))
        default:
            return a
    }
}

export const channelMathNode: NodeDefinition<"channelMath"> = {
    type: "channelMath",
    displayName: "Channel Math",
    description: "Adds, multiplies or otherwise combines two images channel by channel",
    category: "FILTERS",
    family: "channels",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [
            { id: "in-a", name: "A", type: "image" },
            { id: "in-b", name: "B", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        operation: {
            type: "select",
            label: "Operation",
            description: "Arithmetic operation to apply per channel",
            default: "add",
            options: [
                { label: "Add (A + B)", value: "add" },
                { label: "Subtract (A - B)", value: "subtract" },
                { label: "Multiply (A × B)", value: "multiply" },
                { label: "Screen", value: "screen" },
                { label: "Overlay", value: "overlay" },
                { label: "Difference |A - B|", value: "difference" },
                { label: "Divide (A / B)", value: "divide" },
            ],
        },
        channels: {
            type: "select",
            label: "Channels",
            description: "Which channels to process",
            default: "rgb",
            options: [
                { label: "RGB", value: "rgb" },
                { label: "RGBA", value: "rgba" },
                { label: "Red Only", value: "r" },
                { label: "Green Only", value: "g" },
                { label: "Blue Only", value: "b" },
                { label: "Alpha Only", value: "a" },
            ],
        },
    },

    getDefaultParams(): ChannelMathParams {
        return { operation: "add", channels: "rgb" }
    },

    async execute(
        params: ChannelMathParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const inputA = context.getInput("in-a")
        const inputB = context.getInput("in-b")

        if (!inputA || inputA.type !== "image" || !inputB || inputB.type !== "image") {
            // It needs both: the note names the ones it lacks.
            return waitingFor([inputA?.type === "image" ? "" : "in-a", inputB?.type === "image" ? "" : "in-b"].filter(Boolean))
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const fit = fitInputs([inputA.handle, inputB.handle], context.gpu)!
        try {
            return channelMathFitted(fit.handles[0]!, fit.handles[1]!, params, context)
        } finally {
            fit.release()
        }
    },
}

/** The GPU path, shared by the executor and the script API. A and B are
 *  already one size (the mix size rule, _mixSize.ts). */
export function runChannelMathGPU(gpu: GPUContext, a: GPUOpInput, b: GPUOpInput, params: Partial<ChannelMathParams>): GPUOpResult {
    const op = (params.operation ?? "add") as BlendOp
    const result = gpu.compileAndRunShader(
        CHANNEL_MATH_KERNEL.forPlatform(),
        a.textureId,
        a.width, a.height,
        OP_INDEX[op] ?? 0, 0, 0, 0,
        [b.textureId],
        channelsMask(params.channels ?? "rgb"),
    )
    if (!result || !result.textureId) return { error: result?.error || "Channel Math shader failed" }
    // Per pixel (keepsTiles): tiles when both inputs do.
    return { textureId: result.textureId, width: a.width, height: a.height, tiles: mixTiles([a, b]) }
}

function channelMathFitted(handleA: ImageHandle, handleB: ImageHandle, params: ChannelMathParams, context: ExecutionContext): PortOutput[] {
    const op = (params.operation ?? "add") as BlendOp
    const channels = params.channels ?? "rgb"

    // A CPU input is uploaded rather than reading the GPU one back into a
    // QuickJS loop.
    const kernel = (gpu: GPUContext): PortOutput[] | undefined => {
        if (!gpu.compileAndRunShader) return undefined
        const tempIds: string[] = []
        const texIdOf = (h: typeof handleA): string | null => {
            if (h.isGPU) return h.textureId || null
            const up = gpu.createTextureFromRGBA(h.data, h.width, h.height)
            if (up && up.length > 0) { tempIds.push(up); return up }
            return null
        }
        const texA = texIdOf(handleA)
        const texB = texIdOf(handleB)
        const r: GPUOpResult = texA && texB
            ? runChannelMathGPU(gpu, { ...handleA, textureId: texA }, { ...handleB, textureId: texB }, { operation: op, channels })
            : { error: "no texture" }
        for (const id of tempIds) gpu.releaseTexture(id)
        return "error" in r ? undefined : gpuOpOutputs("chMath", r)
    }

    return runKernelOrFallback(context, "Channel Math", kernel, () => {
        const readPixels = (handle: typeof handleA): Uint8Array | undefined => {
            if (context.gpu && handle.isGPU) {
                const rb = context.gpu.readbackTexture(handle.textureId)
                if (rb) return rb.data
            }
            return handle.isGPU ? undefined : handle.data
        }

        const dataA = readPixels(handleA)
        const dataB = readPixels(handleB)

        if (!dataA || !dataB) {
            return [{ portId: "out-image", output: { type: "error", message: "No pixel data available" } }]
        }

        const result = createCPUImageHandle("chMath", handleA.width, handleA.height)

        {
            const processR = channels === "rgb" || channels === "rgba" || channels === "r"
            const processG = channels === "rgb" || channels === "rgba" || channels === "g"
            const processB = channels === "rgb" || channels === "rgba" || channels === "b"
            const processA = channels === "rgba" || channels === "a"

            const len = Math.min(dataA.length, dataB.length, result.data.length)

            for (let i = 0; i < len; i += 4) {
                result.data[i] = processR ? applyOp(dataA[i], dataB[i], op) : dataA[i]
                result.data[i + 1] = processG ? applyOp(dataA[i + 1], dataB[i + 1], op) : dataA[i + 1]
                result.data[i + 2] = processB ? applyOp(dataA[i + 2], dataB[i + 2], op) : dataA[i + 2]
                result.data[i + 3] = processA ? applyOp(dataA[i + 3], dataB[i + 3], op) : dataA[i + 3]
            }
        }

        // A raw CPU handle would pin every downstream node to CPU.
        return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("chMath", result, context.gpu) } }]
    })
}
