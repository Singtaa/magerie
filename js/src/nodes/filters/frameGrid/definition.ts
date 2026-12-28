// Each entry is materialized ONE AT A TIME (image-array/materialize.ts),
// resized, blitted and released before the next, so at most one frame texture
// beyond the sheet is ever live.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FrameGridParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { materializeImageArrayFrame, releaseMaterializedFrame } from "../../../image-array"

/** Entries past it are dropped with a console.warn. 64 frames at the default
 *  cell size is already 8×8. */
const MAX_GRID_FRAMES = 64

/** Well inside every GPU's texture limit. */
const MAX_SHEET_DIM = 4096

export const frameGridNode: NodeDefinition<"frameGrid"> = {
    type: "frameGrid",
    displayName: "Frame Grid",
    description: "Lays frames out side by side as a contact sheet",
    category: "FILTERS",
    family: "frames",

    ports: {
        inputs: [{ id: "in-frames", name: "Frames", type: "imageArray" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        columns: {
            type: "slider",
            label: "Columns",
            description: "Grid columns (0 = auto, near-square)",
            default: 0,
            min: 0,
            max: 16,
            step: 1,
        },
        cellSize: {
            type: "slider",
            label: "Cell Size",
            description: "Cell width in pixels; height follows the frame aspect",
            default: 192,
            min: 32,
            max: 512,
            step: 1,
        },
    },

    getDefaultParams(): FrameGridParams {
        return { columns: 0, cellSize: 192 }
    },

    async execute(
        params: FrameGridParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        const empty: PortOutput = { portId: "out-image", output: { type: "empty" } }
        const input = context.getInput("in-frames")
        if (!input || input.type !== "imageArray") return [empty]
        const desc = input.descriptor
        if (!desc.frames || desc.frames.length === 0) return [empty]
        const gpu = context.gpu
        if (!gpu) return [empty] // CPU-only unit-test contexts

        let frames = desc.frames
        if (frames.length > MAX_GRID_FRAMES) {
            console.warn(`[FrameGrid] ${frames.length} frames exceeds the ${MAX_GRID_FRAMES}-cell cap; laying out the first ${MAX_GRID_FRAMES}`)
            frames = frames.slice(0, MAX_GRID_FRAMES)
        }
        const n = frames.length
        const cols = params.columns >= 1
            ? Math.min(16, Math.round(params.columns))
            : Math.ceil(Math.sqrt(n))
        const rows = Math.ceil(n / cols)

        const aspect = Math.max(1, desc.height) / Math.max(1, desc.width)
        let cellW = Math.max(8, Math.round(params.cellSize || 192))
        let cellH = Math.max(8, Math.round(cellW * aspect))
        const scale = Math.min(1, MAX_SHEET_DIM / (cols * cellW), MAX_SHEET_DIM / (rows * cellH))
        if (scale < 1) {
            cellW = Math.max(8, Math.floor(cellW * scale))
            cellH = Math.max(8, Math.floor(cellH * scale))
        }
        const sheetW = cols * cellW
        const sheetH = rows * cellH

        const sheetId = gpu.createBlankTexture(sheetW, sheetH, 0, 0, 0, 0)
        if (!sheetId) {
            return [{ portId: "out-image", output: { type: "error", message: "Failed to allocate grid texture" } }]
        }

        const materializeCtx = {
            readAsset: (ref: string) => context.readAsset(ref),
            gpu,
        }
        for (let i = 0; i < n; i++) {
            if (context.isCancelled()) {
                gpu.releaseTexture(sheetId)
                return [empty]
            }
            const frame = materializeImageArrayFrame(frames[i], materializeCtx)
            if (!frame) continue // unhydrated + unsaved frame: leave the cell blank
            const needsResize = frame.width !== cellW || frame.height !== cellH
            const resized = needsResize ? gpu.resizeTexture(frame.textureId, cellW, cellH) : ""
            const srcId = resized || frame.textureId
            gpu.blitTexture(sheetId, srcId, (i % cols) * cellW, Math.floor(i / cols) * cellH, 0, 0, cellW, cellH, 0, 1.0)
            if (resized) gpu.releaseTexture(resized)
            releaseMaterializedFrame(frame, gpu)
        }

        const handle = createGPUImageHandle("frameGrid", sheetId, sheetW, sheetH)
        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
