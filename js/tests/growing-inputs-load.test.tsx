// Port review B6: Composite's and Multi-Blend's Layers and Switch's Inputs
// grow as they are wired, as the Scene's Objects do. A board saved before
// (Composite showing all three layers with no count, Multi-Blend's and
// Switch's counts set by a dropdown) opens with every wired input shown and
// one spare, on each load path: a document level and its sidecars
// (migrateDocumentNodes), a real save and reopen, and a package (paste,
// drop, library). Multi-Blend keeps a hidden layer's Mode and Opacity, so a
// layer wired again gets them back.

import React from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, mountTestHarness, settle, elementExists, getElement, getText, dragFromTo } from "./framework"
import { actionLog, createMockContext } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { migrateDocumentNodes } from "../src/document/mage-format"
import { packageFromNodes, importPackage } from "../src/document"
import type { MagerieDocument } from "../src/document"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers"
import { getNodeRegistry, shownParamSchema } from "../src/nodes"
import type { NodeOutput } from "../src/pipeline"
import { createGraphNode, applyGraphAction, documentNodesToGraphNodes, isParamRowRendered } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { isPortVisibleForParams } from "../src/graph-model"
import type { Connection } from "../src/graph-model"

const registry = getNodeRegistry()

type DocNode = MagerieDocument["graph"]["nodes"][number]

function saved(id: string, type: string, params: Record<string, unknown>): DocNode {
    return { id, type, x: 0, y: 0, label: id, inputs: [], outputs: [], params, paramsVersion: registry.get(type as never)?.paramsVersion ?? 1 } as unknown as DocNode
}

function savedWire(from: string, to: string, port: string): Connection {
    return { id: `w-${from}-${port}`, fromNodeId: from, fromPortId: `${from}-out-image`, toNodeId: to, toPortId: `${to}-${port}` }
}

function doc(nodes: DocNode[], connections: Connection[]): MagerieDocument {
    return {
        schemaVersion: "2.11.0",
        meta: { name: "Old board", author: null, createdAt: "2026-11-01T00:00:00Z", modifiedAt: "2026-11-01T00:00:00Z" },
        graph: { nodes, connections },
        assets: [],
    } as unknown as MagerieDocument
}

const sources = ["a", "b", "c", "d", "e"].map(id => saved(id, "noise", {}))

function counts(d: MagerieDocument, param: Record<string, string>): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const n of d.graph.nodes) {
        if (param[n.id]) out[n.id] = (n.params as Record<string, unknown>)[param[n.id]]
    }
    return out
}

/** Which of the node's inputs show, as the board resolves its ports. */
function shown(node: GraphNode): string[] {
    // The growing inputs (Switch's Selection port is its own row's).
    return node.inputs.filter(p => isPortVisibleForParams(p, node.params as Record<string, unknown>)).map(p => p.id.slice(node.id.length + 1)).filter(id => !id.startsWith("in-param-"))
}

describe("an old board opens with every wired input shown (B6 load)", () => {
    test("a document level: counts set from the saved wires, the old dropdown values replaced", () => {
        const d = doc([
            ...sources,
            saved("comp3", "composite", {}),
            saved("comp0", "composite", {}),
            saved("mb4", "multiBlend", { layerCount: "4" }),
            saved("mb8", "multiBlend", { layerCount: "8" }),
            saved("mb2", "multiBlend", { layerCount: "2" }),
            saved("sw4", "switch", { inputCount: "4", selection: 2 }),
            saved("sw3", "switch", { inputCount: "3", selection: 1 }),
        ], [
            savedWire("a", "comp3", "in-base"), savedWire("b", "comp3", "in-layer3"),
            savedWire("a", "mb4", "in-layer1"), savedWire("b", "mb4", "in-layer2"),
            savedWire("e", "mb2", "in-layer5"),
            savedWire("a", "sw4", "in-a"), savedWire("b", "sw4", "in-b"),
        ])
        migrateDocumentNodes(d, registry)
        // A Composite loads as the Multi-Blend it was folded into: Base and
        // Layer 3 are Layer 1 and Layer 4 there.
        const param = { comp3: "layerCount", comp0: "layerCount", mb4: "layerCount", mb8: "layerCount", mb2: "layerCount", sw4: "inputCount", sw3: "inputCount" }
        expect(["comp3", "comp0"].map(id => d.graph.nodes.find(n => n.id === id)!.type)).toEqual(["multiBlend", "multiBlend"])
        expect(counts(d, param)).toEqual({
            comp3: 5, comp0: undefined,
            mb4: 3, mb8: undefined, mb2: 6,
            sw4: 3, sw3: undefined,
        })
        // And the board those params open as: each wired input shows, plus one spare.
        const nodes = documentNodesToGraphNodes(d.graph.nodes as never)
        const at = (id: string) => shown(nodes.find(n => n.id === id)!)
        expect([at("comp3"), at("comp0"), at("mb4"), at("mb2"), at("sw4"), at("sw3")]).toEqual([
            ["in-layer1", "in-layer2", "in-layer3", "in-layer4", "in-layer5"],
            ["in-layer1", "in-layer2"],
            ["in-layer1", "in-layer2", "in-layer3"],
            ["in-layer1", "in-layer2", "in-layer3", "in-layer4", "in-layer5", "in-layer6"],
            ["in-a", "in-b", "in-c"],
            ["in-a", "in-b"],
        ])
        // Again: nothing more to change.
        const once = JSON.stringify(d.graph.nodes)
        migrateDocumentNodes(d, registry)
        expect(JSON.stringify(d.graph.nodes)).toBe(once)
    })

    test("a Scene keeps its count; a stored interior is set from its own wires", () => {
        const d = doc([
            saved("m", "mesh", {}),
            saved("sc", "scene", { objects: 3 }),
            {
                ...saved("sub", "subgraph", {}),
                subgraph: {
                    nodes: [saved("ia", "noise", {}), saved("ic", "composite", {})],
                    connections: [savedWire("ia", "ic", "in-layer2")],
                },
            } as unknown as DocNode,
        ], [
            { id: "w1", fromNodeId: "m", fromPortId: "m-out-mesh", toNodeId: "sc", toPortId: "sc-in-object-2" },
        ])
        migrateDocumentNodes(d, registry)
        const sub = d.graph.nodes.find(n => n.id === "sub") as unknown as { subgraph: { nodes: DocNode[] } }
        const inner = sub.subgraph.nodes.find(n => n.id === "ic")!
        // The interior Composite is a Multi-Blend; its Layer 2 is Layer 3 there.
        expect(inner.type).toBe("multiBlend")
        expect([(d.graph.nodes.find(n => n.id === "sc")!.params as Record<string, unknown>).objects, (inner.params as Record<string, unknown>).layerCount]).toEqual([3, 4])
    })
})

// Setting counts at load is one pass, no document change, and opening a file
// sets no dirty flag. The counts are set before the board sees the graph, so
// the board mounts an old document without writing.
describe("an old board opens settled: the board writes nothing on mount (B6)", () => {
    test("old counts and a hidden wired layer: no action on mount, every wired input shown", async () => {
        const d = doc([
            ...sources,
            saved("comp3", "composite", {}),
            saved("mb4", "multiBlend", { layerCount: "4" }),
            saved("sw4", "switch", { inputCount: "4", selection: 2 }),
        ], [
            savedWire("a", "comp3", "in-base"), savedWire("b", "comp3", "in-layer3"),
            savedWire("a", "mb4", "in-layer1"), savedWire("b", "mb4", "in-layer2"),
            savedWire("a", "sw4", "in-a"), savedWire("b", "sw4", "in-b"),
        ])
        migrateDocumentNodes(d, registry)
        const nodes = documentNodesToGraphNodes(d.graph.nodes as never).map((n, i) => ({ ...n, x: 40 + (i % 4) * 300, y: 40 + Math.floor(i / 4) * 420 }))
        const actions = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1280, 800)
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <NodeGraphWithProviders initialGraph={{ nodes, connections: d.graph.connections as Connection[] }} onAction={actions.push} />
            </View>,
        )
        // Liveness: the board is up, and the old Composite's wired Layer 3
        // (Multi-Blend's Layer 4, hidden on a fresh card) shows.
        await settle("the folded Composite's Layer 4 on the card", () => elementExists("port-comp3-comp3-in-layer4"))
        expect(elementExists("port-sw4-sw4-in-c")).toBe(true)
        // The claim: nothing written, so nothing to mark the document dirty.
        expect(actions.all.map(a => a.type)).toEqual([])
    })
})

describeIf(documentRoundTripAvailable(), "an old board through a real save and reopen (B6)", () => {
    test("Composite with Layer 3 wired and no count reopens as a Multi-Blend showing every wired layer", async () => {
        const reopened = await roundTripDocument([
            { id: "a", type: "noise", params: {} },
            { id: "b", type: "noise", params: {} },
            { id: "comp", type: "composite", params: {} },
            { id: "mb", type: "multiBlend", params: { layerCount: "4" } },
        ], [
            savedWire("a", "comp", "in-base"), savedWire("b", "comp", "in-layer3"),
            savedWire("a", "mb", "in-layer1"), savedWire("b", "mb", "in-layer2"),
        ])
        const nodes = documentNodesToGraphNodes(reopened.graph.nodes)
        const at = (id: string) => shown(nodes.find(n => n.id === id)!)
        expect([at("comp"), at("mb")]).toEqual([
            ["in-layer1", "in-layer2", "in-layer3", "in-layer4", "in-layer5"],
            ["in-layer1", "in-layer2", "in-layer3"],
        ])
        expect(reopened.graph.connections.length).toBe(4)
    })
})

describe("a package (paste, drop, library) brings its counts from its own wires (B6)", () => {
    function oldMultiBlend(): Graph {
        const mb = createGraphNode({ type: "multiBlend", id: "mb", x: 400, y: 0 })
        // As a board before B6 held it: the dropdown's string, Layers 1-4 shown.
        mb.params = { ...mb.params, layerCount: "4" }
        return {
            nodes: [createGraphNode({ type: "noise", id: "a", x: 0, y: 0 }), createGraphNode({ type: "noise", id: "b", x: 0, y: 300 }), mb],
            connections: [savedWire("a", "mb", "in-layer1"), savedWire("b", "mb", "in-layer2")],
        }
    }
    const layerCountOf = (nodes: GraphNode[]) => (nodes.find(n => n.type === "multiBlend")!.params as Record<string, unknown>).layerCount

    test("with its sources: one spare past the wired layers", () => {
        const g = oldMultiBlend()
        const got = importPackage(packageFromNodes({ nodes: g.nodes, connections: g.connections, selectedNodeIds: ["a", "b", "mb"] }))
        expect([layerCountOf(got.nodes), got.connections.length]).toEqual([3, 2])
    })

    test("alone: no wires came, so the two first layers show", () => {
        const g = oldMultiBlend()
        const got = importPackage(packageFromNodes({ nodes: g.nodes, connections: g.connections, selectedNodeIds: ["mb"] }))
        expect([layerCountOf(got.nodes), got.connections.length]).toEqual([undefined, 0])
    })
})

describe("Multi-Blend: a hidden layer keeps its Mode and Opacity (B6)", () => {
    const def = registry.get("multiBlend")!
    const rows = (g: Graph, n: number) => {
        const p = g.nodes.find(x => x.id === "mb")!.params as Record<string, unknown>
        return {
            shown: [`mode${n}`, `opacity${n}`].map(k => isParamRowRendered(k, def.parameters[k], p)),
            mode: p[`mode${n}`],
            opacity: p[`opacity${n}`],
        }
    }
    function start(): Graph {
        return {
            nodes: [createGraphNode({ type: "noise", id: "a", x: 0, y: 0 }), createGraphNode({ type: "multiBlend", id: "mb", x: 400, y: 0 })],
            connections: [],
        }
    }
    const layer3: Connection = savedWire("a", "mb", "in-layer3")

    test("Layer 3 unwired then wired again gets its old Mode and Opacity back", () => {
        let g = applyGraphAction(start(), { type: "addConnection", connection: layer3 })
        g = applyGraphAction(g, { type: "paramChange", nodeId: "mb", paramKey: "mode3", value: "multiply", interim: false })
        g = applyGraphAction(g, { type: "paramChange", nodeId: "mb", paramKey: "opacity3", value: 0.4, interim: false })
        expect(rows(g, 3)).toEqual({ shown: [true, true], mode: "multiply", opacity: 0.4 })
        g = applyGraphAction(g, { type: "removeConnections", connectionIds: [layer3.id] })
        // Hidden with the layer, the values kept.
        expect(rows(g, 3)).toEqual({ shown: [false, false], mode: "multiply", opacity: 0.4 })
        g = applyGraphAction(g, { type: "addConnection", connection: layer3 })
        expect(rows(g, 3)).toEqual({ shown: [true, true], mode: "multiply", opacity: 0.4 })
    })

    test("a layer never wired gets the defaults when it is", () => {
        let g = start()
        expect(rows(g, 5).shown).toEqual([false, false])
        g = applyGraphAction(g, { type: "addConnection", connection: savedWire("a", "mb", "in-layer5") })
        expect(rows(g, 5)).toEqual({ shown: [true, true], mode: "normal", opacity: 1 })
        // Layer 2 always shows its rows; 6 is the spare, with its rows. Layer 1,
        // the bottom, blends over nothing, so it has none.
        expect([rows(g, 1).shown, rows(g, 2).shown, rows(g, 6).shown, rows(g, 7).shown]).toEqual([[false, false], [true, true], [true, true], [false, false]])
    })
})

// A Switch's Selection never picks an input off the card. The slider tops out
// at the inputs shown, and the executor clamps a driven or stored value to
// them too.
describe("Switch: Selection reaches only the inputs on the card (B6)", () => {
    async function dragToEnd(count: number | undefined): Promise<unknown> {
        const s = createGraphNode({ type: "switch", id: "s", x: 60, y: 60 })
        s.params = { ...s.params, selection: 1, ...(count ? { inputCount: count } : {}) }
        const actions = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1280, 800)
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <NodeGraphWithProviders initialGraph={{ nodes: [s], connections: [] }} onAction={actions.push} />
            </View>,
        )
        await settle("elementExists('param-track-s-selection')", () => elementExists("param-track-s-selection"))
        // Past the track's right end: the slider's top.
        const rect = getElement("param-track-s-selection")!.getScreenRect()
        const y = rect.y + rect.height / 2
        dragFromTo(rect.x + 8, y, rect.x + rect.width + 40, y)
        const writes = actions.ofType("paramChange").filter(a => a.paramKey === "selection")
        // Liveness: the drag wrote.
        expect(writes.length).toBeGreaterThan(0)
        return writes[writes.length - 1].value
    }

    test("on the board: a fresh card's slider tops out at B (2), a card showing A to C at 3", async () => {
        expect([await dragToEnd(undefined), await dragToEnd(3)]).toEqual([2, 3])
    })

    test("a Selection stored past the inputs shown reads as the one it picks, and comes back with the wire", async () => {
        // Hand drive: Selection at 4 with A to C wired, then C unwired. The
        // card shows A, B and an empty C, so the slider reads 3 (the input
        // the executor clamps to), not a 4 that names no input on the card.
        const s = createGraphNode({ type: "switch", id: "s", x: 60, y: 60 })
        s.params = { ...s.params, selection: 4, inputCount: 3 }
        magerie.setWindowSize(1280, 800)
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <NodeGraphWithProviders initialGraph={{ nodes: [s], connections: [] }} />
            </View>,
        )
        await settle("elementExists('driven-value-s-selection')", () => elementExists("driven-value-s-selection"))
        expect(getText("driven-value-s-selection")).toBe("3")
        // The stored value is kept: on a card showing D it reads 4 again.
        const t = createGraphNode({ type: "switch", id: "t", x: 60, y: 60 })
        t.params = { ...t.params, selection: 4, inputCount: 4 }
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <NodeGraphWithProviders initialGraph={{ nodes: [t], connections: [] }} />
            </View>,
        )
        await settle("elementExists('driven-value-t-selection')", () => elementExists("driven-value-t-selection"))
        expect(getText("driven-value-t-selection")).toBe("4")
    })

    test("the row's schema and the executor agree on the top", async () => {
        const def = registry.get("switch")!
        const top = (params: Record<string, unknown>) => (shownParamSchema("switch", "selection", def.parameters.selection, params) as { max: number }).max
        expect([top({}), top({ inputCount: 3 }), top({ inputCount: 4 }), top({ inputCount: "4" })]).toEqual([2, 3, 4, 4])
        const image = (v: number): NodeOutput => {
            const data = new Uint8Array(4 * 4 * 4).fill(v)
            return { type: "image", handle: { id: `src-${v}`, width: 4, height: 4, refCount: 1, data, isGPU: false } }
        }
        const inputs: Record<string, NodeOutput> = { "in-a": image(10), "in-b": image(20), "in-c": image(30) }
        const ctx = createMockContext({ getInput: (id: string) => inputs[id] ?? null })
        // A driven 4 on a card showing A to C picks C; on a fresh card, B.
        const pick = async (params: Record<string, unknown>) => {
            const out = (await def.execute(params as never, ctx)).find(o => o.portId === "out-image")?.output as { handle?: { data?: Uint8Array } } | undefined
            return out?.handle?.data?.[0]
        }
        expect([await pick({ inputCount: 3, selection: 4 }), await pick({ selection: 4 })]).toEqual([30, 20])
    })
})
