// A Subgraph with a time-driven node inside animates on Play.
//
// The engine re-runs, on each playback tick, only the nodes it seeds:
// invalidateTimeNodes evicts each seed's own cache entry, because time is
// not in the cache key. A Subgraph wrapper is a node like any other: its
// interior runs (native re-entry) only when the wrapper itself misses the
// cache. So a wrapper counts as a time seed when anything inside it is, at
// any depth, through the one predicate (isTimeSeedNode) that Play and a
// Timeline drop both ask.
//
// Pinned here, through the real engine and the real child-graph shadow:
//   - the control: the same chain flat moves between two ticks
//   - a two-level nested Subgraph (Time > Noise inside) moves the same way
//   - a static Subgraph stays clean on a tick (no wasted re-run)
//   - the predicate and the Timeline drop see the nested Time node
//   - a moving Subgraph that only feeds layer filters sits out a tick, and
//     the layer still moves (#1057); wired, unfiltered or baked inside, it runs

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, wallSleep, missing } from "./framework"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph } from "../src/node-graph"
import { planTimelineDrop } from "../src/node-graph/videoNodeShared"
import { isTimeSeedNode, imageHasTimeDependentFilter } from "../src/nodes"
import { mirrorLayerFilterGraphs } from "../src/app"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"

const portOf = (n: GraphNode, def: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(def))!.id

/** Time > Noise (Y offset) > Invert, flat. `timed: false` leaves Time out. */
function flatChain(timed = true): Graph {
    const time = createGraphNode({ type: "time", id: "time", x: 0, y: 0 })
    const noise = createGraphNode({ type: "noise", id: "noise", x: 200, y: 0, params: { width: 32, height: 32 } })
    const inv = createGraphNode({ type: "invert", id: "inv", x: 600, y: 0 })
    const connections = [
        { id: generateConnectionId(), fromNodeId: "noise", fromPortId: portOf(noise, "out-image", true), toNodeId: "inv", toPortId: portOf(inv, "in-image", false) },
    ]
    if (timed) connections.push({ id: generateConnectionId(), fromNodeId: "time", fromPortId: portOf(time, "out-value", true), toNodeId: "noise", toPortId: portOf(noise, "in-param-offsetY", false) })
    return { nodes: timed ? [time, noise, inv] : [noise, inv], connections }
}

/** The flat chain with Time and Noise grouped twice: Invert reads the
 *  outer wrapper, whose interior holds the inner one. */
function nestedChain(timed = true): { graph: Graph; outer: string; inner: string } {
    const flat = flatChain(timed)
    const first = convertSelectionToSubgraph(flat, new Set(timed ? ["time", "noise"] : ["noise"]))
    if (!first) throw new Error("inner group")
    const second = convertSelectionToSubgraph(first.graph, new Set([first.wrapperId]))
    if (!second) throw new Error("outer group")
    return { graph: second.graph, outer: second.wrapperId, inner: first.wrapperId }
}

interface Api { engine: UsePipelineResult["engine"] }
function Harness({ graph, onReady }: { graph: Graph; onReady: (api: Api) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => toExecutableNodes(graph.nodes), [graph])
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        // Production installs it on useGraphHistory mount: interiors run
        // natively only through the child-graph shadow.
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, graph.connections)
        onReady({ engine: pipe.engine })
    }, [])
    return null
}

async function mount(graph: Graph): Promise<Api["engine"]> {
    let api: Api | null = null
    mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
    flushAll()
    await wallSleep(10)
    if (!api) throw new Error("harness")
    return (api as Api).engine
}

/** Invert's pixels at engine time `t`, as a playback tick leaves them. */
async function pixelsAt(engine: Api["engine"], t: number): Promise<Uint8Array | null> {
    engine.setIsPlaying(true)
    engine.setTime(t)
    engine.invalidateTimeNodes()
    await engine.execute()
    const out = engine.getNodeOutput("inv", "out-image")
    if (!out || out.type !== "image" || !out.handle.isGPU) return null
    return magerie.gpu!.readbackTexture(out.handle.textureId)?.data ?? null
}

function meanDiff(a: Uint8Array, b: Uint8Array): number {
    let sum = 0
    const n = Math.min(a.length, b.length)
    for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i])
    return sum / Math.max(1, n)
}

describe("Subgraph time seeds: a nested Subgraph with Time inside animates on Play", () => {
    test("control: the flat chain moves between two ticks", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const engine = await mount(flatChain())
        await engine.execute()
        const a = await pixelsAt(engine, 0)
        const b = await pixelsAt(engine, 1.5)
        expect(a !== null && b !== null).toBe(true)
        expect(meanDiff(a!, b!) > 4).toBe(true)
        engine.setIsPlaying(false)
    })

    test("two levels deep: the same chain inside nested Subgraphs moves the same way", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph } = nestedChain()
        const engine = await mount(graph)
        await engine.execute()
        const a = await pixelsAt(engine, 0)
        const b = await pixelsAt(engine, 1.5)
        // Liveness: the interior ran and reached Invert.
        expect(a !== null && b !== null).toBe(true)
        const d = meanDiff(a!, b!)
        console.log(`[subgraph-time] nested diff=${d.toFixed(2)}`)
        expect(d > 4).toBe(true)
        engine.setIsPlaying(false)
    })

    test("a static nested Subgraph stays clean on a playback tick", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph, outer } = nestedChain(false)
        const engine = await mount(graph)
        await engine.execute()
        // Liveness: it ran and is clean before the tick.
        expect(engine.getState().nodeStates.get(outer)).toBe("clean")
        expect(engine.getNodeOutput("inv", "out-image")?.type).toBe("image")
        engine.setIsPlaying(true)
        engine.setTime(1.5)
        engine.invalidateTimeNodes()
        expect(engine.getState().nodeStates.get(outer)).toBe("clean")
        expect(engine.getState().nodeStates.get("inv")).toBe("clean")
        engine.setIsPlaying(false)
    })
})

describe("Subgraph time seeds: the predicate and the Timeline drop", () => {
    test("a wrapper is a time seed when anything inside it is, at any depth", () => {
        const timed = nestedChain()
        const still = nestedChain(false)
        const lookup = (g: Graph) => (id: string) => g.nodes.find(n => n.id === id)
        const outerOf = (r: ReturnType<typeof nestedChain>) => r.graph.nodes.find(n => n.id === r.outer)!
        expect(isTimeSeedNode(outerOf(timed), lookup(timed.graph))).toBe(true)
        expect(isTimeSeedNode(outerOf(still), lookup(still.graph))).toBe(false)
    })

    test("its output dropped on a Timeline renders instead of freezing as a still", () => {
        const timed = nestedChain()
        const outer = timed.graph.nodes.find(n => n.id === timed.outer)!
        const out = outer.outputs.find(p => p.type === "image")!.id
        expect(planTimelineDrop(timed.outer, "image", timed.graph.nodes, timed.graph.connections, out)?.kind).toBe("make")
        const still = nestedChain(false)
        expect(planTimelineDrop(still.outer, "image", still.graph.nodes, still.graph.connections)?.kind).toBe("still")
    })
})

/** Time > Noise grouped into a moving Subgraph, and an Image whose one layer
 *  uses it as its filter (a generator filter: no image input). Nothing is
 *  wired from the Subgraph; `wire` is the Invert feed it had. */
function filterOnlyBoard(): { graph: Graph; wrapper: string; wire: Graph["connections"][number]; layers: Array<{ id: string; filterNodeId?: string }> } {
    const grouped = convertSelectionToSubgraph(flatChain(), new Set(["time", "noise"]))
    if (!grouped) throw new Error("group")
    const wire = grouped.graph.connections.find(c => c.fromNodeId === grouped.wrapperId)!
    const img = createGraphNode({ type: "image", id: "img", x: 0, y: 300 })
    const params = img.params as { layers: Array<{ id: string; filterNodeId?: string }>; canvasWidth: number; canvasHeight: number }
    params.layers[0].filterNodeId = grouped.wrapperId
    params.canvasWidth = 32
    params.canvasHeight = 32
    const graph = { nodes: [...grouped.graph.nodes, img], connections: grouped.graph.connections.filter(c => c !== wire) }
    return { graph, wrapper: grouped.wrapperId, wire, layers: params.layers }
}

describe("Subgraph time seeds: a Subgraph that only feeds layer filters (#1057)", () => {
    // The layer runs its filter itself each tick (RunFilterChildGraph: a fresh
    // epoch, the interior evicted after). The wrapper's own board pass ran the
    // same interior a second time on an unwired Source, a picture nothing
    // reads: 2.4 ms of a 16 ms tick on the Hero board.
    test("it sits out a playback tick and the layer still moves; wired (paused too), unfiltered or baked inside, it runs", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph, wrapper, wire, layers } = filterOnlyBoard()
        const engine = await mount(graph)
        // As useGraphPipelineSync does: the filter's interior on the Image,
        // and the Image seeded for its moving filter.
        const byId = new Map(graph.nodes.map(n => [n.id, n]))
        mirrorLayerFilterGraphs("img", layers, id => byId.get(id),
            { get: (n, k) => engine.getNodeInstanceState(n, k), set: (n, k, v) => engine.setNodeInstanceState(n, k, v) }, null)
        const filtered = graph.nodes.filter(n => imageHasTimeDependentFilter(n, id => byId.get(id))).map(n => n.id)
        expect(filtered).toEqual(["img"])
        engine.setFilterTimeDependentNodes(filtered)
        const white = magerie.gpu!.createBlankTexture(32, 32, 1, 1, 1, 1)
        engine.setNodeInstanceState("img", `paintCanvasTextureId:${layers[0].id}`, white)
        const stateOf = (id: string) => engine.getState().nodeStates.get(id)
        const tick = (t: number, inside?: string[]) => {
            engine.setIsPlaying(true)
            engine.setTime(t)
            if (inside) engine.invalidateTimeNodes(inside)
            else engine.invalidateTimeNodes()
        }
        const layerPixels = () => {
            const out = engine.getNodeOutput("img", "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) return null
            return magerie.gpu!.readbackTexture(out.handle.textureId)?.data ?? null
        }
        try {
            await engine.execute()
            // Liveness: the wrapper ran once (the open's pass) and is clean.
            expect(stateOf(wrapper)).toBe("clean")
            tick(0)
            await engine.execute()
            const a = layerPixels()

            tick(1.5)
            expect(`Image after a tick: ${stateOf("img")}`).toBe("Image after a tick: dirty")
            expect(`filter-only wrapper after a tick: ${stateOf(wrapper)}`).toBe("filter-only wrapper after a tick: clean")
            await engine.execute()
            const b = layerPixels()
            expect(a !== null && b !== null).toBe(true)
            const d = meanDiff(a!, b!)
            console.log(`[subgraph-time] filter-only layer diff=${d.toFixed(2)}`)
            expect(d > 4).toBe(true)

            // A bake reading inside it (useVideoRender's `inside` path) keeps it.
            tick(2, [wrapper])
            expect(`baked inside: ${stateOf(wrapper)}`).toBe("baked inside: dirty")
            await engine.execute()

            // Wired: something reads its output, so it runs; unwired again, it sits out.
            engine.addConnection(wire)
            await engine.execute()
            tick(2.5)
            expect(`wired: ${stateOf(wrapper)}`).toBe("wired: dirty")
            await engine.execute()
            engine.removeConnection(wire.id)
            await engine.execute()
            tick(3)
            expect(`unwired again: ${stateOf(wrapper)}`).toBe("unwired again: clean")
            await engine.execute()
            // Its output is 2.5 s old now. Wired while paused, with no tick to
            // come, the new reader still gets a fresh run.
            engine.setIsPlaying(false)
            engine.addConnection(wire)
            expect(`wired while paused: ${stateOf(wrapper)}`).toBe("wired while paused: dirty")
            await engine.execute()
            engine.removeConnection(wire.id)
            await engine.execute()
            // A tick counts it filter-only again, so the layer edit below is
            // what has to drop that count.
            tick(3.2)
            expect(`unwired, playing: ${stateOf(wrapper)}`).toBe("unwired, playing: clean")
            await engine.execute()

            // No layer uses it any more: its board pass is its only run.
            engine.updateNodeParams("img", { layers: layers.map(l => ({ ...l, filterNodeId: undefined })) } as Record<string, unknown>)
            await engine.execute()
            tick(3.5)
            expect(`no filter: ${stateOf(wrapper)}`).toBe("no filter: dirty")
            await engine.execute()
        } finally {
            engine.setIsPlaying(false)
            magerie.gpu!.releaseTexture(white)
        }
    })
})
