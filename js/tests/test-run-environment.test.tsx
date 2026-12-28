// #1424: a test run sees only its own Magerie, whoever started it.
//
// Tonight's Windows nightly went red on the CLI tests and the golden's
// headless steps, read at first as "an app is open on the PC". It was the
// Windows launcher dropping the router's verb whenever it had no option to
// pass; every earlier run had come from an agent shell, whose
// CLAUDE_CODE_SESSION_ID reached the test shells and became --session, which
// hid it. The first run from a Scheduled Task (none) showed it.
//
// So a test run takes nothing from where it was launched, and reads no
// person's runtime files: the native TestEnvironment.h removes every routing
// variable from the process and sets MAGERIE_AGENT_DIR to this run's own
// agent dir, which the router, the launchers and the auth helpers read before
// ~/.magerie. Here, a test shell as a CLI test opens one, no HOME of its own:
// its environment, and what `magerie list` shows there.
//
// Red first (Mac, 30 Nov): the suite run with an agent's CLAUDE_CODE_SESSION_ID
// and a stand-in "person's" Magerie running under the run's HOME; before the
// fix the shell carried the session id and the list showed the stand-in.

import { describeIf, test, expect } from "./framework"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts } from "./terminal-cli-harness"

/** What only a launcher's environment could have set: an instance to pick,
 *  whose a board is, the machine or router to ask. */
const ROUTING = [
    "MAGERIE_TARGET", "MAGERIE_INSTANCE", "MAGERIE_INSTANCE_OWNER", "MAGERIE_SESSION",
    "CLAUDE_CODE_SESSION_ID", "MAGERIE_HOST", "MAGERIE_ROUTE",
]

const getPid = (): number => (magerie as unknown as { mcp: { getPid(): number } }).mcp.getPid()

/** A file the shell wrote, as text, without a UTF-8 byte order mark. */
function readOut(path: string): string {
    const read = magerie.fs.readFile(path)
    return (read.ok ? read.value : "").replace(/^﻿/, "")
}

function envLines(text: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of text.split(/\r?\n/)) {
        const eq = line.indexOf("=")
        if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1)
    }
    return out
}

describeIf(typeof magerie.getenv === "function", "the test process itself (#1424)", () => {
    test("holds no routing variable and names its own agent dir", () => {
        for (const name of ROUTING) expect(`${name}=${magerie.getenv?.(name) ?? ""}`).toBe(`${name}=`)
        expect(magerie.getenv?.("MAGERIE_AGENT_DIR") ?? "").toBe(magerie.fs.agentDir)
        // Liveness: the agent dir is this run's, under its own temp folder.
        expect(magerie.fs.agentDir.startsWith(magerie.fs.tempDir)).toBe(true)
    })
})

describeIf(AVAILABLE, "a test shell sees this run's Magerie and no other (#1424)", () => {
    test("its environment: this run's agent dir, nothing the run was launched with", { timeout: 60000 }, async () => {
        const out = magerie.fs.join(magerie.fs.tempDir, `magerie-env-${Date.now()}-${Math.floor(Math.random() * 1e6)}.txt`)
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            await run(id, WINDOWS
                ? `Get-ChildItem env: | ForEach-Object { "$($_.Name)=$($_.Value)" } | Set-Content -Encoding UTF8 -LiteralPath '${out}'; echo ("en" + "v=" + $LASTEXITCODE)`
                : `env > '${out}'; echo "en""v=$?"`, /(^|\n)env=/m, "env written")
            const env = envLines(readOut(out))
            // Liveness: the file is the shell's environment.
            expect(Object.keys(env).length > 5).toBe(true)
            for (const name of ROUTING) expect(`${name}=${env[name] ?? ""}`).toBe(`${name}=`)
            expect(env.MAGERIE_AGENT_DIR ?? "").toBe(magerie.fs.agentDir)
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("magerie list there shows this run's own instance, and no Magerie the person has open", { timeout: 60000 }, async () => {
        const mcp = mcpOf()!
        const own = getPid()
        const out = magerie.fs.join(magerie.fs.tempDir, `magerie-list-${Date.now()}-${Math.floor(Math.random() * 1e6)}.json`)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const id = magerie.terminal.createSession(220, 30)
        // This process publishes where this run's agent dir keeps them, as an
        // app outside --test does in ~/.magerie: the list has one to show.
        mcp._setRuntimeDirForTests(magerie.fs.join(magerie.fs.agentDir, "run"))
        try {
            await openShell(id)
            await run(id, WINDOWS
                ? `& '${cli}' list --json | Set-Content -Encoding UTF8 -LiteralPath '${out}'; echo ("li" + "st=" + $LASTEXITCODE)`
                : `'${cli}' list --json > '${out}'; echo "li""st=$?"`, /(^|\n)list=\d+/m, "list")
            expect(/(^|\n)list=0/m.test(screen(id))).toBe(true)
            const listed = JSON.parse(readOut(out) || "null") as Array<{ pid: number }> | null
            expect(Array.isArray(listed)).toBe(true)
            const pids = (listed ?? []).map(e => e.pid)
            expect(`others: ${pids.filter(p => p !== own).join(",")}`).toBe("others: ")
            // Liveness: the CLI read this run's dir (it found this process).
            expect(pids.includes(own)).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
            mcp._setRuntimeDirForTests("")
        }
    })
})
