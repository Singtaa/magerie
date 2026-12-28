// A refusal from another copy of `magerie` names the running Magerie's own.
// The cold round of 22 Nov (docs/develop-your-own-tool.md, Part 2b, run A2):
// an agent's script tried /Applications' older copy before the running
// build's, and that copy answered `unknown command '--target'. Try: magerie
// help`, as if the option did not exist anywhere. The agent found the live
// build only by reading ~/.magerie/run/*.info itself. A copy refuses what it
// does not know with exit 2; when a live Magerie runs from another bundle and
// none from this one, the refusal says which one runs and where its own
// command is.
//
// Real parts: the app's own runtime-file writer (its bin is this test app's
// bundle), the repo's launcher staged elsewhere, a scratch HOME.

import { describeIf, test, expect } from "./framework"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, agentDirOf } from "./terminal-cli-harness"

const NOT_ITS_OWN = "is not the running Magerie's own"

/** The runtime file the app wrote into `runDir`, parsed. */
function ownEntry(runDir: string): Record<string, string> {
    const listed = magerie.fs.readDir(runDir)
    const file = listed.ok ? listed.value.find(e => /^\d+\.info$/.test(e.name)) : undefined
    const out: Record<string, string> = {}
    if (!file) return out
    const read = magerie.fs.readFile(file.path)
    for (const line of (read.ok ? read.value : "").split("\n")) {
        const eq = line.indexOf("=")
        if (eq > 0 && !(line.slice(0, eq) in out)) out[line.slice(0, eq)] = line.slice(eq + 1)
    }
    return out
}

describeIf(AVAILABLE, "a refusal from another copy of magerie names the running Magerie's own", () => {
    test("an unknown command or option from another bundle's copy names the live one; the live one's own copy adds nothing", { timeout: 120000 }, async () => {
        const mcp = mcpOf()!
        const home = magerie.fs.join(magerie.fs.tempDir, `magerie-copy-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        magerie.fs.mkdir(runDir, true)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const id = magerie.terminal.createSession(220, 40)
        const exitOf = (tag: string): number => {
            const m = new RegExp(`(^|\\n)${tag}=(\\d+)`, "m").exec(screen(id))
            return m ? Number(m[2]) : -1
        }
        // The refusal goes to a file, so a long path is read whole, not as the terminal wraps it.
        const refusal = async (argv: string, tag: string): Promise<{ code: number; said: string }> => {
            const err = magerie.fs.join(home, `${tag}.err`)
            const line = WINDOWS
                ? `Remove-Item Env:MAGERIE_MCP_URL,Env:MAGERIE_MCP_HELPER,Env:MAGERIE_MCP_PID,Env:MAGERIE_TARGET -ErrorAction SilentlyContinue; $env:USERPROFILE='${home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; & '${cli}' ${argv} 2> '${err}'; echo "${tag}=$LASTEXITCODE"`
                : `env -u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID -u MAGERIE_TARGET HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} ${cli} ${argv} 2> ${err}; echo ${tag}=$?`
            await run(id, line, new RegExp(`(^|\\n)${tag}=\\d+`, "m"), tag)
            const read = magerie.fs.readFile(err)
            return { code: exitOf(tag), said: read.ok ? read.value : "" }
        }
        try {
            await openShell(id)
            // The app writes its own runtime file: its bin is this test app's
            // bundle, not the staged copy's folder.
            mcp._setRuntimeDirForTests(runDir)
            const own = ownEntry(runDir)
            expect(own.pid > "").toBe(true)
            expect(own.bin > "").toBe(true)

            // 1. An unknown command from the staged copy: refused as before,
            //    and the refusal names the running Magerie and its own command.
            const verb = await refusal("frobnicate", "oc1")
            expect(verb.code).toBe(2)
            expect(verb.said.includes("unknown command 'frobnicate'")).toBe(true)
            expect(verb.said.includes(NOT_ITS_OWN)).toBe(true)
            expect(verb.said.includes(own.bin)).toBe(true)

            // 2. An unknown option: the same line.
            const option = await refusal("list --frobnicate", "oc2")
            expect(option.code).toBe(2)
            expect(option.said.includes("--frobnicate")).toBe(true)
            expect(option.said.includes(NOT_ITS_OWN)).toBe(true)

            // 3. When a live Magerie runs from the staged copy's own bundle, its
            //    refusal is the plain one: nothing to point at.
            magerie.fs.writeFile(magerie.fs.join(runDir, "self.info"), [
                `pid=${own.pid}`, "app=Magerie", "kind=window", "started=1000", "server=off", `bin=${dir}`, "",
            ].join("\n"))
            const plain = await refusal("frobnicate", "oc3")
            expect(plain.code).toBe(2)
            expect(plain.said.includes("unknown command 'frobnicate'")).toBe(true)
            expect(plain.said.includes(NOT_ITS_OWN)).toBe(false)
        } finally {
            magerie.terminal.killSession(id)
            mcp._setRuntimeDirForTests("")
        }
    })
})
