// Crops to a rectangular sub-region.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { CropParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"

// The native rule (CropRect.h, the renderers' ApplyCrop): each value floors, but one
// within CROP_SNAP_PX under a whole pixel counts as that pixel, so an edge
// given as a fraction (120 / 272) never loses a row to rounding (#1222).
const CROP_SNAP_PX = 0.01
const cropFloor = (px: number): number => Math.floor(px + CROP_SNAP_PX)

export const cropNode: NodeDefinition<"crop"> = {
    type: "crop",
    displayName: "Crop",
    searchAliases: ["trim", "cut"],
    description: "Crops the image to a rectangle",
    category: "FILTERS",

    // Drag-rect editor above the sliders.
    capabilities: {
        followsInput: true,
        cropRect: { left: "left", top: "top", right: "right", bottom: "bottom" },
    },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        // The cropped size in pixels, for downstream math.
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
            { id: "out-size", name: "Size", type: "vector2" },
        ],
    },

    parameters: {
        left: {
            type: "slider",
            label: "Left",
            description: "Left edge position (0-1)",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
        },
        top: {
            type: "slider",
            label: "Top",
            description: "Top edge position (0-1)",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
        },
        right: {
            type: "slider",
            label: "Right",
            description: "Right edge position (0-1)",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        bottom: {
            type: "slider",
            label: "Bottom",
            description: "Bottom edge position (0-1)",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
    },

    getDefaultParams(): CropParams {
        return {
            left: 0,
            top: 0,
            right: 1,
            bottom: 1,
        }
    },

    async execute(
        params: CropParams,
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
        const srcWidth = inputHandle.width
        const srcHeight = inputHandle.height

        const left = Math.max(0, Math.min(1, params.left ?? 0))
        const top = Math.max(0, Math.min(1, params.top ?? 0))
        const right = Math.max(0, Math.min(1, params.right ?? 1))
        const bottom = Math.max(0, Math.min(1, params.bottom ?? 1))

        if (right <= left || bottom <= top) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "Invalid crop region (right must be > left, bottom must be > top)" },
            }]
        }

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const result = context.gpu.applyCrop(
                inputHandle.textureId, left, top, right, bottom
            )
            if (result) {
                const handle = createGPUImageHandle("crop", result.textureId, result.width, result.height)
                return [
                    { portId: "out-image", output: { type: "image", handle } },
                    { portId: "out-size", output: { type: "vector2", x: result.width, y: result.height } },
                ]
            }
        }

        // CPU fallback needs a CPU input handle.
        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Crop: GPU input but GPU path unavailable" } }]
        }
        const srcX = cropFloor(left * srcWidth)
        const srcY = cropFloor(top * srcHeight)
        const cropWidth = Math.max(1, cropFloor((right - left) * srcWidth))
        const cropHeight = Math.max(1, cropFloor((bottom - top) * srcHeight))

        const handle = createCPUImageHandle("crop", cropWidth, cropHeight)

        for (let y = 0; y < cropHeight; y++) {
            for (let x = 0; x < cropWidth; x++) {
                const destIdx = (y * cropWidth + x) * 4
                const srcPx = Math.min(srcX + x, srcWidth - 1)
                const srcPy = Math.min(srcY + y, srcHeight - 1)
                const srcIdx = (srcPy * srcWidth + srcPx) * 4

                handle.data[destIdx] = inputHandle.data[srcIdx]
                handle.data[destIdx + 1] = inputHandle.data[srcIdx + 1]
                handle.data[destIdx + 2] = inputHandle.data[srcIdx + 2]
                handle.data[destIdx + 3] = inputHandle.data[srcIdx + 3]
            }
        }

        return [
            { portId: "out-image", output: { type: "image", handle } },
            { portId: "out-size", output: { type: "vector2", x: cropWidth, y: cropHeight } },
        ]
    },
}
