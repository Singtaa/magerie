// Headless Magerie, slice 2 (docs/design/headless.md): `wait` returns once
// the board has caught up with an agent's edits, instead of the agent
// sleeping and hoping. The loop is checked on a fake clock; the tool through
// the real MCP server and context; then the two native signals it reads, on
// a real pipeline (a pass waiting out its debounce) and a real long job (a
// frame export, the Render's writer).

import { describe, describeIf, test, expect, settle, skip, missing, readTexture } from "./framework"
import { createMCPContext, createMCPServer, createMCPPipelineRefs, waitUntilIdle } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver, PortOutput } from "../src/pipeline/types"
import { getNodeRegistry } from "../src/nodes"

function makeRefs(extra: Partial<MCPAppRefs>): MCPAppRefs {
    return {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "Main Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        ...extra,
    }
}

type CallResult = { isError?: boolean; text: string; structured?: Record<string, unknown> }

async function callTool(refs: MCPAppRefs, name: string, args: Record<string, unknown>): Promise<CallResult> {
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const call: JSONRPCRequest = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }
    const res = (await server.handleMessage(call)) as JSONRPCResponse
    const result = res.result as { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: Record<string, unknown> }
    return { isError: result.isError, text: result.content[0]?.text ?? "", structured: result.structuredContent }
}

/** A clock the loop's sleeps move, so no test here waits on wall time. */
function fakeClock() {
    let t = 0
    return { now: () => t, sleep: async (ms: number) => { t += ms } }
}

describe("wait: the loop", () => {
    test("idle from the start returns after the quiet window, having waited on nothing", async () => {
        const clock = fakeClock()
        const r = await waitUntilIdle({ probe: () => [], timeoutMs: 5000, quietMs: 200, pollMs: 25, ...clock })
        expect(r.idle).toBe(true)
        expect(r.waitedMs).toBe(200)
        expect(r.waitedOn).toEqual([])
    })

    test("a busy spell inside the quiet window starts the window again", async () => {
        const clock = fakeClock()
        // Idle 0-100 ms, busy at 100-150 ms, idle after: the window must count from 175.
        const probe = () => (clock.now() >= 100 && clock.now() < 175 ? ["node n1 executing"] : [])
        const r = await waitUntilIdle({ probe, timeoutMs: 5000, quietMs: 200, pollMs: 25, ...clock })
        expect(r.idle).toBe(true)
        expect(r.waitedMs).toBe(375)
        expect(r.waitedOn).toEqual(["node n1 executing"])
    })

    test("past the timeout it gives up, naming what is still busy", async () => {
        const clock = fakeClock()
        const r = await waitUntilIdle({ probe: () => ["video export"], timeoutMs: 1000, quietMs: 200, pollMs: 25, ...clock })
        expect(r.idle).toBe(false)
        expect(r.waitedMs).toBe(1000)
        expect(r.stillBusy).toEqual(["video export"])
    })
})

describe("MCP wait", () => {
    test("waits out the scheduler, an executing node and a long job, and names each", async () => {
        let polls = 0
        const refs = makeRefs({
            pipeline: {
                getNodeOutput: () => null,
                execute: () => {},
                getActivity: () => ({ scheduled: polls < 3, running: polls >= 3 && polls < 5 }),
                getState: () => {
                    polls++
                    return {
                        status: polls < 8 ? "executing" : "error",
                        nodeStates: new Map(),
                        executingNodes: new Set(polls >= 5 && polls < 8 ? ["blur1"] : []),
                        errors: new Map(polls >= 8 ? [["text1", "Font missing"]] : []),
                    }
                },
            },
            longJobs: () => (polls < 10 ? [{ kind: "render", count: 2 }] : []),
        })
        const r = await callTool(refs, "wait", {})
        expect(r.isError).toBe(undefined)
        const out = JSON.parse(r.text) as { idle: boolean; waitedMs: number; waitedOn: string[]; errors: Record<string, string> }
        expect(out.idle).toBe(true)
        expect(out.waitedOn).toEqual(["pipeline pass scheduled", "render x2", "pipeline slice running", "node blur1 executing"])
        expect(out.errors).toEqual({ text1: "Font missing" })
        expect(out.waitedMs >= 200).toBe(true)
    })

    test("a wait that runs out is a tool error naming what is still busy", async () => {
        const refs = makeRefs({ longJobs: () => [{ kind: "video export", count: 1 }] })
        const started = Date.now()
        const r = await callTool(refs, "wait", { timeoutSeconds: 1 })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("Still busy after 1 s: video export")
        expect(Date.now() - started >= 1000).toBe(true)
    })

    test("a timeout outside 1-1700 s is refused before any wait", async () => {
        for (const timeoutSeconds of [0, 5000, "10"]) {
            const r = await callTool(makeRefs({}), "wait", { timeoutSeconds })
            expect(r.isError).toBe(true)
            expect(r.text).toContain("timeoutSeconds must be a number from 1 to 1700")
        }
    })
})

function execNode(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)
    if (!def) throw new Error(`no definition for ${type}`)
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

const hasPipeline = typeof magerie !== "undefined" && !!magerie.pipeline && !!magerie.gpu

describeIf(hasPipeline, "MCP wait on a real pipeline", () => {
    test("a param change waiting out a debounce longer than the quiet window is waited for, then rendered", async () => {
        // Debounce 600 ms > the 200 ms quiet window: a wait blind to the
        // scheduler returns before the pass even starts.
        const engine = new NativePipelineEngine({ autoExecute: true, debounceMs: 600 })
        try {
            engine.setGraph([execNode("n1", "noise", { type: "white", width: 64, height: 64 })], [])
            await engine.execute()
            await settle("the first pass", () => engine.getState().nodeStates.get("n1") === "clean")
            const texels = () => {
                const out = engine.getNodeOutput("n1", "out-image")
                if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`no GPU image on n1 (got ${out?.type})`)
                return readTexture(out.handle.textureId).channel("r")
            }
            const first = texels()

            engine.updateNodeParams("n1", { seed: 4242 } as never)
            // The scheduler holds the request: native says so at once.
            expect(engine.getActivity().scheduled || engine.getState().nodeStates.get("n1") === "dirty").toBe(true)

            const refs = makeRefs({ pipeline: createMCPPipelineRefs(engine, (id, port) => engine.getNodeOutput(id, port), () => {}) })
            const r = await callTool(refs, "wait", { timeoutSeconds: 10 })
            expect(r.isError).toBe(undefined)
            // Rendered by the time wait returns: the node is clean with new pixels.
            expect(engine.getState().nodeStates.get("n1")).toBe("clean")
            expect(engine.getActivity()).toEqual({ scheduled: false, running: false })
            const after = texels()
            expect(after.some((v, i) => v !== first[i])).toBe(true)
            const out = JSON.parse(r.text) as { waitedOn: string[]; waitedMs: number }
            expect(out.waitedOn).toContain("pipeline pass scheduled")
            expect(out.waitedMs >= 400).toBe(true)
        } finally {
            engine.dispose()
        }
    })
})

describe("MCP wait on a read that fails for now (#936)", () => {
    test("waits through the retries until the read answers", async () => {
        // Fails twice (the 250 ms and 1 s retries), answers on the third run:
        // a wait blind to the retries returns 200 ms after the first failure.
        let runs = 0
        const resolver: NodeResolver = {
            getDefinition: (type) => type !== "reader" ? undefined : {
                ports: { inputs: [], outputs: [{ id: "out", type: "number" }] },
                execute: async () => {
                    runs++
                    if (runs >= 3) return [{ portId: "out", output: { type: "number", value: 7 } }]
                    const failed: PortOutput = { portId: "out", output: { type: "error", message: "drive not mounted" }, transient: true }
                    return [failed]
                },
            },
        }
        const engine = new NativePipelineEngine({}, resolver)
        try {
            engine.setGraph([{ id: "r", type: "reader", x: 0, y: 0, params: {} } as unknown as ExecutableNode], [])
            await engine.execute()
            expect(runs).toBe(1)
            const refs = makeRefs({ pipeline: createMCPPipelineRefs(engine, (id, port) => engine.getNodeOutput(id, port), () => {}) })
            const r = await callTool(refs, "wait", { timeoutSeconds: 10 })
            expect(r.isError).toBe(undefined)
            const value = engine.getNodeOutput("r", "out")
            expect(JSON.stringify({ runs, value: value?.type === "number" ? value.value : value?.type })).toBe(JSON.stringify({ runs: 3, value: 7 }))
            expect((JSON.parse(r.text) as { waitedOn: string[] }).waitedOn).toContain("node r retrying a read")
        } finally {
            engine.dispose()
        }
    })
})

const hasFrameExport = typeof magerie !== "undefined" && !!magerie.video && !!magerie.power &&
    typeof magerie.video.createFrameExport === "function"

describeIf(hasFrameExport, "MCP wait on a real long job", () => {
    function outPath(name: string): string {
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-headless-wait")
        magerie.fs.mkdir(dir, true)
        return magerie.fs.join(dir, `${name}-${Date.now()}.mp4`)
    }

    test("a frame export is a running render until it ends, and wait waits for it", async () => {
        const id = magerie.video.createFrameExport(outPath("wait"), 64, 36, 8)
        if (id.length === 0) return skip(missing("video"))
        let cancelled = false
        try {
            expect(magerie.power.longJobs().some(j => j.kind === "render" && j.count >= 1)).toBe(true)
            // The probe itself ends the render on its fifth look, so no clock
            // decides the order: wait must still see it running, then idle.
            let looks = 0
            let looksAtCancel = 0
            const refs = makeRefs({ longJobs: () => {
                if (++looks === 5) { magerie.video.cancelFrameExport(id); cancelled = true; looksAtCancel = looks }
                return magerie.power.longJobs()
            } })
            const r = await callTool(refs, "wait", { timeoutSeconds: 10 })
            expect(r.isError).toBe(undefined)
            const out = JSON.parse(r.text) as { waitedOn: string[] }
            // Returned only after the cancel ended the render, having waited on it.
            const seen = { cancelled, render: out.waitedOn.some(w => w.startsWith("render")), lookedPastCancel: looks > looksAtCancel }
            expect(JSON.stringify(seen)).toBe(JSON.stringify({ cancelled: true, render: true, lookedPastCancel: true }))
        } finally {
            if (!cancelled) magerie.video.cancelFrameExport(id)
        }
    })

    test("a wait that runs out under a running render names it", async () => {
        const id = magerie.video.createFrameExport(outPath("timeout"), 64, 36, 8)
        if (id.length === 0) return skip(missing("video"))
        try {
            const r = await callTool(makeRefs({ longJobs: () => magerie.power.longJobs() }), "wait", { timeoutSeconds: 1 })
            expect(r.isError).toBe(true)
            expect(r.text).toContain("render")
        } finally {
            magerie.video.cancelFrameExport(id)
        }
    })
})
