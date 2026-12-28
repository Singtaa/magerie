// Settings > Integrations. In app/: mcp imports node-graph, which components/
// sits below.

import React, { useEffect, useRef, useState } from "react"
import { View, Text, Button, SettingsRow } from "../components"
import { useColors, useFullScreenTypography, useSpacing } from "../theme"
import {
    isMCPTransportRunning, getMCPTransportPort, getMCPTransportRequestedPort, otherMagerieOnPort, rotateMCPToken,
    getClaudeRegistrationStatus, onClaudeRegistrationChange,
    ensureClaudeCodeRegistration, buildManualConfigJson, readLocalToken, getMCPEnvPort, agentPromptLine,
} from "../mcp"
import { envPortText } from "./AgentConnect"
import { boardControl } from "../board-control"

export type MCPStatusSnapshot = ReturnType<typeof readStatus>

function readStatus() {
    const requestedPort = getMCPTransportRequestedPort()
    const port = getMCPTransportPort()
    return {
        running: isMCPTransportRunning(),
        port,
        requestedPort,
        // The user's own second Magerie (same token, nothing leaks) or a
        // foreign program.
        portHeldByMagerie: requestedPort > 0 && port !== requestedPort && otherMagerieOnPort(requestedPort),
        claude: getClaudeRegistrationStatus(),
        // Shells keep the server up with the toggle off; say so.
        terminalDemand: boardControl.getState().demand > 0,
        // A dev launch never registers (useMCPServer); say so, never "Waiting".
        envPort: getMCPEnvPort(),
    }
}

/** Only a FOREIGN holder can take the token a copied config sends, so only
 *  then to rotate (docs/agent-review.md). An unclaimed port proves nothing: a
 *  second Magerie serving only its shells publishes its port nowhere. */
export function portMovedDescription(status: Pick<MCPStatusSnapshot, "port" | "requestedPort" | "portHeldByMagerie">): string {
    return status.portHeldByMagerie
        ? `Your other Magerie is using port ${status.requestedPort}, so this one is on ${status.port}. A copied config pointing at ${status.requestedPort} reaches that Magerie, which shares your token. Copy the config again to reach this one.`
        : `Port ${status.requestedPort} is in use by another program, or by another Magerie with its Agent Server off, so this one is on ${status.port}. A copied config still points at ${status.requestedPort}. If another program holds it, that program would get your token. Rotate the token, then copy the config again.`
}

/** As a user would type it. */
const HELPER_PATH = magerie.fs?.separator === "\\"
    ? "%USERPROFILE%\\.magerie\\mcp-auth-helper.cmd"
    : "~/.magerie/mcp-auth-helper.sh"

export function MCPServerStatusRows({ serverEnabled, registerEnabled, readStatusForTests }: {
    serverEnabled: boolean
    registerEnabled: boolean
    /** Tests: a port-moved server cannot be staged from JS. */
    readStatusForTests?: () => MCPStatusSnapshot
}) {
    const read = readStatusForTests ?? readStatus
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sp = useSpacing()
    const [status, setStatus] = useState(read)
    const [copied, setCopied] = useState(false)
    const [lineCopied, setLineCopied] = useState(false)
    const [rotated, setRotated] = useState<"idle" | "done" | "failed">("idle")
    // The outcome resets go with the rows (#897).
    const resetTimers = useRef<{ rotated?: ReturnType<typeof setTimeout>; copied?: ReturnType<typeof setTimeout>; line?: ReturnType<typeof setTimeout> }>({})
    useEffect(() => () => {
        if (resetTimers.current.line !== undefined) clearTimeout(resetTimers.current.line)
        if (resetTimers.current.rotated !== undefined) clearTimeout(resetTimers.current.rotated)
        if (resetTimers.current.copied !== undefined) clearTimeout(resetTimers.current.copied)
    }, [])

    // The server starts in an effect AFTER the toggle re-renders this page,
    // so a subscription alone would show a stale "Off": poll lightly.
    useEffect(() => {
        const off = onClaudeRegistrationChange(() => setStatus(read()))
        // A sibling's effect in this commit may have changed it already.
        setStatus(read())
        const timer = setInterval(() => setStatus(read()), 1000)
        return () => { off(); clearInterval(timer) }
    }, [read])

    const claude = status.claude
    const claudeText =
        claude.state === "registered" ? "Connected. New Claude Code sessions see Magerie automatically." :
        claude.state === "registering" ? "Registering..." :
        claude.state === "cli-not-found" ? "Claude Code CLI not found. Install it, then retry." :
        claude.state === "failed" ? `Registration failed. ${claude.detail ?? ""}`.trim() :
        claude.state === "removing" ? "Removing from Claude Code..." :
        claude.state === "removed" ? "Removed from Claude Code." :
        claude.state === "remove-failed" ? `Could not remove it from Claude Code. ${claude.detail ?? ""}`.trim() :
        !registerEnabled ? "Off. Terminal nodes and the magerie command work without it." :
        status.envPort > 0 ? envPortText("connect") :
        serverEnabled ? "Waiting for server start..." : "Turn the agent server on to register."

    const showRetry = registerEnabled && (claude.state === "cli-not-found" || claude.state === "failed" || claude.state === "registered")
    // A copied config still points at the old port and would hand its
    // holder the token.
    const portMoved = status.running && status.requestedPort > 0 && status.port !== status.requestedPort

    const handleRetry = () => {
        if (status.port > 0) ensureClaudeCodeRegistration(status.port, { force: true })
    }
    const handleRotate = () => {
        setRotated(rotateMCPToken() ? "done" : "failed")
        if (resetTimers.current.rotated !== undefined) clearTimeout(resetTimers.current.rotated)
        resetTimers.current.rotated = setTimeout(function resetRotated() { setRotated("idle") }, 1500)
    }
    const handleCopyLine = () => {
        if (magerie.copyToClipboard(agentPromptLine())) {
            setLineCopied(true)
            if (resetTimers.current.line !== undefined) clearTimeout(resetTimers.current.line)
            resetTimers.current.line = setTimeout(function resetLineCopied() { setLineCopied(false) }, 1500)
        }
    }
    const handleCopy = () => {
        const port = status.port > 0 ? status.port : 7896
        if (magerie.copyToClipboard(buildManualConfigJson(port, readLocalToken()))) {
            setCopied(true)
            if (resetTimers.current.copied !== undefined) clearTimeout(resetTimers.current.copied)
            resetTimers.current.copied = setTimeout(function resetCopied() { setCopied(false) }, 1500)
        }
    }

    return (
        <>
            <SettingsRow
                label="Use with your AI agent"
                description="Copies a line to paste to Claude Code, Codex or any agent: what Magerie is and the command an agent drives it with. Nothing secret in it."
                testID="settings-agent-line"
            >
                <Button
                    testID="settings-agent-line-copy"
                    label={lineCopied ? "Copied" : "Copy"}
                    variant="outline"
                    onPress={handleCopyLine}
                />
            </SettingsRow>
            <SettingsRow label="Status" testID="settings-mcp-status">
                <Text testID="settings-mcp-status-text" style={{ fontSize: typo.fontSizeLg, color: status.running ? colors.success : colors.textMuted }}>
                    {status.running
                        ? (serverEnabled ? `Running on port ${status.port}` : "Terminal nodes only")
                        : "Off"}
                </Text>
            </SettingsRow>
            {portMoved && (
                <SettingsRow
                    label="Port moved"
                    description={portMovedDescription(status)}
                    testID="settings-mcp-port-moved"
                >
                    <Text testID="settings-mcp-port-moved-text" style={{ fontSize: typo.fontSizeLg, color: colors.warning }}>
                        {`${status.requestedPort} taken`}
                    </Text>
                </SettingsRow>
            )}
            <SettingsRow label="Claude Code" description={claudeText} testID="settings-mcp-claude">
                {/* SettingsRow's control side is a bare row (no gap): own the
                    spacing here — status text, then the action, sp.sm apart. */}
                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.sm }}>
                    {claude.state === "registered" && (
                        <Text testID="settings-mcp-claude-state" style={{ fontSize: typo.fontSizeLg, color: colors.success }}>Registered</Text>
                    )}
                    {claude.state === "removed" && (
                        <Text testID="settings-mcp-claude-state" style={{ fontSize: typo.fontSizeLg, color: colors.textSecondary }}>Removed</Text>
                    )}
                    {showRetry && (
                        <Button
                            testID="settings-mcp-reregister"
                            label={claude.state === "registered" ? "Re-register" : "Retry"}
                            variant="outline"
                            onPress={handleRetry}
                        />
                    )}
                </View>
            </SettingsRow>
            <SettingsRow
                label="Other clients"
                description={`Cursor, VS Code and other MCP clients. If the client can run a command for its headers, use ${HELPER_PATH} instead: nothing secret is copied and Rotate never breaks it. This config holds the token itself. Treat it like a password.`}
                testID="settings-mcp-other-clients"
            >
                <Button
                    testID="settings-mcp-copy-config"
                    label={copied ? "Copied" : "Copy Config"}
                    variant="outline"
                    onPress={handleCopy}
                />
            </SettingsRow>
            <SettingsRow
                label="Access token"
                description="Rotate if a copied config may have leaked, or after a port move. Claude Code, Codex and the magerie command follow on their own. Copied configs stop working until you copy them again."
                testID="settings-mcp-token"
            >
                <Button
                    testID="settings-mcp-rotate"
                    label={rotated === "done" ? "Rotated" : rotated === "failed" ? "Failed" : "Rotate"}
                    variant="outline"
                    onPress={handleRotate}
                />
            </SettingsRow>
        </>
    )
}
