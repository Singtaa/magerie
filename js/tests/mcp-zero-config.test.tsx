// MCP zero-config setup (#531): server card route, secret-free auth helper
// artifacts, and the Claude Code self-registration orchestration (via the
// injected-deps seam — tests must never run the real CLI or touch ~/.magerie).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement, expectElement } from "./framework"
import {
    createTransportHandler, createMCPServer, createMCPContext,
    buildAuthHelperScript, buildManualConfigJson,
    ensureClaudeCodeRegistration, removeClaudeCodeRegistration, getClaudeRegistrationStatus, onClaudeRegistrationChange,
    access,
} from "../src/mcp"
import { _setAgentAccessDirForTests, _setClientRegistrationDepsForTests } from "../src/mcp/testing"
import { ensureToken } from "../src/mcp/transport"
import { MCPServerStatusRows } from "../src/app/MCPServerStatusRows"
import type { MCPAppRefs, TransportRequest, TransportResponse } from "../src/mcp"

function makeRefs(): MCPAppRefs {
    return {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "t.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {}, redo: () => {},
        getCanUndo: () => false, getCanRedo: () => false,
    }
}

function makeHandler(token?: string) {
    const server = createMCPServer(createMCPContext(makeRefs()))
    return createTransportHandler(server, { token, sessionIdFactory: () => "sess-zc" })
}

function req(partial: Partial<TransportRequest>): TransportRequest {
    return {
        requestId: 1,
        method: "POST", path: "/mcp", body: "", contentType: "application/json",
        origin: "", host: "", accept: "", mcpSessionId: "", mcpProtocolVersion: "", authorization: "",
        ...partial,
    }
}

// Server card (SEP-1649 draft)

// P1 (docs/agent-access-research.md): with the `magerie` command on PATH and
// no one naming it, 0 of 3 cold agents ever ran it. Every one found the port
// with lsof and probed `/` (then /mcp, /help, ...) before hunting for the
// token. So what a visitor without the token sees names the command by full
// path: GET /, a 401, a 404. No secrets, still behind the origin/host gates.
describe("agent server pointer (P1)", () => {
    const cli = (): string => magerie.fs.join(magerie.fs.join(magerie.fs.bundleResourceDir, "bin"), magerie.fs.separator === "\\" ? "magerie.cmd" : "magerie")

    test("GET / answers, without auth, with the magerie command's full path", () => {
        const h = makeHandler("secret-token")
        const resp = h(req({ method: "GET", path: "/", host: "127.0.0.1:7896" })) as TransportResponse
        expect(resp.status).toBe(200)
        expect(resp.contentType.startsWith("text/plain")).toBe(true)
        // It names which app answered (item 24).
        expect(resp.body.includes("agent server of Magerie")).toBe(true)
        expect(resp.body.includes(`(pid ${magerie.mcp.getPid()})`)).toBe(true)
        expect(resp.body.includes(`${cli()} help`)).toBe(true)
        expect(resp.body.includes("secret-token")).toBe(false)
    })

    test("a 401 and a 404 carry the same pointer", () => {
        const h = makeHandler("secret-token")
        const unauth = h(req({ method: "POST", path: "/mcp", host: "127.0.0.1:7896", body: "{}" })) as TransportResponse
        expect(unauth.status).toBe(401)
        expect(((JSON.parse(unauth.body) as { help?: string }).help ?? "").includes(`${cli()} help`)).toBe(true)
        const missing = h(req({ method: "GET", path: "/help", host: "127.0.0.1:7896" })) as TransportResponse
        expect(missing.status).toBe(404)
        expect(((JSON.parse(missing.body) as { help?: string }).help ?? "").includes(`${cli()} help`)).toBe(true)
        expect(unauth.body.includes("secret-token") || missing.body.includes("secret-token")).toBe(false)
    })

    test("GET / stays behind the origin gate", () => {
        const h = makeHandler("secret-token")
        const resp = h(req({ method: "GET", path: "/", origin: "http://evil.com", host: "127.0.0.1:7896" })) as TransportResponse
        expect(resp.status).toBe(403)
    })

    test("~/.magerie/README names the command too", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-readme-${Date.now()}`, ".magerie")
        _setAgentAccessDirForTests(dir)
        try {
            ensureToken()
            const read = magerie.fs.readFile(magerie.fs.join(dir, "README"))
            expect(read.ok).toBe(true)
            expect(read.ok && read.value.includes(`${cli()} help`)).toBe(true)
            expect(read.ok && read.value.includes("mcp-token")).toBe(true)
            // The recipe: list, a board by name, and the Claude Code line.
            const win = magerie.fs.separator === "\\"
            expect(read.ok && read.value.includes("--target Foobar board")).toBe(true)
            expect(read.ok && read.value.includes(`"permissions": {"allow": ["Bash(${win ? "magerie.cmd" : "~/.magerie/bin/magerie"}:*)"`)).toBe(true)
            // What exists and what is not yet, answered here rather than in the
            // app's compiled code (the cold round of 22 Nov: 8 of 10 runs read it).
            const text = read.ok ? read.value : ""
            expect(text.includes("What you can change, and what is not possible yet:")).toBe(true)
            // The headless build on both platforms (sessions that picked
            // Python never found it).
            const home = win ? "%USERPROFILE%\\.magerie\\bin\\magerie.cmd" : "~/.magerie/bin/magerie"
            expect(text.includes(`${home} run build.js [-o out.mage] [-- args]`)).toBe(true)
            expect(text.includes(`${home} run --types`)).toBe(true)
            // First, before the agent server's recipe.
            expect(text.indexOf(`${home} run build.js`) < text.indexOf("--target Foobar board")).toBe(true)
            // Checking pictures comes first of all, local and with no MCP
            // server (sessions met ECONNREFUSED and used PIL).
            expect(text.indexOf("Checking pictures, one call each. Local: no running Magerie, no MCP server")).toBeGreaterThan(-1)
            expect(text.indexOf(`${home} run check.js`) < text.indexOf(`${home} run build.js`)).toBe(true)
            for (const call of ["stats({ file:", "picture.compare(", "picture.edges(", "picture.sheet(", "textImage"]) expect(text.includes(call)).toBe(true)
            expect(text.includes(magerie.fs.userLibraryDir)).toBe(true)
            expect(text.includes("setExported")).toBe(true)
            expect(text.includes("Settings > Keyboard Shortcuts")).toBe(true)
            expect(text.includes("not in the paint brush picker")).toBe(true)
            // The README's short "magerie" is no command on PATH; PowerShell
            // (Windows Terminal's default) does not expand %USERPROFILE%; the
            // agent server refuses a save under the hidden library folder,
            // which a fresh profile lacks; the allow line is a member, not a
            // JSON document; one separator.
            expect(text.includes("Below, magerie means that command")).toBe(true)
            expect(text.includes(`In PowerShell: & "$env:USERPROFILE\\.magerie\\bin\\magerie.cmd" help`)).toBe(win)
            expect(text.includes("then copy it into this folder, making the folder first if it is missing")).toBe(true)
            // The reason it says copy: a save under a hidden folder is refused.
            expect(access(magerie.fs.join(magerie.fs.join(dir, "user-library"), "Kit.mage"), "write", { extensions: ["mage"] }).ok).toBe(false)
            expect(text.includes("inside the settings object")).toBe(true)
            expect(text.includes(win ? "run\\<pid>.info" : "run/<pid>.info")).toBe(true)
            // The shim beside it names this build's command, executable.
            const shim = magerie.fs.join(magerie.fs.join(dir, "bin"), win ? "magerie.cmd" : "magerie")
            const shimText = magerie.fs.readFile(shim)
            expect(shimText.ok && shimText.value.includes(cli().replace(/^'|'$/g, "").replace(/^"|"$/g, ""))).toBe(true)
        } finally { _setAgentAccessDirForTests(null) }
    })
})

describe("MCP server card (/.well-known/mcp/server-card.json)", () => {
    test("GET returns metadata WITHOUT bearer auth (discovery precedes credentials)", () => {
        const h = makeHandler("secret-token")
        const resp = h(req({ method: "GET", path: "/.well-known/mcp/server-card.json", host: "localhost" })) as TransportResponse
        expect(resp.status).toBe(200)
        const card = JSON.parse(resp.body) as { name: string; transport: { type: string; endpoint: string } }
        expect(card.name).toBe("magerie")
        expect(card.transport.type).toBe("streamable-http")
        expect(card.transport.endpoint).toBe("/mcp")
        // Metadata only — the card must never leak the token.
        expect(resp.body.includes("secret-token")).toBe(false)
    })

    test("card stays behind the origin gate (rebinding page gets 403)", () => {
        const h = makeHandler("secret-token")
        const resp = h(req({ method: "GET", path: "/.well-known/mcp/server-card.json", origin: "http://evil.com", host: "localhost" })) as TransportResponse
        expect(resp.status).toBe(403)
    })

    test("non-GET on the card is 405", () => {
        const h = makeHandler("secret-token")
        const resp = h(req({ method: "POST", path: "/.well-known/mcp/server-card.json", host: "localhost" })) as TransportResponse
        expect(resp.status).toBe(405)
    })
})

// Auth helper artifacts

describe("MCP auth helper artifacts", () => {
    test("POSIX helper reads the token side-file and emits the header JSON", () => {
        const script = buildAuthHelperScript(false)
        expect(script.startsWith("#!/bin/sh")).toBe(true)
        expect(script.includes(".magerie/mcp-token")).toBe(true)
        expect(script.includes("Authorization")).toBe(true)
        expect(script.includes("Bearer")).toBe(true)
    })

    test("Windows helper is a cmd script over %USERPROFILE%", () => {
        const script = buildAuthHelperScript(true)
        expect(script.startsWith("@echo off")).toBe(true)
        expect(script.includes("%USERPROFILE%\\.magerie\\mcp-token")).toBe(true)
        expect(script.includes("Authorization")).toBe(true)
    })

    test("both helpers' headers point an agent at the magerie command and the instance list (item 25)", () => {
        // docs/agent-review.md follow-up N2: cold agents hunting for access
        // cat the helper first (two runs), then went on to read
        // ~/.claude.json. The helper's own comment now says where to go.
        for (const win of [false, true]) {
            const script = buildAuthHelperScript(win)
            const header = script.split(win ? "\r\n" : "\n").filter(l => win ? l.startsWith("rem") : l.startsWith("#")).join("\n")
            expect(header.includes(" help")).toBe(true)
            // The command path is joined with the HOST separator (the helper
            // is only ever written in the host flavour), so the POSIX header
            // built on a Windows host reads ...\bin\magerie.
            expect(header.includes(win ? "magerie.cmd" : `bin${magerie.fs.separator}magerie`)).toBe(true)
            expect(header.includes(win ? ".magerie\\run" : ".magerie/run")).toBe(true)
            // The emitting line is unchanged: exactly one non-comment line
            // carries the header.
            const code = script.split(win ? "\r\n" : "\n").filter(l => !(win ? l.startsWith("rem") : l.startsWith("#")))
            expect(code.filter(l => l.includes("Authorization")).length).toBe(1)
        }
    })

    test("a % in the install path is doubled in the .cmd helper, so cmd cannot abort on it", () => {
        // cmd expands % before it recognises REM; a profile path with "%~"
        // aborts the batch before the header is printed, and every client 401s.
        const res = magerie.fs.join(magerie.fs.join(magerie.fs.tempDir, "user%~x"), "Resources")
        const script = buildAuthHelperScript(true, res)
        const lines = script.split("\r\n")
        const pointer = lines.find(l => l.startsWith("rem") && l.includes("magerie.cmd"))!
        expect(pointer.includes("%%~x")).toBe(true)
        expect(pointer.replace(/%%/g, "").includes("%~")).toBe(false)
        // The emitting line is untouched by the escaping.
        expect(lines.filter(l => !l.startsWith("rem") && l.includes("Authorization"))).toEqual([`echo {"Authorization": "Bearer %MAGERIE_MCP_TOKEN%"}`])
    })

    test("manual config JSON uses the PORTABLE headers shape, not headersHelper", () => {
        // Cursor / VS Code read a static `headers` block; `headersHelper` is a
        // Claude Code extension and would silently fail to authenticate there.
        // Claude Code users never need this button (they auto-register), so
        // the copy targets the clients that actually do.
        const cfg = JSON.parse(buildManualConfigJson(7896, "tok-abc")) as {
            mcpServers: { magerie: { type: string; url: string; headers: Record<string, string>; headersHelper?: string } }
        }
        const entry = cfg.mcpServers.magerie
        expect(entry.type).toBe("http")
        expect(entry.url).toBe("http://127.0.0.1:7896/mcp")
        expect(entry.headers.Authorization).toBe("Bearer tok-abc")
        expect(entry.headersHelper).toBe(undefined)

        // No token available: still copy-pasteable, obviously needs filling in.
        const noTok = JSON.parse(buildManualConfigJson(7900)) as { mcpServers: { magerie: { url: string; headers: Record<string, string> } } }
        expect(noTok.mcpServers.magerie.url).toBe("http://127.0.0.1:7900/mcp")
        expect(noTok.mcpServers.magerie.headers.Authorization.includes("mcp-token")).toBe(true)
    })
})

// Claude Code self-registration orchestration (injected deps)

interface FakeWorld {
    registerCalls: number[]
    outcome: { ok: boolean; code: string; detail: string; cliPath?: string }
    unregisterCalls: number
    removeOutcome: { ok: boolean; code: string; detail: string; cliPath?: string }
    disk: Record<string, unknown>
    restore: () => void
}

function makeWorld(opts?: { outcome?: FakeWorld["outcome"]; disk?: Record<string, unknown>; accept?: boolean }): FakeWorld {
    const world: FakeWorld = {
        registerCalls: [],
        outcome: opts?.outcome ?? { ok: true, code: "registered", detail: "", cliPath: "/usr/local/bin/claude" },
        unregisterCalls: 0,
        removeOutcome: { ok: true, code: "removed", detail: "" },
        disk: opts?.disk ?? {},
        restore: () => {},
    }
    world.restore = _setClientRegistrationDepsForTests({
        register: (port, cb) => {
            world.registerCalls.push(port)
            if (opts?.accept === false) return false
            cb(world.outcome)
            return true
        },
        unregister: (cb) => {
            world.unregisterCalls++
            cb(world.removeOutcome)
            return true
        },
        readDiscovery: () => ({ ...world.disk }),
        writeDiscovery: (data) => { world.disk = data },
    })
    return world
}

describe("MCP Claude Code self-registration", () => {
    test("fresh registration: CLI called once, success persisted, status registered", () => {
        const world = makeWorld()
        try {
            const seen: string[] = []
            const off = onClaudeRegistrationChange(() => seen.push(getClaudeRegistrationStatus().state))
            ensureClaudeCodeRegistration(7896)
            off()
            expect(world.registerCalls).toEqual([7896])
            expect(getClaudeRegistrationStatus().state).toBe("registered")
            expect(getClaudeRegistrationStatus().cliPath).toBe("/usr/local/bin/claude")
            expect(seen).toEqual(["registering", "registered"])
            const reg = world.disk.registeredWith as { claudeCode: { port: number; host: string } }
            expect(reg.claudeCode.port).toBe(7896)
            expect(reg.claudeCode.host).toBe("127.0.0.1")
        } finally { world.restore() }
    })

    test("remembered registration for the same port skips the CLI entirely", () => {
        const world = makeWorld({ disk: { registeredWith: { claudeCode: { port: 7896, host: "127.0.0.1", at: 1 } } } })
        try {
            ensureClaudeCodeRegistration(7896)
            expect(world.registerCalls).toEqual([])
            expect(getClaudeRegistrationStatus().state).toBe("registered")
        } finally { world.restore() }
    })

    test("a pre-H1 registration (pointed at localhost, no host recorded) re-registers once on 127.0.0.1", () => {
        // Before H1 the registered URL said `localhost`, which a squatter on
        // [::1]:<port> could answer; the memory carried only the port.
        const world = makeWorld({ disk: { registeredWith: { claudeCode: { port: 7896, at: 1 } } } })
        try {
            ensureClaudeCodeRegistration(7896)
            expect(world.registerCalls).toEqual([7896])
            ensureClaudeCodeRegistration(7896)
            expect(world.registerCalls).toEqual([7896])
        } finally { world.restore() }
    })

    test("a port change re-registers despite the memory; force re-registers same port", () => {
        const world = makeWorld({ disk: { registeredWith: { claudeCode: { port: 7896, host: "127.0.0.1", at: 1 } } } })
        try {
            ensureClaudeCodeRegistration(7899)
            expect(world.registerCalls).toEqual([7899])
            ensureClaudeCodeRegistration(7899, { force: true })
            expect(world.registerCalls).toEqual([7899, 7899])
        } finally { world.restore() }
    })

    test("cli-not-found and failure land as distinct states with detail; nothing persisted", () => {
        const notFound = makeWorld({ outcome: { ok: false, code: "cli-not-found", detail: "not on PATH" } })
        try {
            ensureClaudeCodeRegistration(7896)
            expect(getClaudeRegistrationStatus().state).toBe("cli-not-found")
            expect(notFound.disk.registeredWith).toBe(undefined)
        } finally { notFound.restore() }

        const failed = makeWorld({ outcome: { ok: false, code: "add-failed", detail: "boom" } })
        try {
            ensureClaudeCodeRegistration(7896)
            expect(getClaudeRegistrationStatus().state).toBe("failed")
            expect(getClaudeRegistrationStatus().detail).toBe("boom")
        } finally { failed.restore() }
    })

    // Codex review of Connect: the registration was forgotten
    // before the CLI answered, so after a failed remove the retry said "not
    // connected" and never asked the CLI again.
    test("a failed Disconnect keeps the registration: the retry asks the CLI again (medium 9)", () => {
        const world = makeWorld()
        try {
            ensureClaudeCodeRegistration(7896)
            expect(getClaudeRegistrationStatus().state).toBe("registered")
            world.removeOutcome = { ok: false, code: "remove-failed", detail: "busy" }
            removeClaudeCodeRegistration()
            expect(getClaudeRegistrationStatus().state).toBe("remove-failed")
            world.removeOutcome = { ok: true, code: "removed", detail: "" }
            removeClaudeCodeRegistration()
            expect(world.unregisterCalls).toBe(2)
            expect(getClaudeRegistrationStatus().state).toBe("removed")
            const reg = world.disk.registeredWith as { claudeCode?: unknown } | undefined
            expect(reg?.claudeCode).toBe(undefined)
        } finally { world.restore() }
    })

    test("Disconnect answered kept (another live Magerie's entry): idle, said, and not this one's to remember (high 3)", () => {
        const world = makeWorld()
        try {
            ensureClaudeCodeRegistration(7896)
            world.removeOutcome = { ok: true, code: "kept", detail: "Claude Code is connected to your other Magerie (pid 4242, port 7000)." }
            removeClaudeCodeRegistration()
            expect(world.unregisterCalls).toBe(1)
            const s = getClaudeRegistrationStatus()
            expect(s.state).toBe("idle")
            expect(s.detail).toBe(world.removeOutcome.detail)
            const reg = world.disk.registeredWith as { claudeCode?: unknown } | undefined
            expect(reg?.claudeCode).toBe(undefined)
        } finally { world.restore() }
    })

    test("a dev launch (MAGERIE_MCP_PORT) never removes the registration: Settings' off switch included (medium 5)", () => {
        const world = makeWorld()
        try {
            ensureClaudeCodeRegistration(7896)
            magerie.mcp._setEnvPortForTests(47612)
            removeClaudeCodeRegistration()
            expect(world.unregisterCalls).toBe(0)
            expect(getClaudeRegistrationStatus().state).toBe("registered")
            // Liveness: the same removal off a dev launch asks the CLI.
            magerie.mcp._setEnvPortForTests(-1)
            removeClaudeCodeRegistration()
            expect(world.unregisterCalls).toBe(1)
        } finally {
            magerie.mcp._setEnvPortForTests(-1)
            world.restore()
        }
    })

    test("a rejected native call reports failed instead of hanging in registering", () => {
        const world = makeWorld({ accept: false })
        try {
            ensureClaudeCodeRegistration(7896)
            expect(getClaudeRegistrationStatus().state).toBe("failed")
        } finally { world.restore() }
    })
})

// Settings status rows layout

describe("MCP Settings status rows", () => {
    test("registered state: status text and Re-register button visible with a real gap", () => {
        // Field-reported: the button and the green "Registered" text rendered
        // flush against each other (SettingsRow's control side is a bare row
        // with no gap; the component must own its spacing).
        const world = makeWorld()
        try {
            ensureClaudeCodeRegistration(7896)
            mountTestHarness(<MCPServerStatusRows serverEnabled={true} registerEnabled={true} />)
            flushAll()
            expectElement("settings-mcp-claude-state").toBeVisible()
            expectElement("settings-mcp-reregister").toBeVisible()
            const textEl = getElement("settings-mcp-claude-state")
            const btnEl = getElement("settings-mcp-reregister")
            if (!textEl || !btnEl) throw new Error("status row elements missing")
            const text = textEl.getScreenRect()
            const btn = btnEl.getScreenRect()
            if (!text || !btn) throw new Error("screen rects unavailable")
            // Text sits left of the button with at least the sp.sm (8px) gap.
            expect(btn.x - (text.x + text.width)).toBeGreaterThan(6)
        } finally { world.restore() }
    })
})
