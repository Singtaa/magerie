// An Auto-sized node downstream of a picture takes the picture's size: the
// Image node declares its canvas (canvasWidth x canvasHeight) as its output
// size, which the upstream walk (resolveExplicitSizeFromGraph) reads.

import { describe, describeIf, test, expect } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import { resolveExplicitSizeFromGraph } from "../src/pipeline/nativePipelineHelpers"
import type { ExplicitSizeGraph } from "../src/pipeline/nativePipelineHelpers"
import { getNodeRegistry } from "../src/nodes"
import { createGraphNode, syncCodeNodeManifest } from "../src/node-graph"
import { parseSLForSync } from "../src/nodes/generators/sl"
import type { Connection, GraphNode } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"

const RAIN = `texture2D photo;

float4 main() {
    return tex2D(photo, uv);
}
`

/** Street (Image, canvas 300x169) -> Grade (HSL Adjust) -> Rain (Shader,
 *  Auto size), wired the way the board wires them. */
function chain(): { nodes: GraphNode[]; connections: Connection[] } {
    const street = createGraphNode({ type: "image", id: "street", x: 0, y: 0 })
    street.params = { ...(street.params as object), canvasWidth: 300, canvasHeight: 169 } as never
    const grade = createGraphNode({ type: "hslAdjust", id: "grade", x: 300, y: 0 })
    const rain = createGraphNode({ type: "sl", id: "rain", x: 600, y: 0, params: { code: RAIN } })
    const connections: Connection[] = [
        { id: "c1", fromNodeId: "street", fromPortId: "street-out-image", toNodeId: "grade", toPortId: "grade-in-image" },
    ]
    const synced = syncCodeNodeManifest([street, grade, rain], connections, "rain", parseSLForSync)
    const photoPort = synced.nodes.find(n => n.id === "rain")!.inputs.find(p => p.type === "image")!
    return {
        nodes: synced.nodes,
        connections: [
            ...synced.connections,
            { id: "c2", fromNodeId: "grade", fromPortId: "grade-out-image", toNodeId: "rain", toPortId: photoPort.id },
        ],
    }
}

/** The walk's view of a board: the real node definitions, the board's wires. */
function sizeGraph(nodes: GraphNode[], connections: Connection[]): ExplicitSizeGraph {
    const registry = getNodeRegistry()
    const byTarget = new Map<string, Connection[]>()
    for (const c of connections) byTarget.set(c.toNodeId, [...(byTarget.get(c.toNodeId) ?? []), c])
    return {
        resolvedSizes: new Map(),
        getDefinition: t => registry.get(t as never),
        connectionsByTarget: byTarget,
        nodeMap: new Map(nodes.map(n => [n.id, { id: n.id, type: n.type, params: n.params ?? {} }])),
    }
}

describe("Auto size follows the picture upstream", () => {
    test("the size walk finds the Image node's canvas through a filter", () => {
        const { nodes, connections } = chain()
        const rain = nodes.find(n => n.id === "rain")!
        const params = (rain.params ?? {}) as Record<string, unknown>
        expect(params.width ?? null).toBe(null)   // liveness: Auto
        expect(resolveExplicitSizeFromGraph(sizeGraph(nodes, connections), { id: rain.id, type: rain.type, params })).toEqual({ width: 300, height: 169 })
    })

    test("a lone Auto Shader still takes the document default (no size to inherit)", () => {
        const rain = createGraphNode({ type: "sl", id: "rain", x: 0, y: 0, params: { code: RAIN } })
        expect(resolveExplicitSizeFromGraph(sizeGraph([rain], []), { id: rain.id, type: rain.type, params: rain.params ?? {} })).toBe(null)
    })
})

describeIf(isGPUAvailable(), "Auto size follows the picture: through the pipeline", () => {
    test("Street -> Grade -> Rain (Auto) renders at the street's size, not a square", async () => {
        const { nodes, connections } = chain()
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setGraph(nodes as unknown as ExecutableNode[], connections)
            await engine.execute()
            const out = engine.getNodeOutput("rain", "rain-out-image") ?? engine.getNodeOutput("rain", "out-image")
            const size = out && out.type === "image" ? `${out.handle.width}x${out.handle.height}` : `no image (${out?.type ?? "null"})`
            expect(`Rain output ${size}`).toBe("Rain output 300x169")
        } finally {
            engine.dispose()
        }
    })
})
