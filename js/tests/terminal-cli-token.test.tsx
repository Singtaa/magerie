// H3 (docs/agent-access-research.md, from review): the `magerie` CLI put
// the bearer token where it should never be.
//
//  - On curl's argv: `-H "Authorization: $(auth_header)"`. `ps` shows every
//    user's argv on macOS, and EDR tools ship command lines off-machine.
//  - Through a configured proxy: curl honours http_proxy / ALL_PROXY even for
//    127.0.0.1 (reproduced by the review on curl 8.7.1), so the token left the
//    machine and the call failed. The Windows launcher's HttpClient used the
//    default proxy settings too.
//
// Both run the repo's scripts (copied to a temp dir, since the bundle's
// Resources/bin copy only refreshes when the app relinks) in a real Terminal
// node shell against the native loopback server.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec } from "./terminal-cli-harness"

const PORT = TEST_PORTS.cliToken

describeIf(AVAILABLE, "magerie CLI keeps the token off argv and off proxies (H3)", () => {
    test("a configured proxy neither breaks the call nor receives the token", { timeout: 60000 }, async () => {
        const mcp = mcpOf()!
        const seen: string[] = []
        const started = mcp.startServer(PORT, (req) => {
            if (req.path.startsWith("/cli")) seen.push(req.authorization ?? "")
            return { status: 200, contentType: "text/plain", body: "BOARD-OK" }
        })
        expect(started).toBe(true)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        // A helper that emits a known test token, so no real ~/.magerie
        // token is involved (and none can land in a proxy or a log).
        const helper = magerie.fs.join(dir, WINDOWS ? "helper.cmd" : "helper")
        writeExec(helper, WINDOWS
            ? '@echo {"Authorization": "Bearer H3-TEST-TOKEN"}\r\n'
            : '#!/bin/sh\nprintf \'{"Authorization": "Bearer H3-TEST-TOKEN"}\'\n')
        const url = `http://127.0.0.1:${PORT}/mcp`
        // A proxy nothing listens on: routed through it, the call fails.
        const proxy = "http://127.0.0.1:9"
        const id = magerie.terminal.createSession(220, 24)
        try {
            await openShell(id)
            const cmd = WINDOWS
                ? `$env:MAGERIE_MCP_URL='${url}'; $env:MAGERIE_MCP_HELPER='${helper}'; $env:HTTP_PROXY='${proxy}'; $env:HTTPS_PROXY='${proxy}'; & '${magerie.fs.join(dir, "magerie.cmd")}' board; echo "h3rc=$LASTEXITCODE"`
                : `MAGERIE_MCP_URL=${url} MAGERIE_MCP_HELPER=${helper} http_proxy=${proxy} HTTP_PROXY=${proxy} ALL_PROXY=${proxy} ${magerie.fs.join(dir, "magerie")} board; echo h3rc=$?`
            await run(id, cmd, /(^|\n)h3rc=\d+/m, "magerie board exit code")
            // The call reached Magerie directly, with its header.
            expect(/(^|\n)h3rc=0( |$)/m.test(screen(id))).toBe(true)
            expect(seen).toEqual(["Bearer H3-TEST-TOKEN"])
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })

    // H4's general half: a helper that yields no token (missing, or a token
    // file read mid-write, which prints "Bearer " and nothing after) used to
    // send the request with no Authorization header, and the user saw a bare
    // 401. Now the CLI refuses before any request, and says why.
    test("no token from the helper: a clear error and no request", { timeout: 60000 }, async () => {
        const mcp = mcpOf()!
        const seen: string[] = []
        const started = mcp.startServer(PORT, (req) => {
            seen.push(req.path)
            return { status: 401, contentType: "text/plain", body: "" }
        })
        expect(started).toBe(true)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const empty = magerie.fs.join(dir, WINDOWS ? "empty.cmd" : "empty")
        writeExec(empty, WINDOWS
            ? '@echo {"Authorization": "Bearer "}\r\n'
            : '#!/bin/sh\nprintf \'{"Authorization": "Bearer "}\'\n')
        const missing = magerie.fs.join(dir, WINDOWS ? "missing.cmd" : "missing")
        const url = `http://127.0.0.1:${PORT}/mcp`
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const id = magerie.terminal.createSession(220, 24)
        try {
            await openShell(id)
            for (const [helper, tag] of [[empty, "h4empty"], [missing, "h4missing"]]) {
                const cmd = WINDOWS
                    ? `$env:MAGERIE_MCP_URL='${url}'; $env:MAGERIE_MCP_HELPER='${helper}'; & '${cli}' board; echo "${tag}=$LASTEXITCODE"`
                    : `MAGERIE_MCP_URL=${url} MAGERIE_MCP_HELPER=${helper} ${cli} board; echo ${tag}=$?`
                await run(id, cmd, new RegExp(`(^|\\n)${tag}=\\d+`, "m"), `${tag} exit code`)
                expect(new RegExp(`(^|\\n)${tag}=1( |$)`, "m").test(screen(id))).toBe(true)
            }
            expect(screen(id).includes("could not read Magerie's access token")).toBe(true)
            expect(seen).toEqual([])
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })

    // POSIX only: the Windows launcher sends in-process (HttpClient), so no
    // child process ever carries the header on its command line.
    test("the token is never on curl's command line", { timeout: 60000, skip: WINDOWS }, async () => {
        const dir = stageScripts(["magerie"])
        // A stand-in curl first on PATH: appends its argv (every call: the
        // busy probe of item 21, then the /cli call), and the config it is
        // handed on fd 3 when there is one, then answers 200.
        writeExec(magerie.fs.join(dir, "curl"), [
            "#!/bin/sh",
            `D='${dir}'`,
            'printf "%s\\n" "$@" >> "$D/argv.txt"',
            'prev=""',
            'for a in "$@"; do if [ "$prev" = "-K" ]; then cat "$a" > "$D/cfg.txt"; fi; prev="$a"; done',
            "cat > /dev/null",
            "printf 'OK\\n200'",
            "",
        ].join("\n"))
        const helper = magerie.fs.join(dir, "helper")
        writeExec(helper, '#!/bin/sh\nprintf \'{"Authorization": "Bearer H3-TEST-TOKEN"}\'\n')
        const id = magerie.terminal.createSession(220, 24)
        try {
            await openShell(id)
            await run(id,
                `PATH=${dir}:$PATH MAGERIE_MCP_URL=http://127.0.0.1:${PORT}/mcp MAGERIE_MCP_HELPER=${helper} ${magerie.fs.join(dir, "magerie")} board; echo h3argv=$?`,
                /(^|\n)h3argv=\d+/m, "magerie board through the stand-in curl")
            const argv = magerie.fs.readFile(magerie.fs.join(dir, "argv.txt"))
            // Liveness: the stand-in really was the curl that ran.
            expect(argv.ok).toBe(true)
            if (!argv.ok) return
            expect(argv.value.includes("/cli")).toBe(true)
            // Item 21's busy probe ran too, unauthenticated.
            expect(argv.value.split("\n").includes(`http://127.0.0.1:${PORT}/`)).toBe(true)
            expect(argv.value.includes("H3-TEST-TOKEN")).toBe(false)
            expect(argv.value.split("\n").includes("--noproxy")).toBe(true)
            // The header still reached curl, through the fd-3 config.
            const cfg = magerie.fs.readFile(magerie.fs.join(dir, "cfg.txt"))
            expect(cfg.ok && cfg.value.includes('header = "Authorization: Bearer H3-TEST-TOKEN"')).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
        }
    })
})
