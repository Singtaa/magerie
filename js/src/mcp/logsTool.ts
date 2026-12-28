// logs: the instance's recent log (runtime/AgentLog.h): native stderr, the JS
// console, tool calls and dialogs (headless slice 2, docs/design/headless.md).
// One line each, "#<seq> HH:MM:SS.mmmZ <kind> <text>", so `magerie logs -f`
// asks for the lines after the last seq it printed.

import type { ToolHandler, ToolCallResult } from "./types"
import type { AgentLogLine } from "../magerie-mcp"

const DEFAULT_LINES = 200
const MAX_LINES = 2000
const KINDS = ["stderr", "console", "tool", "dialog"]

function stamp(unixMs: number): string {
    const dayMs = ((unixMs % 86400000) + 86400000) % 86400000
    const two = (n: number) => String(n).padStart(2, "0")
    return `${two(Math.floor(dayMs / 3600000))}:${two(Math.floor(dayMs / 60000) % 60)}:${two(Math.floor(dayMs / 1000) % 60)}.${String(dayMs % 1000).padStart(3, "0")}Z`
}

function formatLogLine(line: AgentLogLine): string {
    return `#${line.seq} ${stamp(line.unixMs)} ${line.kind} ${line.text}`
}

export const logsTool: ToolHandler = {
    definition: {
        name: "logs",
        title: "The Instance's Recent Log",
        description:
            "This Magerie's recent log, oldest first: native stderr, the JS console (errors from scripts and nodes " +
            "included), each agent tool call with its outcome, and dialogs (one answered with nobody there names its " +
            "title and the button it got). One line each: #<seq> <UTC time> <kind> <text>. `since` reads the lines " +
            "from that seq on (the last line's seq + 1 to follow), else the newest `lines`. The ring keeps the newest " +
            "2000; a headless instance also writes every line to the file its runtime file names (log=).",
        inputSchema: {
            type: "object",
            properties: {
                since: { type: "number", description: "Read from this seq on. Omit for the newest lines." },
                lines: { type: "number", description: `At most this many lines, 1-${MAX_LINES}. Default ${DEFAULT_LINES}.` },
                kinds: { type: "array", items: { type: "string", enum: KINDS }, description: "Only these kinds. Omit for every kind." },
            },
        },
        outputSchema: {
            type: "object",
            properties: {
                next: { type: "number", description: "The seq to pass as since next time." },
                dropped: { type: "number", description: "Lines from since on that the ring no longer holds." },
                file: { type: "string", description: "A headless instance's log file." },
            },
        },
        annotations: { readOnlyHint: true },
    },

    handle(args: Record<string, unknown>): ToolCallResult {
        const since = typeof args.since === "number" && Number.isFinite(args.since) && args.since > 0 ? Math.floor(args.since) : 0
        const lines = typeof args.lines === "number" && Number.isFinite(args.lines) ? Math.min(MAX_LINES, Math.max(1, Math.round(args.lines))) : DEFAULT_LINES
        const kinds = Array.isArray(args.kinds) ? args.kinds.filter((k): k is string => typeof k === "string") : undefined
        const unknown = (kinds ?? []).filter(k => !KINDS.includes(k))
        if (unknown.length > 0) {
            return { content: [{ type: "text", text: `Unknown log kind: ${unknown.join(", ")}. The kinds: ${KINDS.join(", ")}.` }], isError: true }
        }
        const r = magerie.agentLog.read(since, lines, kinds && kinds.length > 0 ? kinds : undefined)
        const facts: Record<string, unknown> = { next: r.next, dropped: r.dropped, ...(r.file ? { file: r.file } : {}) }
        const text = [
            ...(r.dropped > 0 ? [`(${r.dropped} older lines are no longer kept)`] : []),
            ...r.lines.map(formatLogLine),
        ].join("\n")
        return { content: [{ type: "text", text }], structuredContent: facts }
    },
}
