// Unsharp mask. `edges`: on a tiling input the low-pass reads round the edge
// (gpu.applySharpen's wrap; the native executor reads the same param).

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SharpenParams } from "../../../node-types"
import { createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles, edgeIndex } from "../../_edges"
import { waitingFor } from "../../_waiting"

export const sharpenNode: NodeDefinition<"sharpen"> = {
    type: "sharpen",
    displayName: "Sharpen",
    searchAliases: ["unsharp", "crisp"],
    description: "Crispens edge detail with an unsharp mask",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        amount: {
            animatable: true,
            type: "slider",
            label: "Amount",
            description: "Sharpening strength (0 to 2)",
            default: 0.5,
            min: 0,
            max: 2,
            step: 0.01,
        },
        radius: {
            type: "slider",
            label: "Radius",
            description: "Sharpening radius in pixels - the width of the detail band it enhances",
            default: 1,
            min: 0.1,
            // The shader's 33x33 window cap.
            max: 16,
            step: 0.1,
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): SharpenParams {
        return {
            amount: 0.5,
            radius: 1,
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: SharpenParams,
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
        const amount = params.amount ?? 0.5
        const radius = params.radius ?? 1
        const wrap = resolveEdges(params.edges, inputHandle)

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const textureId = context.gpu.applySharpen(inputHandle.textureId, amount, radius, wrap)

            if (textureId && textureId.length > 0) {
                const handle = markTiles(createGPUImageHandle("sharpen", textureId, inputHandle.width, inputHandle.height), wrap)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        // A box-blur low-pass where the GPU uses a Gaussian: same contract,
        // not bit-exact.
        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Sharpen: GPU input but GPU path unavailable" } }]
        }

        const handle = markTiles(cloneHandle("sharpen", inputHandle), wrap)
        const w = inputHandle.width
        const h = inputHandle.height
        const src = inputHandle.data
        const r = Math.max(1, Math.round(radius))

        const horiz = new Float32Array(w * h * 3)
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let sr = 0, sg = 0, sb = 0, n = 0
                for (let k = -r; k <= r; k++) {
                    const xx = edgeIndex(x + k, w, wrap)
                    const idx = (y * w + xx) * 4
                    sr += src[idx]; sg += src[idx + 1]; sb += src[idx + 2]; n++
                }
                const o = (y * w + x) * 3
                horiz[o] = sr / n; horiz[o + 1] = sg / n; horiz[o + 2] = sb / n
            }
        }
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let sr = 0, sg = 0, sb = 0, n = 0
                for (let k = -r; k <= r; k++) {
                    const yy = edgeIndex(y + k, h, wrap)
                    const o = (yy * w + x) * 3
                    sr += horiz[o]; sg += horiz[o + 1]; sb += horiz[o + 2]; n++
                }
                const idx = (y * w + x) * 4
                const outR = src[idx] + amount * (src[idx] - sr / n)
                const outG = src[idx + 1] + amount * (src[idx + 1] - sg / n)
                const outB = src[idx + 2] + amount * (src[idx + 2] - sb / n)
                handle.data[idx] = Math.max(0, Math.min(255, Math.round(outR)))
                handle.data[idx + 1] = Math.max(0, Math.min(255, Math.round(outG)))
                handle.data[idx + 2] = Math.max(0, Math.min(255, Math.round(outB)))
                // Alpha came with cloneHandle.
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
