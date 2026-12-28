// Terminal board control (#618): the PTY environment of a Magerie shell
// carries the bound MCP endpoint, the bundle's bin dir is first on PATH (the
// `magerie` launcher), and the engine's banner says whether control is live. The
// server is started through the NATIVE binding (magerie.mcp.startServer),
// exactly the path production takes, and deliberately not through the JS
// transport, which writes the user's real ~/.magerie files.

import React from "react"
import { describeIf, test, expect, mountTestHarness, pressKey, getTestShell } from "./framework"
import { TEST_PORTS } from "./ports"
import { View } from "../src/magerie-react"
import { shell, hasPrompt, BANNER_PREFIX } from "./terminal-shell"
import { writeExec } from "./terminal-cli-harness"
import { isWindowsPlatform } from "../src/utils"

const AVAILABLE =
    typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()
const WINDOWS = isWindowsPlatform()

interface McpSurface {
    startServer(port: number, handler: (req: { method: string; path: string; body: string; contentType: string }) =>
        { status: number; contentType: string; body: string }): boolean
    stopServer(): void
}
const mcpOf = (): McpSurface | undefined => (magerie as unknown as { mcp?: McpSurface }).mcp

const PORT = TEST_PORTS.boardControl

async function waitReal(label: string, cond: () => boolean, timeoutMs: number) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        if (cond()) return
        await new Promise<void>((r) => setTimeout(() => r(), 30))
    }
    throw new Error(`terminal board control: timed out waiting for ${label} after ${timeoutMs}ms`)
}

function typeString(s: string) {
    for (const ch of s) pressKey(ch, ch)
}

function screen(id: string): string {
    return magerie.terminal.debugGetScreenText(id) ?? ""
}

async function openShell(id: string) {
    mountTestHarness(
        <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
        </View>
    )
    await waitReal("shell prompt", () => hasPrompt(screen(id)), 10000)
    magerie.setFocusByTestId("term")
    expect(magerie.getFocusedTestId()).toBe("term")
}

async function run(id: string, command: string, expectOut: RegExp, label: string) {
    typeString(command)
    pressKey("Enter", "Enter")
    await waitReal(label, () => expectOut.test(screen(id)), 10000)
}

describeIf(AVAILABLE, "terminal board control (#618)", () => {
    test("server up: banner + endpoint in env + magerie on PATH", { timeout: 60000 }, async () => {
        const mcp = mcpOf()
        expect(mcp !== undefined).toBe(true)
        const started = mcp!.startServer(PORT, () => ({ status: 404, contentType: "text/plain", body: "" }))
        expect(started).toBe(true)
        // Wide grid: dev bundle paths run past 110 columns and a wrapped
        // value would split the tokens the assertions below look for.
        const id = magerie.terminal.createSession(220, 24)
        expect(id).not.toBe("")
        try {
            // Banner lands before the prompt (injected as output, one line).
            await waitReal("ready banner", () => screen(id).includes(`${BANNER_PREFIX} ready`), 5000)
            // Agent plan item 4: the banner points at `magerie help` (one story for every door).
            expect(screen(id).includes("magerie help")).toBe(true)
            await openShell(id)

            // The echoed command shows the variable NAME; only expansion
            // produces the URL token with the port the native server bound.
            await run(id, shell.echoMcpUrl,
                new RegExp(`(^|\\n)http://127\\.0\\.0\\.1:${PORT}/mcp( |$)`, "m"), "MAGERIE_MCP_URL echo")
            // MAGERIE_TERMINAL_ID = the engine session id: the machine-checkable
            // "which Magerie shell am I in" signal (TERM_PROGRAM says "Magerie").
            await run(id, shell.echoTerminalId,
                new RegExp(`(^|\\n)${id}( |$)`, "m"), "MAGERIE_TERMINAL_ID echo")

            // PATH prepend: `magerie` resolves inside the bundle (not the user's
            // PATH), so every shell has it without touching any profile. On
            // Windows that is magerie.cmd via PATHEXT (P3).
            await run(id, shell.whichMagerie, shell.whichMageriePattern, "magerie on PATH")
            // The launcher sees the same environment.
            await run(id, "magerie env", shell.magerieEnvHelperPattern, "magerie env")
            // The usage is longer than the grid; assert its LAST paragraph.
            await run(id, "magerie help", /Every graph_action step is one undo step/, "magerie help")
            // Unknown agents fail loudly, with the generic escape hatch.
            await run(id, shell.magerieUnknownAgent, /(^|\n)rc=2( |$)/m, "magerie unknown agent exit code")
            // The board CLI reaches the server through the helper-authenticated
            // /cli POST: this suite's stub server answers 404 to everything, and
            // the launcher maps any non-200/422 status to exit 1 (never 0, never
            // the 2 of a usage error). Exercises the auth helper and the HTTP
            // relay on every platform without a real board.
            await run(id, shell.magerieBoardRc, /(^|\n)rc=1( |$)/m, "magerie board reaches the server")
            // A usage error never touches the network: exit 2.
            await run(id, shell.magerieCallNoToolRc, /(^|\n)rc=2( |$)/m, "magerie call without a tool")
        } finally {
            magerie.terminal.killSession(id)
            mcp!.stopServer()
        }
    })

    test("server down: banner says unavailable and the env is absent", { timeout: 40000 }, async () => {
        mcpOf()?.stopServer()
        const id = magerie.terminal.createSession(100, 20)
        expect(id).not.toBe("")
        try {
            await waitReal("off banner", () => screen(id).includes(`${BANNER_PREFIX} unavailable`), 5000)
            await openShell(id)
            await run(id, shell.echoMcpUrlBracketed, /(^|\n)\[\]( |$)/m, "empty MAGERIE_MCP_URL")
        } finally {
            magerie.terminal.killSession(id)
        }
    })
})

// #1444: a shell's own start files ran after the app set PATH, so an rc file
// that put another `magerie` first (an old install, the agent shim in
// ~/.local/bin) won in a Terminal node. Now the bundle's start files run the
// user's, then put Resources/bin first again (assets/terminal/shell). Each row
// gives the shell start files of its own, through a scratch HOME or ZDOTDIR
// (the test-only _shellForTests), whose rc puts a fake `magerie` first. A
// session no row configures starts the framework's scratch shell
// (framework/shell-isolation.ts), so the real ~/.zshrc is never read.
describeIf(AVAILABLE && !WINDOWS, "terminal board control: the bundle's magerie wins over the rc files' (#1444)", () => {
    interface Fixture { root: string; fake: string; home: string; zdot: string }

    function fixture(): Fixture {
        const fs = magerie.fs
        const root = fs.join(fs.tempDir, `magerie-1444-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        const fake = fs.join(root, "fakebin")
        const home = fs.join(root, "home")
        const zdot = fs.join(root, "zdot")
        for (const dir of [fake, home, zdot]) fs.mkdir(dir, true)
        writeExec(fs.join(fake, "magerie"), "#!/bin/sh\necho the-fake-magerie\n")
        writeExec(fs.join(fake, "claude"), "#!/bin/sh\necho the-fake-claude\n")
        // Each start file leaves a mark; the rc one fronts the fake.
        // `tag` tells HOME's files from ZDOTDIR's.
        const zsh = (dir: string, tag: string) => {
            fs.writeFile(fs.join(dir, ".zshenv"), `export M1444_ENV=${tag}e\n`)
            fs.writeFile(fs.join(dir, ".zprofile"), `export M1444_PROFILE=${tag}p\n`)
            fs.writeFile(fs.join(dir, ".zshrc"), `export PATH="${fake}:$PATH"\nexport M1444_RC=${tag}r\nPS1='1444%# '\n`)
            fs.writeFile(fs.join(dir, ".zlogin"), `export M1444_LOGIN=${tag}l\n`)
        }
        zsh(home, "h")
        zsh(zdot, "z")
        fs.writeFile(fs.join(home, ".bash_profile"), `export PATH="${fake}:$PATH"\nexport M1444_RC=hr\nPS1='1444$ '\n`)
        return { root, fake, home, zdot }
    }

    async function withShell(shellPath: string, env: string[], body: (id: string) => Promise<void>) {
        const mcp = mcpOf()
        expect(mcp !== undefined).toBe(true)
        expect(mcp!.startServer(PORT, () => ({ status: 404, contentType: "text/plain", body: "" }))).toBe(true)
        expect(magerie.terminal._shellForTests!(shellPath, env)).toBe(true)
        const id = magerie.terminal.createSession(220, 30)
        try {
            expect(id).not.toBe("")
            await waitReal("ready banner", () => screen(id).includes(`${BANNER_PREFIX} ready`), 5000)
            await openShell(id)
            await body(id)
        } finally {
            magerie.terminal._shellForTests!("", [])
            magerie.terminal.killSession(id)
            mcp!.stopServer()
        }
    }

    async function bundleWins(id: string, f: Fixture) {
        await run(id, shell.whichMagerie, shell.whichMageriePattern, "the bundle's magerie first")
        expect(screen(id).includes(`${f.fake}/magerie`)).toBe(false)
        // The plain claude shim (bin/agents) is fronted with it.
        await run(id, "echo claude=$(command -v claude)", /(^|\n)claude=\S*( |$)/m, "the bundle's claude shim first")
        expect(/(^|\n)claude=\S+\/Resources\/bin\/agents\/claude( |$)/m.test(screen(id))).toBe(true)
        // The user's PATH entry is still there, behind the bundle's bin.
        await run(id, `case ":$PATH:" in *":${f.fake}:"*) echo fake-kept=yes;; *) echo fake-kept=no;; esac`,
            /(^|\n)fake-kept=(yes|no)( |$)/m, "the rc's PATH entry")
        expect(/(^|\n)fake-kept=yes( |$)/m.test(screen(id))).toBe(true)
        await run(id, "echo wrap=${MAGERIE_SHELL_BIN:-gone}", /(^|\n)wrap=\S+( |$)/m, "the wrapper's variable cleared")
        expect(/(^|\n)wrap=gone( |$)/m.test(screen(id))).toBe(true)
    }

    test("zsh, the user's files in HOME (no ZDOTDIR): each runs, then the bundle's bin is first", { timeout: 60000 }, async () => {
        const f = fixture()
        await withShell("/bin/zsh", [`HOME=${f.home}`, "ZDOTDIR"], async (id) => {
            await run(id, "echo marks=$M1444_ENV$M1444_PROFILE$M1444_RC$M1444_LOGIN zd=${ZDOTDIR:-unset}",
                /(^|\n)marks=\S* zd=\S+( |$)/m, "the start files' marks")
            expect(screen(id)).toMatch(/(^|\n)marks=hehphrhl zd=unset( |$)/m)
            await bundleWins(id, f)
            // macOS's /etc/zshrc set HISTFILE while ZDOTDIR was the bundle's: it is the user's again.
            await run(id, "echo hist=$HISTFILE", /(^|\n)hist=\S*( |$)/m, "HISTFILE")
            expect(screen(id).includes("Resources/shell")).toBe(false)
        })
    })

    test("zsh with the user's own ZDOTDIR: their files run, and ZDOTDIR is theirs after", { timeout: 60000 }, async () => {
        const f = fixture()
        await withShell("/bin/zsh", [`HOME=${f.home}`, `ZDOTDIR=${f.zdot}`], async (id) => {
            // ZDOTDIR's files, not HOME's.
            await run(id, "echo marks=$M1444_ENV$M1444_PROFILE$M1444_RC$M1444_LOGIN zd=${ZDOTDIR:-unset}",
                /(^|\n)marks=\S* zd=\S+( |$)/m, "the start files' marks")
            expect(screen(id).includes(`marks=zezpzrzl zd=${f.zdot}`)).toBe(true)
            await bundleWins(id, f)
            await run(id, "echo hist=$HISTFILE", /(^|\n)hist=\S*( |$)/m, "HISTFILE")
            expect(screen(id).includes("Resources/shell")).toBe(false)
        })
    })

    // A start file that fails partway (an unknown command, then a non-zero
    // return) still leaves a working shell with the bundle's bin first.
    function failingRc(f: Fixture): void {
        const body = (prompt: string) => `no-such-command-1444\nexport PATH="${f.fake}:$PATH"\nexport M1444_RC=failed\nPS1='${prompt}'\nfalse\nreturn 1\necho never\n`
        magerie.fs.writeFile(magerie.fs.join(f.home, ".zshrc"), body("1444%# "))
        magerie.fs.writeFile(magerie.fs.join(f.home, ".bash_profile"), body("1444$ "))
    }

    test("zsh, a user .zshrc that fails partway: the shell comes up, the bundle's bin is first", { timeout: 60000 }, async () => {
        const f = fixture()
        failingRc(f)
        await withShell("/bin/zsh", [`HOME=${f.home}`, "ZDOTDIR"], async (id) => {
            await run(id, "echo marks=$M1444_RC", /(^|\n)marks=\S*( |$)/m, "the rc's mark")
            expect(screen(id)).toMatch(/(^|\n)marks=failed( |$)/m)
            expect(/(^|\n)never( |$)/m.test(screen(id))).toBe(false)
            await bundleWins(id, f)
        })
    })

    test("bash, a user .bash_profile that fails partway: the shell comes up, the bundle's bin is first", { timeout: 60000 }, async () => {
        const f = fixture()
        failingRc(f)
        await withShell("/bin/bash", [`HOME=${f.home}`], async (id) => {
            await run(id, "echo marks=$M1444_RC", /(^|\n)marks=\S*( |$)/m, "the profile's mark")
            expect(screen(id)).toMatch(/(^|\n)marks=failed( |$)/m)
            await bundleWins(id, f)
        })
    })

    test("a session no test configures starts the scratch shell: its HOME, not the person's", { timeout: 60000 }, async () => {
        const scratch = getTestShell()
        expect(scratch !== null).toBe(true)
        await withShell("", [], async (id) => {
            await run(id, "echo home=$HOME shell=$0", /(^|\n)home=\S+ shell=\S+( |$)/m, "HOME and the shell")
            expect(screen(id).includes(`home=${scratch!.home} `)).toBe(true)
            expect(screen(id)).toMatch(/(^|\n)home=\S+ shell=-?zsh( |$)/m)
            await run(id, shell.whichMagerie, shell.whichMageriePattern, "the bundle's magerie first")
        })
    })

    test("bash: the login files run, then the bundle's bin is first", { timeout: 60000 }, async () => {
        const f = fixture()
        await withShell("/bin/bash", [`HOME=${f.home}`], async (id) => {
            await run(id, "echo marks=$M1444_RC", /(^|\n)marks=\S*( |$)/m, "the profile's mark")
            expect(screen(id)).toMatch(/(^|\n)marks=hr( |$)/m)
            await bundleWins(id, f)
        })
    })
}, { platformGated: WINDOWS })

// #1444 on Windows: PowerShell runs the user's $PROFILE, then the app's
// startup command, which puts the bundle's bin first again. Each PowerShell
// here runs with -NoProfile, dot-sources a scratch profile that fronts a fake
// magerie.cmd, then runs the app's own startup command (_commandLineForTests),
// with PATH and MAGERIE_SHELL_BIN as ConPty's BuildEnvironment sets them. The
// real $PROFILE is never read or touched.
const CHECK_1444 = [
    "param([string]$Root)",
    "# As BuildEnvironment: the bundle's bin\\agents and bin first on PATH, bin named in MAGERIE_SHELL_BIN.",
    "$bin = Split-Path $env:MAGERIE_MCP_HELPER",
    "$env:PATH = $bin + '\\agents;' + $bin + ';' + (($env:PATH -split ';' | Where-Object { $_ -and $_ -ne $bin -and $_ -ne ($bin + '\\agents') }) -join ';')",
    "$env:MAGERIE_SHELL_BIN = $bin",
    "$env:M1444_BIN = $bin",
    "$env:M1444_FAKE = Join-Path $Root 'fakebin'",
    "$out = Join-Path $Root 'out.txt'",
    "$command = Get-Content -Raw (Join-Path $Root 'command.txt')",
    "$check = '; ''source='' + (Get-Command magerie).Source; ''claude='' + (Get-Command claude).Source; ' +",
    "    '''agentsFirst='' + (($env:PATH -split '';'')[0] -eq ($env:M1444_BIN + ''\\agents'')); ''binFirst='' + (($env:PATH -split '';'')[1] -eq $env:M1444_BIN); ' +",
    "    '''fakeKept='' + (($env:PATH -split '';'') -contains $env:M1444_FAKE); ''shellBin=['' + $env:MAGERIE_SHELL_BIN + '']'''",
    "$shells = @((Get-Command pwsh -ErrorAction SilentlyContinue).Source, (Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'))",
    "foreach ($shell in $shells) {",
    "    if (-not $shell -or -not (Test-Path $shell)) { continue }",
    "    $name = [IO.Path]::GetFileNameWithoutExtension($shell)",
    "    $lines = & $shell -NoLogo -NoProfile -Command (\". '\" + (Join-Path $Root 'profile.ps1') + \"'; \" + $command + $check)",
    "    foreach ($line in $lines) { \"$name $line\" | Out-File -Append -Encoding utf8 $out }",
    "}",
    "'done' | Out-File -Append -Encoding utf8 $out",
].join("\r\n") + "\r\n"

describeIf(AVAILABLE && WINDOWS, "terminal board control: the bundle's magerie wins over a PowerShell profile's (#1444)", () => {
    test("pwsh and Windows PowerShell: the profile runs, then the bundle's bin is first", { timeout: 90000 }, async () => {
        const fs = magerie.fs
        const root = fs.join(fs.tempDir, `magerie-1444-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        const fake = fs.join(root, "fakebin")
        fs.mkdir(fake, true)
        fs.writeFile(fs.join(fake, "magerie.cmd"), "@echo the-fake-magerie\r\n")
        fs.writeFile(fs.join(fake, "claude.cmd"), "@echo the-fake-claude\r\n")
        fs.writeFile(fs.join(root, "profile.ps1"), `$env:PATH = '${fake};' + $env:PATH\r\n`)
        const command = magerie.terminal._commandLineForTests!(true)
        expect(command.includes("$env:MAGERIE_SHELL_BIN")).toBe(true)
        fs.writeFile(fs.join(root, "command.txt"), command)
        fs.writeFile(fs.join(root, "check.ps1"), CHECK_1444)
        const outFile = fs.join(root, "out.txt")
        const out = () => {
            const r = fs.readFile(outFile)
            return r.ok ? r.value : ""
        }

        const mcp = mcpOf()
        expect(mcp !== undefined).toBe(true)
        expect(mcp!.startServer(PORT, () => ({ status: 404, contentType: "text/plain", body: "" }))).toBe(true)
        const id = magerie.terminal.createSession(220, 30)
        try {
            expect(id).not.toBe("")
            await waitReal("ready banner", () => screen(id).includes(`${BANNER_PREFIX} ready`), 5000)
            await openShell(id)
            typeString(`& (Get-Process -Id $PID).Path -NoProfile -File '${fs.join(root, "check.ps1")}' '${root}'`)
            pressKey("Enter", "Enter")
            await waitReal("the check's shells", () => /(^|\n)done\s*$/.test(out()), 60000)
        } finally {
            magerie.terminal.killSession(id)
            mcp!.stopServer()
        }

        const lines = out().split(/\r?\n/)
        const ran = ["pwsh", "powershell"].filter((name) => lines.some((l) => l.startsWith(`${name} source=`)))
        // Windows PowerShell is always there; pwsh where installed.
        expect(ran.includes("powershell")).toBe(true)
        for (const name of ran) {
            const value = (key: string) => (lines.find((l) => l.startsWith(`${name} ${key}=`)) ?? "").slice(name.length + key.length + 2)
            expect(`${name}: ${value("source")}`).toMatch(/\\Resources\\bin\\magerie\.cmd$/i)
            expect(value("source").includes("fakebin")).toBe(false)
            // bin\agents (the plain claude / codex shims) first, then bin.
            expect(`${name} agentsFirst=${value("agentsFirst")}`).toBe(`${name} agentsFirst=True`)
            expect(`${name} binFirst=${value("binFirst")}`).toBe(`${name} binFirst=True`)
            expect(`${name}: ${value("claude")}`).toMatch(/\\Resources\\bin\\agents\\claude\.cmd$/i)
            // The profile's PATH entry is still there, behind the bundle's bin.
            expect(`${name} fakeKept=${value("fakeKept")}`).toBe(`${name} fakeKept=True`)
            expect(`${name} shellBin=${value("shellBin")}`).toBe(`${name} shellBin=[]`)
        }
    })
}, { platformGated: !WINDOWS })
