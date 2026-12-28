// Repeats an image across the output with repetition and offset.
//
// The output tiles by construction: its edge joins the last copy to the first,
// as every copy joins the next. Except with Mirror on an odd count: that
// axis's edge is then a plain join among mirror joins, seamless only when the
// input tiles itself (tileOutputTiles).

import type { NodeDefinition, WireConverterStep } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { TileParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"

/** Does Tile's output tile? Counts are whole, as the native op reads them. */
export function tileOutputTiles(repeatX: number, repeatY: number, mirror: boolean, inputTiles: boolean): boolean {
    if (!mirror || inputTiles) return true
    return Math.trunc(repeatX) % 2 === 0 && Math.trunc(repeatY) % 2 === 0
}

export const tileNode: NodeDefinition<"tile"> = {
    type: "tile",
    displayName: "Tile",
    searchAliases: ["repeat", "seamless", "wrap"],
    description: "Repeats the image across the output",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        repeatX: {
            type: "slider",
            label: "Repeat X",
            description: "Horizontal tile count",
            default: 2,
            min: 1,
            max: 16,
            step: 1,
        },
        repeatY: {
            type: "slider",
            label: "Repeat Y",
            description: "Vertical tile count",
            default: 2,
            min: 1,
            max: 16,
            step: 1,
        },
        offsetX: {
            animatable: true,
            type: "slider",
            label: "Offset X",
            description: "Slides the tiles right, in tile widths. Negative slides them left.",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
        },
        offsetY: {
            animatable: true,
            type: "slider",
            label: "Offset Y",
            description: "Slides the tiles down, in tile heights. Negative slides them up.",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
        },
        mirror: {
            type: "checkbox",
            label: "Mirror",
            description: "Mirror alternate tiles for seamless patterns",
            default: false,
        },
    },

    // v2: +X moves content right and +Y down; v1 added the offset to the sampled
    // coordinate, moving it the other way. Negating is exact (same float in the
    // kernel), so a v1 board keeps its look to the byte.
    paramsVersion: 2,
    migrateParams(fromVersion: number, params: Record<string, unknown>): Record<string, unknown> {
        if (fromVersion < 2) {
            for (const key of ["offsetX", "offsetY"]) {
                const v = params[key]
                if (typeof v === "number" && v !== 0) params[key] = -v
            }
        }
        return params
    },
    // A wired offset ignores the saved value: the negation goes on the wire as a
    // Math node instead.
    migrateWiredParams(fromVersion, _oldParams, migratedParams, wired) {
        const convert: Record<string, WireConverterStep[]> = {}
        if (fromVersion < 2) {
            if (wired.has("offsetX")) convert.offsetX = [{ operation: "multiply", wireInto: "a", constant: -1, label: "Offset X fix (old board): -x" }]
            if (wired.has("offsetY")) convert.offsetY = [{ operation: "multiply", wireInto: "a", constant: -1, label: "Offset Y fix (old board): -x" }]
        }
        return { params: migratedParams, convert }
    },

    getDefaultParams(): TileParams {
        return {
            repeatX: 2,
            repeatY: 2,
            offsetX: 0,
            offsetY: 0,
            mirror: false,
        }
    },

    async execute(
        params: TileParams,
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
        const repeatX = params.repeatX ?? 2
        const repeatY = params.repeatY ?? 2
        const offsetX = params.offsetX ?? 0
        const offsetY = params.offsetY ?? 0
        const mirror = params.mirror ?? false

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const textureId = context.gpu.applyTile(
                inputHandle.textureId, repeatX, repeatY, offsetX, offsetY, mirror
            )
            if (textureId && textureId.length > 0) {
                const handle = markTiles(createGPUImageHandle("tile", textureId, inputHandle.width, inputHandle.height),
                    tileOutputTiles(repeatX, repeatY, mirror, inputHandle.tiles === true))
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        return [{
            portId: "out-image",
            output: { type: "error", message: "GPU unavailable for tile processing" },
        }]
    },
}
