// Each tool call in the instance's log (magerie.agentLog, runtime/AgentLog.h),
// and the dialogs answered with nobody there while it ran, named in its result
// (headless slice 2): an agent whose call ran into "Replace the
// file?" learns it was answered Cancel, instead of seeing a call that did
// nothing.

import type { ToolCallResult } from "./types"

const SUPPRESSED = "suppressed: "

/** Not logged: reading the log is no event in it, and `magerie logs -f`
 *  polling would fill the ring with itself. */
const UNLOGGED = new Set(["logs"])

/** Call before the tool runs; the returned function finishes the record and
 *  gives back the result with any suppressed dialog named in it. */
export function beginToolCall(name: string): (result: ToolCallResult) => ToolCallResult {
    const since = magerie.agentLog.nextSeq()
    const started = Date.now()
    return (result) => {
        const ms = Date.now() - started
        const error = result.isError ? firstLine(result) : ""
        if (!UNLOGGED.has(name)) magerie.agentLog.noteToolCall(`${name} ${result.isError ? "error" : "ok"} ${ms} ms${error ? `: ${error}` : ""}`)
        const dialogs = magerie.agentLog.read(since, 100, ["dialog"]).lines
            .filter(l => l.text.startsWith(SUPPRESSED))
            .map(l => `dialog ${l.text}`)
        if (dialogs.length === 0) return result
        return { ...result, content: [...result.content, { type: "text", text: dialogs.join("\n") }] }
    }
}

function firstLine(result: ToolCallResult): string {
    const block = result.content.find(c => c.type === "text")
    const text = block && "text" in block ? String(block.text) : ""
    const line = text.split("\n")[0] ?? ""
    return line.length > 200 ? `${line.slice(0, 200)}...` : line
}
