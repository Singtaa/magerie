// Claude Code's user-scope "magerie" server: Magerie changes or removes only
// the entry it can prove it wrote (Codex review of Connect, high 1), and its
// CLI runs in the profile the test gave it (medium 10).
//
// The proof is the entry in the profile's .claude.json: type http, a loopback
// URL on /mcp, and Magerie's own auth helper path, nothing else. A fixture
// `claude` in a scratch profile records each call's argv and environment and
// fails an add on request (fail-add once, fail-add-all every time); it never
// edits .claude.json, so each test seeds the file and reads the calls.

import { describe, test, expect, afterEach, settle } from "./framework"
import type { ClaudeRegisterOutcome } from "../src/magerie"

const WIN = typeof magerie !== "undefined" && magerie.platform === "windows"
const PORT = 47614

interface Fixture { root: string; home: string; agentDir: string; local: string; helper: string }

let current: Fixture | null = null

function fixture(tag: string): Fixture {
    const fs = magerie.fs
    const root = fs.join(fs.tempDir, `magerie-claude-own-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    const home = fs.join(root, "home")
    const local = fs.join(home, ".claude", "local")
    expect(fs.mkdir(local, true).ok).toBe(true)
    if (WIN) {
        const script = [
            "@echo off",
            "echo %*>> \"%~dp0args.txt\"",
            "echo HOME=%USERPROFILE% CLAUDE_CONFIG_DIR=%CLAUDE_CONFIG_DIR%>> \"%~dp0env.txt\"",
            "if \"%1 %2\"==\"mcp add-json\" if exist \"%~dp0fail-add-all\" (echo add refused 1>&2 & exit /b 1)",
            "if \"%1 %2\"==\"mcp add-json\" if exist \"%~dp0fail-add\" (del \"%~dp0fail-add\" & echo add refused 1>&2 & exit /b 1)",
            "if \"%1 %2\"==\"mcp remove\" if exist \"%~dp0fail-remove\" (echo remove refused 1>&2 & exit /b 1)",
            "exit /b 0",
            "",
        ].join("\r\n")
        expect(fs.writeFile(fs.join(local, "claude.cmd"), script).ok).toBe(true)
    } else {
        const cli = fs.join(local, "claude")
        const script = [
            "#!/bin/sh",
            "d=\"$(cd \"$(dirname \"$0\")\" && pwd)\"",
            "printf '%s\\n' \"$*\" >> \"$d/args.txt\"",
            "printf 'HOME=%s CLAUDE_CONFIG_DIR=%s\\n' \"$HOME\" \"${CLAUDE_CONFIG_DIR-}\" >> \"$d/env.txt\"",
            "if [ \"$1 $2\" = \"mcp add-json\" ] && [ -f \"$d/fail-add-all\" ]; then echo 'add refused' >&2; exit 1; fi",
            "if [ \"$1 $2\" = \"mcp add-json\" ] && [ -f \"$d/fail-add\" ]; then rm -f \"$d/fail-add\"; echo 'add refused' >&2; exit 1; fi",
            "if [ \"$1 $2\" = \"mcp remove\" ] && [ -f \"$d/fail-remove\" ]; then echo 'remove refused' >&2; exit 1; fi",
            "exit 0",
            "",
        ].join("\n")
        expect(fs.writeFile(cli, script).ok).toBe(true)
        expect(fs.chmod(cli, 0o755).ok).toBe(true)
    }
    const agentDir = fs.join(home, ".magerie")
    magerie.mcp._setClaudeRootsForTests(home, fs.join(root, "AppData"), agentDir)
    const helper = fs.join(agentDir, WIN ? "mcp-auth-helper.cmd" : "mcp-auth-helper.sh")
    current = { root, home, agentDir, local, helper }
    return current
}

const ours = (f: Fixture, port: number) => ({ type: "http", url: `http://127.0.0.1:${port}/mcp`, headersHelper: f.helper })

function seed(f: Fixture, servers: Record<string, unknown> | string): void {
    const text = typeof servers === "string" ? servers : JSON.stringify({ numStartups: 3, mcpServers: servers }, null, 2)
    expect(magerie.fs.writeFile(magerie.fs.join(f.home, ".claude.json"), text).ok).toBe(true)
}

function lines(f: Fixture, name: string): string[] {
    const r = magerie.fs.readFile(magerie.fs.join(f.local, name))
    return r.ok ? r.value.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0) : []
}

async function run(what: string, start: (cb: (r: ClaudeRegisterOutcome) => void) => boolean): Promise<ClaudeRegisterOutcome> {
    let out: ClaudeRegisterOutcome | null = null
    expect(start(r => { out = r })).toBe(true)
    // The Claude CLI's round-trips: a busy Windows box took over 4 s.
    await settle(what, () => out !== null, { budgetMs: 10000 })
    return out!
}
const register = (port = PORT) => run(`register on ${port}`, cb => magerie.mcp.registerClaudeCode(port, cb))
const disconnect = () => run("unregister", cb => magerie.mcp.unregisterClaudeCode(cb))

describe("Claude Code: Magerie changes only its own user-scope entry (high 1)", () => {
    afterEach(() => {
        magerie.mcp._setClaudeRootsForTests()
        magerie.mcp._setOtherInstanceForTests(0, 0)
        if (current && magerie.fs.exists(current.root)) magerie.fs.deleteRecursive(current.root)
        current = null
    })

    test("Magerie's own entry on a port another live Magerie serves: kept, no CLI call (high 3)", async () => {
        const f = fixture("kept")
        seed(f, { magerie: ours(f, 7000) })
        magerie.mcp._setOtherInstanceForTests(7000, 4242)
        const r = await register()
        expect(r.ok).toBe(true)
        expect(r.code).toBe("kept")
        expect(r.detail.includes("4242")).toBe(true)
        expect(lines(f, "args.txt")).toEqual([])
        // That Magerie gone: this one replaces the entry.
        magerie.mcp._setOtherInstanceForTests(0, 0)
        expect((await register()).code).toBe("registered")
        expect(lines(f, "args.txt").length).toBe(2)
    })

    test("someone else's magerie server: Connect names it, leaves it, and runs no CLI call", async () => {
        const f = fixture("foreign-connect")
        seed(f, { magerie: { type: "stdio", command: "my-own-magerie" }, docs: { type: "stdio", command: "docs" } })
        const r = await register()
        expect(r.ok).toBe(false)
        expect(r.code).toBe("foreign")
        expect(r.detail.includes("my-own-magerie")).toBe(true)
        expect(lines(f, "args.txt")).toEqual([])
    })

    test("a loopback magerie entry with another helper is someone else's: Disconnect leaves it", async () => {
        const f = fixture("foreign-disconnect")
        seed(f, { magerie: { type: "http", url: "http://127.0.0.1:7896/mcp", headersHelper: "/scratch/other-mcp-auth-helper.sh" } })
        const r = await disconnect()
        expect(r.code).toBe("foreign")
        expect(lines(f, "args.txt")).toEqual([])
    })

    test("no magerie entry: one add, no remove first", async () => {
        const f = fixture("none")
        seed(f, { docs: { type: "stdio", command: "docs" } })
        const r = await register()
        expect(`${r.code} ${r.detail}`).toBe("registered ")
        const calls = lines(f, "args.txt")
        expect(calls.length).toBe(1)
        expect(calls[0].startsWith("mcp add-json magerie --scope user ")).toBe(true)
        expect(calls[0].includes(`127.0.0.1:${PORT}/mcp`)).toBe(true)
    })

    test("Magerie's own entry on this port already: nothing to run", async () => {
        const f = fixture("same")
        seed(f, { magerie: ours(f, PORT) })
        const r = await register()
        expect(`${r.code} ${r.detail}`).toBe("registered ")
        expect(lines(f, "args.txt")).toEqual([])
    })

    test("Magerie's own entry on another port: replaced; a failed add puts the old one back", async () => {
        const f = fixture("rollback")
        seed(f, { magerie: ours(f, 7000) })
        expect(magerie.fs.writeFile(magerie.fs.join(f.local, "fail-add"), "1").ok).toBe(true)
        const r = await register()
        expect(r.code).toBe("add-failed")
        expect(r.detail.includes("add refused")).toBe(true)
        const calls = lines(f, "args.txt")
        expect(calls.length).toBe(3)
        expect(calls[0]).toBe("mcp remove magerie --scope user")
        expect(calls[1].includes(`127.0.0.1:${PORT}/mcp`)).toBe(true)
        // The old entry back, as it was.
        expect(calls[2].startsWith("mcp add-json magerie --scope user ")).toBe(true)
        expect(calls[2].includes("127.0.0.1:7000/mcp")).toBe(true)
    })

    test("Disconnect removes Magerie's own entry; with none there it runs nothing", async () => {
        const f = fixture("own-disconnect")
        seed(f, { magerie: ours(f, 7000) })
        expect((await disconnect()).code).toBe("removed")
        expect(lines(f, "args.txt")).toEqual(["mcp remove magerie --scope user"])
        seed(f, { docs: { type: "stdio", command: "docs" } })
        const again = await disconnect()
        expect(again.ok).toBe(true)
        expect(again.code).toBe("not-there")
        expect(lines(f, "args.txt").length).toBe(1)
    })

    test("a .claude.json that is not JSON: nothing is run, and the reason is said", async () => {
        const f = fixture("broken")
        seed(f, "{ \"mcpServers\": ")
        const r = await register()
        expect(r.code).toBe("unreadable")
        expect(r.detail.length > 0).toBe(true)
        expect(lines(f, "args.txt")).toEqual([])
        expect((await disconnect()).code).toBe("unreadable")
        expect(lines(f, "args.txt")).toEqual([])
    })
})

// The re-review of the fixes: the window between Magerie's
// read and the CLI's edit, a rollback that fails too, and a Disconnect from
// a second Magerie.
describe("Claude Code: the person's edit while Magerie works, and the other Magerie's entry", () => {
    afterEach(() => {
        magerie.mcp._setClaudeRootsForTests()
        magerie.mcp._setClaudeRaceForTests("")
        magerie.mcp._setOtherInstanceForTests(0, 0)
        if (current && magerie.fs.exists(current.root)) magerie.fs.deleteRecursive(current.root)
        current = null
    })

    const theirs = () => JSON.stringify({ mcpServers: { magerie: { type: "stdio", command: "my-own-magerie" } } }, null, 2)
    const config = (f: Fixture) => { const r = magerie.fs.readFile(magerie.fs.join(f.home, ".claude.json")); return r.ok ? r.value : "" }

    test("the person's own entry landing after Connect reads: the CLI removes nothing (high 1)", async () => {
        const f = fixture("race-connect")
        seed(f, { magerie: ours(f, 7000) })
        magerie.mcp._setClaudeRaceForTests(theirs())
        const r = await register()
        expect(r.ok).toBe(false)
        expect(r.code).toBe("foreign")
        expect(lines(f, "args.txt")).toEqual([])
        expect(config(f)).toBe(theirs())
    })

    test("the person's own entry landing after Disconnect reads: the CLI removes nothing (high 1)", async () => {
        const f = fixture("race-disconnect")
        seed(f, { magerie: ours(f, 7000) })
        magerie.mcp._setClaudeRaceForTests(theirs())
        const r = await disconnect()
        expect(r.code).toBe("foreign")
        expect(lines(f, "args.txt")).toEqual([])
        // Liveness: with no edit in between, the same Disconnect removes it.
        seed(f, { magerie: ours(f, 7000) })
        expect((await disconnect()).code).toBe("removed")
        expect(lines(f, "args.txt")).toEqual(["mcp remove magerie --scope user"])
    })

    test("the add fails and so does putting the old entry back: said, with the line that restores it (high 1)", async () => {
        const f = fixture("rollback-fails")
        seed(f, { magerie: ours(f, 7000) })
        expect(magerie.fs.writeFile(magerie.fs.join(f.local, "fail-add-all"), "1").ok).toBe(true)
        const r = await register()
        expect(r.ok).toBe(false)
        expect(r.code).toBe("restore-failed")
        expect(r.detail.includes("127.0.0.1:7000/mcp")).toBe(true)
        expect(r.detail.includes("claude mcp add-json magerie --scope user")).toBe(true)
        expect(lines(f, "args.txt").length).toBe(3)
    })

    test("Disconnect from a second Magerie leaves the entry the first one serves (high 3)", async () => {
        const f = fixture("kept-disconnect")
        seed(f, { magerie: ours(f, 7000) })
        const was = config(f)
        magerie.mcp._setOtherInstanceForTests(7000, 4242)
        const r = await disconnect()
        expect(r.ok).toBe(true)
        expect(r.code).toBe("kept")
        expect(r.detail.includes("4242")).toBe(true)
        expect(lines(f, "args.txt")).toEqual([])
        expect(config(f)).toBe(was)
    })
})

describe("Claude Code's CLI runs in the test's profile, not the person's (medium 10)", () => {
    afterEach(() => {
        magerie.mcp._setClaudeRootsForTests()
        if (current && magerie.fs.exists(current.root)) magerie.fs.deleteRecursive(current.root)
        current = null
    })

    test("the fixture CLI sees the fixture home and no CLAUDE_CONFIG_DIR", async () => {
        const f = fixture("env")
        seed(f, {})
        expect((await register()).code).toBe("registered")
        expect(lines(f, "env.txt")).toEqual([`HOME=${f.home} CLAUDE_CONFIG_DIR=`])
    })
})
