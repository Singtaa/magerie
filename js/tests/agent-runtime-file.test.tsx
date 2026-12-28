// H2 (docs/agent-access-research.md): the only place a shell outside Magerie
// could learn the agent server's URL was ~/.magerie/mcp.json: one file shared
// by every instance, never removed, overwritten by whichever started last, so
// a stale one pointed clients at a port anybody could take.
//
// Now each process publishes ~/.magerie/run/<pid>.info (flat key=value,
// 0600 in a 0700 dir): server on / off, the bound port and URL, and the
// bundle's bin dir. Files whose pid is dead are pruned, and mcp.json keeps no
// connection info. Everything here runs in scratch dirs; the user's real
// ~/.magerie is never touched.
//
// #857: on Windows a reader holding the file (the CLI, the golden-path
// harness, a virus scanner) makes the app's replace fail, whatever its share
// mode. The server=on publish was lost for good, so the CLI said the Agent
// Server was off and golden-path --crash never reached the Restore prompt.
// The app now retries until a write lands, and an empty <pid>.info.pending
// tells readers the file is behind meanwhile.

import { describe, describeIf, test, expect, afterEach } from "./framework"
import { TEST_PORTS } from "./ports"
import { AVAILABLE, WINDOWS, openShell, run, screen, stageScripts, waitReal, agentDirOf } from "./terminal-cli-harness"
import { retireDiscoveryConnectionInfo } from "../src/mcp/transport"
import { _setAgentAccessDirForTests } from "../src/mcp/testing"
import { isWindowsPlatform } from "../src/utils"

const POSIX = !isWindowsPlatform()
const PORT = TEST_PORTS.runtimeFile

interface McpTestSurface {
    startServer(port: number, handler: () => { status: number; contentType: string; body: string }): boolean
    stopServer(): void
    _setRuntimeDirForTests(dir: string): void
    _isProcessAliveForTests(pid: number): boolean
    otherInstanceOnPort(port: number): number
    getPid(): number
    _noteFocusedAtForTests(ms: number): void
}
const mcp = (): McpTestSurface => (magerie as unknown as { mcp: McpTestSurface }).mcp

function scratchDir(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-run-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

/** One runtime file, parsed; {} when it cannot be read. */
function fieldsOf(path: string): Record<string, string> {
    const read = magerie.fs.readFile(path)
    const fields: Record<string, string> = {}
    for (const line of (read.ok ? read.value : "").split("\n")) {
        const eq = line.indexOf("=")
        if (eq > 0) fields[line.slice(0, eq)] = line.slice(eq + 1)
    }
    return fields
}

/** The .info files in `dir`, parsed. */
function infoFiles(dir: string): Array<{ name: string; fields: Record<string, string> }> {
    const listed = magerie.fs.readDir(dir)
    if (!listed.ok) return []
    return listed.value.filter(e => e.name.endsWith(".info")).map(e => ({ name: e.name, fields: fieldsOf(e.path) }))
}

const notFound = () => ({ status: 404, contentType: "text/plain", body: "" })

describe("per-process runtime file (H2)", () => {
    afterEach(() => {
        mcp().stopServer()
        mcp()._setRuntimeDirForTests("")
    })

    test("published at once with the server off, then on with the bound URL, then off again", () => {
        const dir = magerie.fs.join(scratchDir("pub"), "run")
        mcp()._setRuntimeDirForTests(dir)
        const off = infoFiles(dir)
        expect(off.length).toBe(1)
        const pid = Number(off[0].fields.pid)
        expect(off[0].name).toBe(`${pid}.info`)
        expect(mcp()._isProcessAliveForTests(pid)).toBe(true)
        expect(off[0].fields.server).toBe("off")
        expect("url" in off[0].fields).toBe(false)
        expect((off[0].fields.bin ?? "").length > 0).toBe(true)
        if (POSIX) {
            const st = magerie.fs.stat(magerie.fs.join(dir, off[0].name))
            expect(st.ok ? st.value.mode : -1).toBe(0o600)
            const dst = magerie.fs.stat(dir)
            expect(dst.ok ? dst.value.mode : -1).toBe(0o700)
        }

        expect(mcp().startServer(PORT, () => ({ status: 404, contentType: "text/plain", body: "" }))).toBe(true)
        const on = infoFiles(dir)
        expect(on.length).toBe(1)
        expect(on[0].fields.server).toBe("on")
        expect(on[0].fields.port).toBe(String(PORT))
        // An address, never `localhost` (H1).
        expect(on[0].fields.url).toBe(`http://127.0.0.1:${PORT}/mcp`)
        expect(on[0].fields.started).toBe(off[0].fields.started)

        mcp().stopServer()
        const after = infoFiles(dir)
        expect(after[0].fields.server).toBe("off")
        expect("url" in after[0].fields).toBe(false)
    })

    // Agent plan item 24: several instances share ~/.magerie, so the file
    // names the app, and a window gaining focus stamps `focused` for the CLI
    // to prefer the instance used last.
    test("names the app and version; a focus stamps focused and keeps the server state", () => {
        const dir = magerie.fs.join(scratchDir("name"), "run")
        mcp()._noteFocusedAtForTests(0)  // a real focus earlier in the run would stamp it
        mcp()._setRuntimeDirForTests(dir)
        const first = infoFiles(dir)
        expect(first.length).toBe(1)
        expect(first[0].fields.pid).toBe(String(mcp().getPid()))
        expect(first[0].fields.app).toBe("Magerie")
        expect(first[0].fields.version).toBe(magerie.version)
        expect("focused" in first[0].fields).toBe(false)

        expect(mcp().startServer(PORT, () => ({ status: 404, contentType: "text/plain", body: "" }))).toBe(true)
        mcp()._noteFocusedAtForTests(1234567890123)
        const focused = infoFiles(dir)
        expect(focused[0].fields.focused).toBe("1234567890123")
        // A focus re-publish keeps what the server said.
        expect(focused[0].fields.server).toBe("on")
        expect(focused[0].fields.url).toBe(`http://127.0.0.1:${PORT}/mcp`)
        expect(focused[0].fields.started).toBe(first[0].fields.started)

        // A focus on a shell-only instance (A0, item 16) re-publishes that
        // state: server=off + shells=on, never a stray server=on.
        magerie.mcp.setAdvertised(false)
        try {
            expect(infoFiles(dir)[0].fields.shells).toBe("on")
            mcp()._noteFocusedAtForTests(1234567890555)
            const shellOnly = infoFiles(dir)[0].fields
            expect(shellOnly.focused).toBe("1234567890555")
            expect(shellOnly.server).toBe("off")
            expect(shellOnly.shells).toBe("on")
            expect("url" in shellOnly).toBe(false)
            expect("port" in shellOnly).toBe(false)
        } finally {
            magerie.mcp.setAdvertised(true)
        }

        // Focus never turns publishing on: with the file disabled, nothing appears.
        mcp()._setRuntimeDirForTests("")
        mcp()._noteFocusedAtForTests(1234567890999)
        expect(infoFiles(dir).length).toBe(0)
        mcp()._noteFocusedAtForTests(0)
    })

    test("a dead pid's file is pruned; other names and this process's file are left", () => {
        const dir = magerie.fs.join(scratchDir("prune"), "run")
        magerie.fs.mkdir(dir, true)
        const deadPid = 2147483646
        // Liveness gate: the pid really is dead, so the prune has a target.
        expect(mcp()._isProcessAliveForTests(deadPid)).toBe(false)
        magerie.fs.writeFile(magerie.fs.join(dir, `${deadPid}.info`), `pid=${deadPid}\nserver=on\nport=7896\n`)
        magerie.fs.writeFile(magerie.fs.join(dir, "notes.txt"), "not ours")
        mcp()._setRuntimeDirForTests(dir)
        const names = (() => {
            const l = magerie.fs.readDir(dir)
            return l.ok ? l.value.map(e => e.name).sort() : []
        })()
        expect(names.includes(`${deadPid}.info`)).toBe(false)
        expect(names.includes("notes.txt")).toBe(true)
        expect(infoFiles(dir).length).toBe(1)
    })

    test("a port's file is not 'your other Magerie' unless its pid is ours and a Magerie (A2)", () => {
        // A pid another account owns (EPERM / ACCESS_DENIED count as alive for
        // the prune) or one reused by an unrelated program must not read as the
        // user's own Magerie, or the row drops its rotate advice for exactly the
        // foreign holder.
        const dir = magerie.fs.join(scratchDir("other"), "run")
        magerie.fs.mkdir(dir, true)
        // Alive, not ours, not a Magerie: launchd (1) on POSIX, System (4) on Windows.
        const foreignPid = POSIX ? 1 : 4
        const deadPid = 2147483646
        expect(mcp()._isProcessAliveForTests(foreignPid)).toBe(true)
        expect(mcp()._isProcessAliveForTests(deadPid)).toBe(false)
        magerie.fs.writeFile(magerie.fs.join(dir, `${foreignPid}.info`), `pid=${foreignPid}\nserver=on\nport=7951\nurl=http://127.0.0.1:7951/mcp\n`)
        mcp()._setRuntimeDirForTests(dir)
        // Written after the publish-time prune, so the dead file stays.
        magerie.fs.writeFile(magerie.fs.join(dir, `${deadPid}.info`), `pid=${deadPid}\nserver=on\nport=7952\n`)
        try {
            expect(mcp().startServer(PORT, () => ({ status: 404, contentType: "text/plain", body: "" }))).toBe(true)
            expect(mcp().otherInstanceOnPort(7951)).toBe(0)   // alive, but another account's and not a Magerie
            expect(mcp().otherInstanceOnPort(7952)).toBe(0)   // dead pid
            expect(mcp().otherInstanceOnPort(PORT)).toBe(0)   // this process
            expect(mcp().otherInstanceOnPort(7953)).toBe(0)   // nobody
        } finally {
            mcp().stopServer()
            mcp()._setRuntimeDirForTests("")
        }
    })

    // #857, the deterministic half: the seam fails the server=on write the
    // way a held file does on Windows, on both platforms.
    test("a publish that fails is retried until it lands; a .pending marker says the file is behind meanwhile (#857)", async () => {
        const dir = magerie.fs.join(scratchDir("retry"), "run")
        mcp()._setRuntimeDirForTests(dir)
        const file = magerie.fs.join(dir, `${mcp().getPid()}.info`)
        const marker = `${file}.pending`
        expect(fieldsOf(file).server).toBe("off")
        expect(magerie.fs.exists(marker)).toBe(false)

        magerie.fs._interruptNextWriteForTests(`${mcp().getPid()}.info`, 0)
        expect(mcp().startServer(PORT, notFound)).toBe(true)
        // Liveness: the server=on write really failed.
        expect(magerie.fs._writeInterruptArmed()).toBe(false)
        expect(fieldsOf(file).server).toBe("off")
        expect(magerie.fs.exists(marker)).toBe(true)

        await waitReal("the retried server=on write", () => fieldsOf(file).server === "on", 5000)
        expect(fieldsOf(file).url).toBe(`http://127.0.0.1:${PORT}/mcp`)
        expect(magerie.fs.exists(marker)).toBe(false)
    })

    // An agent reads these before `magerie stop --discard`, so it knows what
    // it would throw away (headless slice 2).
    test("the board's document and whether it has unsaved changes are published as they change", () => {
        const dir = magerie.fs.join(scratchDir("doc"), "run")
        const docPath = magerie.fs.join(dir, "..", "board.mage")
        const document = magerie.document
        if (!document) throw new Error("magerie.document is missing")
        mcp()._setRuntimeDirForTests(dir)
        try {
            document.setFilePath(docPath)
            document.setDirty(false)
            const saved = infoFiles(dir)[0].fields
            expect(saved.document).toBe(docPath)
            expect(saved.dirty).toBe("no")
            document.setDirty(true)
            expect(infoFiles(dir)[0].fields.dirty).toBe("yes")
            document.setFilePath("")
            const untitled = infoFiles(dir)[0].fields
            expect(untitled.document).toBe("untitled")
            expect(untitled.dirty).toBe("yes")
            // The rest of the file stands.
            expect(untitled.pid).toBe(String(mcp().getPid()))
            expect(untitled.server).toBe("off")
        } finally {
            document.setDirty(false)
            document.setFilePath("")
        }
    })

    test("the board's name rides its window line, escaped, as it changes (named boards)", () => {
        const dir = magerie.fs.join(scratchDir("name"), "run")
        const document = magerie.document
        if (!document) throw new Error("magerie.document is missing")
        const windowLine = () => {
            const read = magerie.fs.readFile(magerie.fs.join(dir, `${mcp().getPid()}.info`))
            return (read.ok ? read.value : "").split("\n").find(l => l.startsWith("window=")) ?? ""
        }
        mcp()._setRuntimeDirForTests(dir)
        try {
            document.setName("Foobar")
            expect(/ board=Foobar document=/.test(windowLine())).toBe(true)
            // A space, a percent and a newline cannot break the line or the
            // field: %XX, which the router reads back.
            document.setName("Ogre 100%\nhead")
            expect(windowLine().includes(" board=Ogre%20100%25%0Ahead document=")).toBe(true)
            // No name: no field.
            document.setName("")
            expect(windowLine().includes("board=")).toBe(false)
            expect(windowLine().includes(" document=")).toBe(true)
        } finally {
            document.setName("")
            mcp()._setRuntimeDirForTests("")
        }
    })

    test("turning publishing off removes this process's file", () => {
        const dir = magerie.fs.join(scratchDir("rm"), "run")
        mcp()._setRuntimeDirForTests(dir)
        expect(infoFiles(dir).length).toBe(1)
        mcp()._setRuntimeDirForTests("")
        expect(infoFiles(dir).length).toBe(0)
    })
})

describe("mcp.json keeps no connection info (H2)", () => {
    afterEach(() => { _setAgentAccessDirForTests(null) })

    test("stale url / port / token fields are stripped; the registration memory stays", () => {
        const dir = magerie.fs.join(scratchDir("retire"), ".magerie")
        magerie.fs.mkdir(dir, true)
        const file = magerie.fs.join(dir, "mcp.json")
        magerie.fs.writeFile(file, JSON.stringify({
            port: 7911, url: "http://localhost:7911/mcp", token: "t", authorization: "Bearer t",
            protocol: "mcp", protocolVersion: "2025-11-25", transport: "streamable-http",
            registeredWith: { claudeCode: { port: 7896, host: "127.0.0.1", at: 1 } },
        }))
        _setAgentAccessDirForTests(dir)
        retireDiscoveryConnectionInfo()
        const read = magerie.fs.readFile(file)
        expect(read.ok).toBe(true)
        if (!read.ok) return
        const data = JSON.parse(read.value) as Record<string, unknown>
        expect(Object.keys(data)).toEqual(["registeredWith"])
    })

    test("a file holding only connection info is removed", () => {
        const dir = magerie.fs.join(scratchDir("retire2"), ".magerie")
        magerie.fs.mkdir(dir, true)
        const file = magerie.fs.join(dir, "mcp.json")
        magerie.fs.writeFile(file, JSON.stringify({ port: 7911, url: "http://localhost:7911/mcp", token: "t" }))
        _setAgentAccessDirForTests(dir)
        retireDiscoveryConnectionInfo()
        expect(magerie.fs.exists(file)).toBe(false)
    })
})

describeIf(AVAILABLE, "another Magerie of this user serving a port is found (A2)", () => {
    test("a same-user process whose executable is a Magerie counts; a same-user non-Magerie does not", { timeout: 60000 }, async () => {
        const dir = magerie.fs.join(scratchDir("own"), "run")
        magerie.fs.mkdir(dir, true)
        const bin = scratchDir("fakebin")
        const id = magerie.terminal.createSession(200, 24)
        let fakePid = 0
        let plainPid = 0
        try {
            await openShell(id)
            // Two long-lived children of this user: one whose executable path
            // names Magerie (a renamed copy of a harmless program; macOS kills a
            // relocated platform binary under its old signature, so it is
            // re-signed ad hoc), one not.
            //
            // On macOS `$!` is the forked child, alive before it has exec'd:
            // until then its executable is still the shell, so a lookup that
            // reads the pid at once misses it (#721, #730: `Expected 0 to be
            // <pid>` with the alive checks passing). The shell waits, up to
            // 5 s, until ps names the fake's executable, and says whether it
            // did. On Windows Start-Process returns a created process, image
            // and all, so there is nothing to wait for.
            await run(id, WINDOWS
                ? `Copy-Item "$env:SystemRoot\\System32\\PING.EXE" "${bin}\\Magerie-fake.exe"; $a = Start-Process "${bin}\\Magerie-fake.exe" -ArgumentList '-n 60 127.0.0.1' -PassThru -WindowStyle Hidden; $b = Start-Process PING.EXE -ArgumentList '-n 60 127.0.0.1' -PassThru -WindowStyle Hidden; "pids=$($a.Id),$($b.Id)"`
                : `cp /bin/sleep "${bin}/Magerie-fake"; codesign --force -s - "${bin}/Magerie-fake" 2>/dev/null; "${bin}/Magerie-fake" 60 & A=$!; sleep 60 & B=$!; n=0; until ps -o comm= -p $A | grep -q Magerie-fake || [ $n -ge 500 ]; do sleep 0.01; n=$((n+1)); done; ps -o comm= -p $A | grep -q Magerie-fake && E=yes || E=no; echo "pids=$A,$B exec=$E"`,
            /pids=\d+,\d+/, "spawned pids")
            const m = /pids=(\d+),(\d+)/.exec(screen(id))!
            fakePid = Number(m[1])
            plainPid = Number(m[2])
            if (!WINDOWS) expect(/pids=\d+,\d+ exec=(\w+)/.exec(screen(id))?.[1]).toBe("yes")   // the fake is running as Magerie-fake
            expect(mcp()._isProcessAliveForTests(fakePid)).toBe(true)
            expect(mcp()._isProcessAliveForTests(plainPid)).toBe(true)
            magerie.fs.writeFile(magerie.fs.join(dir, `${fakePid}.info`), `pid=${fakePid}\nserver=on\nport=7954\n`)
            magerie.fs.writeFile(magerie.fs.join(dir, `${plainPid}.info`), `pid=${plainPid}\nserver=on\nport=7955\n`)
            mcp()._setRuntimeDirForTests(dir)
            expect(mcp().otherInstanceOnPort(7954)).toBe(fakePid)   // ours, and a Magerie
            expect(mcp().otherInstanceOnPort(7955)).toBe(0)         // ours, not a Magerie
            magerie.fs.writeFile(magerie.fs.join(dir, `${fakePid}.info`), `pid=${fakePid}\nserver=off\n`)
            expect(mcp().otherInstanceOnPort(7954)).toBe(0)         // a Magerie, but its server is off
        } finally {
            mcp()._setRuntimeDirForTests("")
            if (fakePid && plainPid) {
                await run(id, WINDOWS ? `Stop-Process -Id ${fakePid},${plainPid} -Force; "killed"` : `kill ${fakePid} ${plainPid}; echo killed`, /killed/, "cleanup")
            }
            magerie.terminal.killSession(id)
        }
    })
})

/** `magerie board` from a Terminal-node shell, its own app named by `pid`
 *  (0: outside one, so the CLI discovers), HOME at `home`. Prints `<tag>=<rc>`. */
function boardCmd(cli: string, home: string, tag: string, pid: number): string {
    return WINDOWS
        ? `Remove-Item Env:MAGERIE_MCP_URL,Env:MAGERIE_MCP_HELPER,Env:MAGERIE_MCP_PID -ErrorAction SilentlyContinue; ${pid ? `$env:MAGERIE_MCP_PID='${pid}'; ` : ""}$env:USERPROFILE='${home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; & '${cli}' board; echo "${tag}=$LASTEXITCODE"`
        : `env -u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID ${pid ? `MAGERIE_MCP_PID=${pid} ` : ""}HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} ${cli} board; echo ${tag}=$?`
}

const BEHIND = "could not update its runtime file"
const count = (text: string, needle: string) => text.split(needle).length - 1

describeIf(AVAILABLE, "the CLI tells a runtime file that is behind from a server that is off (#857)", () => {
    test("server=off with a .pending marker: out of date, try again; without one: the Agent Server is off", { timeout: 120000 }, async () => {
        const home = scratchDir("behind")
        const dir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        magerie.fs.mkdir(dir, true)
        const pid = mcp().getPid()
        const file = magerie.fs.join(dir, `${pid}.info`)
        // This process's pid: a live Magerie, as the CLI checks.
        magerie.fs.writeFile(file, `pid=${pid}\napp=Magerie\nstarted=1\nserver=off\n`)
        magerie.fs.writeFile(`${file}.pending`, "")
        const scripts = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const cli = magerie.fs.join(scripts, WINDOWS ? "magerie.cmd" : "magerie")
        const id = magerie.terminal.createSession(220, 40)
        try {
            await openShell(id)
            // Its own app by pid (a Terminal node), then by discovery (any shell).
            await run(id, boardCmd(cli, home, "bown", pid), /(^|\n)bown=\d+/m, "own app, behind")
            await run(id, boardCmd(cli, home, "bdisc", 0), /(^|\n)bdisc=\d+/m, "discovery, behind")
            expect(/(^|\n)bown=3( |$)/m.test(screen(id))).toBe(true)
            expect(/(^|\n)bdisc=3( |$)/m.test(screen(id))).toBe(true)
            expect(count(screen(id), BEHIND)).toBe(2)
            expect(screen(id).includes("Agent Server is off")).toBe(false)

            // The marker is what the CLI went by: without it, the same file
            // reads as a server that is off.
            magerie.fs.delete(`${file}.pending`)
            await run(id, boardCmd(cli, home, "boff", pid), /(^|\n)boff=\d+/m, "own app, off")
            expect(/(^|\n)boff=3( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("Agent Server is off")).toBe(true)
            expect(count(screen(id), BEHIND)).toBe(2)
        } finally {
            magerie.terminal.killSession(id)
        }
    })
})

// #857 as it happened: another process holds the file across the server's
// publish. Windows only: a POSIX rename replaces a file whatever holds it.
describeIf(AVAILABLE && WINDOWS, "a reader holding the runtime file while the server binds (#857)", () => {
    afterEach(() => {
        mcp().stopServer()
        mcp()._setRuntimeDirForTests("")
    })

    test("held: still server=off, the marker, the CLI says it is behind; let go: server=on lands", { timeout: 120000 }, async () => {
        const port = TEST_PORTS.runtimeFileHeld
        const home = scratchDir("held")
        const dir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        const pid = mcp().getPid()
        const file = magerie.fs.join(dir, `${pid}.info`)
        const scripts = stageScripts(["magerie.cmd", "magerie-launcher.ps1"])
        const cli = magerie.fs.join(scripts, "magerie.cmd")
        const id = magerie.terminal.createSession(220, 40)
        try {
            await openShell(id)
            // As Get-Content opens it (the CLI), then as Node / libuv do (the
            // harness): a probe saw both block the replace.
            for (const [n, share] of [[1, "ReadWrite"], [2, "ReadWrite, Delete"]] as const) {
                mcp()._setRuntimeDirForTests(dir)
                expect(fieldsOf(file).server).toBe("off")
                await run(id, `Clear-Host; $h = [System.IO.File]::Open('${file}', 'Open', 'Read', '${share}'); "held${n}=$($h.CanRead)"`,
                    new RegExp(`(^|\\n)held${n}=True`, "m"), `holder ${n} open`)

                expect(mcp().startServer(port, notFound)).toBe(true)
                // The holder blocked the server=on write.
                expect(fieldsOf(file).server).toBe("off")
                expect(magerie.fs.exists(`${file}.pending`)).toBe(true)
                // A reader can tell: the CLI says the file is behind, not that
                // the server is off. Its retries meanwhile fail too.
                await run(id, boardCmd(cli, home, `hown${n}`, pid), new RegExp(`(^|\\n)hown${n}=\\d+`, "m"), `cli while held ${n}`)
                expect(new RegExp(`(^|\\n)hown${n}=3( |$)`, "m").test(screen(id))).toBe(true)
                expect(screen(id).includes(BEHIND)).toBe(true)
                expect(fieldsOf(file).server).toBe("off")

                await run(id, `$h.Close(); "released${n}=1"`, new RegExp(`(^|\\n)released${n}=1`, "m"), `holder ${n} closed`)
                await waitReal(`server=on once holder ${n} let go`, () => fieldsOf(file).server === "on", 15000)
                expect(fieldsOf(file).url).toBe(`http://127.0.0.1:${port}/mcp`)
                expect(magerie.fs.exists(`${file}.pending`)).toBe(false)
                mcp().stopServer()
                mcp()._setRuntimeDirForTests("")
            }
        } finally {
            magerie.terminal.killSession(id)
        }
    })
}, { platformGated: !WINDOWS })
