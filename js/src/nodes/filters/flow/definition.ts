// Flow: how much water drains through each spot of a height, and the rivers
// where enough of it gathers. Real drainage: every hollow fills to where it
// spills and every drop ends at the sea or the edge (nodes/_drainage.ts; the
// flood is exact and on the CPU on purpose). The outputs are GPU passes.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { FlowParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { inputsOnGPU, runDrainage, shareAreaPx, sharePx } from "../../_drainage"
import { waitingFor } from "../../_waiting"
import { FLOW_GREY_KERNEL, FLOW_RIVER_SEED_KERNEL, FLOW_RIVER_JUMP_KERNEL, FLOW_RIVER_FINISH_KERNEL } from "./kernels"

const OUTPUTS = ["out-flow", "out-rivers"] as const

export const FLOW_DEFAULTS: FlowParams = {
    riverStart: 0.002, riverWidth: 0.008, seaLevel: 0, edgesDrain: true,
}

/** The river mask from a drainage result: a texture the caller owns, or "". */
function riversFromDrainage(
    gpu: GPUContext,
    drained: string,
    heightId: string,
    width: number,
    height: number,
    p: FlowParams,
): string {
    const n = width * height
    const quarter = n / 4
    const widthPx = sharePx(p.riverWidth, width, height)
    const seeds = gpu.compileAndRunShader(
        FLOW_RIVER_SEED_KERNEL.forPlatform(), drained, width, height,
        Math.log1p(n), Math.max(1, shareAreaPx(p.riverStart, width, height)), widthPx, quarter,
        [heightId], undefined,
        ShaderOutputFormat.RGBA32F,
    )
    if (!seeds?.textureId) return ""
    // The widest river's half width is widthPx (it drains the whole picture),
    // so jumps from the power of two at or above it down to 1, then one more 1.
    const steps: number[] = []
    for (let k = 1; k < widthPx; k *= 2) steps.unshift(k * 2)
    steps.push(1, 1)
    let state = seeds.textureId
    for (const k of steps) {
        const next = gpu.compileAndRunShader(
            FLOW_RIVER_JUMP_KERNEL.forPlatform(), state, width, height,
            k, 0, 0, 0,
            undefined, undefined,
            ShaderOutputFormat.RGBA32F,
        )
        gpu.releaseTexture(state)
        if (!next?.textureId) return ""
        state = next.textureId
    }
    const mask = gpu.compileAndRunShader(
        FLOW_RIVER_FINISH_KERNEL.forPlatform(), state, width, height,
        0, 0, 0, 0,
        undefined, undefined,
        ShaderOutputFormat.RGBA8,
    )
    gpu.releaseTexture(state)
    return mask?.textureId ?? ""
}

export const flowNode: NodeDefinition<"flow"> = {
    type: "flow",
    displayName: "Flow",
    description: "Where water drains on a height: how much runs through each spot, and its rivers.",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },
    icon: "droplet",

    ports: {
        inputs: [
            { id: "in-image", name: "Height", type: "image" },
            { id: "in-rain", name: "Rain", type: "image" },
        ],
        outputs: [
            { id: "out-flow", name: "Flow", type: "image" },
            { id: "out-rivers", name: "Rivers", type: "image" },
        ],
    },

    parameters: {
        riverStart: {
            type: "slider", label: "River Start", display: "percent",
            description: "How much land must drain through a spot before a river shows there, as a share of the picture. 0.2% gives a map a handful of rivers with their main branches; lower it for every stream.",
            default: FLOW_DEFAULTS.riverStart, min: 0.0001, max: 0.05, step: 0.0001,
        },
        riverWidth: {
            type: "slider", label: "River Width", display: "percent",
            description: "How wide a river draining a quarter of the picture is, as a share of the picture's longer side. Smaller rivers are narrower, down to a hairline where they start. 0.8% reads as a big river on a map.",
            default: FLOW_DEFAULTS.riverWidth, min: 0.001, max: 0.05, step: 0.001,
        },
        seaLevel: {
            type: "slider", label: "Sea Level", display: "percent",
            description: "Every spot at or below this height is sea: rivers end where they reach it. 0 is no sea.",
            default: FLOW_DEFAULTS.seaLevel, min: 0, max: 1, step: 0.001,
        },
        edgesDrain: {
            type: "checkbox", label: "Edges Drain",
            description: "Water runs off the picture's border, as on a piece cut from a bigger land. Off: only the sea takes it, or the lowest spot when there is no sea.",
            default: FLOW_DEFAULTS.edgesDrain,
        },
    },

    getDefaultParams(): FlowParams {
        return { ...FLOW_DEFAULTS }
    },

    async execute(params: FlowParams, context: ExecutionContext): Promise<PortOutput[]> {
        const all = (output: PortOutput["output"]): PortOutput[] => OUTPUTS.map(portId => ({ portId, output }))
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image", OUTPUTS)
        const gpu = context.gpu
        if (!gpu) return all({ type: "error", message: "Flow needs the GPU" })
        if (context.isCancelled()) return all({ type: "empty" })
        const p = { ...FLOW_DEFAULTS, ...params }
        const inputs = inputsOnGPU(gpu, "flow-in")
        const height = inputs.onGPU(input.handle)
        const rainInput = context.getInput("in-rain")
        const rain = rainInput?.type === "image" ? inputs.onGPU(rainInput.handle) : null
        if (!height.isGPU) {
            inputs.release()
            return all({ type: "error", message: "Flow: the height could not reach the GPU" })
        }
        const drained = await runDrainage(context, gpu, height, rain?.isGPU ? rain.textureId : "", p)
        if ("error" in drained) {
            inputs.release()
            return all({ type: "error", message: `Flow: ${drained.error}` })
        }
        if (context.isCancelled()) {
            inputs.release()
            gpu.releaseTexture(drained.textureId)
            return all({ type: "empty" })
        }
        const W = height.width, H = height.height
        const flow = gpu.compileAndRunShader(
            FLOW_GREY_KERNEL.forPlatform(), drained.textureId, W, H, 0, 0, 0, 0,
            undefined, undefined, ShaderOutputFormat.RGBA8,
        )?.textureId ?? ""
        const rivers = riversFromDrainage(gpu, drained.textureId, height.textureId, W, H, p)
        gpu.releaseTexture(drained.textureId)
        inputs.release()
        if (!flow || !rivers) {
            for (const id of [flow, rivers]) if (id) gpu.releaseTexture(id)
            return all({ type: "error", message: "Flow: the decode failed" })
        }
        return [
            { portId: "out-flow", output: { type: "image", handle: createGPUImageHandle("flow-flow", flow, W, H) } },
            { portId: "out-rivers", output: { type: "image", handle: createGPUImageHandle("flow-rivers", rivers, W, H) } },
        ]
    },
}
