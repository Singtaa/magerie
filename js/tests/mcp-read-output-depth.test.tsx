// MCP read_output for a node on any level (#894 sweep).
//
// The graph resource lists every level (magerie://window/{id}/graph/{sub}),
// but the pipeline's root is the level the person is viewing. read_output
// asked that root alone, so a node inside a Subgraph read back null ("hasn't
// executed yet") although the board's pass had run it, and so did a board
// node while the person was inside a Subgraph, with no word of why.
//
// Production wiring: the App's own useGraphPipelineSync pushes the level
// shown, and the MCP context reads through createMCPPipelineRefs.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, skip, beforeEach, mountTestHarness, flushAll, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import { createGraphNode, convertSelectionToSubgraph, loadSubgraphInternalGraph } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { createMCPContext, createMCPPipelineRefs } from "../src/mcp"
import type { OutputSnapshot } from "../src/mcp"
import { generateConnectionId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { MCPAppRefs } from "../src/mcp/types"

/** Pushes `shown` as the pipeline's root, as an open (or entering) does. */
function Harness({ shown, onReady }: { shown: Graph; onReady: (pipe: UsePipelineResult) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>(shown)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes(shown.nodes), shown.connections)
        onReady(pipe)
    })
    return <View testID="mcp-depth-harness" style={{ width: 4, height: 4 }} />
}

const portOf = (n: GraphNode, id: string, out: boolean) =>
    (out ? n.outputs : n.inputs).find(p => p.id.endsWith(id))!.id

/** Root: a Subgraph holding src (an Image), exported out to sink. */
function board(): { root: Graph; wrapperId: string } {
    const src = createGraphNode({ type: "image", id: "src", x: 0, y: 0, params: { canvasWidth: 48, canvasHeight: 32 } })
    const sink = createGraphNode({ type: "image", id: "sink", x: 400, y: 0 })
    const flat: Graph = {
        nodes: [src, sink],
        connections: [{ id: generateConnectionId(), fromNodeId: "src", fromPortId: portOf(src, "out-image", true), toNodeId: "sink", toPortId: portOf(sink, "in-image", false) }],
    }
    const g = convertSelectionToSubgraph(flat, new Set(["src"]))
    if (!g) throw new Error("group")
    return { root: g.graph, wrapperId: g.wrapperId }
}

/** The level entering builds (useSubgraphNavigation.enterSubgraph). */
function insideOf(root: Graph, wrapperId: string): Graph {
    return loadSubgraphInternalGraph(root.nodes.find(n => n.id === wrapperId)!)
}

/** The MCP context the App builds, over the level `shown` at `userPath`. */
function context(pipe: UsePipelineResult, root: Graph, shown: Graph, userPath: string[]) {
    const refs: MCPAppRefs = {
        getGraph: () => shown,
        getRootGraph: () => root,
        getUserGraphPath: () => userPath,
        getDocumentName: () => "depth.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: createMCPPipelineRefs(pipe.engine, (n, p) => pipe.engine.getNodeOutput(n, p), () => { void pipe.engine.execute() }),
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
    return createMCPContext(refs)
}

function read(ctx: ReturnType<typeof createMCPContext>, nodeId: string): OutputSnapshot | null {
    const out = ctx.getNodeOutput("main", nodeId, undefined, 0)
    if (out instanceof Promise) throw new Error("async")
    return out
}

const shape = (o: OutputSnapshot | null) =>
    o === null ? "null" : o.type === "image" ? `image ${o.image?.width}x${o.image?.height}` : `${o.type}${o.error ? `: ${o.error}` : ""}`

async function mount(shown: Graph): Promise<UsePipelineResult> {
    let pipe: UsePipelineResult | null = null
    mountTestHarness(<Harness shown={shown} onReady={(p) => { pipe = p }} />)
    flushAll()
    if (!pipe) throw new Error("harness")
    await (pipe as UsePipelineResult).engine.execute()
    flushAll()
    return pipe
}

describe("MCP read_output reads a node on any level", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
        _resetChildGraphsForTests()
    })

    test("on the board: a board node, and a node inside a Subgraph nobody entered", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { root } = board()
        const pipe = await mount(root)
        const ctx = context(pipe, root, root, [])
        // Liveness: the board's pass ran the inside (its picture reached sink).
        expect(`sink ${shape(read(ctx, "sink"))}, src ${shape(read(ctx, "src"))}`).toBe("sink image 48x32, src image 48x32")
    })

    test("inside the Subgraph: its node reads, and a board node says why it has nothing", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { root, wrapperId } = board()
        const inside = insideOf(root, wrapperId)
        const pipe = await mount(inside)
        const ctx = context(pipe, root, inside, [wrapperId])
        expect(shape(read(ctx, "src"))).toBe("image 48x32")
        const sink = read(ctx, "sink")
        expect(sink?.type ?? "null").toBe("error")
        expect(/inside/.test(sink?.error ?? "") ? "says why" : `says: ${sink?.error}`).toBe("says why")
    })
})
