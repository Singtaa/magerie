// A node that fails inside a Subgraph shows on the Subgraph (#882).
//
// An interior node runs under its own id, which no board level shows, and the
// wrapper used to settle Clean whatever its inside did, so a failure inside
// showed nowhere and everything after the Subgraph kept a stale picture with
// no sign. The wrapper now goes Errored with the inner node's message, and a
// failing pass caches nothing, so the next pass runs the inside again.
// Pinned through the real engine and the real child-graph shadow.

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, wallSleep } from "./framework"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult, PortOutput, ExecutionContext } from "../src/pipeline"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph } from "../src/node-graph"
import { nodeRegistry } from "../src/nodes"
import { passThroughGPUHandle } from "../src/nodes/imageHandles"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"

const FAILS = "test:fails-inside"
const MESSAGE = "Radius must be at least 1"

// A filter that throws while its Fail switch is on, the way an executor that
// hits a bad value does.
nodeRegistry.register({
    type: FAILS,
    displayName: "Fails",
    description: "Throws while Fail is on",
    category: "FILTERS",
    // A test fixture: registered at import, so it is in every shard's
    // registry; internal keeps it out of the menu other files test.
    internal: true,
    ports: { inputs: [{ id: "in-image", name: "Input", type: "image" }], outputs: [{ id: "out-image", name: "Output", type: "image" }] },
    parameters: { fail: { type: "checkbox", label: "Fail", description: "Throw", default: false } },
    getDefaultParams: () => ({ fail: false }),
    execute: async (params: { fail?: boolean }, context: ExecutionContext): Promise<PortOutput[]> => {
        if (params.fail) throw new Error(MESSAGE)
        const input = context.getInput("in-image")
        if (!input || input.type !== "image" || !input.handle.isGPU || !context.gpu) {
            return [{ portId: "out-image", output: { type: "error", message: "Missing image input" } }]
        }
        return [{ portId: "out-image", output: { type: "image", handle: passThroughGPUHandle("fails-inside", input.handle, context.gpu) } }]
    },
} as never)

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

/** Noise > [S: Fails] > Invert. With `nested`, Fails sits one Subgraph
 *  deeper (S > T > Fails). */
function board(nested: boolean): { graph: Graph; sub: string } {
    const noise = createGraphNode({ type: "noise", id: "noise", x: 0, y: 0, params: { width: 32, height: 32 } })
    const fails = createGraphNode({ type: FAILS as never, id: "fails", x: 300, y: 0, label: "Fails" })
    const after = createGraphNode({ type: "invert", id: "after", x: 600, y: 0 })
    const flat: Graph = {
        nodes: [noise, fails, after],
        connections: [
            { id: generateConnectionId(), fromNodeId: "noise", fromPortId: portOf(noise, "out-image", true), toNodeId: "fails", toPortId: portOf(fails, "in-image", false) },
            { id: generateConnectionId(), fromNodeId: "fails", fromPortId: portOf(fails, "out-image", true), toNodeId: "after", toPortId: portOf(after, "in-image", false) },
        ],
    }
    let grouped = convertSelectionToSubgraph(flat, new Set(["fails"]))
    if (!grouped) throw new Error("group")
    if (nested) {
        grouped = convertSelectionToSubgraph(grouped.graph, new Set([grouped.wrapperId]))
        if (!grouped) throw new Error("outer group")
    }
    return { graph: grouped.graph, sub: grouped.wrapperId }
}

type Sidecar = { nodes: Array<{ type: string; params?: Record<string, unknown>; subgraph?: Sidecar }> }

/** The graph with Fails' switch set, at whatever depth it sits. */
function withFail(graph: Graph, fail: boolean): { nodes: GraphNode[]; edited: number } {
    let edited = 0
    const visit = (sg: Sidecar): Sidecar => ({
        ...sg,
        nodes: sg.nodes.map(i => {
            if (i.subgraph) return { ...i, subgraph: visit(i.subgraph) }
            if (i.type !== FAILS) return i
            edited++
            return { ...i, params: { ...i.params, fail } }
        }),
    })
    const nodes = graph.nodes.map(n => n.subgraph ? { ...n, subgraph: visit(n.subgraph as unknown as Sidecar) as never } : n)
    return { nodes, edited }
}

interface Api { pipe: UsePipelineResult }
function Harness({ graph, onReady }: { graph: Graph; onReady: (api: Api) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => toExecutableNodes(graph.nodes), [graph])
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        // Interiors run natively only through the child-graph shadow.
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, graph.connections)
        onReady({ pipe })
    }, [])
    return null
}

async function mount(graph: Graph): Promise<UsePipelineResult> {
    let api: Api | null = null
    mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
    flushAll()
    await wallSleep(10)
    if (!api) throw new Error("harness")
    const { pipe } = api as Api
    await pipe.engine.execute()
    return pipe
}

/** Push the graph with Fails' switch set, as leaving a Subgraph does, and run. */
async function setFail(pipe: UsePipelineResult, graph: Graph, fail: boolean): Promise<void> {
    const { nodes, edited } = withFail(graph, fail)
    expect(edited).toBe(1)
    pipe.setGraph(toExecutableNodes(nodes), graph.connections)
    await pipe.engine.execute()
}

/** What the root board's engine state says about the Subgraph. */
function wrapperError(pipe: UsePipelineResult, sub: string): string {
    return pipe.engine.getState().errors.get(sub) ?? "none"
}

describe("a node failing inside a Subgraph (#882)", () => {
    for (const nested of [false, true]) {
        test(`${nested ? "two levels deep" : "one level deep"}: the Subgraph shows the inner message, and clears when the inside runs again`, async () => {
            const { graph, sub } = board(nested)
            const pipe = await mount(graph)
            // Liveness: the board ran, and nothing has failed yet.
            expect(wrapperError(pipe, sub)).toBe("none")
            expect(pipe.engine.getNodeOutput("after", "after-out-image")?.type).toBe("image")

            await setFail(pipe, graph, true)
            const message = wrapperError(pipe, sub)
            expect(message.includes(MESSAGE) ? "the inner message" : message).toBe("the inner message")
            expect(message.startsWith("Fails: ") ? "names the node" : message).toBe("names the node")

            await setFail(pipe, graph, false)
            expect(wrapperError(pipe, sub)).toBe("none")
        })
    }

    // A failing pass that cached the wrapper's outputs would make the next
    // pass with the same inside a hit, settled Clean with no error.
    test("failing again with the same inside shows the error again", async () => {
        const { graph, sub } = board(false)
        const pipe = await mount(graph)
        await setFail(pipe, graph, true)
        // Liveness: the first failure shows.
        expect(wrapperError(pipe, sub).includes(MESSAGE)).toBe(true)
        await setFail(pipe, graph, false)
        expect(wrapperError(pipe, sub)).toBe("none")
        await setFail(pipe, graph, true)
        expect(wrapperError(pipe, sub).includes(MESSAGE) ? "shows" : "no error on the second failure").toBe("shows")
    })
})
