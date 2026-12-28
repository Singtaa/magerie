// #694 (docs/agent-access-research.md, L4 and L6): two ways the `magerie` CLI
// sent a Terminal-node shell's request nowhere useful.
//
//  - L4: json_str escaped only backslash and double quote, so
//    `magerie ui type <id> "<text with a newline or tab>"` sent invalid JSON.
//  - L6: a shell's environment is fixed at spawn. One opened before the agent
//    server moved to another port kept a dead MAGERIE_MCP_URL. The shell now
//    also carries MAGERIE_MCP_PID, and the CLI reads that app's live runtime
//    file (~/.magerie/run/<pid>.info) before the environment.
//
// Real parts end to end: a Terminal node shell, the repo's CLI, the native
// loopback server and runtime-file writer, the bundle's auth helper.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec, agentDirOf } from "./terminal-cli-harness"

const PORT_A = TEST_PORTS.staleEnvA
const PORT_B = TEST_PORTS.staleEnvB
const TOKEN = "694694694694694694694694694694694694694694694694"

function scratchHome(): string {
    const home = magerie.fs.join(magerie.fs.tempDir, `magerie-694-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(magerie.fs.join(home, ".magerie"), true)
    magerie.fs.writeFile(magerie.fs.join(magerie.fs.join(home, ".magerie"), "mcp-token"), TOKEN)
    return home
}

/** This process's runtime file, parsed. */
function ownEntry(runDir: string): Record<string, string> {
    const listed = magerie.fs.readDir(runDir)
    const file = listed.ok ? listed.value.find(e => /^\d+\.info$/.test(e.name)) : undefined
    const out: Record<string, string> = {}
    if (!file) return out
    const read = magerie.fs.readFile(file.path)
    for (const line of (read.ok ? read.value : "").split("\n")) {
        const eq = line.indexOf("=")
        if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1)
    }
    return out
}

describeIf(AVAILABLE, "magerie CLI: control characters and a stale Terminal env (#694)", () => {
    test("ui type sends a newline and a tab as valid JSON (L4)", { timeout: 60000 }, async () => {
        const mcp = mcpOf()!
        const argvs: unknown[] = []
        const bodies: string[] = []
        expect(mcp.startServer(PORT_A, (req) => {
            if (req.path.startsWith("/cli")) {
                bodies.push(req.body ?? "")
                try {
                    argvs.push((JSON.parse(req.body ?? "") as { argv?: unknown }).argv)
                } catch {
                    argvs.push("INVALID JSON")
                }
            }
            return { status: 200, contentType: "text/plain", body: "L4-OK" }
        })).toBe(true)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const helper = magerie.fs.join(dir, WINDOWS ? "helper.cmd" : "helper")
        writeExec(helper, WINDOWS
            ? '@echo {"Authorization": "Bearer L4-TEST-TOKEN"}\r\n'
            : '#!/bin/sh\nprintf \'{"Authorization": "Bearer L4-TEST-TOKEN"}\'\n')
        const url = `http://127.0.0.1:${PORT_A}/mcp`
        const id = magerie.terminal.createSession(220, 24)
        try {
            await openShell(id)
            // Windows runs the launcher itself: cmd ends a batch file's command
            // line at a newline, so magerie.cmd can never hand one over (a tab
            // it can). The escaping under test lives in the launcher.
            const cmd = WINDOWS
                ? `$env:MAGERIE_MCP_URL='${url}'; $env:MAGERIE_MCP_HELPER='${helper}'; Remove-Item Env:MAGERIE_MCP_PID -ErrorAction SilentlyContinue; Set-ExecutionPolicy -Scope Process Bypass -Force; & '${magerie.fs.join(dir, "magerie-launcher.ps1")}' ui type field "a\`nb\`tc"; echo "l4rc=$LASTEXITCODE"`
                : `env -u MAGERIE_MCP_PID MAGERIE_MCP_URL=${url} MAGERIE_MCP_HELPER=${helper} ${magerie.fs.join(dir, "magerie")} ui type field "$(printf 'a\\nb\\tc')"; echo l4rc=$?`
            await run(id, cmd, /(^|\n)l4rc=\d+/m, "magerie ui type exit code")
            expect(/(^|\n)l4rc=0( |$)/m.test(screen(id))).toBe(true)
            expect(argvs).toEqual([["type", "field", "a\nb\tc"]])
            // Escaped, not raw: a raw control character is what made it invalid.
            expect(bodies[0].includes("a\\nb\\tc")).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })

    test("a shell spawned before the server moved port still reaches it (L6)", { timeout: 90000 }, async () => {
        const mcp = mcpOf()!
        const home = scratchHome()
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        const seenA: string[] = []
        const seenB: string[] = []
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        mcp._setRuntimeDirForTests(runDir)
        expect(mcp.startServer(PORT_A, (req) => {
            if (req.path.startsWith("/cli")) seenA.push(req.authorization ?? "")
            return { status: 200, contentType: "text/plain", body: "L6-A" }
        })).toBe(true)
        // Spawned while the server is on PORT_A: that is the env it keeps.
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            const pid = ownEntry(runDir).pid
            expect(/^\d+$/.test(pid ?? "")).toBe(true)
            await run(id, WINDOWS ? 'echo "l6pid=$env:MAGERIE_MCP_PID"' : 'echo "l6pid=$MAGERIE_MCP_PID"',
                /(^|\n)l6pid=\d+/m, "MAGERIE_MCP_PID echo")
            expect(new RegExp(`(^|\\n)l6pid=${pid}( |$)`, "m").test(screen(id))).toBe(true)

            // The server moves: stopped, then bound again on another port.
            mcp.stopServer()
            expect(mcp.startServer(PORT_B, (req) => {
                if (req.path.startsWith("/cli")) seenB.push(req.authorization ?? "")
                return { status: 200, contentType: "text/plain", body: "L6-B" }
            })).toBe(true)
            expect(ownEntry(runDir).url).toBe(`http://127.0.0.1:${PORT_B}/mcp`)

            // Liveness: the shell's environment really is the stale one.
            await run(id, WINDOWS ? 'echo "l6url=$env:MAGERIE_MCP_URL"' : 'echo "l6url=$MAGERIE_MCP_URL"',
                /(^|\n)l6url=http\S+/m, "stale MAGERIE_MCP_URL echo")
            expect(screen(id).includes(`l6url=http://127.0.0.1:${PORT_A}/mcp`)).toBe(true)

            await run(id, WINDOWS
                ? `$env:USERPROFILE='${home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; & '${cli}' board; echo "l6rc=$LASTEXITCODE"`
                : `HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} ${cli} board; echo l6rc=$?`,
            /(^|\n)l6rc=\d+/m, "magerie board after the port change")
            expect(/(^|\n)l6rc=0( |$)/m.test(screen(id))).toBe(true)
            // A Terminal-node shell sends its own credential, not the shared
            // token (A0, agent plan item 16).
            expect(seenB.length).toBe(1)
            expect(magerie.mcp.isShellAuthorization(seenB[0])).toBe(true)
            expect(seenA).toEqual([])
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
            mcp._setRuntimeDirForTests("")
        }
    })

    test("a shell whose server was turned off says so, exit 3 (A1)", { timeout: 90000 }, async () => {
        // docs/agent-review.md, A1 (agent plan item 17): the shell's
        // own app is alive and its runtime file says server=off, but the CLI
        // fell through to the spawn-time URL and printed "did not answer. Is
        // Magerie still running?" (exit 1) - the false premise M6 removed
        // outside Terminal nodes.
        const mcp = mcpOf()!
        const home = scratchHome()
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        mcp._setRuntimeDirForTests(runDir)
        expect(mcp.startServer(PORT_A, () => ({ status: 200, contentType: "text/plain", body: "A1-ON" }))).toBe(true)
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            mcp.stopServer()
            // Liveness: the app is alive and says its server is off.
            expect(ownEntry(runDir).server).toBe("off")
            await run(id, WINDOWS
                ? `$env:USERPROFILE='${home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; & '${cli}' board; echo "a1rc=$LASTEXITCODE"`
                : `HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} ${cli} board; echo a1rc=$?`,
            /(^|\n)a1rc=\d+/m, "magerie board with the server off")
            expect(/(^|\n)a1rc=3( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("Agent Server is off")).toBe(true)
            expect(screen(id).includes("Is Magerie still running")).toBe(false)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
            mcp._setRuntimeDirForTests("")
        }
    })
})
