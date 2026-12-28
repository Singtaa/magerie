// The built-in MCP server, live on the Agent Server setting (or forced on by
// MAGERIE_MCP_PORT).
//
// Claude Code registration is its own opt-in: the server alone writes nothing
// into any client's config, and the env-port dev override never registers.
//
// Terminal-node shells keep the server up with the toggle off. It is then
// SHELL-ONLY (docs/agent-review.md): only the shells' per-launch credential,
// a bare 404 for anyone else. The toggle switches the mode live, so open
// shells keep their port.
//
// Agents anchor on the ROOT graph wherever the user has navigated, so MCP
// reads never silently retarget.

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { MutableRefObject } from "react"
import { createMCPContext, startMCPTransport, stopMCPTransport, setMCPTransportPublic, getMCPEnvPort, getMCPTransportPort, getMCPTransportRequestedPort, canMoveMCPTransport, otherMagerieOnPort, ensureClaudeCodeRegistration, removeClaudeCodeRegistration, ensureCodexConnection, removeCodexConnection } from "../mcp"
import { useSettings } from "../settings"
import { boardControl } from "../board-control"
import type { UseMCPServerOptions } from "./types"
import { mcpAppRefs } from "./mcpAppRefs"

/** How long a server that found its port held by another Magerie waits for it.
 *  A crashed Magerie keeps its port until the system has cleared it away: 17 s
 *  on a PC with a full processor (#1525). */
const PORT_BACK_MS = 60_000
const PORT_BACK_CHECK_MS = 1000

export function useMCPServer(options: UseMCPServerOptions): void {
    // The lifecycle effect re-runs only on toggle/port; the rest reads refs.
    const optionsRef = useRef(options)
    optionsRef.current = options
    const { agentServerEnabled, registerWithClaudeCode, mcpServerPort } = options
    const registerWithCodex = options.registerWithCodex ?? false
    const demanded = options.boardControlDemand === true
    const wanted = agentServerEnabled || demanded
    // While shell-only, a port change waits: the runtime file names no port
    // then, so shells could not find a moved server. It applies when the
    // toggle goes on or the demand ends.
    const shellOnly = !agentServerEnabled && demanded
    const appliedPortRef = useRef(mcpServerPort)
    if (!shellOnly) appliedPortRef.current = mcpServerPort
    const appliedPort = appliedPortRef.current
    // 0 = stopped. Registration keys on it, so toggling registration never
    // restarts the server.
    const [boundPort, setBoundPort] = useState(0)
    /** Counts the moves back to the port the setting names. */
    const [portBack, setPortBack] = useState(0)

    useEffect(() => {
        const envPort = getMCPEnvPort()
        // A background export's child is no instance of the person's: no
        // server, no port, nothing in the agent folder.
        if (magerie.window?.exportJob?.()) {
            boardControl.publishEndpoint(0)
            return
        }
        if (envPort <= 0 && !wanted) {
            boardControl.publishEndpoint(0)
            return
        }

        const o = () => optionsRef.current
        const port = envPort > 0 ? envPort : (appliedPort || 7896)
        const ctx = createMCPContext(mcpAppRefs(o))

        setMCPTransportPublic(envPort > 0 || o().agentServerEnabled)
        const started = startMCPTransport({ port, context: ctx })
        boardControl.publishEndpoint(started ? getMCPTransportPort() : 0)
        setBoundPort(started && envPort <= 0 ? getMCPTransportPort() : 0)
        return () => {
            stopMCPTransport()
            boardControl.publishEndpoint(0)
            setBoundPort(0)
        }
    }, [wanted, appliedPort, portBack])

    // Started beside a Magerie that was on its way out (a crash, a restart):
    // move to the port the setting names once that one has let go. Copied
    // configs and Claude Code sessions already open point there. Only while no
    // client has reached this server, and never while shell-only: the runtime
    // file names no port then.
    useEffect(() => {
        const port = getMCPTransportRequestedPort()
        if (boundPort <= 0 || boundPort === port || !agentServerEnabled || !otherMagerieOnPort(port)) return
        let waited = 0
        const timer = setInterval(() => {
            waited += PORT_BACK_CHECK_MS
            const free = !otherMagerieOnPort(port)
            if (free || waited >= PORT_BACK_MS) clearInterval(timer)
            if (free && canMoveMCPTransport()) setPortBack(n => n + 1)
        }, PORT_BACK_CHECK_MS)
        return () => clearInterval(timer)
    }, [boundPort, agentServerEnabled])

    // In place. The dev env port is always public.
    useEffect(() => {
        setMCPTransportPublic(getMCPEnvPort() > 0 || agentServerEnabled)
    }, [agentServerEnabled])

    // Only for a server the SETTING runs, never for the dev env port
    // (boundPort stays 0).
    useEffect(() => {
        if (boundPort > 0 && agentServerEnabled && registerWithClaudeCode) {
            ensureClaudeCodeRegistration(boundPort)
        }
    }, [boundPort, agentServerEnabled, registerWithClaudeCode])

    // Only on the setting's on -> off change: a launch with it off, or the
    // server switching off, leaves the user's entry alone.
    const registerWasOn = useRef(registerWithClaudeCode)
    useEffect(() => {
        const was = registerWasOn.current
        registerWasOn.current = registerWithClaudeCode
        if (was && !registerWithClaudeCode) removeClaudeCodeRegistration()
    }, [registerWithClaudeCode])

    // Codex the same way. A write that changes nothing writes nothing, so
    // each bound port asks: a moved port moves the table.
    useEffect(() => {
        if (boundPort > 0 && agentServerEnabled && registerWithCodex) ensureCodexConnection(boundPort)
    }, [boundPort, agentServerEnabled, registerWithCodex])
    const codexWasOn = useRef(registerWithCodex)
    useEffect(() => {
        const was = codexWasOn.current
        codexWasOn.current = registerWithCodex
        if (was && !registerWithCodex) removeCodexConnection()
    }, [registerWithCodex])
}

/** Subscribes to settings so App itself doesn't re-render on every change. */
export function MCPServerBridge(props: Omit<UseMCPServerOptions, "agentServerEnabled" | "registerWithClaudeCode" | "registerWithCodex" | "mcpServerPort" | "boardControlDemand">): null {
    const { settings } = useSettings()
    // During RENDER, not an effect: a Terminal node auto-starting in the same
    // commit runs its effect first and would spawn without the endpoint. All
    // renders of a commit precede its effects.
    const announced = useRef(false)
    if (!announced.current) {
        announced.current = true
        boardControl.setProviderMounted(true)
    }
    useEffect(() => () => {
        announced.current = false
        boardControl.setProviderMounted(false)
    }, [])
    const demand = useSyncExternalStore(
        boardControl.subscribe,
        () => boardControl.getState().demand > 0,
    )
    useMCPServer({
        ...props,
        agentServerEnabled: settings.agentServerEnabled ?? true,
        registerWithClaudeCode: settings.registerWithClaudeCode ?? false,
        registerWithCodex: settings.registerWithCodex ?? false,
        mcpServerPort: settings.mcpServerPort ?? 7896,
        boardControlDemand: demand,
    })
    return null
}
