// MCP Transport: Origin / Host header validation + request-handler gating.
// Guards against DNS rebinding attacks on the localhost MCP server.

import { describe, test, expect } from "./framework"
import { isAllowedOrigin, isAllowedHost, createTransportHandler, createMCPContext, createMCPServer } from "../src/mcp"
import type { MCPAppRefs, TransportRequest } from "../src/mcp"

declare const magerie: { crypto: { randomHex(nBytes: number): string } }

// #693 L2: only non-browser clients are served, and a browser always sends
// Origin, so the gate passes an ABSENT Origin and nothing else. The old
// allowlist passed any loopback origin whatever its port, so a page on some
// other localhost app got the CORS echo; every row below used to be allowed.
describe("isAllowedOrigin: only an absent Origin passes (#693 L2)", () => {
    test("empty string (CLI clients omit Origin)", () => {
        expect(isAllowedOrigin("")).toBe(true)
    })

    test("every loopback origin is rejected, with or without a port", () => {
        for (const o of [
            "http://localhost", "http://localhost:7896", "https://localhost", "https://localhost:7896",
            "http://127.0.0.1", "http://127.0.0.1:7896", "http://[::1]", "http://[::1]:7896",
            "http://LOCALHOST:7896", "HTTP://localhost", "http://localhost:3000", "http://localhost/",
        ]) {
            expect({ o, allowed: isAllowedOrigin(o) }).toEqual({ o, allowed: false })
        }
    })
})

describe("isAllowedOrigin: rejected (DNS rebinding & foreign origins)", () => {
    test("http://evil.com (classic rebinding attack vector)", () => {
        expect(isAllowedOrigin("http://evil.com")).toBe(false)
    })

    test("http://evil.com:7896 (even on our port)", () => {
        expect(isAllowedOrigin("http://evil.com:7896")).toBe(false)
    })

    test("https://evil.com", () => {
        expect(isAllowedOrigin("https://evil.com")).toBe(false)
    })

    test("subdomain tricks (localhost.evil.com)", () => {
        expect(isAllowedOrigin("http://localhost.evil.com")).toBe(false)
    })

    test("path-suffix tricks (127.0.0.1.evil.com)", () => {
        expect(isAllowedOrigin("http://127.0.0.1.evil.com")).toBe(false)
    })

    test("raw IP that looks like localhost (0.0.0.0)", () => {
        expect(isAllowedOrigin("http://0.0.0.0")).toBe(false)
    })

    test("private LAN (192.168.x.x)", () => {
        expect(isAllowedOrigin("http://192.168.1.10")).toBe(false)
    })
})

describe("isAllowedOrigin: rejected (non-http schemes)", () => {
    test("literal 'null' (sandboxed iframe / file:// — can still read cross-origin)", () => {
        expect(isAllowedOrigin("null")).toBe(false)
    })

    test("file:// origin", () => {
        expect(isAllowedOrigin("file:///Users/me/index.html")).toBe(false)
    })

    test("data: URI", () => {
        expect(isAllowedOrigin("data:text/html,<html></html>")).toBe(false)
    })

    test("ws:// (WebSocket)", () => {
        expect(isAllowedOrigin("ws://localhost:7896")).toBe(false)
    })

    test("chrome-extension://", () => {
        expect(isAllowedOrigin("chrome-extension://abc123")).toBe(false)
    })
})

describe("isAllowedOrigin: rejected (malformed)", () => {
    test("no scheme", () => {
        expect(isAllowedOrigin("localhost")).toBe(false)
        expect(isAllowedOrigin("127.0.0.1:7896")).toBe(false)
    })

    test("unterminated IPv6 bracket", () => {
        expect(isAllowedOrigin("http://[::1")).toBe(false)
    })

    test("non-numeric port", () => {
        expect(isAllowedOrigin("http://localhost:abc")).toBe(false)
    })

    test("garbage characters", () => {
        expect(isAllowedOrigin("not a url")).toBe(false)
        expect(isAllowedOrigin("!@#$%^&*()")).toBe(false)
    })

    test("path/query on an origin changes nothing (defensive)", () => {
        expect(isAllowedOrigin("http://localhost/")).toBe(false)
        expect(isAllowedOrigin("http://evil.com/")).toBe(false)
    })
})

describe("isAllowedHost (second DNS-rebinding guard)", () => {
    test("missing Host allowed (CLI / HTTP/1.0)", () => {
        expect(isAllowedHost("")).toBe(true)
    })

    test("loopback hostnames (with and without port)", () => {
        expect(isAllowedHost("localhost")).toBe(true)
        expect(isAllowedHost("localhost:7896")).toBe(true)
        expect(isAllowedHost("127.0.0.1:7896")).toBe(true)
        expect(isAllowedHost("[::1]")).toBe(true)
        expect(isAllowedHost("[::1]:7896")).toBe(true)
        expect(isAllowedHost("LOCALHOST:7896")).toBe(true)
    })

    test("rebound / foreign hosts rejected", () => {
        expect(isAllowedHost("evil.com")).toBe(false)
        expect(isAllowedHost("evil.com:7896")).toBe(false)
        expect(isAllowedHost("localhost.evil.com")).toBe(false)
        expect(isAllowedHost("192.168.1.10:7896")).toBe(false)
    })
})

describe("createTransportHandler: gating + routing, no CORS surface", () => {
    function makeMinimalRefs(): MCPAppRefs {
        return {
            getGraph: () => ({ nodes: [], connections: [] }),
            getDocumentName: () => "t.mage",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => null,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {},
            redo: () => {},
            getCanUndo: () => false,
            getCanRedo: () => false,
        }
    }

    function makeHandler() {
        const ctx = createMCPContext(makeMinimalRefs())
        const server = createMCPServer(ctx)
        return createTransportHandler(server, { sessionIdFactory: () => "sess-1" })
    }

    function req(partial: Partial<TransportRequest>): TransportRequest {
        return {
            method: "POST", path: "/mcp", body: "", contentType: "application/json",
            origin: "", host: "", accept: "", mcpSessionId: "", mcpProtocolVersion: "", authorization: "",
            ...partial,
        }
    }

    function header(resp: { headers?: Array<{ key: string; value: string }> }, key: string): string | undefined {
        return resp.headers?.find(h => h.key.toLowerCase() === key.toLowerCase())?.value
    }

    test("rejects a disallowed Origin with 403 and no CORS echo", () => {
        const h = makeHandler()
        const resp = h(req({ method: "GET", origin: "http://evil.com", host: "localhost:7896" }))
        expect(resp.status).toBe(403)
        expect(header(resp, "Access-Control-Allow-Origin")).toBe(undefined)
    })

    test("rejects a rebound Host with 403", () => {
        const h = makeHandler()
        const resp = h(req({ method: "GET", host: "evil.com:7896" }))
        expect(resp.status).toBe(403)
    })

    test("404 for a non-/mcp path", () => {
        const h = makeHandler()
        const resp = h(req({ method: "GET", path: "/nope", host: "localhost" }))
        expect(resp.status).toBe(404)
    })

    test("405 for an unsupported method", () => {
        const h = makeHandler()
        const resp = h(req({ method: "PUT", host: "localhost" }))
        expect(resp.status).toBe(405)
    })

    test("a browser preflight is 403, and OPTIONS is no public preflight (#693 L2)", () => {
        const h = makeHandler()
        // What a page on another localhost app sends before a fetch.
        const pre = h(req({ method: "OPTIONS", origin: "http://localhost:7896", host: "localhost:7896" }))
        expect(pre.status).toBe(403)
        expect(header(pre, "Access-Control-Allow-Origin")).toBe(undefined)
        expect(header(pre, "Access-Control-Allow-Methods")).toBe(undefined)
        // Without an Origin it is just an unsupported method.
        const bare = h(req({ method: "OPTIONS", host: "localhost:7896" }))
        expect(bare.status).toBe(405)
        expect(header(bare, "Access-Control-Allow-Methods")).toBe(undefined)
    })

    test("GET opens an SSE stream on a loopback host", () => {
        const h = makeHandler()
        const resp = h(req({ method: "GET", host: "localhost:7896" }))
        expect(resp.status).toBe(200)
        expect(resp.isSSE).toBe(true)
    })

    test("a loopback Origin, even on our own port, is 403 with no echo (#693 L2)", () => {
        const h = makeHandler()
        const resp = h(req({
            method: "POST",
            origin: "http://localhost:7896",
            host: "localhost:7896",
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
        }))
        expect(resp.status).toBe(403)
        expect(header(resp, "Access-Control-Allow-Origin")).toBe(undefined)
    })

    test("POST from a CLI client (no Origin) gets no CORS header", () => {
        const h = makeHandler()
        const resp = h(req({
            method: "POST",
            host: "localhost:7896",
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
        }))
        expect(resp.status).toBe(200)
        expect(header(resp, "Access-Control-Allow-Origin")).toBe(undefined)
    })

    test("malformed JSON body yields a -32700 parse error", () => {
        const h = makeHandler()
        const resp = h(req({ method: "POST", host: "localhost", body: "{not json" }))
        expect(resp.status).toBe(400)
        const parsed = JSON.parse(resp.body) as { error?: { code?: number } }
        expect(parsed.error?.code).toBe(-32700)
    })
})

describe("createTransportHandler: session lifecycle", () => {
    function makeRefs(): MCPAppRefs {
        return {
            getGraph: () => ({ nodes: [], connections: [] }),
            getDocumentName: () => "t.mage",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => null,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {},
            redo: () => {},
            getCanUndo: () => false,
            getCanRedo: () => false,
        }
    }
    function req(partial: Partial<TransportRequest>): TransportRequest {
        return {
            method: "POST", path: "/mcp", body: "", contentType: "application/json",
            origin: "", host: "localhost", accept: "", mcpSessionId: "", mcpProtocolVersion: "", authorization: "",
            ...partial,
        }
    }
    function header(resp: { headers?: Array<{ key: string; value: string }> }, key: string): string | undefined {
        return resp.headers?.find(h => h.key.toLowerCase() === key.toLowerCase())?.value
    }
    // Counter-based session ids: distinct + deterministic for assertions.
    function makeSeqHandler() {
        const server = createMCPServer(createMCPContext(makeRefs()))
        let n = 0
        return createTransportHandler(server, { sessionIdFactory: () => `sess-${++n}` })
    }
    const INIT = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } })
    const listBody = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: {} })

    test("initialize mints a session id, returned in Mcp-Session-Id", () => {
        const h = makeSeqHandler()
        const resp = h(req({ body: INIT }))
        expect(resp.status).toBe(200)
        expect(header(resp, "Mcp-Session-Id")).toBe("sess-1")
    })

    test("POST response is a single JSON-RPC object, never a batch array (P3)", () => {
        const h = makeSeqHandler()
        const parsed = JSON.parse(h(req({ body: INIT })).body) as { jsonrpc?: string }
        expect(Array.isArray(parsed)).toBe(false)
        expect(parsed.jsonrpc).toBe("2.0")
    })

    test("a request carrying the minted session id is accepted", () => {
        const h = makeSeqHandler()
        const sid = header(h(req({ body: INIT })), "Mcp-Session-Id")!
        const list = h(req({ mcpSessionId: sid, body: listBody(2) }))
        expect(list.status).toBe(200)
        const parsed = JSON.parse(list.body) as { result?: { tools?: unknown[] }; error?: unknown }
        expect(parsed.error).toBe(undefined)
        expect(Array.isArray(parsed.result?.tools)).toBe(true)
    })

    test("a present-but-unknown session id returns 404 (server restarted)", () => {
        const h = makeSeqHandler()
        h(req({ body: INIT }))
        const resp = h(req({ mcpSessionId: "magerie-stale", body: listBody(2) }))
        expect(resp.status).toBe(404)
    })

    test("after an app restart, a stale session recovers by re-initializing (#545)", () => {
        // The restart contract the clients rely on: a stale id is a 404
        // (Claude Code re-initializes and retries the call on it, measured
        // 2/2 in docs/agent-access-research.md; Codex 0.154 re-initializes
        // too), and the restarted server takes the new initialize, even one
        // that still carries the old id, and serves the new session.
        const server = () => createMCPServer(createMCPContext(makeRefs()))
        const before = createTransportHandler(server(), { sessionIdFactory: () => "sess-before" })
        const old = header(before(req({ body: INIT })), "Mcp-Session-Id")!
        expect(before(req({ mcpSessionId: old, body: listBody(2) })).status).toBe(200)

        // The restart: a new process, a new handler, no sessions.
        let n = 0
        const after = createTransportHandler(server(), { sessionIdFactory: () => `sess-after-${++n}` })
        const stale = after(req({ mcpSessionId: old, body: listBody(3) }))
        expect(stale.status).toBe(404)
        expect(after(req({ method: "GET", accept: "text/event-stream", mcpSessionId: old })).status).toBe(404)

        const reinit = after(req({ body: INIT }))
        expect(reinit.status).toBe(200)
        const fresh = header(reinit, "Mcp-Session-Id")!
        expect(fresh).toBe("sess-after-1")
        const list = after(req({ mcpSessionId: fresh, body: listBody(4) }))
        expect(list.status).toBe(200)
        expect(Array.isArray((JSON.parse(list.body) as { result?: { tools?: unknown[] } }).result?.tools)).toBe(true)

        // A client that re-initializes but still sends the stale id is served too.
        const lax = after(req({ mcpSessionId: old, body: INIT }))
        expect(lax.status).toBe(200)
        expect(header(lax, "Mcp-Session-Id")).toBe("sess-after-2")
    })

    test("a missing session id is lenient (no 404)", () => {
        const h = makeSeqHandler()
        h(req({ body: INIT }))
        const resp = h(req({ body: listBody(2) }))
        expect(resp.status).not.toBe(404)
    })

    test("DELETE terminates the session; the id is then unknown", () => {
        const h = makeSeqHandler()
        const sid = header(h(req({ body: INIT })), "Mcp-Session-Id")!
        const del = h(req({ method: "DELETE", mcpSessionId: sid }))
        expect(del.status).toBe(204)
        const after = h(req({ mcpSessionId: sid, body: listBody(3) }))
        expect(after.status).toBe(404)
    })

    test("two initializes mint distinct session ids", () => {
        const h = makeSeqHandler()
        const a = header(h(req({ body: INIT })), "Mcp-Session-Id")
        const b = header(h(req({ body: INIT })), "Mcp-Session-Id")
        expect(a).not.toBe(b)
    })

    test("unsupported MCP-Protocol-Version header is 400", () => {
        const h = makeSeqHandler()
        expect(h(req({ mcpProtocolVersion: "1999-01-01", body: INIT })).status).toBe(400)
    })

    test("supported MCP-Protocol-Version header passes", () => {
        const h = makeSeqHandler()
        expect(h(req({ mcpProtocolVersion: "2025-06-18", body: INIT })).status).toBe(200)
    })

    test("GET with an Accept that excludes event-stream is 406", () => {
        const h = makeSeqHandler()
        expect(h(req({ method: "GET", accept: "application/json" })).status).toBe(406)
    })

    test("GET with Accept: text/event-stream opens the stream", () => {
        const h = makeSeqHandler()
        const resp = h(req({ method: "GET", accept: "text/event-stream" }))
        expect(resp.status).toBe(200)
        expect(resp.isSSE).toBe(true)
    })

    test("initialize echoes a supported requested protocolVersion", () => {
        const h = makeSeqHandler()
        const resp = h(req({ body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }) }))
        const parsed = JSON.parse(resp.body) as { result?: { protocolVersion?: string } }
        expect(parsed.result?.protocolVersion).toBe("2025-06-18")
    })
})

describe("crypto.randomHex (CSPRNG session ids)", () => {
    test("returns 2*nBytes lowercase hex, distinct across calls", () => {
        const a = magerie.crypto.randomHex(16)
        const b = magerie.crypto.randomHex(16)
        expect(a.length).toBe(32)
        expect(/^[0-9a-f]+$/.test(a)).toBe(true)
        expect(a).not.toBe(b)
    })

    test("clamps nBytes to 1..64", () => {
        expect(magerie.crypto.randomHex(0).length).toBe(2)      // clamped up to 1 byte
        expect(magerie.crypto.randomHex(1000).length).toBe(128) // clamped down to 64 bytes
    })
})

describe("createTransportHandler: bearer auth", () => {
    function makeRefs(): MCPAppRefs {
        return {
            getGraph: () => ({ nodes: [], connections: [] }),
            getDocumentName: () => "t.mage",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => null,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {},
            redo: () => {},
            getCanUndo: () => false,
            getCanRedo: () => false,
        }
    }
    function req(partial: Partial<TransportRequest>): TransportRequest {
        return {
            method: "POST", path: "/mcp", body: "", contentType: "application/json",
            origin: "", host: "localhost", accept: "", mcpSessionId: "", mcpProtocolVersion: "", authorization: "",
            ...partial,
        }
    }
    const TOKEN = "test-token-abc123"
    function makeAuthHandler() {
        const server = createMCPServer(createMCPContext(makeRefs()))
        return createTransportHandler(server, { token: TOKEN, sessionIdFactory: () => "sess-1" })
    }
    const INIT = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })

    test("no Authorization -> 401 with WWW-Authenticate: Bearer", () => {
        const h = makeAuthHandler()
        const resp = h(req({ body: INIT }))
        expect(resp.status).toBe(401)
        expect(resp.headers?.find(x => x.key.toLowerCase() === "www-authenticate")?.value).toBe("Bearer")
    })

    test("wrong token -> 401", () => {
        const h = makeAuthHandler()
        expect(h(req({ body: INIT, authorization: "Bearer nope" })).status).toBe(401)
    })

    test("non-Bearer scheme -> 401", () => {
        const h = makeAuthHandler()
        expect(h(req({ body: INIT, authorization: `Basic ${TOKEN}` })).status).toBe(401)
    })

    test("correct Bearer token is accepted", () => {
        const h = makeAuthHandler()
        expect(h(req({ body: INIT, authorization: `Bearer ${TOKEN}` })).status).toBe(200)
    })

    test("Bearer scheme is case-insensitive", () => {
        const h = makeAuthHandler()
        expect(h(req({ body: INIT, authorization: `bearer ${TOKEN}` })).status).toBe(200)
    })

    test("OPTIONS is no longer exempt from auth (#693 L2: no preflight)", () => {
        const h = makeAuthHandler()
        // A browser preflight carries an Origin, so the gate stops it first.
        expect(h(req({ method: "OPTIONS", origin: "http://localhost:7896" })).status).toBe(403)
        // Without one, OPTIONS needs the bearer like any other method.
        expect(h(req({ method: "OPTIONS" })).status).toBe(401)
    })
})
