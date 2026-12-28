// @census nodes
// Paste keeps what nodes point at (#894 sweep).
//
// Some params name another node of the same level by id: a layer's filter
// (`layers[].filterNodeId`), a Timeline clip's signal graph
// (`signalGraph.ref`), a Frame Baker's filter list. Paste renames nodes, so
// a reference that keeps the old id names nothing in a pasted Subgraph's
// inside, and the copy's Image is unfiltered, its clip ungated.
//
// The rule, the one wires follow: a reference follows its copy when the node
// it names was copied too, and keeps naming the original when it was not. One
// deep walk does it (remapNodeIdValues), whole values only, so it covers a
// node type added later without per-type code; the property test over every
// registered definition is the guard.
//
// Then the App's add path mirrors the pasted nodes' filters and signal
// graphs, at the top level and inside, as a full graph push does.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { UseGraphPipelineSyncResult } from "../src/app"
import { createGraphNode, convertSelectionToSubgraph, applyGraphAction } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import type { Graph, GraphNode, NodeGraphAction, SubgraphInternalGraph } from "../src/node-graph"
import { packageFromNodes, importPackage } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { SIGNAL_GRAPHS_STATE_KEY } from "../src/video"

const insideOf = (n: GraphNode) => ((n.subgraph as unknown as { nodes?: GraphNode[] } | undefined)?.nodes ?? [])

/** A filter: a Subgraph with an image in and out (the contract's shape). */
function filterNode(id: string): GraphNode {
    const sidecar: SubgraphInternalGraph = {
        nodes: [
            { id: `${id}-in`, type: "image", label: "in", params: {}, exported: true },
            { id: `${id}-out`, type: "image", label: "out", params: {}, exported: true },
        ] as unknown as SubgraphInternalGraph["nodes"],
        connections: [{ fromNodeId: `${id}-in`, fromPortId: "out-image", toNodeId: `${id}-out`, toPortId: "in-image" }],
        layout: { [`${id}-in`]: { x: 0, y: 0 }, [`${id}-out`]: { x: 200, y: 0 } },
    }
    return {
        id, type: "subgraph", x: 0, y: 300,
        inputs: [{ id: "in", name: "In", type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: sidecar,
    } as unknown as GraphNode
}

function filteredImage(id: string, filterId: string): GraphNode {
    const img = createGraphNode({ type: "image", id, x: 0, y: 0, params: { canvasWidth: 32, canvasHeight: 32 } })
    ;(img.params as { layers: Array<Record<string, unknown>> }).layers[0].filterNodeId = filterId
    return img
}

function gatedTimeline(): { preset: GraphNode; vt: GraphNode } {
    const preset = buildSpeechGateSubgraph(0, 400) as unknown as GraphNode
    const vt = createGraphNode({
        type: "videoTimeline", id: "vt1", x: 400, y: 0,
        params: {
            width: 64, height: 64, fps: 30,
            tracks: [{ clips: [{ id: "a1", sourceGuid: "gAudio", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, kind: "audio", signalGraph: { ref: preset.id } }] }],
        },
    })
    return { preset, vt }
}

const layerFilter = (n: GraphNode) => (n.params as { layers: Array<{ filterNodeId?: string }> }).layers[0].filterNodeId
const clipRef = (n: GraphNode) =>
    (n.params as { tracks: Array<{ clips: Array<{ signalGraph?: { ref?: string } }> }> }).tracks[0].clips[0].signalGraph?.ref

/** Copy `ids` out of `graph` and paste them, as the clipboard does. */
function paste(graph: Graph, ids: string[]): { nodes: GraphNode[]; idMap: Map<string, string> } {
    const pkg = packageFromNodes({ nodes: graph.nodes, connections: graph.connections, selectedNodeIds: new Set(ids) })
    const r = importPackage(pkg)
    return { nodes: r.nodes, idMap: r.idMap }
}

function pasteSubgraph(inside: Graph): { original: GraphNode; copy: GraphNode } {
    const g = convertSelectionToSubgraph(inside, new Set(inside.nodes.map(n => n.id)))
    if (!g) throw new Error("group")
    const original = g.graph.nodes.find(n => n.id === g.wrapperId)!
    const copy = paste(g.graph, [g.wrapperId]).nodes.find(n => n.type === "subgraph")!
    return { original, copy }
}

/** What `ref` names in `level`: "its own <type>", or that it names nothing. */
function resolves(level: GraphNode[], ref: string | undefined): string {
    if (!ref) return "no reference"
    const n = level.find(x => x.id === ref)
    return n ? `its own ${n.type}` : `nothing (${ref})`
}

describe("pasting a Subgraph keeps its inside's references", () => {
    test("an inner Image's layer filter names the copy's own filter", () => {
        const { original, copy } = pasteSubgraph({ nodes: [filteredImage("imF", "flt"), filterNode("flt")], connections: [] })
        // Liveness: the original's inner Image is filtered by its own filter.
        const origImg = insideOf(original).find(n => n.type === "image")!
        expect("original: " + resolves(insideOf(original), layerFilter(origImg))).toBe("original: its own subgraph")
        const copyImg = insideOf(copy).find(n => n.type === "image")!
        expect(copyImg.id !== "imF").toBe(true)
        expect("copy: " + resolves(insideOf(copy), layerFilter(copyImg))).toBe("copy: its own subgraph")
    })

    test("an inner Timeline's clip signal graph names the copy's own", () => {
        const { preset, vt } = gatedTimeline()
        const { original, copy } = pasteSubgraph({ nodes: [preset, vt], connections: [] })
        const origVt = insideOf(original).find(n => n.type === "videoTimeline")!
        expect("original: " + resolves(insideOf(original), clipRef(origVt))).toBe("original: its own subgraph")
        const copyVt = insideOf(copy).find(n => n.type === "videoTimeline")!
        expect("copy: " + resolves(insideOf(copy), clipRef(copyVt))).toBe("copy: its own subgraph")
    })

    test("its Action Bar's node groups name the copy's inside", () => {
        const g = convertSelectionToSubgraph({ nodes: [filteredImage("imF", "flt"), filterNode("flt")], connections: [] }, new Set(["imF", "flt"]))
        if (!g) throw new Error("group")
        const wrapper = g.graph.nodes.find(n => n.id === g.wrapperId)!
        ;(wrapper.subgraph as unknown as { actionBar?: unknown }).actionBar = {
            slots: [{ kind: "nodeGroup", nodeIds: ["imF", "flt"], connectionIds: [], strokeIds: [] }, null, null, null, null, null, null, null, null, null],
        }
        const copy = paste(g.graph, [g.wrapperId]).nodes.find(n => n.type === "subgraph")!
        const bar = (copy.subgraph as unknown as { actionBar?: { slots: Array<{ nodeIds?: string[] } | null> } }).actionBar
        const named = (bar?.slots[0]?.nodeIds ?? []).map(id => resolves(insideOf(copy), id))
        expect(named.join(", ")).toBe("its own image, its own subgraph")
    })
})

describe("on the board, a reference follows its copy only when its node was copied too", () => {
    test("an Image pasted with its filter gets its own; pasted alone, it keeps the original's", () => {
        const board: Graph = { nodes: [filteredImage("imF", "flt"), filterNode("flt")], connections: [] }
        const both = paste(board, ["imF", "flt"])
        const bothImg = both.nodes.find(n => n.type === "image")!
        expect("with its filter: " + (layerFilter(bothImg) === both.idMap.get("flt") ? "its own copy" : layerFilter(bothImg)))
            .toBe("with its filter: its own copy")
        const alone = paste(board, ["imF"])
        expect("alone: " + layerFilter(alone.nodes[0])).toBe("alone: flt")
    })

    test("a Frame Baker's filter list follows the same rule", () => {
        const baker = createGraphNode({ type: "frameBaker", id: "fb1", x: 0, y: 0 })
        ;(baker.params as { filters: string[] }).filters = ["flt", "elsewhere"]
        const board: Graph = { nodes: [baker, filterNode("flt")], connections: [] }
        const both = paste(board, ["fb1", "flt"])
        const filters = (both.nodes.find(n => n.type === "frameBaker")!.params as { filters: string[] }).filters
        expect(filters.join(",")).toBe(`${both.idMap.get("flt")},elsewhere`)
    })

    test("only whole values: a script that merely contains a pasted node's id is left as written", () => {
        const img = createGraphNode({ type: "image", id: "img-7f3a", x: 0, y: 0 })
        const code = "// reads img-7f3a\nconst id = \"img-7f3a\"\n"
        const js = createGraphNode({ type: "javascript", id: "js1", x: 0, y: 200, params: { code } })
        const pasted = paste({ nodes: [img, js], connections: [] }, ["img-7f3a", "js1"])
        // Liveness: the Image was renamed, so its id was in the map.
        expect(pasted.idMap.get("img-7f3a") !== undefined && pasted.idMap.get("img-7f3a") !== "img-7f3a").toBe(true)
        expect((pasted.nodes.find(n => n.type === "javascript")!.params as { code: string }).code).toBe(code)
    })
})

describe("every node type: a param naming a pasted node follows the copy", () => {
    // The guard for a node type added later: the walk is generic, so a ref
    // planted anywhere in any type's stored params must follow, whatever the
    // type does on import (params migration, wired-param migration, layers).
    const defs = getNodeRegistry().getAll().filter(d => d.type !== "subgraph")
    test(`all ${defs.length} registered types`, () => {
        // Liveness: the registry is populated.
        expect(defs.length > 20).toBe(true)
        const missed: string[] = []
        for (const def of defs) {
            const target = createGraphNode({ type: "image", id: "ref-target", x: 0, y: 400 })
            let node: GraphNode
            try {
                node = createGraphNode({ type: def.type, id: "probe", x: 0, y: 0 })
            } catch {
                continue
            }
            node.params = {
                ...(node.params as Record<string, unknown> | undefined),
                _refProbe: { one: "ref-target", list: ["ref-target", "other"], keyed: { "ref-target": 1 } },
            } as never
            const pasted = paste({ nodes: [node, target], connections: [] }, ["probe", "ref-target"])
            const newTarget = pasted.idMap.get("ref-target")!
            const probe = (pasted.nodes.find(n => n.type === def.type && n.id === pasted.idMap.get("probe"))?.params as
                { _refProbe?: { one?: string; list?: string[]; keyed?: Record<string, number> } } | undefined)?._refProbe
            const ok = probe?.one === newTarget && probe.list?.[0] === newTarget && probe.list?.[1] === "other"
                && probe.keyed?.[newTarget] === 1
            if (!ok) missed.push(def.type)
        }
        expect(missed.join(", ") || "none").toBe("none")
    })
})

// The App's add path

interface Api { sync: UseGraphPipelineSyncResult; pipe: ReturnType<typeof usePipeline>; graphRef: { current: Graph } }

/** The App's sync, with the board's graph applied first, as production
 *  does (history applies an action, then the App sees it). */
function Harness({ onReady }: { onReady: (api: Api) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>({ nodes: [], connections: [] })
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
    dispatchGraphActionRef.current = sync.handleAction
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes([]), [])
        onReady({ sync, pipe, graphRef })
    })
    return <View testID="paste-node-refs-harness" style={{ width: 4, height: 4 }} />
}

function mount(): Api {
    let api: Api | null = null
    mountTestHarness(<Harness onReady={(a) => { api = a }} />)
    flushAll()
    if (!api) throw new Error("harness")
    return api
}

/** Paste `ids` from `source` into the mounted board, action by action. */
function pasteInto(api: Api, source: Graph, ids: string[]): GraphNode[] {
    const pkg = packageFromNodes({ nodes: source.nodes, connections: source.connections, selectedNodeIds: new Set(ids) })
    const r = importPackage(pkg)
    const dispatch = (a: NodeGraphAction) => {
        api.graphRef.current = applyGraphAction(api.graphRef.current, a)
        api.sync.handleAction(a)
    }
    for (const node of r.nodes) dispatch({ type: "addNode", node })
    for (const connection of r.connections) dispatch({ type: "addConnection", connection })
    flushAll()
    return r.nodes
}

const layerOf = (n: GraphNode) => (n.params as { layers: Array<{ id: string }> }).layers[0].id

describe("the App mirrors what a paste adds, as a full push does", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
        _resetChildGraphsForTests()
    })

    test("on the board: a pasted Image gets its pasted filter's graph", () => {
        const api = mount()
        const nodes = pasteInto(api, { nodes: [filteredImage("imF", "flt"), filterNode("flt")], connections: [] }, ["imF", "flt"])
        const img = nodes.find(n => n.type === "image")!
        const fg = api.pipe.getNodeInstanceState<{ nodes?: unknown[] }>(img.id, `filterGraph:${layerOf(img)}`)
        expect(fg?.nodes?.length ? "mirrored" : "no filter graph").toBe("mirrored")
    })

    test("inside a pasted Subgraph: the inner Image gets its filter's graph", () => {
        const g = convertSelectionToSubgraph({ nodes: [filteredImage("imF", "flt"), filterNode("flt")], connections: [] }, new Set(["imF", "flt"]))
        if (!g) throw new Error("group")
        const api = mount()
        const copy = pasteInto(api, g.graph, [g.wrapperId]).find(n => n.type === "subgraph")!
        const img = insideOf(copy).find(n => n.type === "image")!
        const fg = api.pipe.getNodeInstanceState<{ nodes?: unknown[] }>(img.id, `filterGraph:${layerOf(img)}`)
        expect(fg?.nodes?.length ? "mirrored" : "no filter graph").toBe("mirrored")
    })

    test("inside a pasted Subgraph: the inner Timeline gets its signal graph", () => {
        const { preset, vt } = gatedTimeline()
        const g = convertSelectionToSubgraph({ nodes: [preset, vt], connections: [] }, new Set([preset.id, "vt1"]))
        if (!g) throw new Error("group")
        const api = mount()
        const copy = pasteInto(api, g.graph, [g.wrapperId]).find(n => n.type === "subgraph")!
        const copyVt = insideOf(copy).find(n => n.type === "videoTimeline")!
        const resolved = api.pipe.getNodeInstanceState<Record<string, unknown>>(copyVt.id, SIGNAL_GRAPHS_STATE_KEY) ?? {}
        expect(Object.keys(resolved).map(id => resolves(insideOf(copy), id)).join(",") || "none").toBe("its own subgraph")
    })
})
