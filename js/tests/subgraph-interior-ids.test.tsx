// A pasted Subgraph's interior gets fresh ids, at every depth.
//
// Interior outputs are cached under their bare interior ids, so two
// Subgraphs in one document that shared interior ids would read each other's
// results. Copy and paste is the board's duplicate (useClipboard ->
// importPackage, which re-imports the sidecar through itself). Pinned through
// the real keys on a real document: a Subgraph holding a nested Subgraph,
// pasted twice, where every interior id of each paste is new, and every
// interior wire still names a node of its own level.

import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, stubNative, primaryModifier } from "./framework"
import { NodeGraphWithProviders, selectNode } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { hasArchive, createDocument, type DocumentHandle } from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import { generateConnectionId } from "../src/document"
import type { GraphNode } from "../src/graph-model"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

const CMD = primaryModifier()

interface StoredLevel {
    nodes: Array<{ id: string; subgraph?: StoredLevel }>
    connections: Array<{ fromNodeId: string; toNodeId: string }>
}

/** Every interior node id at every depth, and whether each level's wires
 *  name only nodes of that level. */
function interiorIds(level: StoredLevel | undefined): { ids: string[]; wiresIntact: boolean } {
    if (!level) return { ids: [], wiresIntact: true }
    const here = new Set(level.nodes.map(n => n.id))
    let wiresIntact = level.connections.every(c => here.has(c.fromNodeId) && here.has(c.toNodeId))
    const ids = [...here]
    for (const n of level.nodes) {
        const inner = interiorIds(n.subgraph)
        ids.push(...inner.ids)
        wiresIntact = wiresIntact && inner.wiresIntact
    }
    return { ids, wiresIntact }
}

/** Time > Noise > Invert, the first two grouped, then that Subgraph and
 *  Invert grouped again: the outer Subgraph holds a nested one. */
function nestedSubgraph(): { graph: Graph; outerId: string } {
    const time = createGraphNode({ type: "time", id: "time", x: 0, y: 0 })
    const noise = createGraphNode({ type: "noise", id: "noise", x: 200, y: 0, params: { width: 32, height: 32 } })
    const inv = createGraphNode({ type: "invert", id: "inv", x: 400, y: 0 })
    const port = (n: GraphNode, suffix: string, out: boolean) => (out ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
    const flat: Graph = {
        nodes: [time, noise, inv],
        connections: [
            { id: generateConnectionId(), fromNodeId: "time", fromPortId: port(time, "out-value", true), toNodeId: "noise", toPortId: port(noise, "in-param-offsetY", false) },
            { id: generateConnectionId(), fromNodeId: "noise", fromPortId: port(noise, "out-image", true), toNodeId: "inv", toPortId: port(inv, "in-image", false) },
        ],
    }
    const inner = convertSelectionToSubgraph(flat, new Set(["time", "noise"]))
    if (!inner) throw new Error("inner group")
    const outer = convertSelectionToSubgraph(inner.graph, new Set([inner.wrapperId, "inv"]))
    if (!outer) throw new Error("outer group")
    return { graph: outer.graph, outerId: outer.wrapperId }
}

describeIf(hasArchive() && hasNativeFS(), "a pasted Subgraph's interior ids are its own", () => {
    let root = ""
    let actions: NodeGraphAction[] = []
    const open: DocumentHandle[] = []

    beforeEach(() => {
        const fs = getFS()
        root = fs.join(fs.tempDir, `magerie-ids-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(root)
        actions = []
        // Copy writes "" to the OS clipboard; a fixed count keeps the
        // in-memory package the paste source, as in the app.
        stubNative(magerie, "getClipboardChangeCount", () => 874)
    })
    afterEach(async () => {
        for (const h of open.splice(0)) { try { h.close() } catch { /* already closed */ } }
        await getFS().deleteRecursive(root)
    })

    function key(k: "c" | "v"): void {
        const code = k === "c" ? "KeyC" : "KeyV"
        magerie.injectKeyboardEvent("down", k, code, CMD)
        magerie.injectKeyboardEvent("up", k, code, CMD)
        flushAll()
        advanceFrames(2)
    }

    test("pasted twice, each copy's interior ids are new at every depth, and its wires stay whole", () => {
        const created = createDocument(getFS().join(root, "ids.mage"), "ids")
        if (!created.ok) throw new Error(created.error.message)
        open.push(created.value)
        const { graph, outerId } = nestedSubgraph()
        mountTestHarness(
            <DocumentProvider handle={created.value}>
                <NodeGraphWithProviders initialGraph={graph} onAction={a => actions.push(a)} />
            </DocumentProvider>,
        )
        magerie.flushLayout()
        advanceFrames(2)

        const source = interiorIds(graph.nodes.find(n => n.id === outerId)!.subgraph as StoredLevel)
        // Liveness: the source holds the nested Subgraph and its three nodes.
        expect(source.ids.length >= 5 && source.wiresIntact).toBe(true)

        expect(selectNode(outerId)).toBe(true)
        key("c")
        actions = []
        key("v")
        key("v")
        const pasted = actions.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode").map(a => a.node)
        expect(pasted.length).toBe(2)

        const seen = new Set(source.ids)
        for (const copy of pasted) {
            const ids = interiorIds(copy.subgraph as StoredLevel)
            expect(`${ids.ids.length}/${ids.wiresIntact}`).toBe(`${source.ids.length}/true`)
            const shared = ids.ids.filter(id => seen.has(id))
            expect(shared).toEqual([])
            for (const id of ids.ids) seen.add(id)
        }
    })
})
