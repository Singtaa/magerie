// A Subgraph run as a filter passes its run's clock down to a Subgraph
// nested inside it.
//
// A filter run (an Image layer's filter, a clip filter, a freeze bake) can
// give its interior its own time: a clip filter sees the clip's clock, so
// trims and speed behave like footage. A Subgraph nested inside the filter
// runs its own interior in a child run of its own, which must see the same
// clock. Pinned through the real engine and the real child-graph shadow,
// each beside the same chain one level deep as the control: Time > Noise
// (Time drives the noise offset) run as a filter at two clip times gives two
// pictures, and so does the same chain grouped one level deeper.

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, wallSleep, missing } from "./framework"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph, getChildGraphId } from "../src/node-graph"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

/** Time > Noise > Invert with Time and Noise grouped into Subgraph `filter`;
 *  `nested` groups that Subgraph once more, so the filter's interior holds a
 *  Subgraph holding Time and Noise. */
function filterChain(nested: boolean): { graph: Graph; filterId: string } {
    const time = createGraphNode({ type: "time", id: "time", x: 0, y: 0 })
    const noise = createGraphNode({ type: "noise", id: "noise", x: 200, y: 0, params: { width: 32, height: 32 } })
    const inv = createGraphNode({ type: "invert", id: "inv", x: 400, y: 0 })
    const flat: Graph = {
        nodes: [time, noise, inv],
        connections: [
            { id: generateConnectionId(), fromNodeId: "time", fromPortId: portOf(time, "out-value", true), toNodeId: "noise", toPortId: portOf(noise, "in-param-offsetY", false) },
            { id: generateConnectionId(), fromNodeId: "noise", fromPortId: portOf(noise, "out-image", true), toNodeId: "inv", toPortId: portOf(inv, "in-image", false) },
        ],
    }
    const first = convertSelectionToSubgraph(flat, new Set(["time", "noise"]))
    if (!first) throw new Error("group")
    if (!nested) return { graph: first.graph, filterId: first.wrapperId }
    const second = convertSelectionToSubgraph(first.graph, new Set([first.wrapperId]))
    if (!second) throw new Error("outer group")
    return { graph: second.graph, filterId: second.wrapperId }
}

interface Api { engine: UsePipelineResult["engine"] }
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
        onReady({ engine: pipe.engine })
    }, [])
    return null
}

/** Mean absolute difference between two pictures. */
function meanDiff(a: Uint8Array, b: Uint8Array): number {
    let sum = 0
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
    return sum / Math.max(1, a.length)
}

/** The filter run at clip time `t`, twice: the first call comes straight
 *  after a board pass (the board's clock at 0) has run the same interior. */
async function firstAndSecondCall(nested: boolean, t: number): Promise<number | string> {
    const { graph, filterId } = filterChain(nested)
    let api: Api | null = null
    mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
    flushAll()
    await wallSleep(10)
    const engine = (api as Api | null)?.engine
    if (!engine) throw new Error("harness")
    await engine.execute()
    const childGraphId = getChildGraphId(filterId)
    if (!childGraphId) return "no child graph"
    const at = (): Uint8Array | string => {
        const tex = engine.runFilterGraph(childGraphId, "", 32, 32, t)
        if (!tex) return "no output"
        const data = magerie.gpu!.readbackTexture(tex)?.data
        magerie.gpu!.releaseTexture(tex)
        return data ?? "no pixels"
    }
    const first = at()
    const second = at()
    if (typeof first === "string") return first
    if (typeof second === "string") return second
    return meanDiff(first, second)
}

/** Mean absolute difference between the filter's output at clip times 0 and
 *  1.5 s, the board's own clock held at 0. */
async function clipTimeDiff(nested: boolean): Promise<number | string> {
    const { graph, filterId } = filterChain(nested)
    let api: Api | null = null
    mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
    flushAll()
    await wallSleep(10)
    const engine = (api as Api | null)?.engine
    if (!engine) throw new Error("harness")
    await engine.execute()
    const childGraphId = getChildGraphId(filterId)
    if (!childGraphId) return "no child graph"
    const at = (t: number): Uint8Array | string => {
        const tex = engine.runFilterGraph(childGraphId, "", 32, 32, t)
        if (!tex) return `no output at t=${t}`
        const data = magerie.gpu!.readbackTexture(tex)?.data
        magerie.gpu!.releaseTexture(tex)
        return data ?? `no pixels at t=${t}`
    }
    const a = at(0)
    const b = at(1.5)
    if (typeof a === "string") return a
    if (typeof b === "string") return b
    let sum = 0
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
    return sum / Math.max(1, a.length)
}

describe("a filter run's clock reaches a nested Subgraph", () => {
    test("control: one level deep, two clip times give two pictures", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const d = await clipTimeDiff(false)
        expect(typeof d === "number" && d > 4 ? "differ" : `same (${d})`).toBe("differ")
    })

    test("one level deep: the first call after a board pass sees the clip's time, not the board's", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const d = await firstAndSecondCall(false, 1.5)
        expect(typeof d === "number" && d === 0 ? "the same picture" : `differ (${d})`).toBe("the same picture")
    })

    test("two levels deep: the first call after a board pass sees the clip's time, not the board's", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const d = await firstAndSecondCall(true, 1.5)
        expect(typeof d === "number" && d === 0 ? "the same picture" : `differ (${d})`).toBe("the same picture")
    })

    test("two levels deep, two clip times give two pictures too", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const d = await clipTimeDiff(true)
        expect(typeof d === "number" && d > 4 ? "differ" : `same (${d})`).toBe("differ")
    })
})
