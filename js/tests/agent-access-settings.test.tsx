// D1 + M1 (docs/agent-access-research.md). With the MCP server shipping off,
// 0 of 3 cold agents in the user's own terminal could do anything. D1 turns a
// local agent server on by default; M1 keeps that from
// touching any client's config: the old `mcpServerEnabled` toggle both started
// the server AND registered it with Claude Code, so defaulting it on would
// have written into every new user's ~/.claude.json. Two settings now:
// agentServerEnabled (default on, registers nothing) and
// registerWithClaudeCode (default off).
//
// Plus the R2 additions: a port-moved notice (a copied static config
// still points at the old port), Rotate, and Copy Config recommending the
// helper. Token files go to a scratch dir; registration goes to a spy.

import React, { useState } from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, click, expectElement, elementExists, auditLayout, getText } from "./framework"
import { TEST_PORTS } from "./ports"
import { useMCPServer } from "../src/app"
import { MCPServerStatusRows, portMovedDescription } from "../src/app/MCPServerStatusRows"
import type { MCPStatusSnapshot } from "../src/app/MCPServerStatusRows"
import { isMCPTransportRunning, getMCPTransportPort, rotateMCPToken, stopMCPTransport, getClaudeRegistrationStatus, agentPromptLine, readLocalToken } from "../src/mcp"
import { _setAgentAccessDirForTests, _setClientRegistrationDepsForTests } from "../src/mcp/testing"
import { loadSettings, getDefaultSettings, saveSettings } from "../src/settings"
import { View } from "../src/components"

// Each describe below that starts the server has its own port: shards take
// describes, not files, so these run at the same time, and one sharing a port
// with another walks forward off it (#726; js/tests/ports.ts).

function scratchDir(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-agent-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

// Settings: defaults and the M1 migration

describe("agent server settings (D1, M1)", () => {
    afterEach(() => { magerie.settings!.replace({}); saveSettings(getDefaultSettings()) })

    test("a fresh install: the agent server is on, Claude Code registration is off", () => {
        magerie.settings!.replace({})
        const s = loadSettings()
        expect(s.agentServerEnabled).toBe(true)
        expect(s.registerWithClaudeCode).toBe(false)
    })

    test("someone who had the old MCP toggle on keeps both the server and the registration", () => {
        magerie.settings!.replace({ mcpServerEnabled: "true" })
        const s = loadSettings() as ReturnType<typeof loadSettings> & { mcpServerEnabled?: unknown }
        expect(s.agentServerEnabled).toBe(true)
        expect(s.registerWithClaudeCode).toBe(true)
        expect("mcpServerEnabled" in s).toBe(false)
    })

    test("the old toggle off: server on by the new default, registration stays off", () => {
        magerie.settings!.replace({ mcpServerEnabled: "false" })
        const s = loadSettings()
        expect(s.agentServerEnabled).toBe(true)
        expect(s.registerWithClaudeCode).toBe(false)
    })
})

// The hook: what runs and what registers

function Harness({ agent, reg, port }: { agent: boolean; reg: boolean; port: number }) {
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
        // The context subscribes to the engine at creation; nothing here runs it.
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
        agentServerEnabled: agent,
        registerWithClaudeCode: reg,
        mcpServerPort: port,
    })
    return <View testID="agent-harness" style={{ width: 40, height: 40 }} />
}

function withRegistrationSpy(): { calls: number[]; restore: () => void } {
    const calls: number[] = []
    const restore = _setClientRegistrationDepsForTests({
        register: (port, cb) => { calls.push(port); cb({ ok: true, code: "registered", detail: "" }); return true },
        readDiscovery: () => ({}),
        writeDiscovery: () => {},
    })
    return { calls, restore }
}

describe("agent server lifecycle (D1, M1)", () => {
    const PORT = TEST_PORTS.accessLifecycle
    afterEach(() => { stopMCPTransport(); _setAgentAccessDirForTests(null) })

    test("server on by default registers NOTHING", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("on"), ".magerie"))
        const spy = withRegistrationSpy()
        try {
            mountTestHarness(<Harness agent={true} reg={false} port={PORT} />)
            flushAll()
            // Liveness: the server really started, so "no registration" is meaningful.
            expect(isMCPTransportRunning()).toBe(true)
            expect(getMCPTransportPort()).toBe(PORT)
            expect(spy.calls).toEqual([])
        } finally { spy.restore() }
    })

    test("registration opted in: registers the bound port", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("reg"), ".magerie"))
        const spy = withRegistrationSpy()
        try {
            mountTestHarness(<Harness agent={true} reg={true} port={PORT} />)
            flushAll()
            expect(isMCPTransportRunning()).toBe(true)
            expect(spy.calls).toEqual([PORT])
        } finally { spy.restore() }
    })

    test("server off: nothing runs and nothing registers, even with registration on", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("off"), ".magerie"))
        const spy = withRegistrationSpy()
        try {
            mountTestHarness(<Harness agent={false} reg={true} port={PORT} />)
            flushAll()
            expectElement("agent-harness").toBeVisible()
            expect(isMCPTransportRunning()).toBe(false)
            expect(spy.calls).toEqual([])
        } finally { spy.restore() }
    })
})

// Turning registration off removes the entry (#695)

type Outcome = { ok: boolean; code: string; detail: string }

/** A fake Claude Code: its user-scope entry, the discovery-file memory, and
 *  every CLI job. `hold` keeps a job's callback until the test releases it. */
function fakeClaude(opts: { registerCode?: string; hold?: boolean } = {}) {
    const state = {
        entry: false,
        discovery: {} as Record<string, unknown>,
        jobs: [] as string[],
        held: [] as (() => void)[],
    }
    const finish = (run: () => void) => {
        if (opts.hold) state.held.push(run)
        else run()
    }
    const restore = _setClientRegistrationDepsForTests({
        register: (_port, cb: (r: Outcome) => void) => {
            state.jobs.push("register")
            finish(() => {
                const code = opts.registerCode ?? "registered"
                if (code === "registered") state.entry = true
                cb({ ok: code === "registered", code, detail: "" })
            })
            return true
        },
        unregister: (cb: (r: Outcome) => void) => {
            state.jobs.push("unregister")
            finish(() => { state.entry = false; cb({ ok: true, code: "removed", detail: "" }) })
            return true
        },
        readDiscovery: () => JSON.parse(JSON.stringify(state.discovery)) as Record<string, unknown>,
        writeDiscovery: (d) => { state.discovery = d },
    })
    const remembered = () => (state.discovery.registeredWith as { claudeCode?: unknown } | undefined)?.claudeCode !== undefined
    return { state, restore, remembered }
}

/** Harness + the real Settings rows, with registration switchable in place. */
let setRegister: (v: boolean) => void = () => {}
function ToggleHarness({ initial }: { initial: boolean }) {
    const [reg, setReg] = useState(initial)
    setRegister = setReg
    return (
        <View testID="toggle-root" style={{ width: 720, padding: 16 }}>
            <Harness agent={true} reg={reg} port={TEST_PORTS.accessRegister} />
            <MCPServerStatusRows serverEnabled={true} registerEnabled={reg} />
        </View>
    )
}

describe("Register with Claude Code off (#695)", () => {
    afterEach(() => { stopMCPTransport(); _setAgentAccessDirForTests(null) })

    test("switching it off removes the entry, forgets it, and the row says Removed", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("unreg"), ".magerie"))
        const fake = fakeClaude()
        try {
            mountTestHarness(<ToggleHarness initial={true} />)
            flushAll()
            // Liveness: it really registered first.
            expect(fake.state.jobs).toEqual(["register"])
            expect(fake.state.entry).toBe(true)
            expect(fake.remembered()).toBe(true)
            expect(getText("settings-mcp-claude-state")).toBe("Registered")

            setRegister(false)
            flushAll()
            expect(fake.state.jobs).toEqual(["register", "unregister"])
            expect(fake.state.entry).toBe(false)
            expect(fake.remembered()).toBe(false)
            expect(getClaudeRegistrationStatus().state).toBe("removed")
            expectElement("settings-mcp-claude-state").toBeVisible()
            expect(getText("settings-mcp-claude-state")).toBe("Removed")
            expectElement("settings-mcp-claude-state").toMeetWCAG("AA")
            expectElement("settings-mcp-claude-state").toBeInsideOf("toggle-root")
            expect(elementExists("settings-mcp-reregister")).toBe(false)
            expect(auditLayout("toggle-root").filter(i => i.severity === "error")).toHaveLength(0)

            // On again: forgotten, so it registers afresh.
            setRegister(true)
            flushAll()
            expect(fake.state.jobs).toEqual(["register", "unregister", "register"])
            expect(fake.state.entry).toBe(true)
            expect(getText("settings-mcp-claude-state")).toBe("Registered")
        } finally { fake.restore() }
    })

    test("nothing was ever registered: no CLI run on the way off", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("unreg-none"), ".magerie"))
        const fake = fakeClaude({ registerCode: "cli-not-found" })
        try {
            mountTestHarness(<ToggleHarness initial={true} />)
            flushAll()
            // Liveness: registration was attempted and failed.
            expect(fake.state.jobs).toEqual(["register"])
            expect(getClaudeRegistrationStatus().state).toBe("cli-not-found")
            setRegister(false)
            flushAll()
            expect(getClaudeRegistrationStatus().state).toBe("idle")
            expect(fake.state.jobs).toEqual(["register"])
        } finally { fake.restore() }
    })

    test("off while the registration is still running: removed after it lands, never in parallel", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("unreg-race"), ".magerie"))
        const fake = fakeClaude({ hold: true })
        try {
            mountTestHarness(<ToggleHarness initial={true} />)
            flushAll()
            expect(fake.state.jobs).toEqual(["register"])
            expect(getClaudeRegistrationStatus().state).toBe("registering")
            setRegister(false)
            flushAll()
            // Waits: two CLI jobs at once could land in either order.
            expect(fake.state.jobs).toEqual(["register"])
            fake.state.held.shift()!()
            flushAll()
            expect(fake.state.jobs).toEqual(["register", "unregister"])
            fake.state.held.shift()!()
            flushAll()
            expect(fake.state.entry).toBe(false)
            expect(fake.remembered()).toBe(false)
            expect(getClaudeRegistrationStatus().state).toBe("removed")
        } finally { fake.restore() }
    })

    test("the agent server switching off leaves the registration alone", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("unreg-srv"), ".magerie"))
        const fake = fakeClaude()
        let setAgent: (v: boolean) => void = () => {}
        function AgentToggle() {
            const [agent, set] = useState(true)
            setAgent = set
            return <Harness agent={agent} reg={true} port={TEST_PORTS.accessRegister} />
        }
        try {
            mountTestHarness(<AgentToggle />)
            flushAll()
            expect(fake.state.jobs).toEqual(["register"])
            setAgent(false)
            flushAll()
            // Liveness: the server really stopped.
            expect(isMCPTransportRunning()).toBe(false)
            expect(fake.state.jobs).toEqual(["register"])
            expect(fake.state.entry).toBe(true)
        } finally { fake.restore() }
    })
})

// Rotate reaches the running server

async function httpStatus(port: number, token: string): Promise<number> {
    let status = -1
    let done = false
    magerie.http.request({
        url: `http://127.0.0.1:${port}/cli`, method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ op: "board" }), timeoutSeconds: 5,
    }, r => { status = r.status; done = true })
    const start = Date.now()
    while (!done && Date.now() - start < 8000) {
        flushAll()
        await new Promise(r => setTimeout(r, 16))
    }
    return status
}

describe("Rotate (R2)", () => {
    const PORT = TEST_PORTS.accessRotate
    afterEach(() => { stopMCPTransport(); _setAgentAccessDirForTests(null) })

    test("the old token stops working at once, the new one works, without a restart", async () => {
        const dir = magerie.fs.join(scratchDir("rotate"), ".magerie")
        _setAgentAccessDirForTests(dir)
        const spy = withRegistrationSpy()
        try {
            mountTestHarness(<Harness agent={true} reg={false} port={PORT} />)
            flushAll()
            // The requests below go to PORT: a server that walked off it names the walk here.
            expect(getMCPTransportPort()).toBe(PORT)
            const read = () => { const r = magerie.fs.readFile(magerie.fs.join(dir, "mcp-token")); return r.ok ? r.value.trim() : "" }
            const before = read()
            expect(/^[0-9a-f]{48}$/.test(before)).toBe(true)
            // Liveness: the old token is accepted before the rotation.
            expect(await httpStatus(PORT, before)).toBe(200)
            expect(rotateMCPToken()).toBe(true)
            const after = read()
            expect(after === before).toBe(false)
            expect(/^[0-9a-f]{48}$/.test(after)).toBe(true)
            expect(await httpStatus(PORT, before)).toBe(401)
            expect(await httpStatus(PORT, after)).toBe(200)
        } finally { spy.restore() }
    })
})

// Settings rows

const snapshot = (over: Partial<MCPStatusSnapshot>): (() => MCPStatusSnapshot) => {
    const s: MCPStatusSnapshot = {
        running: true, port: 7897, requestedPort: 7896, portHeldByMagerie: false,
        claude: { state: "idle" }, terminalDemand: false, envPort: 0,
        ...over,
    }
    return () => s
}

describe("agent access Settings rows", () => {
    test("a moved port says so, names both ports, and passes WCAG AA", () => {
        const read = snapshot({})
        mountTestHarness(
            <View testID="rows-root" style={{ width: 720, padding: 16 }}>
                <MCPServerStatusRows serverEnabled={true} registerEnabled={false} readStatusForTests={read} />
            </View>,
        )
        flushAll()
        expectElement("settings-mcp-port-moved").toBeVisible()
        expectElement("settings-mcp-port-moved-text").toBeVisible()
        expectElement("settings-mcp-port-moved-text").toMeetWCAG("AA")
        expect(getText("settings-mcp-port-moved-text")).toBe("7896 taken")
        expectElement("settings-mcp-port-moved").toBeInsideOf("rows-root")
        expectElement("settings-mcp-rotate").toBeVisible()
        expectElement("settings-mcp-rotate").toBeInsideOf("rows-root")
        expectElement("settings-mcp-copy-config").toBeVisible()
        expect(auditLayout("rows-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a port held by the user's own other Magerie does not say to rotate (A2)", () => {
        // docs/agent-review.md, A2 (agent plan item 17): a second
        // Magerie shares the token, so "would send that program your token.
        // Rotate" was wrong advice; only a foreign holder earns it.
        const own = portMovedDescription({ port: 7897, requestedPort: 7896, portHeldByMagerie: true })
        expect(own.includes("Your other Magerie")).toBe(true)
        expect(own.includes("Rotate")).toBe(false)
        const foreign = portMovedDescription({ port: 7897, requestedPort: 7896, portHeldByMagerie: false })
        expect(foreign.includes("another program")).toBe(true)
        expect(foreign.includes("Rotate the token")).toBe(true)
        // The row still shows either way.
        mountTestHarness(<MCPServerStatusRows serverEnabled={true} registerEnabled={false} readStatusForTests={snapshot({ portHeldByMagerie: true })} />)
        flushAll()
        expectElement("settings-mcp-port-moved").toBeVisible()
        expect(getText("settings-mcp-port-moved-text")).toBe("7896 taken")
    })

    test("a port not claimed by a published Magerie allows for a shell-only one (#716)", () => {
        // A second Magerie with its Agent Server off and a Terminal node open
        // holds its port but publishes none (A0: advertise nothing), so
        // otherInstanceOnPort cannot see it. The text must not flatly blame
        // "another program" then; it keeps the rotate advice, since a foreign
        // holder is still possible.
        const unclaimed = portMovedDescription({ port: 7897, requestedPort: 7896, portHeldByMagerie: false })
        expect(unclaimed.includes("another Magerie with its Agent Server off")).toBe(true)
        expect(unclaimed.includes("Rotate the token")).toBe(true)
        expect(unclaimed.includes("—")).toBe(false)
        // The longer text still lays out cleanly in the row that carries it.
        mountTestHarness(
            <View testID="rows-root" style={{ width: 720, padding: 16 }}>
                <MCPServerStatusRows serverEnabled={true} registerEnabled={false} readStatusForTests={snapshot({ portHeldByMagerie: false })} />
            </View>,
        )
        flushAll()
        expectElement("settings-mcp-port-moved").toBeVisible()
        expectElement("settings-mcp-port-moved").toBeInsideOf("rows-root")
        expect(auditLayout("rows-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("no notice when the server got the port it asked for", () => {
        const read = snapshot({ port: 7896, requestedPort: 7896 })
        mountTestHarness(<MCPServerStatusRows serverEnabled={true} registerEnabled={false} readStatusForTests={read} />)
        flushAll()
        // Liveness: the rows rendered at all.
        expectElement("settings-mcp-status-text").toBeVisible()
        expect(elementExists("settings-mcp-port-moved")).toBe(false)
    })

    test("registration off: no Retry / Re-register offered", () => {
        const read = snapshot({ port: 7896, requestedPort: 7896, claude: { state: "failed", detail: "x" } })
        mountTestHarness(<MCPServerStatusRows serverEnabled={true} registerEnabled={false} readStatusForTests={read} />)
        flushAll()
        expectElement("settings-mcp-claude").toBeVisible()
        expect(elementExists("settings-mcp-reregister")).toBe(false)
    })

    test("Rotate shows its outcome", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("rotbtn"), ".magerie"))
        try {
            const read = snapshot({ port: 7896, requestedPort: 7896 })
            mountTestHarness(<MCPServerStatusRows serverEnabled={true} registerEnabled={false} readStatusForTests={read} />)
            flushAll()
            click("settings-mcp-rotate")
            flushAll()
            expectElement("settings-mcp-rotate").toBeVisible()
            // The outcome's reset goes with the rows (#897).
            const resets = () => magerie.getActivityCounters()!.pendingTimers.filter(t => t.name === "resetRotated").length
            const armed = resets()
            mountTestHarness(<View />)
            expect(`armed: ${armed}, left: ${resets()}`).toBe("armed: 1, left: 0")
        } finally { _setAgentAccessDirForTests(null) }
    })
})

// A person hands Magerie to their own agent with one paste. The row copies a
// line that names the command, this build's command by full path, and nodes
// first; no token.
describe("Settings > Integrations: Use with your AI agent", () => {
    test("Copy puts the agent line on the clipboard and says Copied; the row passes WCAG AA", () => {
        mountTestHarness(
            <View testID="line-root" style={{ width: 720, padding: 16 }}>
                <MCPServerStatusRows serverEnabled={true} registerEnabled={false} readStatusForTests={snapshot({ port: 7896 })} />
            </View>,
        )
        flushAll()
        expectElement("settings-agent-line").toBeVisible()
        expectElement("settings-agent-line").toBeInsideOf("line-root")
        expectElement("settings-agent-line-copy").toBeVisible()
        expectElement("settings-agent-line-copy-label").toMeetWCAG("AA")
        expect(getText("settings-agent-line-copy-label")).toBe("Copy")
        magerie.copyToClipboard("before")
        click("settings-agent-line-copy")
        flushAll()
        const line = magerie.getClipboardText()
        expect(line).toBe(agentPromptLine())
        expect(line.includes("\"magerie help\"")).toBe(true)
        expect(line.includes(magerie.fs.separator === "\\" ? "magerie.cmd help" : "bin/magerie help")).toBe(true)
        expect(line.includes("nodes")).toBe(true)
        expect(line.includes(readLocalToken() || "no token here")).toBe(false)
        expect(getText("settings-agent-line-copy-label")).toBe("Copied")
        expect(auditLayout("line-root").filter(i => i.severity === "error")).toHaveLength(0)
    })
})
