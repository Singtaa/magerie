// The size a generator draws its picture at: its own Width and Height times
// the graph's Working Size (pipeline/workingSize.ts), else, for an Auto size,
// the size the scheduler resolved (`context.outputSize`: the document's, an
// upstream picture's, a video frame's), already scaled. The node's own size
// is read here, not from the scheduler, because a subgraph interior gets no
// size of its own pushed. Native Noise and Gradient do the same
// (ExecutorRegistry.cpp DrawSize); the rounding matches the scheduler's.

import type { ExecutionContext } from "../pipeline"

export function drawSize(
    params: { width?: number | null; height?: number | null },
    context: Pick<ExecutionContext, "outputSize" | "workingScale">,
): { width: number; height: number } {
    const scale = context.workingScale ?? 1
    return {
        width: params.width == null ? context.outputSize.width : scaledLength(params.width, scale),
        height: params.height == null ? context.outputSize.height : scaledLength(params.height, scale),
    }
}

/** A size in pixels at the Working Size: rounded, at least 1 px. 0 or less
 *  stays as it is, an invalid size the node reports. */
function scaledLength(px: number, scale: number): number {
    if (px <= 0 || scale >= 1) return px
    return Math.max(1, Math.round(px * scale))
}
