// Frames only for drawing (src/core/runtime/MainLoop.h): the MCP request path with
// the platform frame driver held paused. This is the 2026-10-05 agent stall's
// own shape: an agent request reaching a window that is not drawing.
//
// A request round trip crosses two producers: the server thread queues the
// request (HTTPServer wakes the main loop; App::Service runs the handler) and
// the client's TaskQueue worker queues the response (TaskQueue wakes; Service
// runs the callback). No polling (see frame-driver-paused.test.tsx): the test
// waits on the client callback, guarded by one long timer.

import { describeIf, test, expect, skip, missing } from "./framework"
import { TEST_PORTS } from "./ports"
import { NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"

interface McpSurface {
    startServer(
        port: number,
        handler: (req: { method: string; path: string; body: string; contentType: string }) =>
            { status: number; contentType: string; body: string },
    ): boolean
    stopServer(): void
}
const mcpOf = (): McpSurface | undefined =>
    (magerie as unknown as { mcp?: McpSurface }).mcp

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._frameDriverPausedForTests === "function" && !!magerie.http && !!mcpOf()

const PORT = TEST_PORTS.frameDriverHttp

/** A pause (or vsync suppression) governs the NEXT run-loop pass. Test code
 *  that sets it from inside an App::Update is followed by the rest of that
 *  Update, pipeline ticks included (a native trace caught exactly that). One
 *  timer turn is not enough: a test that starts in the rAF phase (the previous
 *  case ended in a rAF callback) gets its timer fired by the same Update,
 *  since TickTimers advances the JS clock by the frame delta first. So wait
 *  until a later pass has been counted, whatever phase this started in. */
const loopPasses = () => {
    const c = magerie._frameLoopCountsForTests()
    return c.updates + c.services
}
async function nextPass(): Promise<void> {
    const p0 = loopPasses()
    for (let i = 0; i < 50 && loopPasses() === p0; i++) {
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 0))
    }
}
const GUARD_MS = 5000
const PROMPT_MS = 1000

describeIf(hooksPresent, "frame driver paused: an MCP request is served without frames", () => {
    test("a request round-trips through the server and the client callback", async () => {
        const mcp = mcpOf()!
        let handled = 0
        expect(mcp.startServer(PORT, (req) => {
            handled++
            return { status: 200, contentType: "application/json", body: JSON.stringify({ echoed: req.body }) }
        })).toBe(true)

        const stalls0 = magerie._frameStallsForTests().count
        magerie._frameDriverPausedForTests(true)
        try {
            await nextPass()
            const counts0 = magerie._frameLoopCountsForTests()
            const t0 = Date.now()
            type Resp = { ok: boolean; status: number; body: string }
            const resp = await new Promise<Resp | null>((resolve) => {
                const guard = setTimeout(() => resolve(null), GUARD_MS)
                magerie.http.request(
                    {
                        url: `http://127.0.0.1:${PORT}/echo`,
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: "{\"ping\":7}",
                        timeoutSeconds: 10,
                    },
                    (r) => { clearTimeout(guard); resolve({ ...r, body: r.body ?? "" }) },
                )
            })
            const ms = Date.now() - t0
            const counts1 = magerie._frameLoopCountsForTests()

            expect(resp).not.toBe(null)
            expect(resp!.ok).toBe(true)
            expect(JSON.parse(resp!.body).echoed).toBe("{\"ping\":7}")
            expect(handled).toBe(1)
            expect(ms).toBeLessThan(PROMPT_MS)
            expect(counts1.updates - counts0.updates).toBe(0)
            expect(magerie._frameStallsForTests().count - stalls0).toBe(0)
        } finally {
            magerie._frameDriverPausedForTests(false)
            mcp.stopServer()
        }
    })
})

describeIf(hooksPresent, "frame driver: an agent request starts a pipeline run with no vsync (display asleep)", () => {
    // The case the timer clock exists for: a locked Mac, an agent's request
    // that edits the graph, and the paced run it starts must complete.
    test("the request is served and the run it starts completes on the timer clock", async () => {
        if (typeof magerie._frameVsyncSuppressedForTests !== "function") return skip(missing("vsync-hook"))
        const mcp = mcpOf()!
        const engine = new NativePipelineEngine({ autoExecute: true, debounceMs: 0 })
        const node = {
            id: "fdh-nb", type: "number", x: 0, y: 0, label: "number",
            inputs: [{ id: "in-value", name: "Value", type: "number" }],
            outputs: [{ id: "out-value", name: "Value", type: "number" }],
            params: { mode: "scalar", value: 23, x: 0, y: 0, z: 0, w: 0 },
        } as unknown as ExecutableNode
        // A run is an epoch Pipeline::Tick starts (App::Update only).
        // nodeComplete is not evidence: a Number node's fires inside setGraph.
        const handle = (engine as unknown as { handle: { getSchedulerStats(): { epochsStarted: number } } }).handle
        const epochs0 = handle.getSchedulerStats().epochsStarted
        expect(mcp.startServer(PORT, () => {
            engine.setGraph([node], [])   // the agent's edit: requests a paced run
            return { status: 200, contentType: "application/json", body: "{\"started\":true}" }
        })).toBe(true)

        magerie._frameVsyncSuppressedForTests(true)
        try {
            await nextPass()
            const counts0 = magerie._frameLoopCountsForTests()
            const done = await new Promise<boolean>((resolve) => {
                // timedOut stops the poll below, so its 20 ms timer cannot
                // outlive the test and wake the loop for every later one.
                let served = false, completed = false, timedOut = false
                const guard = setTimeout(() => { timedOut = true; resolve(false) }, GUARD_MS)
                const check = () => { if (served && completed) { clearTimeout(guard); resolve(true) } }
                magerie.http.request(
                    { url: `http://127.0.0.1:${PORT}/edit`, method: "POST", headers: { "Content-Type": "application/json" },
                      body: "{}", timeoutSeconds: 10 },
                    (r) => { served = r.ok; check() },
                )
                const poll = () => {
                    if (handle.getSchedulerStats().epochsStarted > epochs0 && engine.getState().status !== "executing") {
                        completed = true
                        check()
                    } else if (!completed && !timedOut) {
                        setTimeout(poll, 20)
                    }
                }
                poll()
            })
            expect(done).toBe(true)
            expect(handle.getSchedulerStats().epochsStarted).toBeGreaterThan(epochs0)
            expect(magerie._frameLoopCountsForTests().updates - counts0.updates).toBeGreaterThan(0)
        } finally {
            magerie._frameVsyncSuppressedForTests(false)
            mcp.stopServer()
            engine.dispose()
        }
    })
})
