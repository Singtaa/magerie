// The one rule for every read of a node's output that leaves the board (an
// export, a picture for an agent, read_output): bring the node up to date
// first, so the answer is the board as it stands now, not as it last ran.
// MCP's reads and the Image Exporter's Export Image both call it (#1362).

import type { UpToDateSource } from "./types"

/** Runs the board's pass to its end now, an embedded picture decoded in it
 *  rather than on a worker (a read on the next line has no later to wait
 *  for). Returns the id of the node `nodeId` still waits on (itself, or a
 *  node upstream: a decode, a download, a read being retried), or null
 *  when it is up to date. */
export function bringUpToDate(
    pipeline: UpToDateSource,
    connections: ReadonlyArray<{ fromNodeId: string; toNodeId: string }>,
    nodeId: string,
): string | null {
    pipeline.setBlockingAssetLoads?.(true)
    try {
        void pipeline.execute()
    } finally {
        pipeline.setBlockingAssetLoads?.(false)
    }
    const state = pipeline.getState?.()
    const waiting = new Set<string>([...(state?.executingNodes ?? []), ...(pipeline.getRetryingNodes?.() ?? [])])
    if (waiting.size === 0) return null
    const seen = new Set<string>([nodeId])
    const stack = [nodeId]
    while (stack.length > 0) {
        const id = stack.pop()!
        if (waiting.has(id)) return id
        for (const c of connections) {
            if (c.toNodeId === id && !seen.has(c.fromNodeId)) {
                seen.add(c.fromNodeId)
                stack.push(c.fromNodeId)
            }
        }
    }
    return null
}

/** Why `nodeId`'s read failed for now, while it is being retried: the
 *  message its stand-in carries on any of `ports` ("No file at ...",
 *  #1364), or null when it is not retrying or carries none. */
export function retryReason(
    pipeline: UpToDateSource & { getNodeOutput(nodeId: string, portId?: string): unknown },
    nodeId: string,
    ports: ReadonlyArray<{ id: string }>,
): string | null {
    if (!pipeline.getRetryingNodes?.().includes(nodeId)) return null
    for (const port of ports) {
        const out = pipeline.getNodeOutput(nodeId, port.id) as { type?: string; message?: unknown } | null
        if (out?.type === "error" && typeof out.message === "string" && out.message.length > 0) return out.message
    }
    return null
}
