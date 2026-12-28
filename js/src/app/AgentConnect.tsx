// Connect / Disconnect for Claude Code and Codex: each is its Settings >
// Integrations switch, one command away (app commands; the Mac app menu's
// items run them). Both doors write the one setting
// (registerWithClaudeCode, registerWithCodex), so they always show one
// state; useMCPServer does the writing. The card says what changed in the
// agent's own config: Claude Code's user config, Codex's config.toml.
//
// On the Mac a Connect also links the magerie command when none is there
// (one item to learn), and the card says where. Disconnect
// leaves it: other things may run it.
//
// A launch with MAGERIE_MCP_PORT (a developer override) changes nothing:
// the entry is per machine, and a dev launch's port dies with it.
// Renders nothing itself.

import { useEffect, useRef } from "react"
import { useNotificationsOptional } from "../notifications"
import { useSettings } from "../settings"
import {
    MCP_LOOPBACK_HOST, getMCPEnvPort, getMCPTransportPort, isMCPTransportRunning,
    ensureClaudeCodeRegistration, removeClaudeCodeRegistration, getClaudeRegistrationStatus, onClaudeRegistrationChange,
    ensureCodexConnection, removeCodexConnection, getCodexConnectionStatus, onCodexConnectionChange,
} from "../mcp"
import type { ClaudeRegistrationStatus, CodexConnectionStatus } from "../mcp"
import type { CommandLineOutcome } from "../magerie"
import type { AgentConnectAction, AgentConnectAgent, AgentConnectResult, AgentConnectRun, AgentConnectNotice, CommandLineDoor } from "./types"

export const AGENT_CONNECT_NOTICE_ID = "app.agentConnect"
export const COMMAND_LINE_NOTICE_ID = "app.commandLine"

/** The Remove command's card. */
export function commandLineRemoveNotice(o: CommandLineOutcome): AgentConnectNotice {
    if (!o.ok) return { title: "magerie command not removed", body: o.error ?? "Unknown error.", tone: "error", durationMs: 0 }
    if (o.removed.length === 0) {
        return { title: "No magerie command to remove", body: "Magerie has not linked one on PATH. Nothing changed.", tone: "neutral", durationMs: 8000 }
    }
    return { title: "magerie command removed", body: `Removed ${o.removed.join(" and ")}.`, tone: "success", durationMs: 8000 }
}

/** The Settings row and the menu card say the same thing on a dev launch. */
export function envPortText(verb: "connect" | "disconnect" | "remove"): string {
    return `Off for this launch: MAGERIE_MCP_PORT is set. Start Magerie without it to ${verb}.`
}

/** How long a press waits for the write to land before saying so. */
const SETTLE_MS = 30000

/** What a press needs from each agent: its switch, its status, its write. */
interface AgentDoor {
    setting: "registerWithClaudeCode" | "registerWithCodex"
    status: () => ClaudeRegistrationStatus | CodexConnectionStatus
    onChange: (cb: () => void) => () => void
    /** A press on a switch already on writes again itself, so it proves the entry. */
    rewrite: (port: number) => void
    remove: () => void
    /** The states a press ends on. */
    ends: Record<AgentConnectAction, readonly string[]>
}

const DOORS: Record<AgentConnectAgent, AgentDoor> = {
    claudeCode: {
        setting: "registerWithClaudeCode",
        status: getClaudeRegistrationStatus,
        onChange: onClaudeRegistrationChange,
        rewrite: port => ensureClaudeCodeRegistration(port, { force: true }),
        remove: removeClaudeCodeRegistration,
        ends: { connect: ["registered", "failed", "cli-not-found"], disconnect: ["removed", "remove-failed", "idle"] },
    },
    codex: {
        setting: "registerWithCodex",
        status: getCodexConnectionStatus,
        onChange: onCodexConnectionChange,
        rewrite: ensureCodexConnection,
        remove: removeCodexConnection,
        ends: {
            connect: ["connected", "no-codex", "unparseable", "foreign", "failed"],
            disconnect: ["removed", "idle", "unparseable", "foreign", "failed"],
        },
    },
}

const fail = (title: string, body: string, tone: AgentConnectNotice["tone"] = "error"): AgentConnectNotice =>
    ({ title, body, tone, durationMs: 0 })
const done = (title: string, body: string): AgentConnectNotice => ({ title, body, tone: "success", durationMs: 8000 })
const unchanged = (title: string): AgentConnectNotice => ({ title, body: "Nothing changed.", tone: "neutral", durationMs: 8000 })

/** The card for a result: the agent's, then any news about the command or PATH. */
export function agentConnectNotice(result: AgentConnectResult): AgentConnectNotice {
    const card = agentNotice(result)
    return result.command ? withCommandLine(card, result.command) : card
}

/** The command's line on the Connect card. A problem stays on screen. */
function withCommandLine(card: AgentConnectNotice, o: CommandLineOutcome): AgentConnectNotice {
    // The person's own magerie later on PATH: theirs, nothing to add.
    if (o.found) return card
    const warn = (body: string): AgentConnectNotice =>
        ({ ...card, body, tone: card.tone === "error" ? "error" : "warning", durationMs: 0 })
    if (o.ok) {
        const linked = o.path ? `${card.body} Linked the magerie command at ${o.path}.` : card.body
        if (o.notOnPath) {
            return warn(`${linked} ~/.local/bin is not on your PATH. Add it to reach magerie from any shell.`)
        }
        if (o.path && o.shadow) return warn(`${card.body} Linked the magerie command at ${o.path}, but ${o.shadow} comes first on PATH.`)
        return o.path ? { ...card, body: linked } : card
    }
    const why = o.blocker ? `${o.blocker} is not Magerie's` : (o.error ?? "unknown error")
    return warn(`${card.body} The magerie command was not linked: ${why}.`)
}

function agentNotice(result: AgentConnectResult): AgentConnectNotice {
    const name = result.agent === "codex" ? "Codex" : "Claude Code"
    const { action, outcome } = result
    const notDone = `${name} not ${action}ed`
    if (outcome === "env-port") return fail(notDone, envPortText(action), "warning")
    if (outcome === "timeout") {
        return fail(notDone, action === "connect"
            ? "The agent server did not start. See Settings > Integrations."
            : `${name} did not answer. See Settings > Integrations.`, "warning")
    }
    if (result.agent === "codex") return codexNotice(action, result.outcome as CodexConnectionStatus, notDone)
    const s = outcome as ClaudeRegistrationStatus
    if (action === "connect") {
        if (s.state === "registered") return done("Claude Code connected", s.detail || "New Claude Code sessions can use Magerie.")
        if (s.state === "cli-not-found") return fail(notDone, "Claude Code CLI not found. Install it, then try again.", "warning")
        return fail(notDone, s.detail || "Unknown error.")
    }
    if (s.state === "removed") return done("Claude Code disconnected", "New Claude Code sessions won't use Magerie.")
    // Left for another live Magerie, which serves it (re-review high 3).
    if (s.state === "idle" && s.detail) return { ...unchanged(notDone), body: s.detail }
    if (s.state === "idle") return unchanged("Claude Code was not connected")
    return fail(notDone, s.detail || "Unknown error.")
}

function codexNotice(action: AgentConnectAction, s: CodexConnectionStatus, notDone: string): AgentConnectNotice {
    if (s.state === "connected") return done("Codex connected", s.detail || "New Codex sessions can use Magerie.")
    if (s.state === "removed") return done("Codex disconnected", "New Codex sessions won't use Magerie.")
    if (s.state === "idle" && s.detail) return { ...unchanged(notDone), body: s.detail }
    if (s.state === "idle") return unchanged("Codex was not connected")
    if (s.state === "no-codex") return fail(notDone, `${s.detail ?? "No Codex folder."} Install Codex, then try again.`, "warning")
    if (s.state === "unparseable") return fail(notDone, `Codex's config.toml is not valid TOML (${s.detail ?? "no detail"}). Nothing changed.`)
    if (s.state === "foreign") return fail(notDone, `Codex's config.toml has a magerie server Magerie did not write: ${s.detail ?? "another entry"}. Left as is.`, "warning")
    return fail(notDone, s.detail || "Unknown error.")
}

const listeners = new Set<(action: AgentConnectAction, agent: AgentConnectAgent) => void>()

/** The commands' route (AppCommandContext.connectAgent): the mounted AgentConnectNotifier runs it. */
export function requestAgentConnect(action: AgentConnectAction, agent: AgentConnectAgent): void {
    for (const run of listeners) run(action, agent)
}

const removeListeners = new Set<() => void>()

/** The Remove command's route (AppCommandContext.removeCommandLine): the mounted AgentConnectNotifier runs it. */
export function requestCommandLineRemove(): void {
    for (const run of removeListeners) run()
}

function defaultCommandDoor(): CommandLineDoor | null {
    return typeof magerie !== "undefined" && magerie.commandLine ? magerie.commandLine : null
}

/**
 * Turns the agent's switch on or off and calls `done` once the write lands.
 * The setting drives useMCPServer; when it does not change (already on),
 * this writes again itself, so a press always proves the entry. A Connect
 * links the magerie command or checks its PATH, and `done` waits for both.
 * Returns a cancel that stops the wait without calling `done` (its owner
 * unmounted); null: nothing ran (a MAGERIE_MCP_PORT launch), `done` already
 * called.
 */
export function runAgentConnect(action: AgentConnectAction, run: AgentConnectRun): (() => void) | null {
    const { agent, registerOn, update, settleMs = SETTLE_MS, envPort = getMCPEnvPort() } = run
    const command = run.command === undefined ? defaultCommandDoor() : run.command
    const door = DOORS[agent]
    if (envPort > 0) {
        run.done({ agent, action, outcome: "env-port" } as AgentConnectResult)
        return null
    }
    let over = false
    let agentOutcome: AgentConnectResult["outcome"] | null = null
    let commandStarted = false
    let commandAnswered = false
    let commandOutcome: CommandLineOutcome | undefined
    const report = () => {
        if (over || agentOutcome === null || (commandStarted && !commandAnswered)) return
        over = true
        run.done({ agent, action, outcome: agentOutcome, ...(commandOutcome ? { command: commandOutcome } : {}) } as AgentConnectResult)
    }
    const stopAgent = () => {
        off()
        clearTimeout(timer)
    }
    const finish = (outcome: AgentConnectResult["outcome"]) => {
        if (over || agentOutcome !== null) return
        agentOutcome = outcome
        stopAgent()
        report()
    }
    const off = door.onChange(() => {
        const s = door.status()
        if (door.ends[action].includes(s.state)) finish(s)
    })
    const timer = setTimeout(function agentConnectTimeout() { finish("timeout") }, settleMs)
    if (action === "connect" && command) {
        const installed = command.installedAt()
        const answered = (o: CommandLineOutcome) => {
            commandAnswered = true
            if (!installed || o.notOnPath) commandOutcome = o
            report()
        }
        commandStarted = installed ? command.checkPath(answered) : command.install(answered)
    }
    if (action === "connect") {
        update({ agentServerEnabled: true, [door.setting]: true })
        if (registerOn && isMCPTransportRunning() && getMCPTransportPort() > 0) door.rewrite(getMCPTransportPort())
    } else if (registerOn) {
        update({ [door.setting]: false })
    } else {
        door.remove()
    }
    return () => {
        if (!over && agentOutcome === null) stopAgent()
        over = true
    }
}

/** Where a connected agent's entry now points, for the log (the card says less). */
export function agentConnectLogLine(result: AgentConnectResult): string | null {
    if (typeof result.outcome !== "object") return null
    const url = (port?: number) => `http://${MCP_LOOPBACK_HOST}:${port ?? 0}/mcp`
    const name = result.agent === "codex" ? "Codex" : "Claude Code"
    // Kept for another live Magerie (the detail names it): this port is
    // not where the entry points (round 3).
    const connected = result.outcome.state === "registered" || result.outcome.state === "connected"
    if (connected && result.outcome.detail) return `${name}: entry left as it is. ${result.outcome.detail}`
    if (result.agent === "claudeCode" && result.outcome.state === "registered") {
        return `Claude Code: magerie at ${url(result.outcome.port)} in its user config`
    }
    if (result.agent === "codex" && result.outcome.state === "connected") {
        return `Codex: magerie at ${url(result.outcome.port)} in ${result.outcome.path ?? "its config.toml"}`
    }
    return null
}

export function AgentConnectNotifier(): null {
    const api = useNotificationsOptional()
    const { settings, updateSettings } = useSettings()
    const live = useRef({ api, settings, updateSettings })
    live.current = { api, settings, updateSettings }
    useEffect(() => {
        // A press waits up to SETTLE_MS for its card; unmounted, nobody reads it.
        const inFlight = new Set<() => void>()
        const run = (action: AgentConnectAction, agent: AgentConnectAgent) => {
            const { settings: s, updateSettings: update } = live.current
            let cancel: (() => void) | null = null
            cancel = runAgentConnect(action, {
                agent,
                registerOn: s[DOORS[agent].setting] ?? false,
                update,
                done: result => {
                    if (cancel) inFlight.delete(cancel)
                    const line = agentConnectLogLine(result)
                    if (line) console.log(`[agent-connect] ${line}`)
                    live.current.api?.notify({ id: AGENT_CONNECT_NOTICE_ID, ...agentConnectNotice(result) })
                },
            })
            if (cancel) inFlight.add(cancel)
        }
        // The card can land after an unmount: `live` holds the current api, or null.
        const remove = () => {
            // A dev launch leaves the installed app's command alone (medium 5).
            if (getMCPEnvPort() > 0) {
                live.current.api?.notify({ id: COMMAND_LINE_NOTICE_ID, title: "magerie command not removed", body: envPortText("remove"), tone: "warning", durationMs: 0 })
                return
            }
            const cli = typeof magerie !== "undefined" ? magerie.commandLine : undefined
            cli?.remove(outcome => {
                live.current.api?.notify({ id: COMMAND_LINE_NOTICE_ID, ...commandLineRemoveNotice(outcome) })
            })
        }
        listeners.add(run)
        removeListeners.add(remove)
        return () => {
            listeners.delete(run)
            removeListeners.delete(remove)
            for (const c of inFlight) c()
            inFlight.clear()
        }
    }, [])
    // The menu shows only the item that applies, by each switch.
    const claudeOn = settings.registerWithClaudeCode ?? false
    useEffect(() => {
        magerie.setMenuCommandHidden?.("app.connectClaudeCode", claudeOn)
        magerie.setMenuCommandHidden?.("app.disconnectClaudeCode", !claudeOn)
    }, [claudeOn])
    const codexOn = settings.registerWithCodex ?? false
    useEffect(() => {
        magerie.setMenuCommandHidden?.("app.connectCodex", codexOn)
        magerie.setMenuCommandHidden?.("app.disconnectCodex", !codexOn)
    }, [codexOn])
    return null
}
