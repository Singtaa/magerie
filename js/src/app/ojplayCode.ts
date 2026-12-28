// "Copy as OJPlay Code" on the board's menu and the Image Exporter's
// "Picture + OJPlay code": the board (or a selection and what feeds it) as one
// OJPlay `tex` module, written from the run the board shows (emitOJPlay in
// nodes/scriptapi, whose header has OJPlay's contract).
// Edges Auto, wired params and the canvas come from the pipeline's outputs.

import { emitOJPlay, type EmitOJPlayResult } from "../nodes"
import type { Graph } from "../graph-model"
import type { NodeOutput } from "../pipeline"

export interface OJPlayCodeSource {
    graph: Graph
    /** The document's name without .mage ("Untitled" for a new one). */
    documentName: string
    /** The pipeline's cached output of a node's port (usePipeline). */
    getNodeOutput: (nodeId: string, portId: string) => NodeOutput | null
}

/** Board wires carry the node id as a prefix; the emitter and outputs take it bare. */
function bare(nodeId: string, portId: string): string {
    return portId.startsWith(`${nodeId}-`) ? portId.slice(nodeId.length + 1) : portId
}

/** tex.canvas's size: the size most image outputs in scope have, else 1024. */
function canvasOf(src: OJPlayCodeSource, scope: ReadonlySet<string> | null): { width: number; height: number } {
    const counts = new Map<string, { width: number; height: number; n: number }>()
    for (const n of src.graph.nodes) {
        if (scope && !scope.has(n.id)) continue
        const o = src.getNodeOutput(n.id, "out-image")
        if (o?.type !== "image") continue
        const key = `${o.handle.width}x${o.handle.height}`
        const c = counts.get(key) ?? { width: o.handle.width, height: o.handle.height, n: 0 }
        c.n++
        counts.set(key, c)
    }
    let best: { width: number; height: number; n: number } | undefined
    for (const c of counts.values()) if (!best || c.n > best.n) best = c
    return best ? { width: best.width, height: best.height } : { width: 1024, height: 1024 }
}

/** Everything upstream of `ids`, them included. */
function upstreamOf(graph: Graph, ids: readonly string[]): Set<string> {
    const out = new Set(ids)
    const stack = [...ids]
    while (stack.length > 0) {
        const id = stack.pop()!
        for (const c of graph.connections) {
            if (c.toNodeId === id && !out.has(c.fromNodeId)) {
                out.add(c.fromNodeId)
                stack.push(c.fromNodeId)
            }
        }
    }
    return out
}

/** `selection` absent: the whole board. */
export function ojplayCodeFor(src: OJPlayCodeSource, selection?: readonly string[]): EmitOJPlayResult {
    const { graph } = src
    return emitOJPlay({
        nodes: graph.nodes.map(n => ({ id: n.id, type: n.type, label: n.label ?? "", params: n.params as Record<string, unknown> | undefined })),
        connections: graph.connections,
        selection,
        sourceName: `${src.documentName}.mage`,
        canvas: canvasOf(src, selection ? upstreamOf(graph, selection) : null),
        outputTiles: (nodeId, portId) => {
            const o = src.getNodeOutput(nodeId, portId)
            return o?.type === "image" ? o.handle.tiles === true : undefined
        },
        wiredValue: (nodeId, portId) => {
            const c = graph.connections.find(k => k.toNodeId === nodeId && bare(nodeId, k.toPortId) === portId)
            if (!c) return undefined
            const o = src.getNodeOutput(c.fromNodeId, bare(c.fromNodeId, c.fromPortId))
            return o && "value" in o ? (o as { value: unknown }).value : undefined
        },
    })
}

/** The code file beside a picture: textures/rock.png -> textures/rock.ts. */
export function ojplayCodePath(picturePath: string): string {
    const slash = Math.max(picturePath.lastIndexOf("/"), picturePath.lastIndexOf("\\"))
    const dot = picturePath.lastIndexOf(".")
    return `${dot > slash ? picturePath.slice(0, dot) : picturePath}.ts`
}
