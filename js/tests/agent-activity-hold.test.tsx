// The agent activity hold (src/core/power/UserActivity.h): every request the
// agent server queues keeps the OS from throttling a backgrounded Magerie
// (App Nap on macOS) until 30 s after the last one. Not while a client is
// merely connected: an idle connected agent must cost the same power as none.
//
// The hold's clock is moved with magerie._userActivityForTests(advanceMs), so
// "30 s later" costs nothing; the requests themselves are real ones through
// the native server, so the worker-thread Touch and the main-thread Tick that
// begins the hold before the handler runs are the production wiring.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import type { TransportRequest, TransportResponse } from "../src/mcp"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._userActivityForTests === "function" && !!magerie.http && !!magerie.mcp

const PORT = TEST_PORTS.agentActivityHold
const HOLD_MS = 30000
const GUARD_MS = 5000

type Resp = { ok: boolean; status: number; body: string }
function post(path: string, timeoutSeconds = 10): Promise<Resp | null> {
    return new Promise<Resp | null>((resolve) => {
        const guard = setTimeout(() => resolve(null), GUARD_MS)
        magerie.http.request(
            { url: `http://127.0.0.1:${PORT}${path}`, method: "POST",
              headers: { "Content-Type": "application/json" }, body: "{}", timeoutSeconds },
            (r) => { clearTimeout(guard); resolve({ ...r, body: r.body ?? "" }) },
        )
    })
}

/** Ends any hold an earlier suite's requests left behind, then puts the
 *  hold's clock back on the real one. */
function settle(): ReturnType<typeof magerie._userActivityForTests> {
    magerie._userActivityForTests(HOLD_MS + 1000)
    return magerie._userActivityForTests(0)
}

describeIf(hooksPresent, "agent activity hold: held after an agent request, released 30 s after the last", () => {
    test("a burst begins the hold once, before the handler runs; 29 s on it is held, 31 s on it is released", async () => {
        const s0 = settle()
        expect(s0.held).toBe(false)
        expect(s0.msLeft).toBe(-1)

        const heldInHandler: boolean[] = []
        expect(magerie.mcp.startServer(PORT, (_req: TransportRequest): TransportResponse => {
            heldInHandler.push(magerie._userActivityForTests().held)
            return { status: 200, contentType: "application/json", body: "{\"ok\":true}" }
        })).toBe(true)
        try {
            for (let i = 0; i < 3; i++) {
                const r = await post(`/burst/${i}`)
                expect(r).not.toBe(null)
                expect(r!.ok).toBe(true)
            }
            // Liveness: the three requests reached the handler, each under the hold.
            expect(heldInHandler).toEqual([true, true, true])

            const s1 = magerie._userActivityForTests()
            expect(s1.held).toBe(true)
            expect(s1.begins - s0.begins).toBe(1)
            expect(s1.ends - s0.ends).toBe(0)
            expect(s1.msLeft).toBeGreaterThan(HOLD_MS - 5000)
            expect(s1.msLeft).toBeLessThanOrEqual(HOLD_MS)

            const s29 = magerie._userActivityForTests(29000)
            expect(s29.held).toBe(true)
            expect(s29.ends - s0.ends).toBe(0)
            // The loop's wake for the release is the hold's end, on the real clock.
            expect(s29.deadlineMs).toBeGreaterThan(0)
            expect(Math.abs(s29.deadlineMs - s29.msLeft)).toBeLessThan(50)

            const s31 = magerie._userActivityForTests(2000)
            expect(s31.held).toBe(false)
            expect(s31.ends - s0.ends).toBe(1)
            // No end left to wait for: App::NextDeadline gets nothing, so an
            // idle loop is not woken again for the hold.
            expect(s31.msLeft).toBe(-1)
            expect(s31.deadlineMs).toBe(-1)

            // A request after the release begins a new hold.
            const r = await post("/again")
            expect(r!.ok).toBe(true)
            const s2 = magerie._userActivityForTests()
            expect(s2.held).toBe(true)
            expect(s2.begins - s0.begins).toBe(2)
        } finally {
            magerie.mcp.stopServer()
            settle()
        }
    })

    test("an open SSE stream with no requests never holds", async () => {
        settle()
        let sseOpened = 0
        expect(magerie.mcp.startServer(PORT, (req: TransportRequest): TransportResponse => {
            if (req.path === "/sse") {
                sseOpened++
                return { status: 200, contentType: "text/event-stream", body: "", isSSE: true }
            }
            return { status: 200, contentType: "application/json", body: "{}" }
        })).toBe(true)
        // The stream's own request is one request: it begins a hold like any other.
        // The client never sees the stream end, so its callback is ignored.
        magerie.http.request(
            { url: `http://127.0.0.1:${PORT}/sse`, method: "GET",
              headers: { "Accept": "text/event-stream" }, timeoutSeconds: 30 },
            () => {},
        )
        try {
            const t0 = Date.now()
            while (magerie.mcp.getSSEConnectionCount() < 1 && Date.now() - t0 < GUARD_MS) {
                await new Promise<void>((resolve) => setTimeout(() => resolve(), 20))
            }
            // Liveness: the stream is open on the server.
            expect(sseOpened).toBe(1)
            expect(magerie.mcp.getSSEConnectionCount()).toBe(1)
            const s0 = magerie._userActivityForTests()
            expect(s0.held).toBe(true)

            // Connected and idle: events and pings go out, nothing comes in.
            magerie.mcp.pushSSEEvent(JSON.stringify({ probe: 1 }))
            const s1 = magerie._userActivityForTests(HOLD_MS + 1000)
            expect(magerie.mcp.getSSEConnectionCount()).toBe(1)
            expect(s1.held).toBe(false)
            expect(s1.msLeft).toBe(-1)
            expect(s1.deadlineMs).toBe(-1)

            // Minutes on, still connected, still nothing held.
            magerie.mcp.pushSSEEvent(JSON.stringify({ probe: 2 }))
            const s2 = magerie._userActivityForTests(5 * 60000)
            expect(magerie.mcp.getSSEConnectionCount()).toBe(1)
            expect(s2.held).toBe(false)
            expect(s2.begins).toBe(s1.begins)
            expect(s2.msLeft).toBe(-1)
        } finally {
            magerie.mcp.stopServer()
            settle()
        }
    })
})
