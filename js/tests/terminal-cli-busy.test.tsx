// A8 (docs/agent-review.md, agent plan item 21): a native modal dialog (the
// save prompt on close) holds Magerie's main thread, so its agent server
// accepts a connection and then says nothing. The CLIs waited on it with no
// limit (the POSIX curl had no --max-time; the Windows launcher gave up at
// 300 s) and told neither the agent nor the user why.
//
// Now each call first asks GET / with a short limit and says "busy, a dialog
// may be open" (exit 3) when nothing answers; the call itself keeps a long cap
// of its own (a paced paint or an awaitCompletion bake runs for minutes) and
// says so when it runs out. A deferred response that is never completed plays
// the frozen app. Both limits are lowered from the environment here.
//
// Runs the repo's scripts (copied to a temp dir) in a real Terminal node shell
// against the native loopback server, like the other terminal-cli suites.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec } from "./terminal-cli-harness"

const PORT = TEST_PORTS.cliBusy

function cliCommand(cli: string, helper: string, tag: string, env: Record<string, string>): string {
    const url = `http://127.0.0.1:${PORT}/mcp`
    if (WINDOWS) {
        const sets = Object.entries(env).map(([k, v]) => `$env:${k}='${v}'; `).join("")
        return `$env:MAGERIE_MCP_URL='${url}'; $env:MAGERIE_MCP_HELPER='${helper}'; ${sets}& '${cli}' board; echo "${tag}=$LASTEXITCODE"`
    }
    const sets = Object.entries(env).map(([k, v]) => `${k}=${v} `).join("")
    return `MAGERIE_MCP_URL=${url} MAGERIE_MCP_HELPER=${helper} ${sets}${cli} board; echo ${tag}=$?`
}

describeIf(AVAILABLE, "magerie CLI says when Magerie is busy, and caps a call's wait (A8, item 21)", () => {
    test("a frozen app: busy (exit 3) fast; a stalled call: its own cap; a live one: through", { timeout: 90000 }, async () => {
        const mcp = mcpOf()!
        const seen: string[] = []
        // "frozen": nothing answers. "stalled": GET / answers, the call never
        // does. "live": both answer.
        let mode: "frozen" | "stalled" | "live" = "frozen"
        const started = mcp.startServer(PORT, (req) => {
            seen.push(`${mode}:${req.path}`)
            const parked = mode === "frozen" || (mode === "stalled" && req.path.startsWith("/cli"))
            if (parked) return { status: 0, contentType: "", body: "", deferred: true }
            return { status: 200, contentType: "text/plain", body: "BUSY-TEST-BOARD" }
        })
        expect(started).toBe(true)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const helper = magerie.fs.join(dir, WINDOWS ? "helper.cmd" : "helper")
        writeExec(helper, WINDOWS
            ? '@echo {"Authorization": "Bearer A8-TEST-TOKEN"}\r\n'
            : '#!/bin/sh\nprintf \'{"Authorization": "Bearer A8-TEST-TOKEN"}\'\n')
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)

            // 1. Frozen: the probe runs out, the CLI says busy and never sends
            //    the call (the default wait would have been 30 minutes).
            await run(id, cliCommand(cli, helper, "a8busy", { MAGERIE_CLI_BUSY_SECONDS: "1" }), /(^|\n)a8busy=\d+/m, "busy exit code")
            expect(/(^|\n)a8busy=3( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("a dialog may be open")).toBe(true)
            expect(seen).toEqual(["frozen:/"])

            // 2. Stalled: the probe answers, the call hits its own cap.
            mode = "stalled"
            await run(id, cliCommand(cli, helper, "a8cap", { MAGERIE_CLI_BUSY_SECONDS: "5", MAGERIE_CLI_MAX_SECONDS: "2" }), /(^|\n)a8cap=\d+/m, "cap exit code")
            // Exit 75: the job goes on in the app (magerie wait).
            expect(/(^|\n)a8cap=75( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("still working on this after 2 s")).toBe(true)
            expect(seen.slice(1)).toEqual(["stalled:/", "stalled:/cli"])

            // 3. Live: probe and call both answer; the board comes back.
            mode = "live"
            await run(id, cliCommand(cli, helper, "a8live", {}), /(^|\n)a8live=\d+/m, "live exit code")
            expect(/(^|\n)a8live=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("BUSY-TEST-BOARD")).toBe(true)
            expect(seen.slice(3)).toEqual(["live:/", "live:/cli"])
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })
})
