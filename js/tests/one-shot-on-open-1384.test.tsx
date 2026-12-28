// Opening a file never starts a shell and never fetches a page: only a live
// action by the person does (#1384). A Terminal starts its shell at once only
// when the person adds it here; a Webpage renders at once only when the person
// pastes its address. A node that arrives as saved data (a file opened, an
// older file, a node handed over with its params by a paste, a clone or an
// agent, a Subgraph's interior shown on entering it) shows Start, or its saved
// picture, whatever its params say.
//
// The one named exception, not tested here: a YouTube or Vimeo link's player
// and poster load on open, from those hosts only (webvideo/README.md).

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, elementExists, pressKey, primaryModifier, type, click, settle, wallSleep } from "./framework"
import { boardControl } from "../src/board-control"
import { createGraphNode, documentNodeToGraphNode, runtimeGraphToSubgraph, loadSubgraphInternalGraph } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode } from "../src/graph-model"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

const AVAILABLE = typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()

/** A Terminal as a .mage stores it. */
function savedTerminal(id: string, params: Record<string, unknown>): GraphNode {
    return documentNodeToGraphNode({ id, type: "terminal", x: 100, y: 100, label: "Terminal", width: 560, height: 360, params } as never)
}

/** What a Terminal does as the board mounts: "starting" (its start asks for
 *  board control at once, while Start still shows) or "Start" (idle). */
function terminalState(graph: Graph, id: string): string {
    const before = boardControl.getState().demand
    mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
    flushAll()
    if (boardControl.getState().demand > before) return "starting"
    return elementExists(`terminal-start-${id}`) ? "Start" : "neither"
}

describeIf(AVAILABLE, "a Terminal that arrives as saved data shows Start (#1384)", () => {
    test("liveness: a Terminal the person adds from the Omni menu starts its shell at once", { timeout: 20000 }, async () => {
        const added: GraphNode[] = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }}
            onAction={(a: NodeGraphAction) => { if (a.type === "addNode") added.push(a.node) }} />)
        flushAll()
        magerie.setFocusByTestId("node-graph")
        pressKey("p", "KeyP", primaryModifier())
        type("omni-search", "terminal")
        click("omni-item-terminal")
        flushAll()
        expect(added.map(n => n.type)).toEqual(["terminal"])
        const id = added[0].id
        // The probe the absence tests read: a start asks for board control at once.
        expect(boardControl.getState().demand > 0).toBe(true)
        await settle("the added Terminal's shell", () => { flushAll(); return elementExists(`terminal-view-${id}`) }, { budgetMs: 5000 })
        expect(elementExists(`terminal-view-${id}`)).toBe(true)
    })

    test("a Terminal made from its defaults without the person's add (a replay, a probe) shows Start", () => {
        const node = createGraphNode({ type: "terminal", x: 100, y: 100, id: "t-defaults", label: "Terminal" })
        expect(terminalState({ nodes: [node], connections: [] }, "t-defaults")).toBe("Start")
    })

    test("a file saved with pendingAutoStart true", () => {
        const node = savedTerminal("t-saved-true", { fontSize: 13, pendingAutoStart: true })
        expect(terminalState({ nodes: [node], connections: [] }, "t-saved-true")).toBe("Start")
    })

    test("an older file with no pendingAutoStart key", () => {
        const node = savedTerminal("t-older", { fontSize: 13 })
        expect(terminalState({ nodes: [node], connections: [] }, "t-older")).toBe("Start")
    })

    test("a node handed over with its params (a paste, a clone, an agent's add)", () => {
        const node = createGraphNode({ type: "terminal", x: 100, y: 100, id: "t-given", label: "Terminal", params: { fontSize: 13, pendingAutoStart: true } })
        expect(terminalState({ nodes: [node], connections: [] }, "t-given")).toBe("Start")
    })

    test("a Subgraph's interior, shown on entering it", () => {
        const inner = createGraphNode({ type: "terminal", x: 100, y: 100, id: "t-inner", label: "Terminal", params: { fontSize: 13, pendingAutoStart: true } })
        const sg = createGraphNode({ type: "subgraph", x: 0, y: 0, id: "sg-1384" })
        sg.subgraph = runtimeGraphToSubgraph({ nodes: [inner], connections: [] })
        const shown = loadSubgraphInternalGraph(sg)
        const id = shown.nodes.find(n => n.type === "terminal")!.id
        expect(terminalState({ nodes: shown.nodes, connections: shown.connections }, id)).toBe("Start")
    })
})

/** Counts magerie.webpage.render calls while `run` mounts a board. */
async function rendersWhile(run: () => void): Promise<number> {
    const webpage = magerie.webpage as unknown as { render: (...a: unknown[]) => number }
    const real = webpage.render
    let calls = 0
    // Refused outright: nothing loads, the node just records the ask.
    webpage.render = () => { calls++; return 0 }
    try {
        run()
        flushAll()
        await wallSleep(100)
        flushAll()
    } finally {
        webpage.render = real
    }
    return calls
}

function savedWebpage(id: string, params: Record<string, unknown>): GraphNode {
    return documentNodeToGraphNode({ id, type: "webpage", x: 100, y: 100, label: "Webpage", width: 400, height: 300, params } as never)
}

describeIf(typeof magerie.webpage !== "undefined", "a Webpage that arrives as saved data does not fetch (#1384)", () => {
    test("a file saved with pendingRender true", async () => {
        const node = savedWebpage("w-saved", { url: "https://example.com/opened", render: null, pendingRender: true })
        const n = await rendersWhile(() => mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [node], connections: [] }} />))
        expect(`renders on open: ${n}`).toBe("renders on open: 0")
    })

    test("a node handed over with its params (a paste, a clone, an agent's add)", async () => {
        const node = createGraphNode({ type: "webpage", x: 100, y: 100, id: "w-given", params: { url: "https://example.com/given", render: null, pendingRender: true } })
        const n = await rendersWhile(() => mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [node], connections: [] }} />))
        expect(`renders on mount: ${n}`).toBe("renders on mount: 0")
    })
})

describe("the Terminal's and Webpage's saved params carry no one-shot (#1384)", () => {
    test("neither node's defaults carry a flag that acts on mount", () => {
        const t = createGraphNode({ type: "terminal", x: 0, y: 0 }).params as Record<string, unknown>
        const w = createGraphNode({ type: "webpage", x: 0, y: 0 }).params as Record<string, unknown>
        expect(["pendingAutoStart" in t, "pendingRender" in w]).toEqual([false, false])
    })
})
