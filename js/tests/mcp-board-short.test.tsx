// `magerie board`'s short form (#1355). A cold agent's first call printed
// 57.8 KB of JSON for the 29-node steam-showcase board: every node's params,
// layers and ports. It spilled out of the agent's tool output, and two more
// calls went on finding one node's name. The short form is what an agent
// needs first: each node's id, type and name, and the wires, in a couple of
// KB. The full JSON is still one flag away, and a bare {op:"board"} (the
// bench script's) still answers in full.
//
// Pinned through the real /cli transport handler on the issue's own board.

import { describe, describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec } from "./terminal-cli-harness"
import { createMCPServer, createTransportHandler, instanceLabel } from "../src/mcp"
import type { MCPContext, TransportRequest, TransportResponse, GraphSnapshot, NodeSnapshot } from "../src/mcp"
import { buildSteamShowcase } from "../src/fixtures/steam-showcase"

const TOKEN = "t0k3n"

/** A GUID as long as the app's (the fixture's ids are short, `n001-image`):
 *  the size bound has to hold for real ids. */
function guid(i: number): string {
    const h = (i * 2654435761 >>> 0).toString(16).padStart(8, "0")
    return `${h}-4a1b-4c2d-8e3f-${h}${h.slice(0, 4)}`
}

/** The steam-showcase board as the graph resource serves it, with app-length ids. */
function showcaseSnapshot(): GraphSnapshot {
    const g = buildSteamShowcase()
    const ids = new Map(g.nodes.map((n, i) => [n.id, guid(i + 1)]))
    const port = (nodeId: string, portId: string) => `${ids.get(nodeId)}${portId.slice(nodeId.length)}`
    const nodes: NodeSnapshot[] = g.nodes.map(n => ({
        id: ids.get(n.id)!,
        type: n.type,
        label: n.label ?? "",
        position: { x: n.x, y: n.y },
        dimensions: { width: n.width ?? 200, height: n.height ?? 200 },
        params: (n.params ?? {}) as Record<string, unknown>,
        inputs: (n.inputs ?? []).map(p => ({ id: port(n.id, p.id), name: p.name, type: p.type, connected: g.connections.some(c => c.toPortId === p.id) })),
        outputs: (n.outputs ?? []).map(p => ({ id: port(n.id, p.id), name: p.name, type: p.type, connected: g.connections.some(c => c.fromPortId === p.id) })),
        isHidden: false,
        isSelected: false,
        isInViewport: true,
    })) as NodeSnapshot[]
    return {
        graphPath: [],
        isUserLevel: true,
        nodes,
        connections: g.connections.map((c, i) => ({ id: guid(1000 + i), fromNodeId: ids.get(c.fromNodeId)!, fromPortId: port(c.fromNodeId, c.fromPortId),
            toNodeId: ids.get(c.toNodeId)!, toPortId: port(c.toNodeId, c.toPortId) })),
        viewport: { x: 0, y: 0, scale: 1, width: 1728, height: 1000 },
        visibleNodeIds: nodes.map(n => n.id),
        selectedNodeIds: [],
    }
}

function makeHandler(snapshot: GraphSnapshot) {
    const ctx = {
        listWindows: () => [{ id: "main", documentName: "Steam Showcase", filePath: null, isDirty: false, isActive: true,
            viewport: snapshot.viewport, userGraphPath: [],
            graphUri: "magerie://window/main/graph", pipelineUri: "magerie://window/main/pipeline" }],
        getActiveWindowId: () => "main",
        getGraph: () => snapshot,
        getUserGraphPath: () => [],
        on: () => () => {},
    } as unknown as MCPContext
    const server = createMCPServer(ctx)
    const pending = new Map<number, (r: TransportResponse) => void>()
    const handler = createTransportHandler(server, {
        token: TOKEN,
        completeRequest: (id, r) => { pending.get(id)?.(r); pending.delete(id) },
    })
    let nextId = 1
    return (body: unknown): Promise<TransportResponse> => {
        const id = nextId++
        const r: TransportRequest = {
            requestId: id, method: "POST", path: "/cli", body: JSON.stringify(body),
            contentType: "application/json", origin: "", host: "localhost", accept: "*/*",
            mcpSessionId: "", mcpProtocolVersion: "", authorization: `Bearer ${TOKEN}`,
        }
        return new Promise<TransportResponse>((resolve) => {
            pending.set(id, resolve)
            const direct = handler(r)
            if (!direct.deferred) { pending.delete(id); resolve(direct) }
        })
    }
}

/** UTF-8 bytes, as the shell receives them (QuickJS has no TextEncoder). */
function bytes(s: string): number {
    let n = 0
    for (const ch of s) {
        const c = ch.codePointAt(0)!
        n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
    }
    return n
}

describe("magerie board: a short form a cold agent can read (#1355)", () => {
    test("the steam-showcase board in under 3 KB: every node's id, type and name, and every wire", async () => {
        const snap = showcaseSnapshot()
        // Liveness: the board the issue measured (its fixture: 28 nodes; the
        // open app showed 29), not an empty one.
        expect(snap.nodes.length).toBe(28)
        expect(snap.connections.length > 10).toBe(true)

        const h = makeHandler(snap)
        const res = await h({ op: "board", form: "short" })
        expect(res.status).toBe(200)
        const text = res.body
        expect(bytes(text) < 3 * 1024).toBe(true)

        // Which app answered still comes first, then the window.
        expect(text.startsWith(`# ${instanceLabel()}\n`)).toBe(true)
        expect(text.includes("\"Steam Showcase\"")).toBe(true)

        for (const n of snap.nodes) {
            const line = text.split("\n").find(l => l.startsWith(n.id))
            expect(line !== undefined).toBe(true)
            expect(line!.includes(` ${n.type}`)).toBe(true)
            if (n.label) expect(line!.includes(`"${n.label}"`)).toBe(true)
        }
        // Each wire under the node it feeds, from a node the list names.
        const wires = text.split("\n").filter(l => l.startsWith("    ") && l.includes(" <- "))
        expect(wires.length).toBe(snap.connections.length)
        const blur = snap.nodes.find(n => n.label === "Bloom Blur")!
        const after = text.split("\n").slice(text.split("\n").findIndex(l => l.startsWith(blur.id)) + 1)
        expect(after[0]).toBe("    Image <- \"Sunset Balloon\"")

        // It says where the rest is.
        expect(text.includes("magerie board --full")).toBe(true)
    })

    test("the full form is still there: --full's op, and a bare op as the bench script sends it", async () => {
        const snap = showcaseSnapshot()
        const h = makeHandler(snap)
        for (const body of [{ op: "board", form: "full" }, { op: "board" }]) {
            const res = await h(body)
            expect(res.status).toBe(200)
            expect(res.body.startsWith(`# ${instanceLabel()}\n# windows\n`)).toBe(true)
            const at = res.body.indexOf("\n", res.body.indexOf("# graph "))
            const graph = JSON.parse(res.body.slice(at + 1)) as GraphSnapshot
            expect(graph.nodes.length).toBe(28)
            expect(graph.nodes.every(n => n.params !== undefined)).toBe(true)
        }
    })
})

/** The repo's script in a real Terminal node shell, against a stand-in
 *  server that keeps what each /cli call sent. */
function boardCommand(cli: string, helper: string, flags: string, tag: string): string {
    const url = `http://127.0.0.1:${TEST_PORTS.cliBoardForm}/mcp`
    return WINDOWS
        ? `$env:MAGERIE_MCP_URL='${url}'; $env:MAGERIE_MCP_HELPER='${helper}'; & '${cli}' board ${flags}; echo "${tag}=$LASTEXITCODE"`
        : `MAGERIE_MCP_URL=${url} MAGERIE_MCP_HELPER=${helper} ${cli} board ${flags}; echo ${tag}=$?`
}

describeIf(AVAILABLE, "magerie board: the CLI asks for the short form, --full for the JSON (#1355)", () => {
    test("board sends form short, board --full sends full, another option is a usage error (exit 2) that sends nothing", { timeout: 60000 }, async () => {
        const mcp = mcpOf()!
        const sent: string[] = []
        expect(mcp.startServer(TEST_PORTS.cliBoardForm, (req) => {
            if (req.path.startsWith("/cli")) sent.push(req.body ?? "")
            return { status: 200, contentType: "text/plain", body: "BOARD-FORM-OK" }
        })).toBe(true)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const helper = magerie.fs.join(dir, WINDOWS ? "helper.cmd" : "helper")
        writeExec(helper, WINDOWS
            ? '@echo {"Authorization": "Bearer BOARD-FORM-TOKEN"}\r\n'
            : '#!/bin/sh\nprintf \'{"Authorization": "Bearer BOARD-FORM-TOKEN"}\'\n')
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            await run(id, boardCommand(cli, helper, "", "bshort"), /(^|\n)bshort=\d+/m, "board")
            expect(/(^|\n)bshort=0( |$)/m.test(screen(id))).toBe(true)
            expect(sent.length).toBe(1)
            const body0 = JSON.parse(sent[0]) as { op: string; form?: string }
            expect(body0.op).toBe("board")
            expect(body0.form).toBe("short")

            await run(id, boardCommand(cli, helper, "--full", "bfull"), /(^|\n)bfull=\d+/m, "board --full")
            expect(/(^|\n)bfull=0( |$)/m.test(screen(id))).toBe(true)
            expect(sent.length).toBe(2)
            const body1 = JSON.parse(sent[1]) as { op: string; form?: string }
            expect(body1.op).toBe("board")
            expect(body1.form).toBe("full")

            await run(id, boardCommand(cli, helper, "--brief", "bbad"), /(^|\n)bbad=\d+/m, "board --brief")
            expect(/(^|\n)bbad=2( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("board: unknown option --brief")).toBe(true)
            expect(sent.length).toBe(2)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })
})
