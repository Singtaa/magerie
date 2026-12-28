// Paints the light on a height map: a grey picture, lit where the surface
// faces the light and shaded where it turns away (core.ts says how). The
// painted-texture way to get form from a height: lay the result under the
// colour with Multiply or a Gradient Map.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { LightFromHeightParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createCPUImageHandle } from "../../imageHandles"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"
import { LIGHT_FROM_HEIGHT_BODY, lightFromHeightCPU } from "./core"

const LIGHT_FROM_HEIGHT_KERNEL = defineFilterKernel({
    name: "lightFromHeight",
    edges: true,
    prelude: LUMA_HELPER,
    body: LIGHT_FROM_HEIGHT_BODY,
})

const DEFAULTS: LightFromHeightParams = {
    angle: 255,
    elevation: 35,
    strength: 20,
    ambient: 0.3,
    edges: EDGES_DEFAULT,
}

const RAD = Math.PI / 180

/** The GPU path. */
function runLightFromHeightGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<LightFromHeightParams>): GPUOpResult {
    const p = { ...DEFAULTS, ...params }
    const wrap = resolveEdges(p.edges, input)
    const result = gpu.compileAndRunShader(
        LIGHT_FROM_HEIGHT_KERNEL.forPlatform(wrap),
        input.textureId,
        input.width,
        input.height,
        p.strength, p.ambient, p.angle * RAD, p.elevation * RAD,
    )
    if (!result || !result.textureId) return { error: result?.error || "Light From Height shader failed" }
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: wrap }
}

export const lightFromHeightNode: NodeDefinition<"lightFromHeight"> = {
    type: "lightFromHeight",
    displayName: "Light From Height",
    searchAliases: ["shade", "shading", "lambert", "emboss", "lit", "painted light", "light direction"],
    description: "A height map lit from one direction: grey, bright where it faces the light, dark away",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Height", type: "image" }],
        outputs: [{ id: "out-image", name: "Light", type: "image" }],
    },

    parameters: {
        angle: {
            animatable: true,
            type: "slider",
            label: "Angle",
            description: "Where the light comes from, in degrees round the picture: 0 is from the right, 90 from below, 270 from the top. Painted textures are usually lit from the top, a little to one side (around 250)",
            default: DEFAULTS.angle,
            min: 0,
            max: 360,
            step: 1,
            unit: "°",
        },
        elevation: {
            animatable: true,
            type: "slider",
            label: "Elevation",
            description: "How high the light stands above the surface. Low (around 20) rakes across it and shows every bump; 90 shines straight down and flattens it",
            default: DEFAULTS.elevation,
            min: 1,
            max: 90,
            step: 1,
            unit: "°",
        },
        strength: {
            animatable: true,
            type: "slider",
            label: "Strength",
            description: "How tall the height reads, so how deep its shading falls. Around 20 suits a soft noise at 512 px; a sharper or larger picture needs less",
            default: DEFAULTS.strength,
            min: 0,
            max: 100,
            step: 0.5,
        },
        ambient: {
            animatable: true,
            type: "slider",
            label: "Ambient",
            description: "The light that reaches the parts turned away: the darkest grey the shade falls to. Around 30% keeps the shadow side painted, not black",
            default: DEFAULTS.ambient,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): LightFromHeightParams {
        return { ...DEFAULTS }
    },

    async execute(params: LightFromHeightParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image")
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const p: LightFromHeightParams = { ...DEFAULTS, ...params }
        const inputHandle = input.handle
        const wrap = resolveEdges(p.edges, inputHandle)

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const r = runLightFromHeightGPU(gpu, { textureId, width: inputHandle.width, height: inputHandle.height, tiles: inputHandle.tiles }, p)
            return "error" in r ? undefined : gpuOpOutputs("lightFromHeight", r)
        } : null

        return runKernelOrFallback(context, "Light From Height", kernel, () => {
            if (inputHandle.isGPU) {
                return [{ portId: "out-image", output: { type: "error", message: "Light From Height: GPU input but GPU path unavailable" } }]
            }
            const { width: w, height: h } = inputHandle
            const handle = markTiles(createCPUImageHandle("lightFromHeight", w, h), wrap)
            handle.data.set(lightFromHeightCPU(inputHandle.data, w, h, p, wrap))
            return [{ portId: "out-image", output: { type: "image", handle } }]
        })
    },
}
