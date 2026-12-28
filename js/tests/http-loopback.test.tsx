// Real-runtime verification of the platform HTTP client (#161).
//
// The first-cut WinHTTP client shipped without on-hardware verification, and
// the AI Image / AI Audio nodes (#433-#435) now ride magerie.http for real
// requests. This pins the client end-to-end IN-PROCESS with no external
// network: magerie.mcp.startServer hosts the same localhost HTTP server the
// MCP transport uses, and magerie.http.request round-trips a POST through the
// real stack - socket connect, request formatting, header + body upload,
// response read, TaskQueue worker -> main-thread callback marshalling.
//
// The server handler runs on the main thread via HTTPServer::ProcessPending
// (pumped from App::Update), and the client callback lands on the main thread
// too - the await-poll below keeps the frame loop turning for both.

import { skip, describe, test, expect, missing } from "./framework"
import { TEST_PORTS } from "./ports"

// The MCP surface is declared locally by mcp/transport.ts, not on the global
// magerie type; mirror the members this test needs.
interface McpSurface {
    startServer(
        port: number,
        handler: (req: { method: string; path: string; body: string; contentType: string }) =>
            { status: number; contentType: string; body: string },
    ): boolean
    stopServer(): void
    isRunning(): boolean
}

const mcpOf = (): McpSurface | undefined =>
    (magerie as unknown as { mcp?: McpSurface }).mcp

const PORT = TEST_PORTS.httpLoopback
const PORT_BINARY = TEST_PORTS.httpLoopbackBinary

async function awaitResponse<T>(get: () => T | null, timeoutMs: number): Promise<T | null> {
    const start = Date.now()
    while (!get() && Date.now() - start < timeoutMs) {
        await new Promise((r) => setTimeout(r, 16))
    }
    return get()
}

describe("platform HTTP client loopback (#161)", () => {
    test("POST round-trip through the real localhost stack", async () => {
        const mcp = mcpOf()
        if (typeof magerie === "undefined" || !magerie.http || !mcp) return skip(missing("http"))

        const seen: { method?: string; path?: string; body?: string } = {}
        const started = mcp.startServer(PORT, (req) => {
            seen.method = req.method
            seen.path = req.path
            seen.body = req.body
            return { status: 200, contentType: "application/json", body: JSON.stringify({ echoed: req.body }) }
        })
        expect(started).toBe(true)
        if (!started) return

        try {
            let response: { ok: boolean; status: number; body: string; error?: string } | null = null
            magerie.http.request(
                {
                    url: `http://127.0.0.1:${PORT}/echo`,
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: "{\"ping\":42}",
                    timeoutSeconds: 10,
                },
                (r) => { response = { ...r, body: r.body ?? "" } },
            )
            const resp = await awaitResponse(() => response, 10000)
            expect(resp).not.toBe(null)
            if (!resp) return
            expect(resp.ok).toBe(true)
            expect(resp.status).toBe(200)
            expect(JSON.parse(resp.body).echoed).toBe("{\"ping\":42}")
            // The server saw exactly what the client claims it sent.
            expect(seen.method).toBe("POST")
            expect(seen.path).toBe("/echo")
            expect(seen.body).toBe("{\"ping\":42}")
        } finally {
            mcp.stopServer()
        }
    })

    // H1 (docs/agent-access-research.md). The server bound IPv4 loopback
    // only, while every URL Magerie publishes said `localhost`, which macOS
    // resolves to ::1 FIRST. Nothing then owned [::1]:<port>: any local
    // process could bind it without a privilege or a collision, and every
    // client following a `localhost` URL delivered its bearer token there
    // (reproduced 3/3 by the review with two scratch listeners). The server
    // now owns BOTH loopbacks on its port, so a request to [::1] lands here,
    // and a squatter's bind on it fails.
    test("the server owns [::1] on its port too, not just 127.0.0.1 (H1)", async () => {
        const mcp = mcpOf()
        if (typeof magerie === "undefined" || !magerie.http || !mcp) return skip(missing("http"))
        const P = TEST_PORTS.httpLoopbackV6
        let hits = 0
        const started = mcp.startServer(P, () => { hits++; return { status: 200, contentType: "text/plain", body: "magerie" } })
        expect(started).toBe(true)
        if (!started) return
        try {
            const get = async (url: string) => {
                let r: { ok: boolean; status: number; body: string; error?: string } | null = null
                magerie.http.request({ url, timeoutSeconds: 5 }, x => { r = { ...x, body: x.body ?? "" } })
                return awaitResponse(() => r, 8000)
            }
            // Liveness: the IPv4 path this server always served.
            const v4 = await get(`http://127.0.0.1:${P}/h1`)
            expect(v4 !== null && v4.ok && v4.body === "magerie").toBe(true)
            // The claim: the IPv6 loopback on the same port is Magerie too.
            const v6 = await get(`http://[::1]:${P}/h1`)
            expect(v6 !== null && v6.ok && v6.body === "magerie").toBe(true)
            expect(hits).toBe(2)
        } finally {
            mcp.stopServer()
        }
    })

    test("connection refused reports a clean error callback (no hang, no crash)", async () => {
        if (typeof magerie === "undefined" || !magerie.http) return skip(missing("http"))
        let response: { ok: boolean; status: number; error?: string } | null = null
        // Discard port 9 on loopback: nothing listens in the test host, so the
        // TCP connect refuses quickly and the error path must marshal cleanly.
        magerie.http.request({ url: "http://127.0.0.1:9/", timeoutSeconds: 5 }, (r) => { response = r })
        const resp = await awaitResponse(() => response, 8000)
        expect(resp).not.toBe(null)
        if (!resp) return
        expect(resp.ok).toBe(false)
    })

    // Binary request bodies (6b9c0332)
    //
    // magerie.http.request honoured only a STRING body: JS_IsString gated the
    // read, so a Uint8Array was dropped and the request went out EMPTY. For a
    // content-addressed upload (the /share blob store PUTs raw bytes whose
    // SHA-256 the server verifies) that surfaces as a hash mismatch, which
    // reads like a backend bug. Nothing covered it: share-client.test.tsx
    // stubs the http layer, and the round-trip above only ever sent a string.
    //
    // Both cases below were confirmed RED against the pre-fix binding - the
    // server saw "" - so they are evidence, not decoration.

    test("a Uint8Array body reaches the server intact", async () => {
        const mcp = mcpOf()
        if (typeof magerie === "undefined" || !magerie.http || !mcp) return skip(missing("http"))

        // 4096 printable bytes: long enough to cross a write boundary, ASCII so
        // the server's string-typed body surface reports it faithfully.
        const N = 4096
        const bytes = new Uint8Array(N)
        for (let i = 0; i < N; i++) bytes[i] = 33 + (i % 94)
        let expected = ""
        for (let i = 0; i < N; i++) expected += String.fromCharCode(bytes[i])

        const seen: { body?: string; len?: number } = {}
        const started = mcp.startServer(PORT_BINARY, (req) => {
            seen.body = req.body
            seen.len = req.body.length
            return { status: 200, contentType: "application/json", body: JSON.stringify({ len: req.body.length }) }
        })
        expect(started).toBe(true)
        if (!started) return

        try {
            let response: { ok: boolean; status: number; body: string; error?: string } | null = null
            magerie.http.request(
                {
                    url: `http://127.0.0.1:${PORT_BINARY}/blob`,
                    method: "PUT",
                    headers: { "Content-Type": "application/octet-stream" },
                    body: bytes,
                    timeoutSeconds: 10,
                },
                (r) => { response = { ...r, body: r.body ?? "" } },
            )
            const resp = await awaitResponse(() => response, 10000)
            expect(resp).not.toBe(null)
            if (!resp) return
            expect(resp.ok).toBe(true)
            // Pre-fix this was 0: the body was silently dropped.
            expect(seen.len).toBe(N)
            expect(seen.body).toBe(expected)
        } finally {
            mcp.stopServer()
        }
    })

    test("an ArrayBuffer body reaches the server intact", async () => {
        const mcp = mcpOf()
        if (typeof magerie === "undefined" || !magerie.http || !mcp) return skip(missing("http"))

        // The ArrayBuffer branch is reached by JS_GetArrayBuffer directly; the
        // Uint8Array case above goes through JS_GetTypedArrayBuffer instead, so
        // both need their own probe.
        const text = "arraybuffer-path-check"
        const buf = new ArrayBuffer(text.length)
        const view = new Uint8Array(buf)
        for (let i = 0; i < text.length; i++) view[i] = text.charCodeAt(i)

        const seen: { body?: string } = {}
        const started = mcp.startServer(PORT_BINARY, (req) => {
            seen.body = req.body
            return { status: 200, contentType: "text/plain", body: "ok" }
        })
        expect(started).toBe(true)
        if (!started) return

        try {
            let response: { ok: boolean } | null = null
            magerie.http.request(
                {
                    url: `http://127.0.0.1:${PORT_BINARY}/blob`,
                    method: "PUT",
                    body: buf,
                    timeoutSeconds: 10,
                },
                (r) => { response = r },
            )
            const resp = await awaitResponse(() => response, 10000)
            expect(resp).not.toBe(null)
            if (!resp) return
            expect(seen.body).toBe(text)
        } finally {
            mcp.stopServer()
        }
    })
})
