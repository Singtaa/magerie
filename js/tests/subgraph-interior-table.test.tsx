// The interior table (#874): a Subgraph interior node's output as the board's
// own pass made it, read by the wrapper path from the root board.
//
// Interior entries cache under bare interior ids that every run of a child
// graph shares (the source and its instances, a filter run), so reading one
// by bare id can give another run's frame. The table keeps one row set per
// board path, each row with its own retain, written only by the board pass.
// Pinned through the real engine and the real child-graph shadow: Invert
// grouped into Subgraph S, fed by Noise A; an instance I of S fed by Noise B.

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, wallSleep, missing } from "./framework"
import { usePipeline, toExecutableNodes, isGPUAvailable, syncInstanceSharedState } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph, getChildGraphId, subgraphToRuntimeGraph } from "../src/node-graph"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

interface Board { graph: Graph; sub: string; inst: string; inner: string }

/** Noise A > [S: Invert] > Invert and Noise B > [I: instance of S]. The
 *  Invert outside is what makes grouping export S's output. With `nested`,
 *  S's Invert sits one Subgraph deeper (S > T > Invert). */
function board(nested = false): Board {
    const a = createGraphNode({ type: "noise", id: "noiseA", x: 0, y: 0, params: { width: 32, height: 32, seed: 1 } })
    const b = createGraphNode({ type: "noise", id: "noiseB", x: 0, y: 300, params: { width: 32, height: 32, seed: 2 } })
    const inv = createGraphNode({ type: "invert", id: "inner", x: 300, y: 0 })
    const after = createGraphNode({ type: "invert", id: "after", x: 600, y: 0 })
    const flat: Graph = {
        nodes: [a, b, inv, after],
        connections: [
            { id: generateConnectionId(), fromNodeId: "noiseA", fromPortId: portOf(a, "out-image", true), toNodeId: "inner", toPortId: portOf(inv, "in-image", false) },
            { id: generateConnectionId(), fromNodeId: "inner", fromPortId: portOf(inv, "out-image", true), toNodeId: "after", toPortId: portOf(after, "in-image", false) },
        ],
    }
    let grouped = convertSelectionToSubgraph(flat, new Set(["inner"]))
    if (!grouped) throw new Error("group")
    if (nested) {
        grouped = convertSelectionToSubgraph(grouped.graph, new Set([grouped.wrapperId]))
        if (!grouped) throw new Error("outer group")
    }
    const sub = grouped.graph.nodes.find(n => n.id === grouped!.wrapperId)!
    const inst = createGraphNode({ type: "subgraph", x: 300, y: 300, label: sub.label, params: sub.params ? { ...sub.params } : undefined })
    inst.instanceOf = sub.id
    const instIn = inst.inputs.find(p => p.type === "image")
    if (!instIn) throw new Error("instance has no image input")
    return {
        graph: {
            nodes: [...grouped.graph.nodes, inst],
            connections: [...grouped.graph.connections, { id: generateConnectionId(), fromNodeId: "noiseB", fromPortId: portOf(b, "out-image", true), toNodeId: inst.id, toPortId: instIn.id }],
        },
        sub: sub.id, inst: inst.id, inner: "inner",
    }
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
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        onReady({ pipe })
    }, [])
    return null
}

async function mount(b: Board): Promise<UsePipelineResult> {
    let api: Api | null = null
    mountTestHarness(<Harness graph={b.graph} onReady={(a) => { api = a }} />)
    flushAll()
    await wallSleep(10)
    if (!api) throw new Error("harness")
    const { pipe } = api as Api
    await pipe.engine.execute()
    return pipe
}

function bytes(out: ReturnType<UsePipelineResult["engine"]["getNodeOutput"]>): string | null {
    if (!out || out.type !== "image" || !out.handle.isGPU) return null
    const data = magerie.gpu!.readbackTexture(out.handle.textureId)?.data
    return data ? JSON.stringify(Array.from(data)) : null
}

/** A wrapper's own picture, through its exported output port. */
function wrapperPicture(pipe: UsePipelineResult, b: Board, wrapperId: string): string | null {
    const node = b.graph.nodes.find(n => n.id === wrapperId)!
    const out = node.outputs.find(p => p.type === "image")!
    return bytes(pipe.engine.getNodeOutput(wrapperId, out.id))
}

/** A named check: a failure says which one. */
function holds(label: string, ok: boolean): void {
    expect(`${label}: ${ok}`).toBe(`${label}: true`)
}

describe("the interior table (#874)", () => {
    test("a board pass writes each wrapper's rows; an instance has its own", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const b = board()
        const pipe = await mount(b)
        const fromSource = bytes(pipe.engine.getInteriorOutput([b.sub], b.inner, "out-image"))
        const fromInstance = bytes(pipe.engine.getInteriorOutput([b.inst], b.inner, "out-image"))
        holds("the source's row is its own picture", fromSource !== null && fromSource === wrapperPicture(pipe, b, b.sub))
        holds("the instance's row is its own picture", fromInstance !== null && fromInstance === wrapperPicture(pipe, b, b.inst))
        // Liveness: two inputs, two pictures, so the rows can't be one.
        holds("the two rows differ", fromSource !== fromInstance)
        // A wire names the port with its node-id prefix: the same row.
        holds("a wire's port id reads the row", bytes(pipe.engine.getInteriorOutput([b.sub], b.inner, `${b.inner}-out-image`)) === fromSource)
    })

    test("a nested Subgraph's rows live under its full path", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const b = board(true)
        const pipe = await mount(b)
        const sub = b.graph.nodes.find(n => n.id === b.sub)!
        const t = ((sub.subgraph as { nodes: Array<{ id: string; type: string }> }).nodes).find(n => n.type === "subgraph")
        if (!t) throw new Error("no nested Subgraph")
        const row = bytes(pipe.engine.getInteriorOutput([b.sub, t.id], b.inner, "out-image"))
        holds("the nested row is the board's picture", row !== null && row === wrapperPicture(pipe, b, b.sub))
        holds("the instance's nested row is its own", bytes(pipe.engine.getInteriorOutput([b.inst, t.id], b.inner, "out-image")) === wrapperPicture(pipe, b, b.inst))
        // The path names the level: the Invert is not in S's own interior.
        expect(pipe.engine.getInteriorOutput([b.sub], b.inner, "out-image")).toBe(null)
    })

    test("a filter run writes no rows", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const b = board()
        const pipe = await mount(b)
        const before = bytes(pipe.engine.getInteriorOutput([b.sub], b.inner, "out-image"))
        const stats = pipe.engine.getInteriorTableStats()
        const childGraphId = getChildGraphId(b.sub)
        if (!childGraphId) throw new Error("no child graph")
        // Noise B's picture through S's inside, as an Image layer's filter.
        const bOut = pipe.engine.getNodeOutput("noiseB", "out-image")
        if (!bOut || bOut.type !== "image" || !bOut.handle.isGPU) throw new Error("no Noise B picture")
        const filtered = pipe.engine.runFilterGraph(childGraphId, bOut.handle.textureId, 32, 32)
        // Liveness: the filter ran, on another input.
        holds("the filter ran", !!filtered)
        if (filtered) magerie.gpu!.releaseTexture(filtered)
        expect(JSON.stringify(pipe.engine.getInteriorTableStats())).toBe(JSON.stringify(stats))
        holds("the source's row is still the board's", bytes(pipe.engine.getInteriorOutput([b.sub], b.inner, "out-image")) === before)
    })

    test("an A-B toggle upstream: the row follows the board back to A", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const b = board()
        const pipe = await mount(b)
        const rowA = bytes(pipe.engine.getInteriorOutput([b.sub], b.inner, "out-image"))
        pipe.engine.updateNodeParams("noiseA", { seed: 5 } as never)
        await pipe.engine.execute()
        const rowB = bytes(pipe.engine.getInteriorOutput([b.sub], b.inner, "out-image"))
        // Liveness: B is another picture.
        holds("B's row is B's picture", rowB !== null && rowB !== rowA && rowB === wrapperPicture(pipe, b, b.sub))
        // Back to A: the wrapper's A entry is still cached.
        pipe.engine.updateNodeParams("noiseA", { seed: 1 } as never)
        await pipe.engine.execute()
        holds("the board is back on A", wrapperPicture(pipe, b, b.sub) === rowA)
        holds("the row is back on A", bytes(pipe.engine.getInteriorOutput([b.sub], b.inner, "out-image")) === rowA)
    })

    // A replaced row's retain is released: the same passes, cycle after
    // cycle, end on the same number of live textures. Each pass replaces the
    // instance's row; a replace that kept the old retain would add a texture
    // per pass, every cycle. The first cycle warms up.
    test("replaced rows let their textures go: cycles of passes hold steady", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const b = board()
        const pipe = await mount(b)
        const counts: number[] = []
        for (let cycle = 0; cycle < 3; cycle++) {
            const ids = new Set<string>()
            for (const seed of [21, 22, 23]) {
                pipe.engine.updateNodeParams("noiseB", { seed } as never)
                await pipe.engine.execute()
                const out = pipe.engine.getInteriorOutput([b.inst], b.inner, "out-image")
                if (out && out.type === "image" && out.handle.isGPU) ids.add(out.handle.textureId)
            }
            // Liveness: each pass wrote a new row.
            expect(ids.size).toBe(3)
            pipe.engine.clearCache()
            // A cleared cache leaves no rows behind.
            expect(JSON.stringify(pipe.engine.getInteriorTableStats())).toBe(JSON.stringify({ paths: 0, retainedTextures: 0 }))
            pipe.engine.updateNodeParams("noiseB", { seed: 2 } as never)
            await pipe.engine.execute()
            counts.push(magerie.gpu!.getTextureCount())
        }
        expect(`after cycles 2 and 3: ${counts[1]}, ${counts[2]}`).toBe(`after cycles 2 and 3: ${counts[1]}, ${counts[1]}`)
    })

    test("rows hold no more than one set per path, and a delete releases them", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const b = board()
        const pipe = await mount(b)
        const start = pipe.engine.getInteriorTableStats()
        // Liveness: both wrappers have rows.
        expect(start.paths).toBe(2)
        holds("the rows retain textures", start.retainedTextures > 0)
        for (const seed of [11, 12, 13, 14]) {
            pipe.engine.updateNodeParams("noiseA", { seed } as never)
            await pipe.engine.execute()
        }
        expect(JSON.stringify(pipe.engine.getInteriorTableStats())).toBe(JSON.stringify(start))
        // Delete the instance, then the source.
        const withoutInstance = b.graph.nodes.filter(n => n.id !== b.inst)
        pipe.setGraph(toExecutableNodes(withoutInstance), b.graph.connections.filter(c => c.toNodeId !== b.inst))
        await pipe.engine.execute()
        expect(pipe.engine.getInteriorTableStats().paths).toBe(1)
        expect(pipe.engine.getInteriorOutput([b.inst], b.inner, "out-image")).toBe(null)
        const withoutEither = withoutInstance.filter(n => n.id !== b.sub)
        pipe.setGraph(toExecutableNodes(withoutEither), [])
        await pipe.engine.execute()
        expect(JSON.stringify(pipe.engine.getInteriorTableStats())).toBe(JSON.stringify({ paths: 0, retainedTextures: 0 }))
    })

    // An interior node's settle from a child run was queued for the next
    // flush. A filter run outside a pass (a video frame, a layer filter) left
    // it there, and entering the Subgraph before that flush turned it into a
    // nodeComplete for a node now on the level, carrying the filter run's
    // released texture. An interior settle is never delivered now: no board
    // level shows it, and the interior table is how one is read.
    test("a filter run outside a pass leaves nothing for the level entered next", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const b = board()
        const pipe = await mount(b)
        const childGraphId = getChildGraphId(b.sub)
        if (!childGraphId) throw new Error("no child graph")
        const bOut = pipe.engine.getNodeOutput("noiseB", "noiseB-out-image")
        if (!bOut || bOut.type !== "image" || !bOut.handle.isGPU) throw new Error("no Noise B picture")
        const filtered = pipe.engine.runFilterGraph(childGraphId, bOut.handle.textureId, 32, 32)
        // Liveness: the filter ran its inside.
        holds("the filter ran", !!filtered)
        if (filtered) magerie.gpu!.releaseTexture(filtered)

        // Enter S: its inside becomes the level, and the level's first pass runs.
        const sub = b.graph.nodes.find(n => n.id === b.sub)!
        const level = subgraphToRuntimeGraph(sub.subgraph as never)
        const settles: string[] = []
        const off = pipe.engine.on("nodeComplete", (r: { nodeId: string }) => { if (r.nodeId === b.inner) settles.push(r.nodeId) })
        pipe.setGraph(toExecutableNodes(level.nodes), level.connections)
        await pipe.engine.execute()
        if (typeof off === "function") off()
        expect(`settles of the Invert inside: ${settles.length}`).toBe("settles of the Invert inside: 1")
    })
})
