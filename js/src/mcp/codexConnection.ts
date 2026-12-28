// Magerie's entry in Codex: one [mcp_servers.magerie] table in Codex's
// config.toml ($CODEX_HOME, else ~/.codex), written natively
// (magerie.mcp.connectCodex, src/core/codexconfig): JS supplies ONLY the
// port. The file is parsed whole before and after; a file that is not TOML,
// or a magerie entry Magerie did not write, is said and left alone.
//
// The table carries no secret: Codex runs ~/.magerie/mcp-auth-helper for the
// header on each connection. A write that would change nothing writes
// nothing, so every server start can ask (the port may have moved).
// One write runs at a time; a request made meanwhile waits, the latest wins.

import type { CodexConnectionStatus } from "./types"
import type { CodexConfigOutcome } from "../magerie-mcp"

let status: CodexConnectionStatus = { state: "idle" }
let queued: (() => void) | null = null
const listeners = new Set<() => void>()

export function getCodexConnectionStatus(): CodexConnectionStatus {
    return status
}

/** Subscribe to status changes (the menu's card, Settings). */
export function onCodexConnectionChange(cb: () => void): () => void {
    listeners.add(cb)
    return () => { listeners.delete(cb) }
}

function setStatus(next: CodexConnectionStatus): void {
    status = next
    for (const cb of listeners) cb()
}

function busy(): boolean {
    return status.state === "writing" || status.state === "removing"
}

function runQueued(): void {
    const next = queued
    queued = null
    next?.()
}

function failedState(code: CodexConfigOutcome["code"]): CodexConnectionStatus["state"] {
    return code === "no-codex" || code === "unparseable" || code === "foreign" ? code : "failed"
}

/** Point Codex at the server on `port`. Fire-and-forget: the status says how it went. */
export function ensureCodexConnection(port: number): void {
    if (busy()) {
        queued = () => ensureCodexConnection(port)
        return
    }
    setStatus({ state: "writing", port })
    const accepted = typeof magerie !== "undefined" && magerie.mcp?.connectCodex
        ? magerie.mcp.connectCodex(port, r => {
            setStatus(r.ok
                ? { state: "connected", port, path: r.path, detail: r.code === "kept" ? r.detail : undefined }
                : { state: failedState(r.code), port, detail: r.detail, path: r.path || undefined })
            runQueued()
        })
        : false
    if (!accepted) {
        setStatus({ state: "failed", port, detail: "The write was refused (invalid port or no app context)." })
        runQueued()
    }
}

/** Take Magerie's table out of Codex's config.toml. A missing table or
 *  Codex folder is nothing to remove: idle. A dev launch (MAGERIE_MCP_PORT)
 *  never writes the table, so it never takes it out either (medium 5). */
export function removeCodexConnection(): void {
    if (typeof magerie !== "undefined" && (magerie.mcp?.getEnvPort?.() ?? 0) > 0) return
    if (busy()) {
        queued = () => removeCodexConnection()
        return
    }
    setStatus({ state: "removing" })
    const accepted = typeof magerie !== "undefined" && magerie.mcp?.disconnectCodex
        ? magerie.mcp.disconnectCodex(r => {
            setStatus(r.code === "removed" ? { state: "removed", path: r.path }
                : r.code === "not-there" || r.code === "no-codex" ? { state: "idle" }
                : r.code === "kept" ? { state: "idle", detail: r.detail, path: r.path }
                : { state: failedState(r.code), detail: r.detail, path: r.path || undefined })
            runQueued()
        })
        : false
    if (!accepted) {
        setStatus({ state: "failed", detail: "The removal was refused (no app context)." })
        runQueued()
    }
}

/** Tests: back to idle with nothing queued. */
export function _resetCodexConnectionForTests(): void {
    status = { state: "idle" }
    queued = null
}
