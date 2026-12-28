// Plain `claude` / `codex` in a Terminal node reach the board.
// Cold runs: a person's `claude -p` typed in a
// Terminal node never noticed Magerie (an ASCII woman, an HTML flipbook)
// though `magerie` was on PATH. The Terminal's PATH now starts with
// Resources/bin/agents, whose claude / codex shims run `magerie claude|codex`
// (the board attached over MCP). The rules pinned here:
//  - the shim's arguments reach the person's own claude untouched, after
//    the board's --mcp-config, and its exit code comes back;
//  - no board to reach, or MAGERIE_AGENT_SHIM=off: the plain claude runs;
//  - the launcher never finds a shim as "the real claude" (no loop), and
//    with no real one says so, exit 127;
//  - `magerie claude` typed as such keeps its errors;
//  - the Terminal's own PATH: bin/agents, then bin, then the inherited PATH;
//  - one magerie server: the launchers and Connect use the same name, so the
//    Terminal's entry replaces Connect's for the run (measured on Claude Code
//    2.1.336: the --mcp-config entry wins, the user-scope one never connects).
//
// Real parts: a Terminal node shell, the repo's launchers and shims staged as
// a bundle, the built magerie-route, the native loopback server. The real
// claude is a stand-in that prints its arguments.

import { describe, describeIf, test, expect, repoPath } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec, agentDirOf } from "./terminal-cli-harness"

const PORT = TEST_PORTS.agentShim
const URL = `http://127.0.0.1:${PORT}/mcp`
const DEAD_URL = "http://127.0.0.1:9/mcp"   // the refused discard port: no board answers

const STAGED = WINDOWS
    ? ["magerie.cmd", "magerie-launcher.ps1", "magerie-mcp-auth.cmd", "agents/claude.cmd", "agents/codex.cmd"]
    : ["magerie", "magerie-mcp-auth", "agents/claude", "agents/codex"]

function scratch(tag: string): string {
    const d = magerie.fs.join(magerie.fs.tempDir, `magerie-shim-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(d, true)
    return d
}

/** Stand-ins for the person's own claude and codex: print each argument, exit 7. */
function fakeClaude(): string {
    const dir = scratch("fake")
    for (const name of ["claude", "codex"]) {
        if (WINDOWS) writeExec(magerie.fs.join(dir, `${name}.cmd`), `@echo off\r\necho fake${name}: %*\r\nexit /b 7\r\n`)
        else writeExec(magerie.fs.join(dir, name), `#!/bin/sh\nprintf 'fake${name}:'\nfor a in "$@"; do printf ' [%s]' "$a"; done\nprintf '\\n'\nexit 7\n`)
    }
    return dir
}

function helperIn(dir: string): string {
    const helper = magerie.fs.join(dir, WINDOWS ? "helper.cmd" : "helper")
    writeExec(helper, WINDOWS
        ? '@echo {"Authorization": "Bearer SHIM-TEST-TOKEN"}\r\n'
        : '#!/bin/sh\nprintf \'{"Authorization": "Bearer SHIM-TEST-TOKEN"}\'\n')
    return helper
}

/** The line typed into the shell: the board's env, a PATH with the staged
 *  shims first, then `claude -p "hello world"` and its exit code as <tag>rc=N. */
function typed(o: { bin: string; fake?: string; url: string; helper: string; tag: string; off?: boolean; direct?: boolean; bare?: boolean; codex?: boolean; pid?: number }): string {
    const agents = magerie.fs.join(o.bin, "agents")
    const ask = o.codex ? `codex exec "hello world"` : `claude -p "hello world"`
    // No board: an empty agent dir as well as a dead URL, or the CLI finds
    // this test app's own board by its runtime file.
    const empty = o.url === DEAD_URL || !o.url ? agentDirOf(scratch("noboard")) : ""
    if (WINDOWS) {
        const dir = empty ? `$env:MAGERIE_AGENT_DIR='${empty}'; ` : ""
        const path = o.bare
            ? `'${agents};' + (Split-Path (Get-Command pwsh).Source) + ';' + $env:SystemRoot + '\\System32'`
            : `'${agents};${o.fake};' + $env:PATH`
        const cmd = o.direct ? `& '${magerie.fs.join(o.bin, "magerie.cmd")}' ${ask}` : ask
        const token = o.codex ? "$env:MAGERIE_MCP_SHELL_TOKEN='SHIM-SHELL-TOKEN'; " : ""
        const url = o.url ? `$env:MAGERIE_MCP_URL='${o.url}'; ` : "Remove-Item Env:MAGERIE_MCP_URL -ErrorAction SilentlyContinue; "
        const pid = o.pid ? `$env:MAGERIE_MCP_PID='${o.pid}'; ` : "Remove-Item Env:MAGERIE_MCP_PID -ErrorAction SilentlyContinue; "
        return `$p=$env:PATH; ${dir}${token}${url}$env:MAGERIE_MCP_HELPER='${o.helper}'; ${pid}` +
            `$env:MAGERIE_AGENT_SHIM='${o.off ? "off" : ""}'; $env:PATH=${path}; ${cmd}; echo "${o.tag}rc=$LASTEXITCODE"; $env:PATH=$p`
    }
    const path = o.bare ? `${agents}:/usr/bin:/bin` : `${agents}:${o.fake}:$PATH`
    const cmd = o.direct ? `${magerie.fs.join(o.bin, "magerie")} ${ask}` : ask
    const dir = empty ? `export MAGERIE_AGENT_DIR=${empty}; ` : ""
    const token = o.codex ? "export MAGERIE_MCP_SHELL_TOKEN=SHIM-SHELL-TOKEN; " : ""
    const pid = o.pid ? `export MAGERIE_MCP_PID=${o.pid}; ` : "unset MAGERIE_MCP_PID; "
    const url = o.url ? `export MAGERIE_MCP_URL=${o.url}; ` : "unset MAGERIE_MCP_URL; "
    return `(${pid}${dir}${token}${url}export MAGERIE_MCP_HELPER=${o.helper} MAGERIE_AGENT_SHIM=${o.off ? "off" : ""} PATH="${path}"; ${cmd}); echo ${o.tag}rc=$?`
}

const rc = (tag: string, code: number) => new RegExp(`(^|\\n)${tag}rc=${code}( |$)`, "m")
const done = (tag: string) => new RegExp(`(^|\\n)${tag}rc=\\d+`, "m")
/** The stand-in's line: attached (the board's --mcp-config first) or plain. */
const attached = WINDOWS ? /fakeclaude: --mcp-config \S*magerie-mcp-[0-9a-f]+\.json -p "hello world"/ : /fakeclaude: \[--mcp-config\] \[\{"mcpServers":\{"magerie":\{"type":"http","url":"http:\/\/127\.0\.0\.1:\d+\/mcp"/
const plain = WINDOWS ? /fakeclaude: -p "hello world"/ : /fakeclaude: \[-p\] \[hello world\]/

describeIf(AVAILABLE, "a person's plain claude in a Terminal node reaches the board", () => {
    test("attached, arguments untouched, exit code back; no board or the off switch: the plain claude", { timeout: 120000 }, async () => {
        const mcp = mcpOf()!
        expect(mcp.startServer(PORT, () => ({ status: 200, contentType: "text/plain", body: "SHIM-OK" }))).toBe(true)
        const bin = stageScripts(STAGED)
        const fake = fakeClaude()
        const helper = helperIn(bin)
        const id = magerie.terminal.createSession(240, 40)
        try {
            await openShell(id)
            await run(id, typed({ bin, fake, url: URL, helper, tag: "a" }), done("a"), "claude through the shim, board up")
            expect(rc("a", 7).test(screen(id))).toBe(true)
            expect(attached.test(screen(id))).toBe(true)

            // codex: the board as -c keys, the shell's credential read from
            // codex's own environment (Codex runs a headers helper with a
            // scrubbed one, so the helper alone never sees it).
            await run(id, typed({ bin, fake, url: URL, helper, tag: "g", codex: true, pid: mcp.getPid() }), done("g"), "codex through the shim, board up")
            expect(rc("g", 7).test(screen(id))).toBe(true)
            // The 240-column screen wraps the long line, and a wrap can fall
            // on a trimmed space: match it with no whitespace at all.
            const codexLine = screen(id).replace(/\s+/g, "")
            expect(WINDOWS
                ? /fakecodex:-c"?mcp_servers\.magerie\.url=/.test(codexLine)
                : /fakecodex:\[-c\]\[mcp_servers\.magerie\.url=/.test(codexLine)).toBe(true)
            expect(/mcp_servers\.magerie\.bearer_token_env_var=\\?"MAGERIE_MCP_SHELL_TOKEN/.test(codexLine)).toBe(true)
            // A helper that fails ends Codex's connection before the bearer
            // is used, so it is told to add nothing.
            expect(/http_headers_helper=\\?"[^\]]*helper(\.cmd)?\\?["']?--bearer-env/.test(codexLine)).toBe(true)
            // A TOML string: a Windows path's backslashes doubled, or codex
            // takes the raw text (\a, \R are invalid escapes) and the helper
            // never runs.
            if (WINDOWS) expect(/http_headers_helper="\\"[A-Za-z]:\\\\[^\\]/.test(codexLine)).toBe(true)
            expect(/exec\]?\[?"?helloworld/.test(codexLine)).toBe(true)

            // The bundle's helper with --bearer-env: no headers, exit 0, even
            // with the shell's credential at hand; without it, that credential.
            const auth = magerie.fs.join(bin, WINDOWS ? "magerie-mcp-auth.cmd" : "magerie-mcp-auth")
            await run(id, WINDOWS
                ? `$env:MAGERIE_MCP_SHELL_TOKEN='SHIM-SHELL-TOKEN'; echo "h1=$(& '${auth}' --bearer-env)"; echo "hrc=$LASTEXITCODE"; echo "h2=$(& '${auth}')"; echo "hend"`
                : `MAGERIE_MCP_SHELL_TOKEN=SHIM-SHELL-TOKEN; export MAGERIE_MCP_SHELL_TOKEN; echo "h1=$(${auth} --bearer-env)"; echo "hrc=$?"; echo "h2=$(${auth})"; echo hend`,
                /(^|\n)hend/m, "the auth helper told --bearer-env")
            expect(/(^|\n)h1=\{\}\s*(\n|$)/m.test(screen(id))).toBe(true)
            expect(/(^|\n)hrc=0/m.test(screen(id))).toBe(true)
            expect(/(^|\n)h2=\{"Authorization": "Bearer SHIM-SHELL-TOKEN"\}/m.test(screen(id))).toBe(true)

            magerie.terminal.killSession(id)
            const id2 = magerie.terminal.createSession(240, 40)
            try {
                await openShell(id2)
                // No board (no URL, no runtime file; a dead URL is trusted as
                // the shell's home, as for `magerie claude`): the plain claude,
                // with one line saying why.
                await run(id2, typed({ bin, fake, url: "", helper, tag: "b" }), done("b"), "claude through the shim, no board")
                expect(rc("b", 7).test(screen(id2))).toBe(true)
                expect(plain.test(screen(id2))).toBe(true)
                expect(screen(id2).includes("claude runs without the board")).toBe(true)
                expect(screen(id2).includes("--mcp-config")).toBe(false)
            } finally {
                magerie.terminal.killSession(id2)
            }

            const id3 = magerie.terminal.createSession(240, 40)
            try {
                await openShell(id3)
                // The board is up, but the person turned the shim off.
                await run(id3, typed({ bin, fake, url: URL, helper, tag: "c", off: true }), done("c"), "claude through the shim, switched off")
                expect(rc("c", 7).test(screen(id3))).toBe(true)
                expect(plain.test(screen(id3))).toBe(true)
                expect(screen(id3).includes("--mcp-config")).toBe(false)
                expect(screen(id3).includes("runs without the board")).toBe(false)
            } finally {
                magerie.terminal.killSession(id3)
            }
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })

    test("only the shim on PATH: exit 127 and no loop; `magerie claude` typed keeps its error", { timeout: 90000 }, async () => {
        const bin = stageScripts(STAGED)
        const fake = fakeClaude()
        const helper = helperIn(bin)
        const id = magerie.terminal.createSession(240, 40)
        try {
            await openShell(id)
            await run(id, typed({ bin, url: DEAD_URL, helper, tag: "d", bare: true }), done("d"), "claude with no real claude on PATH")
            expect(rc("d", 127).test(screen(id))).toBe(true)
            expect(screen(id).includes("claude is not installed or not on PATH")).toBe(true)

            // Liveness for the claim below: the stand-in is on this PATH.
            await run(id, typed({ bin, fake, url: "", helper, tag: "e", direct: true }), done("e"), "magerie claude typed, no board")
            expect(/(^|\n)erc=[1-9]\d*( |$)/m.test(screen(id))).toBe(true)
            expect(rc("e", 7).test(screen(id))).toBe(false)
            expect(rc("e", 0).test(screen(id))).toBe(false)
            expect(/fakeclaude:/.test(screen(id))).toBe(false)
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("the Terminal's own PATH starts with bin/agents, then bin, and its claude reaches the board", { timeout: 90000 }, async () => {
        const mcp = mcpOf()!
        const home = scratch("home")
        const runDir = magerie.fs.join(agentDirOf(home), "run")
        magerie.fs.mkdir(runDir, true)
        mcp._setRuntimeDirForTests(runDir)
        expect(mcp.startServer(PORT, () => ({ status: 200, contentType: "text/plain", body: "SHIM-OK" }))).toBe(true)
        const fake = fakeClaude()
        const id = magerie.terminal.createSession(240, 40)
        try {
            await openShell(id)
            // The bundle's shims, as the person's shell has them: the stand-in
            // goes right after the two Magerie folders, ahead of any real claude.
            await run(id, WINDOWS
                ? `$parts = $env:PATH -split ';'; echo "p0=$($parts[0])"; echo "p1=$($parts[1])"; $env:PATH = (@($parts[0], $parts[1], '${fake}') + $parts[2..($parts.Count - 1)]) -join ';'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; claude -p "hello world"; echo "frc=$LASTEXITCODE"`
                : `p0=$(printf %s "$PATH" | cut -d: -f1); p1=$(printf %s "$PATH" | cut -d: -f2); echo "p0=$p0"; echo "p1=$p1"; PATH="$p0:$p1:${fake}:$(printf %s "$PATH" | cut -d: -f3-)" MAGERIE_AGENT_DIR=${agentDirOf(home)} claude -p "hello world"; echo frc=$?`,
            done("f"), "plain claude in the Terminal's own shell")
            const text = screen(id)
            expect(WINDOWS ? /(^|\n)p0=\S+\\Resources\\bin\\agents\s/m.test(text) : /(^|\n)p0=\S+\/Resources\/bin\/agents\s/m.test(text)).toBe(true)
            expect(WINDOWS ? /(^|\n)p1=\S+\\Resources\\bin\s/m.test(text) : /(^|\n)p1=\S+\/Resources\/bin\s/m.test(text)).toBe(true)
            expect(rc("f", 7).test(text)).toBe(true)
            expect(attached.test(text)).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
            mcp._setRuntimeDirForTests("")
        }
    })
})

describe("one magerie server: the launchers use Connect's name", () => {
    const read = (p: string) => {
        const r = magerie.fs.readFile(repoPath(p))
        if (!r.ok) throw new Error(`agent shim: cannot read ${p}`)
        return r.value
    }
    test("Connect registers magerie; both launchers attach magerie for claude and codex", () => {
        // The --mcp-config / -c entry replaces Connect's only while the names match.
        expect(read("src/core/scripting/bindings/MCPBindings.cpp").includes('{"mcp", "add-json", "magerie", "--scope", "user", EntryJson(')).toBe(true)
        const ps = read("assets/terminal/bin/magerie-launcher.ps1")
        expect(/mcpServers = @\{\s*magerie = @\{/.test(ps)).toBe(true)
        expect(ps.includes("mcp_servers.magerie.url=")).toBe(true)
        const sh = read("assets/terminal/bin/magerie")
        expect(sh.includes('{\\"mcpServers\\":{\\"magerie\\":')).toBe(true)
        expect(sh.includes("mcp_servers.magerie.url=")).toBe(true)
    })

    test("each shim carries the marker the launchers skip", () => {
        for (const f of ["claude", "codex", "claude.cmd", "codex.cmd"]) {
            const head = read(`assets/terminal/bin/agents/${f}`).slice(0, 512)
            expect(head.includes("MAGERIE-AGENT-SHIM")).toBe(true)
        }
    })
})
