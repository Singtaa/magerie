// Zero-config registration of Magerie's MCP server with Claude Code at user
// scope, through a narrow native binding (magerie.mcp.registerClaudeCode): JS
// supplies ONLY the port; the CLI path, argv, helper path and config JSON are
// built natively (src/core/os/README.md says why no generic exec exists).
//
// The entry in ~/.claude.json carries NO secret: it points Claude Code at
// ~/.magerie/mcp-auth-helper, which it re-runs on every connection (and on
// 401), so token rotation and restarts never invalidate it. Registration is
// therefore once per machine: success is remembered in the discovery file and
// repeat runs skip unless the port or published host changed, or the caller
// forces.
//
// Turning the setting off removes the entry (magerie.mcp.unregisterClaudeCode).
// One CLI job runs at a time: the task queue has several workers, and a remove
// racing a re-register could land in either order. A request made while a job
// runs waits for it.

import { MCP_LOOPBACK_HOST } from "./types"
import type { ClaudeRegistrationStatus } from "./types"

// Native surface (C++ MCPBindings + FileSystemBindings).
declare const magerie: {
    mcp: {
        registerClaudeCode(
            port: number,
            cb: (r: { ok: boolean; code: string; detail: string; cliPath?: string }) => void
        ): boolean
        unregisterClaudeCode(cb: (r: { ok: boolean; code: string; detail: string; cliPath?: string }) => void): boolean
        getEnvPort?(): number
    }
    fs: {
        readFile(path: string): { ok: true; value: string } | { ok: false }
        writeFile(path: string, content: string): { ok: boolean }
        writeFileAtomic(path: string, content: string, options?: { mode?: number }): { ok: boolean }
        exists(path: string): boolean
        join(...segments: string[]): string
        readonly agentDir: string
    }
}

let status: ClaudeRegistrationStatus = { state: "idle" }
/** What to run once the CLI job in flight finishes (the latest request wins). */
let queued: (() => void) | null = null
const listeners = new Set<() => void>()

// Production reads the native binding and the real discovery file; tests
// inject fakes here because native namespace objects reject property
// patching, and a test must NEVER run the real CLI or touch ~/.magerie.
type Outcome = { ok: boolean; code: string; detail: string; cliPath?: string }
interface RegistrationDeps {
    register(port: number, cb: (r: Outcome) => void): boolean
    unregister(cb: (r: Outcome) => void): boolean
    readDiscovery(): Record<string, unknown>
    writeDiscovery(data: Record<string, unknown>): void
}
let deps: RegistrationDeps = {
    register: (port, cb) =>
        typeof magerie !== "undefined" && magerie.mcp?.registerClaudeCode
            ? magerie.mcp.registerClaudeCode(port, cb)
            : false,
    unregister: (cb) =>
        typeof magerie !== "undefined" && magerie.mcp?.unregisterClaudeCode
            ? magerie.mcp.unregisterClaudeCode(cb)
            : false,
    readDiscovery: readDiscoveryFile,
    writeDiscovery: writeDiscoveryFile,
}
export function _setClientRegistrationDepsForTests(partial: Partial<RegistrationDeps>): () => void {
    const prev = deps
    deps = { ...deps, ...partial }
    status = { state: "idle" }
    queued = null
    return () => { deps = prev; status = { state: "idle" }; queued = null }
}

export function getClaudeRegistrationStatus(): ClaudeRegistrationStatus {
    return status
}

/** Subscribe to registration status changes (Settings status row). */
export function onClaudeRegistrationChange(cb: () => void): () => void {
    listeners.add(cb)
    return () => { listeners.delete(cb) }
}

function setStatus(next: ClaudeRegistrationStatus): void {
    status = next
    for (const cb of listeners) cb()
}

function discoveryFilePath(): string {
    return magerie.fs.join(magerie.fs.agentDir, "mcp.json")
}

interface DiscoveryRegisteredWith {
    /** `host` is absent on older registrations, which pointed Claude Code at
     *  `localhost`; those are re-registered once. */
    claudeCode?: { port: number; host?: string; at: number }
}

function readDiscoveryFile(): Record<string, unknown> {
    try {
        const read = magerie.fs.readFile(discoveryFilePath())
        if (read.ok) return JSON.parse(read.value) as Record<string, unknown>
    } catch {
        // Malformed file — treat as empty; the transport rewrites it on start.
    }
    return {}
}

function writeDiscoveryFile(data: Record<string, unknown>): void {
    try {
        // Atomic and owner-only: this file names the token.
        magerie.fs.writeFileAtomic(discoveryFilePath(), JSON.stringify(data, null, 2), { mode: 0o600 })
    } catch {
        // Non-critical — worst case we re-register on the next launch.
    }
}

function rememberRegistration(port: number): void {
    const data = deps.readDiscovery()
    const reg = (data.registeredWith as DiscoveryRegisteredWith | undefined) ?? {}
    reg.claudeCode = { port, host: MCP_LOOPBACK_HOST, at: Date.now() }
    data.registeredWith = reg
    deps.writeDiscovery(data)
}

function forgetRegistration(): void {
    const data = deps.readDiscovery()
    const reg = data.registeredWith as DiscoveryRegisteredWith | undefined
    if (!reg?.claudeCode) return
    delete reg.claudeCode
    deps.writeDiscovery(data)
}

/** A CLI job finished: run what was asked for meanwhile, if anything. */
function runQueued(): void {
    const next = queued
    queued = null
    next?.()
}

function recallRegistration(): { port: number } | null {
    const data = deps.readDiscovery()
    const reg = data.registeredWith as DiscoveryRegisteredWith | undefined
    // A registration for another host is not this one: an older one said
    // `localhost`, which a squatter on [::1] could answer.
    return reg?.claudeCode && typeof reg.claudeCode.port === "number" && reg.claudeCode.host === MCP_LOOPBACK_HOST
        ? { port: reg.claudeCode.port }
        : null
}

/**
 * Ensure Claude Code knows about the server on `port`. Skips the CLI runs
 * when a prior successful registration for the same port is remembered
 * (pass `force` from the Settings "Re-register" affordance to override).
 * Fire-and-forget: progress lands in the status surface above.
 */
export function ensureClaudeCodeRegistration(port: number, opts?: { force?: boolean }): void {
    if (!opts?.force) {
        const prior = recallRegistration()
        if (prior && prior.port === port) {
            setStatus({ state: "registered", port })
            return
        }
    }
    if (status.state === "registering") {
        queued = null  // already on its way; drop a queued removal
        return
    }
    if (status.state === "removing") {
        queued = () => ensureClaudeCodeRegistration(port, { force: true })
        return
    }

    setStatus({ state: "registering", port })
    const accepted = deps.register(port, (r) => {
        if (r.ok && r.code === "kept") {
            // Magerie's entry points at another live Magerie: that one's
            // registration, left as it is and not remembered as this port's.
            setStatus({ state: "registered", port, cliPath: r.cliPath, detail: r.detail })
        } else if (r.ok) {
            rememberRegistration(port)
            setStatus({ state: "registered", port, cliPath: r.cliPath })
        } else if (r.code === "cli-not-found") {
            setStatus({ state: "cli-not-found", port, detail: r.detail })
        } else {
            setStatus({ state: "failed", port, detail: r.detail, cliPath: r.cliPath })
        }
        runQueued()
    })
    if (!accepted) {
        setStatus({ state: "failed", port, detail: "Registration call rejected (invalid port or no app context)." })
        runQueued()
    }
}

/**
 * Take Magerie out of Claude Code's user settings when the "Register with
 * Claude Code" setting goes from on to off. Runs the CLI only when a
 * registration is known (remembered, or made or in flight this run);
 * otherwise there is nothing of ours to remove and the status just resets.
 * Native removes only an entry it can prove Magerie wrote. The remembered
 * registration is forgotten once the CLI says it is gone (or was never
 * there): a failed removal keeps it, so a retry asks the CLI again (Codex
 * review medium 9). A dev launch (MAGERIE_MCP_PORT) removes nothing.
 */
export function removeClaudeCodeRegistration(): void {
    // A dev launch (MAGERIE_MCP_PORT) never registers, so it removes nothing
    // either: the entry is the installed app's (Codex review medium 5).
    if (typeof magerie !== "undefined" && (magerie.mcp?.getEnvPort?.() ?? 0) > 0) return
    if (status.state === "removing") {
        queued = null  // already on its way; drop a queued re-register
        return
    }
    if (status.state === "registering") {
        queued = () => removeClaudeCodeRegistration()
        return
    }
    const known = recallRegistration() !== null || status.state === "registered" || status.state === "remove-failed"
    if (!known) {
        setStatus({ state: "idle" })
        return
    }

    setStatus({ state: "removing" })
    const accepted = deps.unregister((r) => {
        if (r.ok) {
            forgetRegistration()
            // kept: the entry another live Magerie serves, that one's (high 3).
            setStatus(r.code === "not-there" ? { state: "idle" }
                : r.code === "kept" ? { state: "idle", detail: r.detail }
                : { state: "removed", cliPath: r.cliPath })
        } else {
            setStatus({ state: "remove-failed", detail: r.detail, cliPath: r.cliPath })
        }
        runQueued()
    })
    if (!accepted) {
        setStatus({ state: "remove-failed", detail: "Removal call rejected (no app context)." })
        runQueued()
    }
}

/**
 * The manual fallback for clients we can't auto-register (Cursor, VS Code,
 * other MCP clients) and for Claude Code when its CLI is missing.
 *
 * Emits the PORTABLE shape: a static `headers` block. `headersHelper` (the
 * secret-free mechanism the Claude Code auto-registration uses) is a Claude
 * Code extension - Cursor and VS Code read `headers` and would silently fail
 * to authenticate with a helper entry. So this form carries the real token,
 * which is the trade every other client makes: the token lands in that
 * client's own local config file. Callers must say so in the UI rather than
 * implying nothing is copied.
 *
 * `token` omitted / unavailable falls back to a placeholder so the shape is
 * still copy-pasteable and obviously needs filling in.
 */
export function buildManualConfigJson(port: number, token?: string): string {
    return JSON.stringify({
        mcpServers: {
            magerie: {
                type: "http",
                url: `http://${MCP_LOOPBACK_HOST}:${port}/mcp`,
                headers: {
                    Authorization: `Bearer ${token && token.length > 0 ? token : "<token from ~/.magerie/mcp-token>"}`,
                },
            },
        },
    }, null, 2)
}

/** The live bearer token from its side file (~/.magerie/mcp-token; mcp.json
 *  does not carry it), or "" when unavailable. */
export function readLocalToken(): string {
    try {
        const read = magerie.fs.readFile(magerie.fs.join(magerie.fs.agentDir, "mcp-token"))
        const token = read.ok ? read.value.trim() : ""
        return /^[0-9a-f]{48}$/.test(token) ? token : ""
    } catch {
        return ""
    }
}
