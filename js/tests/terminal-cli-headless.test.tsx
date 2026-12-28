// The CLI's rules for a headless Magerie (docs/design/headless.md section 5),
// on both launchers: the sh script and its Windows twin magerie-launcher.ps1
// (rung 1w, 3d-pipeline.md 11.1). A headless board is an agent's own: a bare
// command reaches it only when it is the only Magerie running, a person's
// window always wins over it, two of them need a name, and -i (or
// MAGERIE_INSTANCE) names one by name or pid. `magerie list` shows the kind.
//
// Real parts end to end: the repo's CLI, the bundle's auth helper, a scratch
// HOME holding a test token, runtime files as the app writes them. One test
// server answers for every instance; each instance's url carries its own
// path prefix, so the path a call arrives on says which instance it reached.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, agentDirOf } from "./terminal-cli-harness"

const PORT = TEST_PORTS.cliHeadless
const TOKEN = "e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

function scratchHome(): string {
    const home = magerie.fs.join(magerie.fs.tempDir, `magerie-hl-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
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

/** The CLI as a shell OUTSIDE a Terminal node runs it (no Terminal-node
 *  variables, no MAGERIE_INSTANCE unless `instance` sets it), HOME at the
 *  scratch dir. Prints `<tag>=<rc>`. */
function cliCmd(cli: string, home: string, args: string, tag: string, instance = ""): string {
    return WINDOWS
        ? `Remove-Item Env:MAGERIE_MCP_URL,Env:MAGERIE_MCP_HELPER,Env:MAGERIE_MCP_PID,Env:MAGERIE_INSTANCE -ErrorAction SilentlyContinue; ${instance ? `$env:MAGERIE_INSTANCE='${instance}'; ` : ""}$env:USERPROFILE='${home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; & '${cli}' ${args}; echo "${tag}=$LASTEXITCODE"`
        : `env -u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID -u MAGERIE_INSTANCE ${instance ? `MAGERIE_INSTANCE=${instance} ` : ""}HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} ${cli} ${args}; echo ${tag}=$?`
}

const exitOf = (tag: string, id: string) => {
    const m = new RegExp(`(^|\\n)${tag}=(\\d+)`, "m").exec(screen(id))
    return m ? Number(m[2]) : -1
}

describeIf(AVAILABLE, "magerie CLI and a headless Magerie: bare, beside a window, -i, list", () => {
    test("a lone headless board is found; a window wins; two need a name; -i and MAGERIE_INSTANCE pick", { timeout: 120000 }, async () => {
        const mcp = mcpOf()!
        const home = scratchHome()
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        const seen: string[] = []
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            // This app's own entry as it writes it with its server on: a live
            // Magerie pid, its bundle's helper, the window kind. Kept, then
            // gone, so the headless entries stand alone until case 6.
            mcp._setRuntimeDirForTests(runDir)
            expect(mcp.startServer(PORT, (req) => {
                if (req.path.endsWith("/cli")) seen.push(req.path)
                return { status: 200, contentType: "text/plain", body: "HL-BOARD" }
            })).toBe(true)
            const own = ownEntry(runDir)
            expect(own.pid > "").toBe(true)
            expect(own.server).toBe("on")
            const ownFile = magerie.fs.join(runDir, `${own.pid}.info`)
            const ownRead = magerie.fs.readFile(ownFile)
            const ownText = ownRead.ok ? ownRead.value : ""
            mcp._setRuntimeDirForTests("")
            magerie.fs.mkdir(runDir, true)
            const headless = (file: string, name: string, prefix: string) =>
                magerie.fs.writeFile(magerie.fs.join(runDir, file), [
                    `pid=${own.pid}`, "app=Magerie", "kind=headless", `name=${name}`, "started=1000", "server=on",
                    `port=${PORT}`, `url=http://127.0.0.1:${PORT}${prefix}/mcp`, `bin=${own.bin}`, "document=untitled", "dirty=no", "",
                ].join("\n"))

            // 1. The only Magerie is headless: a bare command reaches it.
            headless("ha.info", "hl-a", "/ha")
            await run(id, cliCmd(cli, home, "board", "hl1"), /(^|\n)hl1=\d+/m, "lone headless")
            expect(exitOf("hl1", id)).toBe(0)
            expect(seen).toEqual(["/ha/cli"])

            // 2. Two headless: a bare command names both and asks for a
            //    target (exit 4).
            headless("hb.info", "hl-b", "/hb")
            await run(id, cliCmd(cli, home, "board", "hl2"), /(^|\n)hl2=\d+/m, "two headless")
            expect(exitOf("hl2", id)).toBe(4)
            expect(/headless Magerie instances are running/.test(screen(id))).toBe(true)
            expect(screen(id).includes("hl-a") && screen(id).includes("hl-b")).toBe(true)
            expect(seen).toEqual(["/ha/cli"])

            // 3. -i by name, and MAGERIE_INSTANCE, each reach the one named.
            await run(id, cliCmd(cli, home, "-i hl-b board", "hl3"), /(^|\n)hl3=\d+/m, "-i by name")
            expect(exitOf("hl3", id)).toBe(0)
            await run(id, cliCmd(cli, home, "board", "hl4", "hl-a"), /(^|\n)hl4=\d+/m, "MAGERIE_INSTANCE")
            expect(exitOf("hl4", id)).toBe(0)
            expect(seen).toEqual(["/ha/cli", "/hb/cli", "/ha/cli"])

            // 4. A name nothing runs under: exit 3, naming what is open.
            await run(id, cliCmd(cli, home, "-i nosuch board", "hl5"), /(^|\n)hl5=\d+/m, "-i unknown")
            expect(exitOf("hl5", id)).toBe(3)
            expect(screen(id).includes("No running Magerie matches --target nosuch")).toBe(true)
            expect(seen.length).toBe(3)

            // 5. list: each one as headless, by name.
            await run(id, cliCmd(cli, home, "list", "hl6"), /(^|\n)hl6=\d+/m, "list")
            expect(exitOf("hl6", id)).toBe(0)
            expect(/hl-a\s+headless\s/.test(screen(id)) && /hl-b\s+headless\s/.test(screen(id))).toBe(true)

            // 6. A person's window beside them: a bare command goes to the
            //    window, never to an agent's board.
            expect(ownText.includes("server=on")).toBe(true)
            magerie.fs.writeFile(ownFile, ownText)
            await run(id, cliCmd(cli, home, "board", "hl7"), /(^|\n)hl7=\d+/m, "window wins")
            expect(exitOf("hl7", id)).toBe(0)
            expect(seen).toEqual(["/ha/cli", "/hb/cli", "/ha/cli", "/cli"])
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
            mcp._setRuntimeDirForTests("")
        }
    })
})
