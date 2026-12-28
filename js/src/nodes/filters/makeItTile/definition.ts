// Makes any picture tile: near each edge it shows the picture's copy shifted
// half a size, which joins round the wrap (core.ts says how). The middle of
// the picture is left as it was.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { MakeItTileParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"
import { MAKE_IT_TILE_BODY, MAKE_IT_TILE_PRELUDE, makeItTileCPU } from "./core"

const MAKE_IT_TILE_KERNEL = defineFilterKernel({
    name: "makeItTile",
    uniforms: 1,
    prelude: MAKE_IT_TILE_PRELUDE,
    body: MAKE_IT_TILE_BODY,
})

const DEFAULTS: MakeItTileParams = {
    width: 0.4,
    softnessX: 0.6,
    softnessY: 0.6,
    raggedness: 0.4,
    seed: 1,
}

export const makeItTileNode: NodeDefinition<"makeItTile"> = {
    type: "makeItTile",
    displayName: "Make It Tile",
    searchAliases: ["seamless", "tileable", "wrap", "repeat", "offset"],
    description: "Makes any picture repeat without a seam, blending in a shifted copy near its edges",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        width: {
            animatable: true,
            type: "slider",
            label: "Width",
            description: "How far in from each edge the shifted copy reaches, as a share of the way to the middle. Around 40% hides the seam on most paintings; wider changes more of the picture",
            default: DEFAULTS.width,
            min: 0.1,
            max: 0.9,
            step: 0.01,
            display: "percent",
        },
        softnessX: {
            animatable: true,
            type: "slider",
            label: "Softness X",
            description: "How gently the left and right edges blend into the copy. 100% fades across the whole Width; 0% switches at a line. Fade where the picture's shapes run sideways, such as horizontal strata",
            default: DEFAULTS.softnessX,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        softnessY: {
            animatable: true,
            type: "slider",
            label: "Softness Y",
            description: "How gently the top and bottom edges blend into the copy. A low value on horizontal strata switches along a band boundary instead of smearing two bands",
            default: DEFAULTS.softnessY,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        raggedness: {
            animatable: true,
            type: "slider",
            label: "Raggedness",
            description: "How much the blend line wanders, so it follows no straight line the eye can find. 0% is straight",
            default: DEFAULTS.raggedness,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        seed: {
            type: "slider",
            label: "Seed",
            description: "Picks another wander for the blend lines",
            default: DEFAULTS.seed,
            min: 0,
            max: 9999,
            step: 1,
        },
    },

    getDefaultParams(): MakeItTileParams {
        return { ...DEFAULTS }
    },

    async execute(params: MakeItTileParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image")
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const p: MakeItTileParams = { ...DEFAULTS, ...params }
        const inputHandle = input.handle
        const { width: w, height: h } = inputHandle

        if (context.gpu && context.gpu.compileAndRunShader && inputHandle.isGPU && inputHandle.textureId) {
            const result = context.gpu.compileAndRunShader(
                MAKE_IT_TILE_KERNEL.forPlatform(), inputHandle.textureId, w, h,
                p.width, p.softnessX, p.raggedness, Math.round(p.seed),
                undefined,
                [p.softnessY, 0, 0, 0],
            )
            if (result?.textureId && result.textureId.length > 0) {
                const handle = markTiles(createGPUImageHandle("makeItTile", result.textureId, w, h), true)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            return [{ portId: "out-image", output: { type: "error", message: `Make It Tile: the GPU pass failed${result?.error ? ` (${result.error})` : ""}` } }]
        }
        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Make It Tile: GPU input but GPU path unavailable" } }]
        }

        const handle = createCPUImageHandle("makeItTile", w, h)
        handle.data.set(makeItTileCPU(inputHandle.data, w, h, p))
        return [{ portId: "out-image", output: { type: "image", handle: markTiles(handle, true) } }]
    },
}
