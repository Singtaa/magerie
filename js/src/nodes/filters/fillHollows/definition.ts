// Fill Hollows: a height with every hollow filled to where it spills, and how
// deep the water stands in each (filled minus height): lakes. The flood is
// exact and on the CPU on purpose (nodes/_drainage.ts says why); the decode
// is one GPU pass per output.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FillHollowsParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { defineFilterKernel } from "../../_kernel"
import { HEIGHT16_HELPER, inputsOnGPU, runDrainage } from "../../_drainage"
import { waitingFor } from "../../_waiting"

const OUTPUTS = ["out-filled", "out-depth"] as const

export const FILL_HOLLOWS_DEFAULTS: FillHollowsParams = {
    seaLevel: 0, edgesDrain: true, depthRange: 0.1,
}

/** t0 the drainage result, t3 the height. params.x 0 the filled height, 1
 *  the depth over params.y (the depth that reads white). */
const FILL_HOLLOWS_KERNEL = defineFilterKernel({
    name: "fillHollowsDecode",
    extraInputs: 1,
    prelude: HEIGHT16_HELPER,
    body: `
    float filled = filled16(READ_INPUT(gid));
    float h = height16(READ_INPUT_N(3, gid).rgb);
    float v = params.x < 0.5
        ? filled / 65535.0
        : saturate((filled - h) / 65535.0 / max(params.y, 0.00001));
    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})

export const fillHollowsNode: NodeDefinition<"fillHollows"> = {
    type: "fillHollows",
    displayName: "Fill Hollows",
    description: "Fills every hollow in a height up to its spill point: lakes, and how deep they are.",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },
    icon: "droplet",

    ports: {
        inputs: [
            { id: "in-image", name: "Height", type: "image" },
        ],
        outputs: [
            { id: "out-filled", name: "Filled", type: "image" },
            { id: "out-depth", name: "Depth", type: "image" },
        ],
    },

    parameters: {
        depthRange: {
            type: "slider", label: "Depth Range", display: "percent",
            description: "How deep the water must stand to read white on Depth, as a share of the height's range. 10% suits a map's lakes; lower it to see shallow ponds.",
            default: FILL_HOLLOWS_DEFAULTS.depthRange, min: 0.001, max: 1, step: 0.001,
        },
        seaLevel: {
            type: "slider", label: "Sea Level", display: "percent",
            description: "Every spot at or below this height is sea: water that reaches it is gone, so a hollow open to the sea stays empty. 0 is no sea.",
            default: FILL_HOLLOWS_DEFAULTS.seaLevel, min: 0, max: 1, step: 0.001,
        },
        edgesDrain: {
            type: "checkbox", label: "Edges Drain",
            description: "Water runs off the picture's border, as on a piece cut from a bigger land. Off: only the sea takes it, or the lowest spot when there is no sea, so the picture is a whole island or a closed basin.",
            default: FILL_HOLLOWS_DEFAULTS.edgesDrain,
        },
    },

    getDefaultParams(): FillHollowsParams {
        return { ...FILL_HOLLOWS_DEFAULTS }
    },

    async execute(params: FillHollowsParams, context: ExecutionContext): Promise<PortOutput[]> {
        const all = (output: PortOutput["output"]): PortOutput[] => OUTPUTS.map(portId => ({ portId, output }))
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image", OUTPUTS)
        const gpu = context.gpu
        if (!gpu) return all({ type: "error", message: "Fill Hollows needs the GPU" })
        if (context.isCancelled()) return all({ type: "empty" })
        const p = { ...FILL_HOLLOWS_DEFAULTS, ...params }
        const inputs = inputsOnGPU(gpu, "fillhollows-in")
        const height = inputs.onGPU(input.handle)
        if (!height.isGPU) {
            inputs.release()
            return all({ type: "error", message: "Fill Hollows: the height could not reach the GPU" })
        }
        const drained = await runDrainage(context, gpu, height, "", p)
        if ("error" in drained) {
            inputs.release()
            return all({ type: "error", message: `Fill Hollows: ${drained.error}` })
        }
        if (context.isCancelled()) {
            inputs.release()
            gpu.releaseTexture(drained.textureId)
            return all({ type: "empty" })
        }
        const heightId = height.textureId
        const decode = (mode: number) => gpu.compileAndRunShader(
            FILL_HOLLOWS_KERNEL.forPlatform(), drained.textureId, height.width, height.height,
            mode, p.depthRange, 0, 0,
            [heightId], undefined,
            ShaderOutputFormat.RGBA16F,
        )?.textureId ?? ""
        const [filled, depth] = [decode(0), decode(1)]
        gpu.releaseTexture(drained.textureId)
        inputs.release()
        if (!filled || !depth) {
            for (const id of [filled, depth]) if (id) gpu.releaseTexture(id)
            return all({ type: "error", message: "Fill Hollows: the decode failed" })
        }
        return [
            { portId: "out-filled", output: { type: "image", handle: createGPUImageHandle("fillhollows-filled", filled, height.width, height.height) } },
            { portId: "out-depth", output: { type: "image", handle: createGPUImageHandle("fillhollows-depth", depth, height.width, height.height) } },
        ]
    },
}
