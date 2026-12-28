// What useVideoExport reads at a press, for a rig that mounts it without a
// pipeline: each exporter's composition (JSON, by node id) as its own
// "out-video" output, and a pipeline with nothing left to run.

import type { NodeOutput, UpToDateSource } from "../../src/pipeline"
import type { VideoCompositionDesc } from "../../src/video"

export function videoExportSource(compositions: Map<string, string>): {
    getNodeOutput: (nodeId: string, portId: string) => NodeOutput | null
    pipeline: UpToDateSource
} {
    return {
        getNodeOutput: (nodeId, portId) => {
            const json = portId === "out-video" ? compositions.get(nodeId) : undefined
            return json ? { type: "video", descriptor: JSON.parse(json) as VideoCompositionDesc } : null
        },
        pipeline: { execute: () => {} },
    }
}
