// Headless Magerie, slice 2 (docs/design/headless.md): the instance's log
// (runtime/AgentLog.h). Native stderr through the fd tee, the JS console
// once each, every tool call with its outcome, and a dialog answered with
// nobody there named in the result of the call it happened during.
// The `logs` tool reads it.

import { describe, test, expect, settle, skip, missing } from "./framework"
import { expectDialog } from "./framework/dialogs"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs, ToolHandler, ToolCallResult } from "../src/mcp"

function makeRefs(): MCPAppRefs {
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
    }
}

function tool(name: string, handle: () => ToolCallResult): ToolHandler {
    return { definition: { name, description: name, inputSchema: { type: "object", properties: {} } }, handle }
}

const okText = (text: string): ToolCallResult => ({ content: [{ type: "text", text }] })

async function call(name: string, args: Record<string, unknown> = {}, extra: ToolHandler[] = []): Promise<{ isError?: boolean; texts: string[]; structured?: Record<string, unknown> }> {
    const server = createMCPServer(createMCPContext(makeRefs()))
    for (const t of extra) server.registerTool(t)
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const req: JSONRPCRequest = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }
    const res = (await server.handleMessage(req)) as JSONRPCResponse
    const result = res.result as { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: Record<string, unknown> }
    return { isError: result.isError, texts: result.content.map(c => c.text ?? ""), structured: result.structuredContent }
}

// The native console.warn: the runner swaps warn and error for capturing ones
// inside each test (framework/console-capture.ts). warn goes to stderr, as
// error does.
const nativeWarn = console.warn

const textsOf = (since: number, kinds: string[]) => magerie.agentLog.read(since, 2000, kinds).lines.map(l => l.text)

describe("agent log: what reaches it", () => {
    test("native stderr reaches the log a line at a time, in order", async () => {
        if (magerie.agentLog._stderrTeedForTests?.() !== true) return skip(missing("stderr-tee"))
        const mark = `agent-log stderr ${Date.now()}`
        const since = magerie.agentLog.nextSeq()
        magerie.agentLog._writeStderrForTests!(`${mark} one\n${mark} two`)
        await settle("both stderr lines in the log", () => textsOf(since, ["stderr"]).filter(t => t.startsWith(mark)).length >= 2)
        expect(textsOf(since, ["stderr"]).filter(t => t.startsWith(mark))).toEqual([`${mark} one`, `${mark} two`])
    })

    test("a line written just before the process kills itself is in the log when the flush returns (a kill point's order)", async () => {
        if (magerie.agentLog._stderrTeedForTests?.() !== true) return skip(missing("stderr-tee"))
        const mark = `agent-log flush ${Date.now()}`
        const since = magerie.agentLog.nextSeq()
        // The tee's thread takes the line and holds it 300 ms; the flush
        // must forward it before it returns, as CrashKillPoint's SIGKILL
        // would otherwise lose it.
        magerie.agentLog._writeStderrForTests!(mark, { readerDelayMs: 300, flush: true })
        const atReturn = textsOf(since, ["stderr"]).filter(t => t === mark).length
        // Liveness: the line reaches the log, and only once.
        await settle("the line in the log", () => textsOf(since, ["stderr"]).includes(mark))
        expect(textsOf(since, ["stderr"]).filter(t => t === mark).length).toBe(1)
        expect(atReturn).toBe(1)
    })

    test("the JS console reaches it once each", () => {
        const mark = `agent-log console ${Date.now()}`
        const since = magerie.agentLog.nextSeq()
        console.log(`${mark} log`)
        nativeWarn.call(console, `${mark} warn`)
        expect(textsOf(since, ["console"])).toEqual([`${mark} log`, `[WARN] ${mark} warn`])
    })

    test("a console warning on stderr is not read back in as a stderr line", async () => {
        if (magerie.agentLog._stderrTeedForTests?.() !== true) return skip(missing("stderr-tee"))
        const mark = `agent-log echo ${Date.now()}`
        const since = magerie.agentLog.nextSeq()
        nativeWarn.call(console, `${mark} warn`)
        expect(textsOf(since, ["console"])).toEqual([`[WARN] ${mark} warn`])
        // The tee is first in, first out: once a later stderr line is in,
        // a warning echoed through fd 2 would be in before it.
        const after = `${mark} after`
        magerie.agentLog._writeStderrForTests!(after)
        await settle("the later stderr line in the log", () => textsOf(since, ["stderr"]).includes(after))
        expect(textsOf(since, ["stderr"]).filter(t => t.includes(`${mark} warn`))).toEqual([])
    })

    test("each tool call is a tool line with its outcome; reading the log is not", async () => {
        const since = magerie.agentLog.nextSeq()
        await call("logs", { lines: 1 })
        await call("agentlog_ok", {}, [tool("agentlog_ok", () => okText("fine"))])
        await call("agentlog_bad", {}, [tool("agentlog_bad", () => ({ content: [{ type: "text", text: "nope\nmore" }], isError: true }))])
        const lines = textsOf(since, ["tool"])
        expect(lines.length).toBe(2)
        expect(lines[0]).toMatch(/^agentlog_ok ok \d+ ms$/)
        expect(lines[1]).toMatch(/^agentlog_bad error \d+ ms: nope$/)
    })
})

describe("agent log: dialogs", () => {
    test("a dialog answered with nobody there is named in the result of the call it happened during", async () => {
        expectDialog({ kind: "alert", title: "Replace board.mage?" })
        const replacing = tool("agentlog_replace", () => {
            magerie.dialog.showAlert({ title: "Replace board.mage?", message: "A file with that name exists.", buttons: ["Replace", "Cancel"], cancelButtonIndex: 1 })
            return okText("asked")
        })
        const r = await call("agentlog_replace", {}, [replacing])
        // --test answers the default button; a headless app answers Cancel.
        expect(r.texts).toEqual(["asked", "dialog suppressed: Replace board.mage?, answered Replace"])
        // Liveness: a call with no dialog gets no note.
        const quiet = await call("agentlog_quiet", {}, [tool("agentlog_quiet", () => okText("calm"))])
        expect(quiet.texts).toEqual(["calm"])
    })

    test("a headless app answers Cancel, or the only button a dialog has", () => {
        const answer = magerie.agentLog._unattendedAlertAnswerForTests
        if (!answer) return skip(missing("dialog"))
        expect(answer(["Replace", "Cancel"], 1, 0)).toBe(1)
        expect(answer(["OK"], -1, 0)).toBe(0)
        expect(answer(["Save", "Don't Save", "Cancel"], -1, 0)).toBe(2)
        // No Cancel of any kind: the default, as before.
        expect(answer(["Keep", "Discard"], -1, 0)).toBe(0)
    })
})

describe("logs", () => {
    test("reads from a seq on, by kind, as #seq time kind text, and says what the ring dropped", async () => {
        const first = magerie.agentLog.nextSeq()
        for (let i = 0; i < 2100; i++) magerie.agentLog.noteToolCall(`fill ${i}`)
        const all = await call("logs", { since: first, lines: 2000, kinds: ["tool"] })
        expect(all.isError ?? false).toBe(false)
        const text = all.texts[0].split("\n")
        expect(text[0]).toMatch(/^\(\d+ older lines are no longer kept\)$/)
        expect(text[text.length - 1]).toMatch(/^#\d+ \d\d:\d\d:\d\d\.\d{3}Z tool fill 2099$/)
        expect(Number(all.structured?.dropped)).toBeGreaterThan(0)
        // next is where a reader picks up: past the last line given, never
        // ahead of the ring. Not equal to nextSeq() read here: another source
        // (a late dialog line) may land between the answer and the read (#1433).
        const next = Number(all.structured?.next)
        expect(next).toBeGreaterThan(Number(/^#(\d+) /.exec(text[text.length - 1])![1]))
        expect(next).toBeLessThanOrEqual(magerie.agentLog.nextSeq())
        const after = await call("logs", { since: next, kinds: ["tool"] })
        expect((after.texts[0] ?? "").split("\n").filter(l => / tool fill \d+$/.test(l))).toEqual([])

        const five = await call("logs", { lines: 5, kinds: ["tool"] })
        expect(five.texts[0].split("\n").length).toBe(5)
        const bad = await call("logs", { kinds: ["nonsense"] })
        expect(bad.isError).toBe(true)
        expect(bad.texts[0]).toContain("stderr, console, tool, dialog")
    })
})
