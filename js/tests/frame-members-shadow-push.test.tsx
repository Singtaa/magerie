// A Frame keeps its members across a history push (hero prep, 5 Oct).
//
// A Frame's `_members` are engine-only: derived from the board's annotations
// and injected when the pipeline pushes its nodes. The history funnel pushes
// graph-model params, which never carry them, so the push that follows a
// document open wiped every Frame's members. Each Frame then rendered as a
// bare fill, and Render Video baked an empty video, until some frame edit
// happened to re-sync it (in the field: until the Frame was scrolled into
// view). The funnel now re-asserts them from a registered provider.

import { describe, describeIf, test, expect, beforeEach } from "./framework"
import { getNodeRegistry } from "../src/nodes"
import { installChildGraphSyncProvider, installFrameMembersShadowProvider, frameMembersByNode, injectFrameMembers } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import { syncGraphToNativeShadow, getRootGraphHandle } from "../src/graph-model"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"

const FRAME_ID = "vf1"

function frameNode(): GraphNode {
    const def = getNodeRegistry().get("vectorFrame")!
    return {
        id: FRAME_ID, type: "vectorFrame", x: 100, y: 100, label: "Disk",
        inputs: def.ports.inputs.map(p => ({ id: `${FRAME_ID}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${FRAME_ID}-${p.id}`, name: p.name, type: p.type })),
        width: 64, height: 64,
        params: { ...(def.getDefaultParams() as unknown as Record<string, unknown>), width: 64, height: 64, pixelRatio: 1, backgroundColor: "transparent" },
    } as unknown as GraphNode
}

/** A red square covering the frame's middle, frame-tagged. */
function memberSquare(): VectorPath {
    const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id: "p1", frameId: FRAME_ID, closed: true,
        anchors: [a(116, 116), a(148, 116), a(148, 148), a(116, 148)],
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
    }
}

function boardGraph(): Graph {
    return { nodes: [frameNode()], connections: [], annotations: { strokes: [], paths: [memberSquare()] } }
}

function nativeMembers(): unknown[] | undefined {
    const n = getRootGraphHandle()?.getNode(FRAME_ID) as { params?: { _members?: unknown[] } } | null
    return n?.params?._members
}

describe("frameMembersByNode", () => {
    test("one entry per Frame from the board's annotations; none without annotations", () => {
        const m = frameMembersByNode(boardGraph())
        expect(m.size).toBe(1)
        expect((m.get(FRAME_ID)!._members as unknown[]).length).toBe(1)
        expect(frameMembersByNode({ nodes: [frameNode()], connections: [] }).size).toBe(0)
    })
})

describe("history push keeps a Frame's members in the native graph", () => {
    beforeEach(() => {
        installChildGraphSyncProvider(); _resetChildGraphsForTests()
        _resetRootGraphHandleForTests()
        installFrameMembersShadowProvider()
    })

    test("a board-graph push (no _members in its params) still lands them", () => {
        expect(syncGraphToNativeShadow(boardGraph())).toBe(true)
        expect(nativeMembers()?.length).toBe(1)
    })

    test("a push that already carries _members keeps its own", () => {
        const g = boardGraph()
        const own = [{ marker: "pipeline-injected" }]
        g.nodes[0] = { ...g.nodes[0], params: { ...(g.nodes[0].params as object), _members: own } } as GraphNode
        expect(syncGraphToNativeShadow(g)).toBe(true)
        expect(JSON.stringify(nativeMembers())).toBe(JSON.stringify(own))
    })
})

describeIf(isGPUAvailable(), "Frame renders its members after a document-open push order", () => {
    beforeEach(() => {
        installChildGraphSyncProvider(); _resetChildGraphsForTests()
        _resetRootGraphHandleForTests()
        installFrameMembersShadowProvider()
    })

    test("pipeline push, then the history push, then execute: the member is in the raster", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const board = boardGraph()
            // The pipeline's push (setPipelineGraph): executable nodes with
            // the members injected.
            const exec = board.nodes.map(n => ({ ...n })) as unknown as ExecutableNode[]
            injectFrameMembers(exec, board.annotations?.paths ?? [])
            engine.setGraph(exec, [])
            // Then the history funnel pushes the board graph, as it does
            // right after a document open.
            expect(syncGraphToNativeShadow(board)).toBe(true)
            await engine.execute()
            const out = engine.getNodeOutput(FRAME_ID, "out-image")
            expect(out?.type).toBe("image")
            if (out?.type !== "image") return
            const rb = magerie.gpu!.readbackTexture((out.handle as { textureId: string }).textureId)!
            const at = (x: number, y: number) => rb.data[(y * rb.width + x) * 4 + 3]
            expect(at(32, 32)).toBe(255)    // inside the red square: painted
            expect(at(4, 4)).toBe(0)        // outside: the None background
        } finally {
            engine.dispose?.()
        }
    })
})
