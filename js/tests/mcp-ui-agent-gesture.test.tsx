// An agent's ui_* gesture takes a person's path: each event it injects is
// its own input dispatch, even inside the agent's request.
//
// Native runs an agent server request as one dispatch (#712), so a graph_action
// of N edits renders once. A ui_path or ui_drag made its down, moves and up
// inside that same batch, and nothing rendered between them: a release read
// the state from before the gesture. Hero D6: the Layers opacity slider put
// 100% back. E1: a layer thumbnail dragged onto the board made no node. E7: a
// wire dropped on a port made no connection and left the drag running.
// Every inject* binding now holds InjectedInputScope, so each dispatch it makes
// commits before the next one, as a person's does.
//
// The requests go over loopback HTTP into magerie.mcp.startServer, the path an
// agent's request takes: inject* called straight from a test runs at depth 0,
// where nothing joins, so it could not show the batch.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, getRect, getText, settle, wallSleep } from "./framework"
import { TEST_PORTS } from "./ports"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getPortCenter } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { createMCPServer, createTransportHandler } from "../src/mcp"
import type { MCPContext, JSONRPCResponse } from "../src/mcp"
import type { Layer } from "../src/nodes/io/image/layers"

const PORT = TEST_PORTS.agentGesture

const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

// The ui_* tools read the native surface, not the context.
function mockContext(): MCPContext {
    return {
        listWindows: () => [],
        getActiveWindowId: () => "main",
        getGraph: () => ({ nodes: [], connections: [], viewport: { x: 0, y: 0, scale: 1, width: 100, height: 100 } }),
        getUserGraphPath: () => [],
        on: () => () => {},
    } as unknown as MCPContext
}

/** POST one JSON-RPC message to the native server and wait for the answer. */
async function post(message: unknown): Promise<{ status: number; body: string }> {
    let got: { status: number; body: string } | null = null
    magerie.http.request({
        url: `http://127.0.0.1:${PORT}/mcp`, method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify(message), timeoutSeconds: 10,
    }, r => { got = { status: r.status, body: r.body ?? "" } })
    const start = Date.now()
    while (!got && Date.now() - start < 12000) {
        flushAll()
        await wallSleep(16)
    }
    if (!got) throw new Error("no answer from the native server")
    return got
}

let nextId = 10
/** One ui_* tool call as one agent request; returns the tool's text. */
async function ui(name: string, args: Record<string, unknown>): Promise<string> {
    const res = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } })
    expect(res.status).toBe(200)
    const out = (JSON.parse(res.body) as JSONRPCResponse & { result: { isError?: boolean; content: Array<{ text: string }> } }).result
    const said = out.content.map(c => c.text).join("\n")
    expect(out.isError ? `error: ${said}` : "ok").toBe("ok")
    return said
}

function mountBoard(actions: NodeGraphAction[]) {
    magerie.setWindowSize(1100, 900)
    const img1 = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
    img1.width = 240
    img1.height = 240
    const img2 = createGraphNode({ type: "image", id: "img2", x: 700, y: 420 })
    img2.width = 200
    img2.height = 200
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={{ nodes: [img1, img2], connections: [] }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            onAction={(a) => actions.push(a)}
        />,
    )
    flushAll()
    return { img1 }
}

async function withServer(body: () => Promise<void>) {
    expect(magerie.mcp.startServer(PORT, createTransportHandler(createMCPServer(mockContext())))).toBe(true)
    try {
        const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } })
        expect(init.status).toBe(200)
        await body()
    } finally {
        magerie.mcp.stopServer()
    }
}

async function openLayers() {
    click("node-img1")
    await settle("hasRect('node-layers-badge-img1')", () => hasRect("node-layers-badge-img1"))
    click("node-layers-badge-img1")
    await settle("hasRect('layers-popover-img1')", () => hasRect("layers-popover-img1"))
}

describe("an agent's ui_* drag is a person's dispatches, inside its request", () => {
    test("ui_path on the Layers opacity slider sets the layer to about 50% (hero D6)", async () => {
        const actions: NodeGraphAction[] = []
        mountBoard(actions)
        await withServer(async () => {
            await openLayers()
            const s = getRect("layers-opacity-slider")
            const y = Math.round(s.y + s.height / 2)
            const x0 = Math.round(s.x + s.width - 4), x1 = Math.round(s.x + s.width / 2)
            expect(magerie.hitTestPath(x0, y)).toContain("layers-opacity-slider")

            await ui("ui_path", { points: [{ x: x0, y }, { x: x1, y }], steps: 6 })
            flushAll()

            const opacities = actions.flatMap(a => {
                if (a.type !== "layerOp" || a.nodeId !== "img1") return []
                const active = a.layers.find(l => l.id === a.activeLayerId)
                return active ? [active.opacity] : []
            })
            expect(opacities.length > 0 ? "set" : "never set").toBe("set")
            const last = opacities[opacities.length - 1]
            expect(Math.abs(last - 0.5) < 0.05 ? "about 50%" : `opacity ${last}`).toBe("about 50%")
        })
    })

    test("ui_path from a layer thumbnail onto empty board makes an Image node (hero E1)", async () => {
        const actions: NodeGraphAction[] = []
        const { img1 } = mountBoard(actions)
        await withServer(async () => {
            await openLayers()
            const layer = ((img1.params ?? {}) as { layers?: Layer[] }).layers?.[0]
            expect(layer ? "has a layer" : "no layer").toBe("has a layer")
            const t = getRect(`layer-thumb-target-${layer!.id}`)
            const from = { x: Math.round(t.x + t.width / 2), y: Math.round(t.y + t.height / 2) }
            const to = { x: 560, y: 700 }
            expect(magerie.hitTestPath(to.x, to.y)).toContain("node-graph")

            await ui("ui_path", { points: [from, { x: from.x + 40, y: from.y }, to], steps: 6 })
            flushAll()

            const added = actions.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode")
            expect(added.map(a => a.node.type)).toEqual(["image"])
            expect(added[0].node.id === "img1" || added[0].node.id === "img2" ? "an existing node" : "a new node").toBe("a new node")
        })
    })

    test("ui_path from an output port to an input port connects them and ends the drag (hero E7)", async () => {
        const actions: NodeGraphAction[] = []
        mountBoard(actions)
        await withServer(async () => {
            const from = getPortCenter("img1", "img1-out-image")
            const to = getPortCenter("img2", "img2-in-image")
            expect(from && to ? "ports on screen" : "a port is missing").toBe("ports on screen")

            await ui("ui_path", { points: [from!, { x: from!.x + 30, y: from!.y }, to!], steps: 6 })
            flushAll()

            const wired = actions.filter(a => a.type === "addConnection" || a.type === "replaceConnection")
            expect(wired.length).toBe(1)
            const conn = wired[0].type === "addConnection" ? wired[0].connection : wired[0].type === "replaceConnection" ? wired[0].connection : null
            expect(conn ? `${conn.fromNodeId}>${conn.toNodeId}` : "none").toBe("img1>img2")
            expect(getText("debug-drag-state")).toBe("idle")
        })
    })
})
