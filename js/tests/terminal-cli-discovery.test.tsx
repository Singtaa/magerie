// D2 (docs/agent-access-research.md): the `magerie` CLI in the user's own
// terminal, outside any Terminal node. Measured before this: the shipped CLI
// failed its first command with "no Magerie board attached to this shell.
// Open a Terminal node...", and one cold agent in three took that literally
// and gave up; a discovery fallback took the same task to 3 of 3.
//
// Review shaped it: discovery reads the per-process runtime files
// (never the shared mcp.json), skips a dead pid, takes the auth helper from
// the RUNNING app's bundle (so a symlink onto PATH cannot mislead it, H4), and
// says which of three things is wrong (M6): not running, Agent Server off,
// not answering.
//
// Real parts end to end: the app's own runtime-file writer, the repo's CLI,
// the bundle's auth helper, a scratch HOME holding a test token.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, agentDirOf } from "./terminal-cli-harness"

const PORT = TEST_PORTS.cliDiscovery
const TOKEN = "d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2"

function scratchHome(): string {
    const home = magerie.fs.join(magerie.fs.tempDir, `magerie-d2-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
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

/** `magerie board` as a shell OUTSIDE a Terminal node would run it: no
 *  Terminal-node variables, HOME at the scratch dir. Prints `<tag>=<rc>`. */
function boardCmd(cli: string, home: string, tag: string): string {
    return WINDOWS
        ? `Remove-Item Env:MAGERIE_MCP_URL,Env:MAGERIE_MCP_HELPER -ErrorAction SilentlyContinue; $env:USERPROFILE='${home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; & '${cli}' board; echo "${tag}=$LASTEXITCODE"`
        : `env -u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} ${cli} board; echo ${tag}=$?`
}

describeIf(AVAILABLE, "magerie CLI finds the running app outside a Terminal node (D2)", () => {
    test("server off, on, unreachable, gone: the right answer each time", { timeout: 120000 }, async () => {
        const mcp = mcpOf()!
        const home = scratchHome()
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        const seen: string[] = []
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)

            // 1. Magerie runs, its Agent Server is off: exit 3, names the switch.
            mcp._setRuntimeDirForTests(runDir)
            const off = ownEntry(runDir)
            expect(off.server).toBe("off")
            await run(id, boardCmd(cli, home, "d2off"), /(^|\n)d2off=\d+/m, "server off")
            expect(/(^|\n)d2off=3( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("Agent Server is off")).toBe(true)

            // 2. Server on: the call reaches it, with the token the bundle's
            //    helper read from this HOME.
            expect(mcp.startServer(PORT, (req) => {
                if (req.path.startsWith("/cli")) seen.push(req.authorization ?? "")
                return { status: 200, contentType: "text/plain", body: "D2-BOARD" }
            })).toBe(true)
            expect(ownEntry(runDir).server).toBe("on")
            await run(id, boardCmd(cli, home, "d2on"), /(^|\n)d2on=\d+/m, "server on")
            expect(/(^|\n)d2on=0( |$)/m.test(screen(id))).toBe(true)
            expect(seen).toEqual([`Bearer ${TOKEN}`])

            // 3. POSIX: through a symlink onto another dir, as a PATH install
            //    would put it (H4): the helper still comes from the app.
            if (!WINDOWS) {
                const linkDir = magerie.fs.join(home, "linkbin")
                magerie.fs.mkdir(linkDir, true)
                await run(id, `ln -s ${cli} ${linkDir}/magerie; echo d2ln=$?`, /(^|\n)d2ln=0/m, "symlink")
                await run(id, boardCmd(`${linkDir}/magerie`, home, "d2link"), /(^|\n)d2link=\d+/m, "via symlink")
                expect(/(^|\n)d2link=0( |$)/m.test(screen(id))).toBe(true)
                expect(seen).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`])
            }

            // 4. The newest live entry names a port nothing answers on.
            const stale = magerie.fs.join(runDir, "stale.info")
            magerie.fs.writeFile(stale, [
                `pid=${off.pid}`, "started=99999999999999", "server=on", "port=9",
                "url=http://127.0.0.1:9/mcp", `bin=${off.bin}`, "",
            ].join("\n"))
            await run(id, boardCmd(cli, home, "d2dead"), /(^|\n)d2dead=\d+/m, "unreachable")
            expect(/(^|\n)d2dead=3( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("did not answer")).toBe(true)

            // 4b. Two windows, say a dev build beside the real one (item
            //     24): a read with no --target goes to the frontmost, the
            //     window focused last, not the one started last.
            mcp._noteFocusedAtForTests(100000000000000)
            expect(ownEntry(runDir).focused).toBe("100000000000000")
            await run(id, boardCmd(cli, home, "d2focus"), /(^|\n)d2focus=\d+/m, "focused wins")
            expect(/(^|\n)d2focus=0( |$)/m.test(screen(id))).toBe(true)
            expect(seen.length).toBe(WINDOWS ? 2 : 3)
            mcp._noteFocusedAtForTests(0)
            magerie.fs.delete(stale)

            // 5. Magerie gone: only a crashed instance's file is left.
            mcp.stopServer()
            mcp._setRuntimeDirForTests("")
            magerie.fs.mkdir(runDir, true)
            magerie.fs.writeFile(magerie.fs.join(runDir, "2147483646.info"),
                "pid=2147483646\nserver=on\nport=7896\nurl=http://127.0.0.1:7896/mcp\n")
            await run(id, boardCmd(cli, home, "d2gone"), /(^|\n)d2gone=\d+/m, "not running")
            expect(/(^|\n)d2gone=3( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("Magerie is not running")).toBe(true)
            expect(seen.length).toBe(WINDOWS ? 2 : 3)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
            mcp._noteFocusedAtForTests(0)
            mcp._setRuntimeDirForTests("")
        }
    })
})
