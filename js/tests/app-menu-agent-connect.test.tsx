// Magerie > Connect Claude Code to Magerie / Disconnect Claude Code from
// Magerie: cold agents with Magerie registered in Claude
// Code made the island 6/6 on the first try, against 8/18 with the PATH link
// alone. The switch lived only in Settings > Integrations; the menu is a
// second door to the same setting, so both show one state. A dev launch
// (MAGERIE_MCP_PORT) changes nothing and says so instead of "Waiting".
// Claude Code here is a fake: a test never runs the real CLI.
//
// The four are app commands, so Windows, with no app menu,
// finds them by name too; the Mac menu items run the same commands. On the
// Mac a Connect also links the magerie command when none is there
// (one item to learn, where Install magerie Command in PATH was a
// second); Disconnect leaves it, as other things may use it.

import React, { useCallback, useMemo } from "react"
import { View, Text } from "magerie-react"
import { describe, describeIf, test, expect, expectElement, click, mountTestHarness, flushAll, settle, elementExists, getText, withAppProviders, afterEach, auditLayout } from "./framework"
import { TEST_PORTS } from "./ports"
import { NotificationArea, NotificationProvider } from "../src/notifications"
import { SettingsProvider, useSettings, saveSettings, getDefaultSettings, loadSettings } from "../src/settings"
import { useMCPServer, useMenuCommandBridge, requestAgentConnect, requestCommandLineRemove, runAgentConnect, agentConnectNotice, agentConnectLogLine, commandLineRemoveNotice, envPortText, AGENT_CONNECT_NOTICE_ID, COMMAND_LINE_NOTICE_ID, AgentConnectNotifier } from "../src/app"
import type { AgentConnectResult } from "../src/app"
import { CommandRegistry, registerAppCommands, type AppCommandContext } from "../src/commands"
import type { CommandLineOutcome } from "../src/magerie"
import { MCPServerStatusRows } from "../src/app/MCPServerStatusRows"
import type { MCPStatusSnapshot } from "../src/app/MCPServerStatusRows"
import { stopMCPTransport, getMCPTransportPort } from "../src/mcp"
import { isMacOSPlatform } from "../src/utils"
import { _setAgentAccessDirForTests, _setClientRegistrationDepsForTests, _resetCodexConnectionForTests } from "../src/mcp/testing"

const MAC = typeof magerie !== "undefined" && magerie.platform === "macos"
const CARD = `notification-${AGENT_CONNECT_NOTICE_ID}`
const CONNECT = "Connect Claude Code to Magerie"
const DISCONNECT = "Disconnect Claude Code from Magerie"
const CONNECT_CODEX = "Connect Codex to Magerie"
const DISCONNECT_CODEX = "Disconnect Codex from Magerie"

type Outcome = { ok: boolean; code: string; detail: string }

/** A fake Claude Code: its user-scope entry, the discovery memory, every CLI job. */
function fakeClaude(opts: { registerCode?: string } = {}) {
    const state = { entry: false, discovery: {} as Record<string, unknown>, jobs: [] as string[] }
    const restore = _setClientRegistrationDepsForTests({
        register: (_port, cb: (r: Outcome) => void) => {
            state.jobs.push("register")
            const code = opts.registerCode ?? "registered"
            if (code === "registered") state.entry = true
            cb({ ok: code === "registered", code, detail: code === "failed" ? "claude: config is read-only" : "" })
            return true
        },
        unregister: (cb: (r: Outcome) => void) => {
            state.jobs.push("unregister")
            state.entry = false
            cb({ ok: true, code: "removed", detail: "" })
            return true
        },
        readDiscovery: () => JSON.parse(JSON.stringify(state.discovery)) as Record<string, unknown>,
        writeDiscovery: d => { state.discovery = d },
    })
    return { state, restore }
}

function scratchAgentDir(tag: string): void {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-connect-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, ".magerie")
    magerie.fs.mkdir(dir, true)
    _setAgentAccessDirForTests(dir)
}

describe("agentConnectNotice: one card per press, in words", () => {
    const r = (action: "connect" | "disconnect", outcome: AgentConnectResult["outcome"]) =>
        agentConnectNotice({ agent: "claudeCode", action, outcome } as AgentConnectResult)
    const codex = (action: "connect" | "disconnect", outcome: AgentConnectResult["outcome"]) =>
        agentConnectNotice({ agent: "codex", action, outcome } as AgentConnectResult)

    test("connect: connected, CLI missing, failed, dev launch, server never started", () => {
        expect(r("connect", { state: "registered", port: 7896 })).toEqual({
            title: "Claude Code connected",
            body: "New Claude Code sessions can use Magerie.",
            tone: "success",
            durationMs: 8000,
        })
        expect(r("connect", { state: "cli-not-found" })).toEqual({
            title: "Claude Code not connected",
            body: "Claude Code CLI not found. Install it, then try again.",
            tone: "warning",
            durationMs: 0,
        })
        expect(r("connect", { state: "failed", detail: "boom" })).toEqual({ title: "Claude Code not connected", body: "boom", tone: "error", durationMs: 0 })
        expect(r("connect", "env-port").body).toBe("Off for this launch: MAGERIE_MCP_PORT is set. Start Magerie without it to connect.")
        expect(r("connect", "timeout").body).toBe("The agent server did not start. See Settings > Integrations.")
    })

    test("disconnect: removed, nothing to remove, failed, dev launch", () => {
        expect(r("disconnect", { state: "removed" })).toEqual({
            title: "Claude Code disconnected",
            body: "New Claude Code sessions won't use Magerie.",
            tone: "success",
            durationMs: 8000,
        })
        expect(r("disconnect", { state: "idle" })).toEqual({ title: "Claude Code was not connected", body: "Nothing changed.", tone: "neutral", durationMs: 8000 })
        expect(r("disconnect", { state: "remove-failed", detail: "no" }).title).toBe("Claude Code not disconnected")
        // Left for another live Magerie (re-review high 3): said, not an error.
        expect(r("disconnect", { state: "idle", detail: "other" })).toEqual({ title: "Claude Code not disconnected", body: "other", tone: "neutral", durationMs: 8000 })
        expect(r("disconnect", "env-port").body).toBe("Off for this launch: MAGERIE_MCP_PORT is set. Start Magerie without it to disconnect.")
    })

    test("Codex: connected, removed, not there, no Codex, not TOML, someone else's entry", () => {
        expect(codex("connect", { state: "connected", port: 7896 })).toEqual({
            title: "Codex connected",
            body: "New Codex sessions can use Magerie.",
            tone: "success",
            durationMs: 8000,
        })
        expect(codex("disconnect", { state: "removed" })).toEqual({
            title: "Codex disconnected",
            body: "New Codex sessions won't use Magerie.",
            tone: "success",
            durationMs: 8000,
        })
        expect(codex("disconnect", { state: "idle" })).toEqual({ title: "Codex was not connected", body: "Nothing changed.", tone: "neutral", durationMs: 8000 })
        expect(codex("disconnect", { state: "idle", detail: "other" })).toEqual({ title: "Codex not disconnected", body: "other", tone: "neutral", durationMs: 8000 })
        expect(codex("connect", { state: "no-codex", detail: "No Codex folder at /u/.codex." })).toEqual({
            title: "Codex not connected",
            body: "No Codex folder at /u/.codex. Install Codex, then try again.",
            tone: "warning",
            durationMs: 0,
        })
        expect(codex("connect", { state: "unparseable", detail: "line 3, column 7: expected '='" }).body)
            .toBe("Codex's config.toml is not valid TOML (line 3, column 7: expected '='). Nothing changed.")
        expect(codex("connect", { state: "foreign", detail: "mcp_servers.magerie runs a command" }).body)
            .toBe("Codex's config.toml has a magerie server Magerie did not write: mcp_servers.magerie runs a command. Left as is.")
        expect(codex("disconnect", { state: "foreign", detail: "x" }).title).toBe("Codex not disconnected")
        expect(codex("connect", "env-port").body).toBe("Off for this launch: MAGERIE_MCP_PORT is set. Start Magerie without it to connect.")
    })

    test("the magerie command a Connect linked: one more sentence on the same card", () => {
        const linked = (over: Partial<CommandLineOutcome>): CommandLineOutcome => ({ ok: true, removed: [], ...over })
        const card = (agent: "claudeCode" | "codex", outcome: AgentConnectResult["outcome"], command: CommandLineOutcome) =>
            agentConnectNotice({ agent, action: "connect", outcome, command } as AgentConnectResult)
        expect(card("claudeCode", { state: "registered", port: 7896 }, linked({ path: "/u/.local/bin/magerie" }))).toEqual({
            title: "Claude Code connected",
            body: "New Claude Code sessions can use Magerie. Linked the magerie command at /u/.local/bin/magerie.",
            tone: "success",
            durationMs: 8000,
        })
        expect(card("codex", { state: "connected", port: 7896 }, linked({ path: "/u/.local/bin/magerie", shadow: "/opt/old/magerie" }))).toEqual({
            title: "Codex connected",
            body: "New Codex sessions can use Magerie. Linked the magerie command at /u/.local/bin/magerie, but /opt/old/magerie comes first on PATH.",
            tone: "warning",
            durationMs: 0,
        })
        expect(card("claudeCode", { state: "registered", port: 7896 }, linked({ ok: false, error: "could not write /u/.local/bin/magerie: Permission denied" }))).toEqual({
            title: "Claude Code connected",
            body: "New Claude Code sessions can use Magerie. The magerie command was not linked: could not write /u/.local/bin/magerie: Permission denied.",
            tone: "warning",
            durationMs: 0,
        })
        expect(card("claudeCode", { state: "registered", port: 7896 }, linked({ ok: false, blocker: "/u/.local/bin/magerie" })).body)
            .toBe("New Claude Code sessions can use Magerie. The magerie command was not linked: /u/.local/bin/magerie is not Magerie's.")
        // ~/.local/bin not on the login PATH: linked, and the one line (round 5).
        expect(card("codex", { state: "connected", port: 7896 }, linked({ path: "/u/.local/bin/magerie", notOnPath: true }))).toEqual({
            title: "Codex connected",
            body: "New Codex sessions can use Magerie. Linked the magerie command at /u/.local/bin/magerie. ~/.local/bin is not on your PATH. Add it to reach magerie from any shell.",
            tone: "warning",
            durationMs: 0,
        })
        // The person's own magerie later on PATH: theirs, not news.
        expect(card("claudeCode", { state: "registered", port: 7896 }, linked({ ok: false, found: "/opt/mine/magerie" }))).toEqual(r("connect", { state: "registered", port: 7896 }))
        // A failed connect keeps its own tone; the command's line still says what it did.
        expect(card("claudeCode", { state: "cli-not-found" }, linked({ path: "/u/.local/bin/magerie" }))).toEqual({
            title: "Claude Code not connected",
            body: "Claude Code CLI not found. Install it, then try again. Linked the magerie command at /u/.local/bin/magerie.",
            tone: "warning",
            durationMs: 0,
        })
    })
})

describe("agentConnectLogLine: where the agent's entry points, for the log", () => {
    test("a Connect kept for another live Magerie logs that one, not this port (round 3)", () => {
        const kept = "Codex is connected to your other Magerie (http://127.0.0.1:7000/mcp)."
        const codex = agentConnectLogLine({ agent: "codex", action: "connect", outcome: { state: "connected", port: 47613, detail: kept } })!
        expect(codex.includes(":47613/")).toBe(false)
        expect(codex.includes(kept)).toBe(true)
        const claude = agentConnectLogLine({ agent: "claudeCode", action: "connect", outcome: { state: "registered", port: 47613, detail: "Claude Code stays connected to your other Magerie (pid 1, port 7000)." } })!
        expect(claude.includes(":47613/")).toBe(false)
        expect(claude.includes("port 7000")).toBe(true)
        // Liveness: Magerie's own entry logs its port.
        expect(agentConnectLogLine({ agent: "codex", action: "connect", outcome: { state: "connected", port: 47613 } })!.includes(":47613/")).toBe(true)
    })
})

describe("commandLineRemoveNotice: what a Remove took away, in words", () => {
    const o = (over: Partial<CommandLineOutcome>): CommandLineOutcome => ({ ok: true, removed: [], ...over })
    test("removed, none there, failed", () => {
        expect(commandLineRemoveNotice(o({ removed: ["/a/magerie", "/b/magerie"] }))).toEqual({ title: "magerie command removed", body: "Removed /a/magerie and /b/magerie.", tone: "success", durationMs: 8000 })
        expect(commandLineRemoveNotice(o({}))).toEqual({ title: "No magerie command to remove", body: "Magerie has not linked one on PATH. Nothing changed.", tone: "neutral", durationMs: 8000 })
        expect(commandLineRemoveNotice(o({ ok: false, error: "could not remove x" }))).toEqual({ title: "magerie command not removed", body: "could not remove x", tone: "error", durationMs: 0 })
    })
})

describe("Connect / Disconnect: app commands on every platform", () => {
    function registry(): CommandRegistry<AppCommandContext> {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        return r
    }

    test("four commands by the menu items' names, each to its agent: what the Omni menu finds on Windows", () => {
        const r = registry()
        const named = [
            ["app.connectClaudeCode", "Connect Claude Code to Magerie", "connect claudeCode"],
            ["app.disconnectClaudeCode", "Disconnect Claude Code from Magerie", "disconnect claudeCode"],
            ["app.connectCodex", "Connect Codex to Magerie", "connect codex"],
            ["app.disconnectCodex", "Disconnect Codex from Magerie", "disconnect codex"],
        ]
        const calls: string[] = []
        const ctx: AppCommandContext = { connectAgent: (action, agent) => { calls.push(`${action} ${agent}`) } }
        for (const [type, label] of named) {
            const reg = r.get(type)
            expect(reg?.label).toBe(label)
            expect(reg?.category).toBe("Integrations")
            expect(reg?.factory({ type, id: "t", label, payload: {}, timestamp: 0 }).execute(ctx).success).toBe(true)
        }
        expect(calls).toEqual(named.map(n => n[2]))
        // No app (no context): the command says it did nothing.
        expect(r.get("app.connectCodex")?.factory({ type: "app.connectCodex", id: "t", label: "", payload: {}, timestamp: 0 }).execute({}).success).toBe(false)
    })

    // Remove has no menu item since the fold: a command the Omni menu's
    // command search finds by name, where the binding is (macOS).
    test("Remove magerie Command from PATH: a registry command wherever the binding is; Install is Connect's now", () => {
        const r = registry()
        expect(r.get("app.installCommand")).toBe(undefined)
        const remove = r.get("app.removeCommand")
        if (magerie.commandLine) {
            expect(remove?.label).toBe("Remove magerie Command from PATH")
            expect(remove?.category).toBe("Integrations")
            let ran = 0
            expect(remove?.factory({ type: "app.removeCommand", id: "t", label: "", payload: {}, timestamp: 0 }).execute({ removeCommandLine: () => { ran++ } }).success).toBe(true)
            expect(ran).toBe(1)
        } else {
            expect(remove).toBe(undefined)
        }
        if (MAC) {
            expect(magerie.listNativeMenuCommands()).not.toContain("app.installCommand")
            expect(magerie.listNativeMenuCommands()).not.toContain("app.removeCommand")
            expect(magerie.listNativeMenuCommands()).toContain("app.connectCodex")
        }
    })
})

describe("runAgentConnect: what a press changes", () => {
    afterEach(() => { _setAgentAccessDirForTests(null) })

    test("a dev launch (MAGERIE_MCP_PORT) changes no setting and runs no CLI", () => {
        const fake = fakeClaude()
        try {
            const updates: unknown[] = []
            const results: AgentConnectResult[] = []
            for (const action of ["connect", "disconnect"] as const) {
                const ran = runAgentConnect(action, { agent: "claudeCode", registerOn: action === "disconnect", update: p => updates.push(p), done: x => results.push(x), envPort: 47612, command: null })
                expect(ran).toBe(null)
            }
            expect(results).toEqual([{ agent: "claudeCode", action: "connect", outcome: "env-port" }, { agent: "claudeCode", action: "disconnect", outcome: "env-port" }])
            expect(updates).toEqual([])
            expect(fake.state.jobs).toEqual([])
        } finally { fake.restore() }
    })

    test("the server never comes up: the press says so instead of waiting", async () => {
        scratchAgentDir("timeout")
        const fake = fakeClaude()
        try {
            const updates: unknown[] = []
            const results: AgentConnectResult[] = []
            // Nothing mounts useMCPServer, so the setting starts no server.
            expect(typeof runAgentConnect("connect", { agent: "claudeCode", registerOn: false, update: p => updates.push(p), done: x => results.push(x), settleMs: 50, envPort: 0, command: null })).toBe("function")
            expect(updates).toEqual([{ agentServerEnabled: true, registerWithClaudeCode: true }])
            await settle("the press gave up", () => results.length === 1)
            expect(results[0]).toEqual({ agent: "claudeCode", action: "connect", outcome: "timeout" })
            expect(fake.state.jobs).toEqual([])
        } finally { fake.restore() }
    })

    test("a cancelled press (its notifier unmounted) leaves no timer and says nothing", async () => {
        scratchAgentDir("cancel")
        const fake = fakeClaude()
        try {
            const results: AgentConnectResult[] = []
            const cancel = runAgentConnect("connect", { agent: "claudeCode", registerOn: false, update: () => {}, done: x => results.push(x), settleMs: 50, envPort: 0, command: null })
            expect(typeof cancel).toBe("function")
            cancel?.()
            // Liveness: a press left running gives up within its 50 ms.
            const control: AgentConnectResult[] = []
            runAgentConnect("connect", { agent: "claudeCode", registerOn: false, update: () => {}, done: x => control.push(x), settleMs: 50, envPort: 0, command: null })
            await settle("the uncancelled press gave up", () => control.length === 1)
            expect(results).toEqual([])
        } finally { fake.restore() }
    })
})

describe("runAgentConnect: the magerie command a Connect links", () => {
    afterEach(() => { _setAgentAccessDirForTests(null) })

    /** A fake command door: what is there, every check and install. */
    function fakeCommand(there: string) {
        const state = { there, installs: 0, checks: 0, answer: null as ((o: CommandLineOutcome) => void) | null }
        return {
            state,
            door: {
                installedAt: () => state.there,
                install: (cb: (o: CommandLineOutcome) => void) => { state.installs++; state.answer = cb; return true },
                checkPath: (cb: (o: CommandLineOutcome) => void) => { state.checks++; cb({ ok: true, removed: [] }); return true },
            },
        }
    }

    test("none there: the press links it and its card waits for both answers", async () => {
        scratchAgentDir("cmd-missing")
        const cmd = fakeCommand("")
        const results: AgentConnectResult[] = []
        runAgentConnect("connect", { agent: "claudeCode", registerOn: false, update: () => {}, done: x => results.push(x), settleMs: 50, envPort: 0, command: cmd.door })
        expect(cmd.state.installs).toBe(1)
        // The agent's half ends (here: no server, so a timeout); the admin prompt may still be open.
        const control: AgentConnectResult[] = []
        runAgentConnect("connect", { agent: "claudeCode", registerOn: false, update: () => {}, done: x => control.push(x), settleMs: 50, envPort: 0, command: null })
        await settle("a press without the command gave up", () => control.length === 1)
        expect(results).toEqual([])
        cmd.state.answer!({ ok: true, removed: [], path: "/u/.local/bin/magerie" })
        expect(results).toEqual([{ agent: "claudeCode", action: "connect", outcome: "timeout", command: { ok: true, removed: [], path: "/u/.local/bin/magerie" } }])
    })

    test("one there (Magerie's, or a shim of the person's): left alone; Disconnect and a dev launch never touch it", async () => {
        scratchAgentDir("cmd-there")
        const cmd = fakeCommand("/u/.local/bin/magerie")
        const results: AgentConnectResult[] = []
        runAgentConnect("connect", { agent: "codex", registerOn: false, update: () => {}, done: x => results.push(x), settleMs: 50, envPort: 0, command: cmd.door })
        await settle("the press ended", () => results.length === 1)
        expect(results[0].command).toBe(undefined)
        expect(cmd.state.checks).toBe(1)
        const none = fakeCommand("")
        runAgentConnect("disconnect", { agent: "codex", registerOn: false, update: () => {}, done: x => results.push(x), settleMs: 50, envPort: 0, command: none.door })
        runAgentConnect("connect", { agent: "codex", registerOn: false, update: () => {}, done: x => results.push(x), envPort: 47612, command: none.door })
        await settle("both pressed", () => results.length === 3)
        expect(cmd.state.installs + none.state.installs).toBe(0)
        expect(none.state.checks).toBe(0)
    })

    test("a cancelled press drops a late install answer", async () => {
        scratchAgentDir("cmd-cancel")
        const cmd = fakeCommand("")
        const results: AgentConnectResult[] = []
        const cancel = runAgentConnect("connect", { agent: "claudeCode", registerOn: false, update: () => {}, done: x => results.push(x), settleMs: 50, envPort: 0, command: cmd.door })
        cancel?.()
        cmd.state.answer!({ ok: true, removed: [], path: "/x" })
        const control: AgentConnectResult[] = []
        runAgentConnect("connect", { agent: "claudeCode", registerOn: false, update: () => {}, done: x => control.push(x), settleMs: 50, envPort: 0, command: null })
        await settle("the control press gave up", () => control.length === 1)
        expect(results).toEqual([])
    })
})

describe("Settings > Integrations on a dev launch", () => {
    test("the Claude Code row says why it is off, not 'Waiting for server start...'", () => {
        const snapshot: MCPStatusSnapshot = {
            running: true, port: 47612, requestedPort: 47612, portHeldByMagerie: false,
            claude: { state: "idle" }, terminalDemand: false, envPort: 47612,
        }
        mountTestHarness(withAppProviders(
            <View testID="env-root" style={{ width: 720, padding: 16 }}>
                <MCPServerStatusRows serverEnabled={true} registerEnabled={true} readStatusForTests={() => snapshot} />
            </View>,
        ))
        flushAll()
        expect(getText("settings-mcp-claude-description")).toBe(envPortText("connect"))
        expectElement("settings-mcp-claude-description").toBeVisible()
        expectElement("settings-mcp-claude-description").toMeetWCAG("AA")
        expectElement("settings-mcp-claude-description").toBeInsideOf("env-root")
        expect(auditLayout("env-root").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

/** The App's wiring: the setting drives the server and the registration
 *  (useMCPServer), the Settings rows read it, the menu writes it. */
function Board() {
    const { settings } = useSettings()
    const ref = <T,>(v: T) => ({ current: v })
    useMCPServer({
        graphRef: ref({ nodes: [], connections: [] }),
        subgraphPathRef: ref([]),
        reconstructRootGraph: () => ({ nodes: [], connections: [] }),
        documentNameRef: ref("test"),
        filePathRef: ref(null),
        isDirtyRef: ref(false),
        dispatchGraphActionRef: ref(null),
        graphBridgeRef: ref(null),
        pipelineEngine: { getState: () => ({ status: "idle", nodeStates: new Map() }), on: () => () => {} } as never,
        getNodeOutput: () => null,
        execute: () => {},
        graphUndoRef: ref(null),
        graphRedoRef: ref(null),
        graphUndoStateRef: ref(null),
        playbackStore: {} as never,
        isPlayingRef: ref(false),
        playRef: ref(() => {}),
        pauseRef: ref(() => {}),
        seekTime: async () => {},
        agentServerEnabled: settings.agentServerEnabled ?? true,
        registerWithClaudeCode: settings.registerWithClaudeCode ?? false,
        registerWithCodex: settings.registerWithCodex ?? false,
        mcpServerPort: settings.mcpServerPort ?? 7896,
    })
    // The App's menu bridge: the items run the registered commands.
    const registry = useMemo(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        return r
    }, [])
    const getContext = useCallback((): AppCommandContext => ({ connectAgent: requestAgentConnect, removeCommandLine: requestCommandLineRemove }), [])
    useMenuCommandBridge({ openRecent: () => {}, clearRecent: () => {}, showAbout: () => {} }, registry, getContext)
    return (
        <View testID="connect-root" style={{ width: 1000, height: 640, padding: 16 }}>
            <MCPServerStatusRows serverEnabled={settings.agentServerEnabled ?? true} registerEnabled={settings.registerWithClaudeCode ?? false} />
            <NotificationArea />
            <AgentConnectNotifier />
            <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                <Text testID="connect-register-setting">{String(settings.registerWithClaudeCode ?? false)}</Text>
                <Text testID="connect-codex-setting">{String(settings.registerWithCodex ?? false)}</Text>
            </View>
        </View>
    )
}

/** Presses the app menu item, then waits for its card. A repeat press shows
 *  the same title, so the card is dismissed first. */
async function press(title: string, expectTitle: string): Promise<void> {
    if (elementExists(`${CARD}-dismiss`)) click(`${CARD}-dismiss`)
    await settle("the last card gone", () => !elementExists(`${CARD}-title`))
    expect(magerie.injectDocumentCommand("appMenu", title)).toBe(true)
    await settle(`the card "${expectTitle}"`, () => elementExists(`${CARD}-title`) && getText(`${CARD}-title`) === expectTitle)
}

/** The bundle's magerie, what a Connect links. */
function bundleMagerie(): string {
    return magerie.fs.join(magerie.fs.bundleResourceDir, "bin", "magerie")
}

describeIf(MAC, "macOS app menu: Connect / Disconnect Claude Code", () => {
    /** Where a Connect links the magerie command: a scratch ~/.local/bin on the login PATH. */
    let commandLink = ""
    let commandDir = ""
    afterEach(() => {
        magerie.commandLine?._rootsForTests?.(null)
        // The switches off first, while the test's roots still hold: the board
        // stays mounted, and a settings reset that moved the server's port with
        // a Connect switch still on re-registered at 7896 through whatever roots
        // were left (the person's, before --test pinned them).
        magerie.settings!.replace({})
        saveSettings(getDefaultSettings())
        flushAll()
        stopMCPTransport()
        _setAgentAccessDirForTests(null)
        magerie.mcp._setCodexRootsForTests()
        _resetCodexConnectionForTests()
    })

    function mount(tag: string, localOnLoginPath = true): string {
        scratchAgentDir(tag)
        const root = magerie.fs.join(magerie.fs.tempDir, `magerie-connect-cmd-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        const home = magerie.fs.join(root, "home"), local = magerie.fs.join(home, ".local", "bin")
        magerie.fs.mkdir(home, true)
        const loginPath = localOnLoginPath ? `/usr/bin:${local}:/bin` : "/usr/bin:/bin"
        expect(magerie.commandLine?._rootsForTests?.({ home, loginPath })).toBe(true)
        commandDir = local
        commandLink = magerie.fs.join(local, "magerie")
        saveSettings({ ...getDefaultSettings(), mcpServerPort: TEST_PORTS.agentConnect })
        expect(loadSettings().registerWithClaudeCode).toBe(false)
        mountTestHarness(withAppProviders(<SettingsProvider><NotificationProvider><Board /></NotificationProvider></SettingsProvider>))
        flushAll()
        return home
    }

    test("Connect turns the Settings switch on; Disconnect turns it off; both doors and the menu show one state", async () => {
        const fake = fakeClaude()
        // The menu shows only the item that applies: Connect while off.
        const shown = () => ({
            connect: !magerie.inspectNativeMenuItem("app.connectClaudeCode").hidden,
            disconnect: !magerie.inspectNativeMenuItem("app.disconnectClaudeCode").hidden,
        })
        try {
            mount("menu")
            expect(getText("settings-mcp-claude-description")).toBe("Off. Terminal nodes and the magerie command work without it.")
            if (isMacOSPlatform()) expect(shown()).toEqual({ connect: true, disconnect: false })

            await press(CONNECT, "Claude Code connected")
            expect(fake.state.jobs).toEqual(["register"])
            expect(fake.state.entry).toBe(true)
            expect(getText("connect-register-setting")).toBe("true")
            // No magerie command yet: the same press links it, and the card says where.
            expect(getText(`${CARD}-body`)).toBe(`New Claude Code sessions can use Magerie. Linked the magerie command at ${commandLink}.`)
            expect(magerie.fs.readLink(commandLink)).toBe(bundleMagerie())
            if (isMacOSPlatform()) expect(shown()).toEqual({ connect: false, disconnect: true })
            // The Settings door shows the same state.
            await settle("the Settings row caught up", () => getText("settings-mcp-claude-state") === "Registered")
            expect(getText("settings-mcp-claude-description")).toBe("Connected. New Claude Code sessions see Magerie automatically.")
            await settle("the card faded in", () => { expectElement(CARD).toBeVisible(); return true })
            expectElement(`${CARD}-body`).toMeetWCAG("AA")
            expectElement(`${CARD}-body`).toNotBeTruncated()
            expectElement(CARD).toBeInsideOf("connect-root")

            // Again: the setting is already on, so the press registers afresh itself;
            // the command is there now, so the card is the agent's alone.
            await press(CONNECT, "Claude Code connected")
            expect(fake.state.jobs).toEqual(["register", "register"])
            expect(getText(`${CARD}-body`)).toBe("New Claude Code sessions can use Magerie.")

            await press(DISCONNECT, "Claude Code disconnected")
            expect(getText(`${CARD}-body`)).toBe("New Claude Code sessions won't use Magerie.")
            expect(fake.state.jobs).toEqual(["register", "register", "unregister"])
            expect(fake.state.entry).toBe(false)
            expect(getText("connect-register-setting")).toBe("false")
            if (isMacOSPlatform()) expect(shown()).toEqual({ connect: true, disconnect: false })
            await settle("the Settings row caught up", () => getText("settings-mcp-claude-state") === "Removed")

            await press(DISCONNECT, "Claude Code was not connected")
            expect(fake.state.jobs).toEqual(["register", "register", "unregister"])
            // Disconnect leaves the command: other things may run it.
            expect(magerie.fs.readLink(commandLink)).toBe(bundleMagerie())
        } finally { fake.restore() }
    })

    test("a second Connect keeps the PATH reminder for the command it already linked", async () => {
        const fake = fakeClaude()
        const connected = "New Claude Code sessions can use Magerie."
        const reminder = "~/.local/bin is not on your PATH. Add it to reach magerie from any shell."
        try {
            const home = mount("repeat-off-path", false)
            const recordPath = magerie.fs.join(home, "Library", "Application Support", "Magerie", "command-links")
            await press(CONNECT, "Claude Code connected")
            expect(magerie.fs.readLink(commandLink)).toBe(bundleMagerie())
            expect(getText(`${CARD}-body`)).toBe(`${connected} Linked the magerie command at ${commandLink}. ${reminder}`)
            const record = magerie.fs.readFile(recordPath)
            expect(record.ok).toBe(true)

            await press(CONNECT, "Claude Code connected")
            expect(fake.state.jobs).toEqual(["register", "register"])
            expect(magerie.fs.readLink(commandLink)).toBe(bundleMagerie())
            expect(magerie.fs.readFile(recordPath)).toEqual(record)
            expect(getText(`${CARD}-body`)).toBe(`${connected} ${reminder}`)
            await settle("the PATH reminder card faded in", () => { expectElement(CARD).toBeVisible(); return true })
            expectElement(`${CARD}-body`).toBeVisible()
            expectElement(`${CARD}-body`).toMeetWCAG("AA")
            expectElement(`${CARD}-body`).toBeInsideOf(CARD)
            expectElement(`${CARD}-body`).toNotBeTruncated()
            expect(auditLayout("connect-root").filter(i => i.severity === "error")).toHaveLength(0)

            expect(magerie.commandLine!._rootsForTests?.({ home, loginPath: `/usr/bin:${commandDir}:/bin` })).toBe(true)
            await press(CONNECT, "Claude Code connected")
            expect(fake.state.jobs).toEqual(["register", "register", "register"])
            expect(getText(`${CARD}-body`)).toBe(connected)
            expect(magerie.fs.readFile(recordPath)).toEqual(record)
        } finally { fake.restore() }
    })

    test("no Claude Code CLI: the card says so and the switch stays on for a retry, as Settings shows", async () => {
        const fake = fakeClaude({ registerCode: "cli-not-found" })
        try {
            mount("nocli")
            await press(CONNECT, "Claude Code not connected")
            expect(getText(`${CARD}-body`)).toBe(`Claude Code CLI not found. Install it, then try again. Linked the magerie command at ${commandLink}.`)
            expect(getText("connect-register-setting")).toBe("true")
            await settle("the Settings row caught up", () => getText("settings-mcp-claude-description") === "Claude Code CLI not found. Install it, then retry.")
            expect(fake.state.entry).toBe(false)
        } finally { fake.restore() }
    })

    test("Codex: Connect writes the table in its config.toml on the bound port, Disconnect takes it out, the menu shows one item", async () => {
        const fake = fakeClaude()
        const root = magerie.fs.join(magerie.fs.tempDir, `magerie-connect-codex-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        const codexDir = magerie.fs.join(root, ".codex")
        const config = magerie.fs.join(codexDir, "config.toml")
        magerie.fs.mkdir(codexDir, true)
        // A person's file: their own settings stay byte for byte.
        const theirs = "model = \"o4-mini\"  # mine\n\n[mcp_servers.other]\ncommand = \"other-server\"\n"
        magerie.fs.writeFile(config, theirs)
        magerie.mcp._setCodexRootsForTests(codexDir, magerie.fs.join(root, ".magerie"))
        const shown = () => ({
            connect: !magerie.inspectNativeMenuItem("app.connectCodex").hidden,
            disconnect: !magerie.inspectNativeMenuItem("app.disconnectCodex").hidden,
        })
        const read = () => { const r = magerie.fs.readFile(config); return r.ok ? r.value : "" }
        try {
            mount("codex")
            expect(magerie.inspectNativeMenuItem("app.connectCodex").found).toBe(true)
            if (isMacOSPlatform()) expect(shown()).toEqual({ connect: true, disconnect: false })

            await press(CONNECT_CODEX, "Codex connected")
            expect(getText(`${CARD}-body`)).toBe(`New Codex sessions can use Magerie. Linked the magerie command at ${commandLink}.`)
            expect(getText("connect-codex-setting")).toBe("true")
            const port = getMCPTransportPort()
            expect(port).toBeGreaterThan(0)
            const helper = magerie.fs.join(root, ".magerie", "mcp-auth-helper.sh")
            expect(read()).toBe(`${theirs}\n[mcp_servers.magerie]\nurl = "http://127.0.0.1:${port}/mcp"\nhttp_headers_helper = "'${helper}'"\n`)
            if (isMacOSPlatform()) expect(shown()).toEqual({ connect: false, disconnect: true })
            // Claude Code's switch is its own.
            expect(getText("connect-register-setting")).toBe("false")
            expect(fake.state.jobs).toEqual([])
            await settle("the card faded in", () => { expectElement(CARD).toBeVisible(); return true })
            expectElement(`${CARD}-body`).toMeetWCAG("AA")
            expectElement(CARD).toBeInsideOf("connect-root")

            // Again: the table already says this, so nothing is written and the card still says so.
            await press(CONNECT_CODEX, "Codex connected")

            await press(DISCONNECT_CODEX, "Codex disconnected")
            expect(getText(`${CARD}-body`)).toBe("New Codex sessions won't use Magerie.")
            expect(read()).toBe(theirs)
            expect(getText("connect-codex-setting")).toBe("false")
            if (isMacOSPlatform()) expect(shown()).toEqual({ connect: true, disconnect: false })

            await press(DISCONNECT_CODEX, "Codex was not connected")
            expect(read()).toBe(theirs)
            expect(magerie.fs.readLink(commandLink)).toBe(bundleMagerie())
        } finally { fake.restore() }
    })

    // A magerie-agent shim in ~/.local/bin. One check (installedAt) decides,
    // so the shim counts whether or not ~/.local/bin is on the login PATH
    // (the old Install / Remove pair both showed on a Mac with one).
    test("a shim in ~/.local/bin is the person's command: no Connect links one, on or off the login PATH", async () => {
        const shim = "#!/bin/sh\nexec /elsewhere/Magerie.app/Contents/Resources/bin/magerie \"$@\"\n"
        for (const onPath of [true, false]) {
            const fake = fakeClaude()
            try {
                mount(onPath ? "shim-on-path" : "shim-off-path", onPath)
                magerie.fs.mkdir(commandDir, true)
                magerie.fs.writeFile(commandLink, shim)
                magerie.fs.chmod(commandLink, 0o755)
                expect(magerie.commandLine!.installedAt()).toBe(commandLink)

                await press(CONNECT, "Claude Code connected")
                expect(getText(`${CARD}-body`)).toBe("New Claude Code sessions can use Magerie.")
                await press(DISCONNECT, "Claude Code disconnected")
                await press(CONNECT, "Claude Code connected")
                expect(getText(`${CARD}-body`)).toBe("New Claude Code sessions can use Magerie.")

                expect(magerie.fs.readFile(commandLink)).toEqual({ ok: true, value: shim })
                expect(magerie.commandLine!.installedAt()).toBe(commandLink)
            } finally {
                fake.restore()
                magerie.settings!.replace({})
                saveSettings(getDefaultSettings())
                flushAll()
                stopMCPTransport()
            }
        }
    })

    test("Remove (the command, no menu item): takes the link a Connect made, then says there is none; a shim stays", async () => {
        const fake = fakeClaude()
        try {
            mount("remove")
            await press(CONNECT, "Claude Code connected")
            expect(magerie.fs.readLink(commandLink)).toBe(bundleMagerie())
            const r = new CommandRegistry<AppCommandContext>()
            registerAppCommands(r)
            const removeCard = `notification-${COMMAND_LINE_NOTICE_ID}`
            const remove = async (expectTitle: string) => {
                if (elementExists(`${removeCard}-dismiss`)) click(`${removeCard}-dismiss`)
                await settle("the last remove card gone", () => !elementExists(`${removeCard}-title`))
                expect(r.get("app.removeCommand")!.factory({ type: "app.removeCommand", id: "t", label: "", payload: {}, timestamp: 0 }).execute({ removeCommandLine: requestCommandLineRemove }).success).toBe(true)
                await settle(`the card "${expectTitle}"`, () => elementExists(`${removeCard}-title`) && getText(`${removeCard}-title`) === expectTitle)
            }
            await remove("magerie command removed")
            expect(getText(`${removeCard}-body`)).toBe(`Removed ${commandLink}.`)
            expect(magerie.fs.readLink(commandLink)).toBe("")
            expect(magerie.fs.exists(commandLink)).toBe(false)
            await settle("the card faded in", () => { expectElement(removeCard).toBeVisible(); return true })
            expectElement(`${removeCard}-body`).toMeetWCAG("AA")
            expectElement(removeCard).toBeInsideOf("connect-root")

            await remove("No magerie command to remove")

            const shim = "#!/bin/sh\necho shim\n"
            magerie.fs.mkdir(commandDir, true)
            magerie.fs.writeFile(commandLink, shim)
            magerie.fs.chmod(commandLink, 0o755)
            await remove("No magerie command to remove")
            expect(magerie.fs.readFile(commandLink)).toEqual({ ok: true, value: shim })
        } finally {
            fake.restore()
            magerie.settings!.replace({})
            saveSettings(getDefaultSettings())
            flushAll()
            stopMCPTransport()
        }
    })

    test("Remove on a dev launch (MAGERIE_MCP_PORT): the card says why, and the link stays (medium 5)", async () => {
        const fake = fakeClaude()
        try {
            mount("dev-remove")
            await press(CONNECT, "Claude Code connected")
            expect(magerie.fs.readLink(commandLink)).toBe(bundleMagerie())
            magerie.mcp._setEnvPortForTests(47612)
            const r = new CommandRegistry<AppCommandContext>()
            registerAppCommands(r)
            const removeCard = `notification-${COMMAND_LINE_NOTICE_ID}`
            expect(r.get("app.removeCommand")!.factory({ type: "app.removeCommand", id: "t", label: "", payload: {}, timestamp: 0 }).execute({ removeCommandLine: requestCommandLineRemove }).success).toBe(true)
            await settle("the remove card", () => elementExists(`${removeCard}-title`))
            expect(getText(`${removeCard}-title`)).toBe("magerie command not removed")
            expect(getText(`${removeCard}-body`)).toBe(envPortText("remove"))
            expect(magerie.fs.readLink(commandLink)).toBe(bundleMagerie())
        } finally {
            magerie.mcp._setEnvPortForTests(-1)
            fake.restore()
            magerie.settings!.replace({})
            saveSettings(getDefaultSettings())
            flushAll()
            stopMCPTransport()
        }
    })

    test("Codex not installed: the card says so and no ~/.codex is made", async () => {
        const root = magerie.fs.join(magerie.fs.tempDir, `magerie-connect-nocodex-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        const codexDir = magerie.fs.join(root, ".codex")
        magerie.mcp._setCodexRootsForTests(codexDir, magerie.fs.join(root, ".magerie"))
        mount("nocodex")
        await press(CONNECT_CODEX, "Codex not connected")
        expect(getText(`${CARD}-body`)).toBe(`No Codex folder at ${codexDir}. Install Codex, then try again. Linked the magerie command at ${commandLink}.`)
        expect(magerie.fs.exists(codexDir)).toBe(false)
    })
}, { platformGated: !MAC })
