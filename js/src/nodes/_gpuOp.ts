// A node's sync GPU core (GPUOpResult) as the executor's port output, so the
// executor and the script API run one path (scriptapi/specs.ts).

import type { PortOutput } from "../pipeline"
import type { GPUOpResult } from "./types"
import { createGPUImageHandle } from "./imageHandles"
import { markTiles } from "./_edges"

/** The image output for a success, an error output for a failure. */
export function gpuOpOutputs(label: string, r: GPUOpResult, portId = "out-image"): PortOutput[] {
    if ("error" in r) return [{ portId, output: { type: "error", message: r.error } }]
    const handle = markTiles(createGPUImageHandle(label, r.textureId, r.width, r.height), r.tiles)
    return [{ portId, output: { type: "image", handle } }]
}
