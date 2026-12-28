// The title bar's agent sign (docs/design/agent-sign-and-own-undo.md): it
// shows while an agent's board call is open and a moment after, and never for
// a read-only call (a long `changes` wait reads, it does not work). Driven
// through the real MCP server's tools/call, so the open call is the one the
// server counts (mcp/agentSession.ts).

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, withAppProviders, flushAll, elementExists, getText, expectElement, auditLayout, wallSleep, getElement, advanceFrames, hover } from "./framework"
import { mountProductionApp, addNoiseNode } from "./test-helpers"
import { TEST_PORTS } from "./ports"
import { DWELL_DEFAULT_MS } from "../src/tooltip"
import { TitleBar } from "../src/panels"
import { registerUiIcons, registerAppIcons } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { createMCPContext, createMCPServer, agentWorking, stopMCPTransport } from "../src/mcp"
import type { MCPAppRefs, MCPServer, ToolHandler } from "../src/mcp"
import { exportReplayTool, _setAgentSignLingerForTests, _activeMCPServerForTests, _setAgentAccessDirForTests } from "../src/mcp/testing"

registerUiIcons()
registerAppIcons()

const LINGER_MS = 150

let release: (() => void) | null = null

const HOLD: ToolHandler = {
    definition: { name: "test_hold", description: "Stays open until the test lets it go.", inputSchema: { type: "object", properties: {} } },
    handle: () => new Promise(resolve => { release = () => resolve({ content: [{ type: "text", text: "done" }] }) }),
}

const READ: ToolHandler = {
    definition: { name: "test_read", description: "A read-only call that stays open.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
    handle: () => new Promise(resolve => { release = () => resolve({ content: [{ type: "text", text: "read" }] }) }),
}

const EXPORT: ToolHandler = { ...exportReplayTool, handle: () => new Promise(resolve => { release = () => resolve({ content: [{ type: "text", text: "exported" }] }) }) }

function mount(): MCPServer {
    mountTestHarness(withAppProviders(
        <SettingsProvider>
            <View testID="agent-sign-root" style={{ width: 1200, height: 200 }}>
                <TitleBar documentName="castle.mage" isDirty={false} onAction={() => {}} onDocumentNamePress={() => {}} />
            </View>
        </SettingsProvider>,
    ))
    flushAll()
    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "castle.mage",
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
    const server = createMCPServer(createMCPContext(refs))
    server.registerTool(HOLD)
    server.registerTool(READ)
    server.registerTool(EXPORT)
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test-agent", version: "1" } } })
    return server
}

let nextId = 1
function open(server: MCPServer, name: string): Promise<unknown> {
    const out = server.handleMessage({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: {} } })
    flushAll()
    return Promise.resolve(out)
}

async function let_go(answer: Promise<unknown>): Promise<void> {
    release?.()
    release = null
    await answer
    flushAll()
}

describe("agent sign: shown while an agent works on the board", () => {
    beforeEach(() => { _setAgentSignLingerForTests(LINGER_MS) })
    afterEach(async () => {
        // A call a failed test left open ends here, and its linger runs out
        // before the default comes back.
        release?.()
        release = null
        await wallSleep(LINGER_MS + 100)
        flushAll()
        _setAgentSignLingerForTests(null)
    })

    test("an open board call shows it beside the name; it goes a moment after the call ends", async () => {
        const server = mount()
        expect(elementExists("titlebar-document-name")).toBe(true)
        expect(elementExists("titlebar-agent-sign")).toBe(false)

        const answer = open(server, "test_hold")
        expect(agentWorking()).toBe(true)
        expectElement("titlebar-agent-sign").toBeVisible()
        expect(getText("titlebar-agent-sign-label")).toBe("Agent working")
        expectElement("titlebar-agent-sign-label").toMeetWCAG("AA")
        expectElement("titlebar-agent-sign").toBeInsideOf("titlebar")
        // The sign's own subtree (the bare title bar's collapsed playback pill is not its).
        expect(auditLayout("titlebar-agent-sign-tooltip").filter(i => i.severity === "error")).toHaveLength(0)

        // The call ends: the sign stays through the linger, so a run of calls
        // reads as one, then goes.
        await let_go(answer)
        expect(elementExists("titlebar-agent-sign")).toBe(true)
        await wallSleep(LINGER_MS + 100)
        flushAll()
        expect(agentWorking()).toBe(false)
        expect(elementExists("titlebar-agent-sign")).toBe(false)
    })

    test("a call that starts within the linger keeps it up without a blink", async () => {
        const server = mount()
        const first = open(server, "test_hold")
        await let_go(first)
        const second = open(server, "test_hold")
        await wallSleep(LINGER_MS + 100)
        flushAll()
        expect(elementExists("titlebar-agent-sign")).toBe(true)
        await let_go(second)
        await wallSleep(LINGER_MS + 100)
        flushAll()
        expect(elementExists("titlebar-agent-sign")).toBe(false)
    })

    test("hovering the sign leaves the name beside it plain; hovering the name underlines it", async () => {
        const server = mount()
        const answer = open(server, "test_hold")
        expectElement("titlebar-agent-sign").toBeVisible()
        const name = getElement("titlebar-document-name") as unknown as { getTextDecoration(): number }
        const hoverOn = (id: string) => { magerie.injectHoverOnElement(id); magerie.flushLayout(); advanceFrames(1); flushAll() }
        hoverOn("titlebar-document-name")
        expect(name.getTextDecoration()).toBe(1)
        hoverOn("titlebar-agent-sign-label")
        expect(name.getTextDecoration()).toBe(0)
        hoverOn("titlebar-document-name")
        expect(name.getTextDecoration()).toBe(1)
        await let_go(answer)
    })

    test("a read-only call, however long, shows nothing", async () => {
        const server = mount()
        const answer = open(server, "test_read")
        // Liveness: the read is still open while the claim is checked.
        expect(release).not.toBe(null)
        expect(elementExists("titlebar-agent-sign")).toBe(false)
        expect(agentWorking()).toBe(false)
        await let_go(answer)
    })

    test("a take's video export shows nothing: the work in it is the take's (#1499)", async () => {
        const server = mount()
        const answer = open(server, "export_replay")
        expect(release).not.toBe(null)
        expect(elementExists("titlebar-agent-sign")).toBe(false)
        expect(agentWorking()).toBe(false)
        await let_go(answer)
    })
})

describe("agent sign: a tip the person is reading stays when the sign goes", () => {
    afterEach(async () => {
        release?.()
        release = null
        await wallSleep(LINGER_MS + 100)
        flushAll()
        stopMCPTransport()
        _setAgentAccessDirForTests(null)
        _setAgentSignLingerForTests(null)
    })

    // The bottom-right tip for a node's title pill went away while an agent
    // worked. The sign is a Tooltip, and its unmount when the agent stopped
    // dismissed whatever tip the HUD showed.
    test("a node's title pill tip stays up when the agent stops and the sign goes", async () => {
        _setAgentAccessDirForTests(magerie.fs.join(magerie.fs.tempDir, `agent-sign-tip-${Date.now()}`, ".magerie"))
        _setAgentSignLingerForTests(LINGER_MS)
        mountProductionApp({ settings: { agentServerEnabled: true, registerWithClaudeCode: false, registerWithCodex: false, mcpServerPort: TEST_PORTS.agentSignTip } })
        const server = _activeMCPServerForTests()!
        expect(server !== null).toBe(true)
        server.registerTool(HOLD)
        server.handleMessage({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: {} })
        const node = await addNoiseNode()

        const answer = open(server, "test_hold")
        expectElement("titlebar-agent-sign").toBeVisible()
        expectElement(`node-title-tip-${node}`).toBeVisible()
        hover(`node-title-tip-${node}`)
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip") ? getText("tooltip-title") : "(none)").toBe("Noise")

        // The agent stops; the sign goes after its linger.
        await let_go(answer)
        await wallSleep(LINGER_MS + 100)
        flushAll()
        advanceFrames(2)
        expect(elementExists("titlebar-agent-sign")).toBe(false)
        expect(elementExists("tooltip") ? getText("tooltip-title") : "(none)").toBe("Noise")
        expectElement("tooltip").toBeVisible()
    })
})
