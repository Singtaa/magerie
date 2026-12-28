// `magerie stop` and its hint agree (14 Nov, the PC): a person's window
// refuses stop whatever the flags (quit_app: "they quit it themselves"), yet
// the CLI added "from a shell: magerie stop --save, or magerie stop
// --discard" under the refusal, and both of those were refused the same way.
// The flags answer the unsaved changes of a headless board or of a window a
// session started (magerie start --window), so the hint is offered there
// alone. A stand-in server answers quit_app as the app does; the run file
// names this live process as a window, then as a headless board, then as an
// agent's window, so the real router and CLI decide.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, agentDirOf } from "./terminal-cli-harness"

const PORT = TEST_PORTS.cliStopHint
const WINDOW_REFUSAL = "quit_app quits a Magerie an agent started only (a headless one, or a window from `magerie start --window`), and this board is in a person's window: they quit it themselves. Start a board of your own with `magerie start`."
const UNSAVED_REFUSAL = "The board has unsaved changes. Pass save: true to save them to the document's file first (save_document with a filePath for an untitled board), or discard: true to drop them."
const HINT = "from a shell: magerie stop --save, or magerie stop --discard"

/** This process's own runtime entry (its pid and its bundle's bin). */
function ownEntry(): Record<string, string> {
    const mcp = mcpOf()!
    const probe = magerie.fs.join(magerie.fs.tempDir, `magerie-stop-probe-${Date.now()}`)
    mcp._setRuntimeDirForTests(probe)
    const out: Record<string, string> = {}
    try {
        const listed = magerie.fs.readDir(probe)
        const file = listed.ok ? listed.value.find(e => /^\d+\.info$/.test(e.name)) : undefined
        const read = file ? magerie.fs.readFile(file.path) : undefined
        for (const line of (read?.ok ? read.value : "").split("\n")) {
            const eq = line.indexOf("=")
            if (eq > 0 && !(line.slice(0, eq) in out)) out[line.slice(0, eq)] = line.slice(eq + 1)
        }
    } finally {
        mcp._setRuntimeDirForTests("")
    }
    return out
}

describeIf(AVAILABLE && !WINDOWS, "magerie stop: the hint matches what stop can do", () => {
    test("a window: refused, no flags offered; a headless board or an agent's window with changes: the flags offered", { timeout: 120000 }, async () => {
        const own = ownEntry()
        expect(own.pid > "").toBe(true)
        const home = magerie.fs.join(magerie.fs.tempDir, `magerie-stop-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        const magerieDir = magerie.fs.join(home, ".magerie")
        const runDir = magerie.fs.join(magerieDir, "run")
        magerie.fs.mkdir(runDir, true)
        magerie.fs.writeFile(magerie.fs.join(magerieDir, "mcp-token"), "s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0s0")
        const info = magerie.fs.join(runDir, `${own.pid}.info`)
        const writeInfo = (kind: "window" | "headless" | "agent-window") => magerie.fs.writeFile(info, [
            `pid=${own.pid}`, "app=Magerie", `kind=${kind === "headless" ? "headless" : "window"}`,
            ...(kind === "window" ? [] : ["name=mine"]), ...(kind === "agent-window" ? ["agent=window", "owner=s1"] : []),
            "started=1000", "server=on", `port=${PORT}`, `url=http://127.0.0.1:${PORT}/mcp`, `bin=${own.bin}`,
            `window=w1 port=${PORT} focused=5 dirty=yes board=Foobar document=untitled`, "",
        ].join("\n"))

        let refusal = WINDOW_REFUSAL
        let quits = 0
        const mcp = mcpOf()!
        const dir = stageScripts(["magerie"])
        const cli = magerie.fs.join(dir, "magerie")
        const unset = "-u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID -u MAGERIE_MCP_WINDOW -u MAGERIE_MCP_SHELL_TOKEN -u MAGERIE_TARGET -u MAGERIE_INSTANCE -u MAGERIE_HOST"
        const id = magerie.terminal.createSession(220, 40)
        const exitOf = (tag: string): number => {
            const m = new RegExp(`(^|\\n)${tag}=(\\d+)`, "m").exec(screen(id))
            return m ? Number(m[2]) : -1
        }
        let clears = 0
        const step = async (argv: string, tag: string) => {
            clears++
            await run(id, `clear; printf 'cl%s\\n' ${clears}x`, new RegExp(`(^|\\n)cl${clears}x`, "m"), `${tag} clear`)
            await run(id, `env ${unset} HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} ${cli} ${argv}; echo ${tag}=$?`, new RegExp(`(^|\\n)${tag}=\\d+`, "m"), tag)
            return exitOf(tag)
        }
        try {
            await openShell(id)
            expect(mcp.startServer(PORT, (req) => {
                if (req.path !== "/cli") return { status: 200, contentType: "text/plain", body: "ok" }
                const body = JSON.parse(req.body || "{}") as { tool?: string }
                if (body.tool === "quit_app") quits++
                return { status: 422, contentType: "text/plain", body: refusal }
            })).toBe(true)

            // A person's window: the app's refusal, and no flags to try.
            writeInfo("window")
            expect(await step(`--target ${own.pid}/w1 stop`, "s1")).toBe(22)
            expect(quits).toBe(1)
            expect(screen(id).includes("they quit it themselves")).toBe(true)
            expect(screen(id).includes(HINT)).toBe(false)

            // A headless board of one's own with unsaved changes: the flags
            // are the answer, so they are offered.
            writeInfo("headless")
            refusal = UNSAVED_REFUSAL
            expect(await step("--target mine stop", "s2")).toBe(22)
            expect(quits).toBe(2)
            expect(screen(id).includes("unsaved changes")).toBe(true)
            expect(screen(id).includes(HINT)).toBe(true)

            // A window a session started (start --window) with unsaved
            // changes: the same flags answer, so they are offered too.
            writeInfo("agent-window")
            expect(await step(`--target ${own.pid}/w1 stop`, "s3")).toBe(22)
            expect(quits).toBe(3)
            expect(screen(id).includes("unsaved changes")).toBe(true)
            expect(screen(id).includes(HINT)).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })
}, { platformGated: WINDOWS })
