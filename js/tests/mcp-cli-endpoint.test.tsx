// /cli: the plain-text board surface behind the `magerie` shell command
// (#618 review). Same tools/resources as /mcp, JSON-RPC framed server-side,
// exit code = HTTP status. Pinned through the real transport handler with a
// bearer token, so the auth gate and routing are exercised, not bypassed.

import { describe, test, expect } from "./framework"
import { createMCPServer, createTransportHandler, instanceLabel } from "../src/mcp"
import type { MCPContext, TransportRequest, TransportResponse, ToolHandler } from "../src/mcp"

function mockContext(): MCPContext {
    return {
        listWindows: () => [{ id: "main", documentName: "Doc", filePath: null, isDirty: false, isActive: true,
            viewport: { x: 0, y: 0, scale: 1, width: 100, height: 100 }, userGraphPath: [],
            graphUri: "magerie://window/main/graph", pipelineUri: "magerie://window/main/pipeline" }],
        getActiveWindowId: () => "main",
        getGraph: () => ({ nodes: [], connections: [], viewport: { x: 0, y: 0, scale: 1, width: 100, height: 100 } }),
        getUserGraphPath: () => [],
        on: () => () => {},
    } as unknown as MCPContext
}

const TOKEN = "t0k3n"
function req(body: unknown, over: Partial<TransportRequest> = {}): TransportRequest {
    return {
        requestId: 1, method: "POST", path: "/cli", body: typeof body === "string" ? body : JSON.stringify(body),
        contentType: "application/json", origin: "", host: "localhost", accept: "*/*",
        mcpSessionId: "", mcpProtocolVersion: "", authorization: `Bearer ${TOKEN}`,
        ...over,
    }
}

const echoTool: ToolHandler = {
    definition: { name: "echo", description: "echoes", inputSchema: { type: "object", properties: { s: { type: "string" } } } },
    handle: (args) => {
        if (args.fail) return { content: [{ type: "text", text: "boom" }], isError: true }
        if (typeof args.rows === "boolean") {
            const data = { success: args.rows, results: [{ index: 0, success: args.rows }] }
            return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data }
        }
        return { content: [{ type: "text", text: `echo:${String(args.s ?? "")}` }, { type: "image", data: "AAAA", mimeType: "image/png" }] }
    },
}

/** The /cli path is async, so the transport defers it (status 0 +
 *  deferred) and completes through the injected sink; `h` resolves to the
 *  completed response either way, and a fresh request id per call keeps
 *  the completions apart. */
function makeHandler() {
    const server = createMCPServer(mockContext())
    server.registerTool(echoTool)
    server.registerTool(peekTool)
    const pending = new Map<number, (r: TransportResponse) => void>()
    const handler = createTransportHandler(server, {
        token: TOKEN,
        completeRequest: (id, r) => { pending.get(id)?.(r); pending.delete(id) },
    })
    let nextId = 1
    return (r: TransportRequest): Promise<TransportResponse> => {
        const id = nextId++
        return new Promise<TransportResponse>((resolve) => {
            pending.set(id, resolve)
            const direct = handler({ ...r, requestId: id })
            if (!direct.deferred) { pending.delete(id); resolve(direct) }
        })
    }
}

const peekTool: ToolHandler = {
    definition: { name: "peek", description: "reads", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
    handle: () => ({ content: [{ type: "text", text: "peeked" }] }),
}

describe("mcp /cli guard: no change lands on a guessed window (docs/design/driving-magerie.md)", () => {
    test("several open, nothing named: a read goes through, a change is 409 and says why", async () => {
        const h = makeHandler()
        const read = await h(req({ op: "call", tool: "peek", args: {}, guard: "frontmost-read", open: 3 }))
        expect(read.status).toBe(200)
        expect(read.body).toBe("peeked")
        const write = await h(req({ op: "call", tool: "echo", args: { s: "x" }, guard: "frontmost-read", open: 3 }))
        expect(write.status).toBe(409)
        expect(write.body.includes("3 Magerie windows are open, so a change needs --target. Nothing was changed.")).toBe(true)
        // A ui verb with a writing tool behind it is a change too; the board op is a read.
        expect((await h(req({ op: "board", guard: "frontmost-read", open: 2 }))).status).toBe(200)
    })

    test("--target frontmost is for reads; named, only and home windows take changes", async () => {
        const h = makeHandler()
        const front = await h(req({ op: "call", tool: "echo", args: { s: "x" }, guard: "frontmost", open: 2 }))
        expect(front.status).toBe(409)
        expect(front.body.includes("--target frontmost is for reads only")).toBe(true)
        for (const guard of ["named", "only", "home", undefined]) {
            const ok = await h(req({ op: "call", tool: "echo", args: { s: "y" }, guard, open: 2 }))
            expect(ok.status).toBe(200)
            expect(ok.body.startsWith("echo:y")).toBe(true)
        }
    })

    test("every answer names the window it acted on (X-Magerie-Target), a refusal included", async () => {
        const h = makeHandler()
        for (const body of [{ op: "tools" }, { op: "call", tool: "echo", args: {}, guard: "frontmost-read", open: 2 }]) {
            const res = await h(req(body))
            const header = (res.headers ?? []).find(x => x.key === "X-Magerie-Target")
            expect(header !== undefined).toBe(true)
            expect(header!.value.includes("\"Doc\" untitled")).toBe(true)
        }
    })
})

describe("mcp /cli endpoint (#618)", () => {
    test("bearer gate and method gate apply to /cli", async () => {
        const h = makeHandler()
        expect((await h(req({ op: "tools" }, { authorization: "" }))).status).toBe(401)
        expect((await h(req({ op: "tools" }, { method: "GET" }))).status).toBe(405)
    })

    test("works as the FIRST request the server ever sees (initialize is implied)", async () => {
        const h = makeHandler()
        const res = await h(req({ op: "tools" }))
        expect(res.status).toBe(200)
        expect(res.contentType.startsWith("text/plain")).toBe(true)
        expect(res.body.includes("echo\n  echoes\n  input: {")).toBe(true)
    })

    test("call: text content, exit 22 on tool error, images described not dumped", async () => {
        const h = makeHandler()
        const ok = await h(req({ op: "call", tool: "echo", args: { s: "hi" } }))
        expect(ok.status).toBe(200)
        expect(ok.body).toBe("echo:hi\n[image image/png, ~3 bytes; to see it from a shell: magerie picture <node> -o <file.png>]")
        const bad = await h(req({ op: "call", tool: "echo", args: { fail: true } }))
        expect(bad.status).toBe(422)
        expect(bad.body).toBe("boom")
        // An unknown tool is a refusal a script acts on: 422 (exit 22), with the reason.
        const unknown = await h(req({ op: "call", tool: "nope" }))
        expect(unknown.status).toBe(422)
        expect(unknown.body.length).toBeGreaterThan(0)
        expect((await h(req({ op: "call", tool: "echo", args: [1] }))).status).toBe(400)
    })

    // A batch whose answer is {success: false} failed, for a script: exit 22
    // with the whole answer, so `&&` stops and the rows say which step.
    test("call: an answer of success false is 422 (exit 22) with the rows; success true is 200", async () => {
        const h = makeHandler()
        const failed = await h(req({ op: "call", tool: "echo", args: { rows: false } }))
        expect([failed.status, failed.body]).toEqual([422, '{"success":false,"results":[{"index":0,"success":false}]}'])
        expect((await h(req({ op: "call", tool: "echo", args: { rows: true } }))).status).toBe(200)
    })

    test("read + board + resources", async () => {
        const h = makeHandler()
        const win = await h(req({ op: "read", uri: "magerie://windows" }))
        expect(win.status).toBe(200)
        expect(win.body.includes("\"documentName\": \"Doc\"")).toBe(true)
        expect((await h(req({ op: "read", uri: "magerie://nope" }))).status).toBe(404)
        const board = await h(req({ op: "board" }))
        expect(board.status).toBe(200)
        // Which app answered comes first (item 24), then the windows.
        expect(board.body.startsWith(`# ${instanceLabel()}\n# windows\n`)).toBe(true)
        expect(board.body.includes("# graph magerie://window/main/graph\n")).toBe(true)
        const list = await h(req({ op: "resources" }))
        expect(list.status).toBe(200)
        expect(list.body.includes("magerie://windows")).toBe(true)
    })

    test("malformed bodies are 400 with a magerie: message", async () => {
        const h = makeHandler()
        expect((await h(req("not json"))).status).toBe(400)
        expect((await h(req({ op: "dance" }))).body.includes("unknown op")).toBe(true)
    })
})
