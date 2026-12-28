// Agent server HTTP hardening (#693, docs/agent-access-research.md L1 + L3).
// L2 (no browser Origin) lives with the other Origin tests in
// mcp-transport-origin.test.tsx.
//
// L1: the request head was searched for the FIRST "origin:" / "host:" / ...
// anywhere in it. One sitting inside another header's value hid the real
// header, which then read empty, and empty passes the Origin / Host gates.
// The parser now reads one header per line by its exact name, refuses bare
// LF / CR / NUL and obs-fold, and refuses a second Host / Origin /
// Authorization / Content-Length / Mcp-Session-Id.
//
// L3: an idle connection held a read worker for the full 5 s receive timeout,
// so as many idle sockets as there are workers stalled every request. The
// head now has its own 2 s deadline. And a body with a NUL no longer reaches
// JS truncated at it.

import { skip, describe, test, expect, missing } from "./framework"
import { TEST_PORTS } from "./ports"

interface McpSurface {
    startServer(
        port: number,
        handler: (req: { method: string; path: string; body: string }) =>
            { status: number; contentType: string; body: string },
    ): boolean
    stopServer(): void
}
const mcpOf = (): McpSurface | undefined => (magerie as unknown as { mcp?: McpSurface }).mcp

const parse = (lines: string[]) => magerie._parseHTTPHeadForTests(lines.join("\r\n"))

async function awaitResponse<T>(get: () => T | null, timeoutMs: number): Promise<T | null> {
    const start = Date.now()
    while (!get() && Date.now() - start < timeoutMs) {
        await new Promise((r) => setTimeout(r, 16))
    }
    return get()
}

describe("#693 L1: the request head is parsed line by line", () => {
    test("a well-formed head parses, values trimmed and case kept", () => {
        const r = parse([
            "POST /mcp HTTP/1.1",
            "Host: 127.0.0.1:7896",
            "Authorization: Bearer abc",
            "Content-Length: 12",
            "X-Anything:   kept  ",
        ])
        expect(r).toEqual({ method: "POST", path: "/mcp", host: "127.0.0.1:7896", origin: "", authorization: "Bearer abc", contentLength: 12 })
    })

    test("a header inside another header's value does not hide the real one", () => {
        // The smuggle: the first "origin:" in the head is inside X-Note's
        // value. The old first-occurrence lookup found it mid-line, rejected
        // it as not at start-of-line, and read Origin as EMPTY - which the
        // gate allows. The real Origin must be the one the gate sees.
        const r = parse([
            "POST /mcp HTTP/1.1",
            "X-Note: see origin: nothing and host: nothing",
            "Origin: http://evil.com",
            "Host: evil.com",
        ])
        expect(r?.origin).toBe("http://evil.com")
        expect(r?.host).toBe("evil.com")
    })

    test("a second Host, Origin, Authorization, Content-Length or Mcp-Session-Id is refused", () => {
        const base = ["POST /mcp HTTP/1.1", "Host: localhost"]
        // Liveness: the same head with ONE of each parses.
        expect(parse([...base, "Origin: a", "Authorization: Bearer x", "Content-Length: 1", "Mcp-Session-Id: s"]) !== null).toBe(true)
        expect(parse([...base, "Host: evil.com"])).toBe(null)
        expect(parse([...base, "Origin: a", "origin: b"])).toBe(null)
        expect(parse([...base, "Authorization: Bearer x", "AUTHORIZATION: Bearer y"])).toBe(null)
        expect(parse([...base, "Content-Length: 1", "Content-Length: 1"])).toBe(null)
        expect(parse([...base, "Mcp-Session-Id: s", "Mcp-Session-Id: t"])).toBe(null)
    })

    test("bare LF, bare CR, NUL and obs-fold are refused", () => {
        expect(magerie._parseHTTPHeadForTests("POST /mcp HTTP/1.1\r\nHost: localhost\nOrigin: http://evil.com")).toBe(null)
        expect(magerie._parseHTTPHeadForTests("POST /mcp HTTP/1.1\r\nHost: localhost\rOrigin: http://evil.com")).toBe(null)
        expect(magerie._parseHTTPHeadForTests("POST /mcp HTTP/1.1\r\nHost: local\u0000host")).toBe(null)
        expect(parse(["POST /mcp HTTP/1.1", "X-A: one", " Origin: http://evil.com"])).toBe(null)
        // Liveness for the four above: the clean head parses.
        expect(magerie._parseHTTPHeadForTests("POST /mcp HTTP/1.1\r\nHost: localhost") !== null).toBe(true)
    })

    test("malformed names, lengths, versions and any Transfer-Encoding are refused", () => {
        expect(parse(["POST /mcp HTTP/1.1", "Host : evil.com"])).toBe(null)
        expect(parse(["POST /mcp HTTP/1.1", ": nameless"])).toBe(null)
        expect(parse(["POST /mcp HTTP/1.1", "NoColonHere"])).toBe(null)
        expect(parse(["POST /mcp HTTP/1.1", "Content-Length: 12abc"])).toBe(null)
        expect(parse(["POST /mcp HTTP/1.1", "Content-Length: -1"])).toBe(null)
        expect(parse(["POST /mcp HTTP/1.1", "Transfer-Encoding: identity"])).toBe(null)
        expect(parse(["POST /mcp HTTP/2.0"])).toBe(null)
        expect(parse(["POST  /mcp HTTP/1.1"])).toBe(null)
        expect(parse(["POST /mcp HTTP/1.1 extra"])).toBe(null)
    })
})

describe("#693 L3: idle sockets and NUL bodies", () => {
    test("a body with a NUL reaches the handler whole", async () => {
        const mcp = mcpOf()
        if (!magerie.http || !mcp) return skip(missing("http"))
        const P = TEST_PORTS.hardeningNul
        // "ab\0cd" plus padding: the NUL sits early, so a truncating copy
        // would lose almost everything.
        const bytes = new Uint8Array(64)
        for (let i = 0; i < bytes.length; i++) bytes[i] = 97 + (i % 26)
        bytes[2] = 0
        const seen: { len?: number; nulAt?: number } = {}
        expect(mcp.startServer(P, (req) => {
            seen.len = req.body.length
            seen.nulAt = req.body.indexOf("\u0000")
            return { status: 200, contentType: "text/plain", body: "ok" }
        })).toBe(true)
        try {
            let r: { ok: boolean; status: number } | null = null
            magerie.http.request({ url: `http://127.0.0.1:${P}/nul`, method: "POST", body: bytes, timeoutSeconds: 5 }, x => { r = x })
            const resp = await awaitResponse(() => r, 8000)
            expect(resp !== null && resp.ok).toBe(true)
            expect(seen).toEqual({ len: 64, nulAt: 2 })
        } finally {
            mcp.stopServer()
        }
    })

    test("idle sockets holding every worker do not stall a real request", async () => {
        const mcp = mcpOf()
        if (!magerie.http || !mcp) return skip(missing("http"))
        const P = TEST_PORTS.hardeningWorkers
        const WORKERS = 4 // HTTPServer.cpp WORKER_POOL_SIZE
        let served = 0
        expect(mcp.startServer(P, () => { served++; return { status: 200, contentType: "text/plain", body: "live" } })).toBe(true)
        try {
            // One idle connection per worker, queued AHEAD of the real
            // request. Before the head deadline each held its worker for the
            // 5 s receive timeout, so the request waited 5 s; now each is
            // dropped at 2 s. The client gives up at 4 s, between the two.
            expect(magerie._openIdleSocketsForTests(P, WORKERS)).toBe(WORKERS)
            let r: { ok: boolean; status: number; body: string } | null = null
            magerie.http.request({ url: `http://127.0.0.1:${P}/live`, timeoutSeconds: 4 }, x => { r = { ...x, body: x.body ?? "" } })
            const resp = await awaitResponse(() => r, 6000)
            expect(resp !== null && resp.ok && resp.body === "live").toBe(true)
            // Liveness: the idle sockets never became requests.
            expect(served).toBe(1)
        } finally {
            magerie._closeIdleSocketsForTests()
            mcp.stopServer()
        }
    })
})
