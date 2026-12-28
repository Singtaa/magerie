// `magerie run` with no target builds on a headless Magerie of its own, so a
// person's open board never changes. Asked for something "on the board", a
// cold agent reached for it and left the window empty, and a script that read
// the open board's nodes failed on the empty one without saying why. When
// another board is open, the run says on stderr, in one line, that the open
// board did not change (exit 0) or that it ran on a new empty board (exit 22),
// and how to name the open one. The wording is
// one rule, AgentRouter::OffBoardNote: the Windows fast path (run.cpp) calls it,
// and both launchers ask the router for it (magerie-route off-board).
//
// Real parts end to end: the repo's launchers, the built router, this tree's
// app booted headless, a scratch profile whose runtime folder holds a window
// entry for this test process (a live Magerie, so the router counts it).

import { describeIf, test, expect, pressKey } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, routePath, stageScripts, waitReal, agentDirOf } from "./terminal-cli-harness"

const fs = () => magerie.fs

interface Kit { root: string; home: string; tmp: string; runDir: string; bin: string; app: string }

function makeKit(): Kit {
    const root = fs().join(fs().tempDir, `magerie-ob-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    const home = fs().join(root, "home")
    const tmp = fs().join(root, "tmp")
    fs().mkdir(home, true)
    fs().mkdir(tmp, true)
    const runDir = fs().join(fs().join(home, ".magerie"), "run")
    fs().mkdir(runDir, true)
    const bin = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
    const route = routePath()
    const app = WINDOWS
        ? route.slice(0, route.length - "magerie-route.exe".length) + "Magerie.exe"
        : route.slice(0, route.length - "magerie-route".length) + "Magerie"
    return { root, home, tmp, runDir, bin, app }
}

/** A person's window, as the app writes its runtime file: this test process
 *  stands in for it. `windows` are window= lines; server off empties them. */
function writeWindow(k: Kit, windows: string[], server: "on" | "off" = "on", kind: "window" | "headless" = "window") {
    const pid = mcpOf()!.getPid()
    fs().writeFile(fs().join(k.runDir, `${pid}.info`), [
        `pid=${pid}`, "app=Magerie", `kind=${kind}`, "started=1000", `server=${server}`, "port=7999",
        ...windows.map(w => `window=${w}`), "",
    ].join("\n"))
    return pid
}

const clearWindow = (k: Kit) => fs().delete(fs().join(k.runDir, `${mcpOf()!.getPid()}.info`))

/** Types a command into the focused shell (openShell focuses it). */
function send(command: string) {
    for (const ch of command) pressKey(ch, ch)
    pressKey("Enter", "Enter")
}

/** A tag the shell prints, built at run time, so the typed command never shows
 *  the finished tag itself. */
const tag = (name: string, value: string) => WINDOWS
    ? `echo ("${name.slice(0, 1)}" + "${name.slice(1)}=${value}")`
    : `echo "${name.slice(0, 1)}""${name.slice(1)}=${value}"`

const tagOf = (id: string, name: string): number => {
    const m = new RegExp(`(^|\\n)${name}=(\\d+)`, "m").exec(screen(id))
    return m ? Number(m[2]) : -1
}

/** The kit's environment in this shell, the kit's root the working folder:
 *  no Terminal-node connection, the kit's profile and temp folder, this
 *  app's binary, the test's port. */
function kitEnv(k: Kit): string {
    const port = TEST_PORTS.cliRunOffBoard
    return WINDOWS
        ? "Remove-Item Env:MAGERIE_MCP_URL,Env:MAGERIE_MCP_HELPER,Env:MAGERIE_MCP_PID,Env:MAGERIE_MCP_WINDOW," +
            "Env:MAGERIE_MCP_SHELL_TOKEN,Env:MAGERIE_TARGET,Env:MAGERIE_INSTANCE,Env:MAGERIE_HOST,Env:MAGERIE_ROUTE -ErrorAction SilentlyContinue; " +
            `$env:USERPROFILE='${k.home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(k.home)}'; $env:TEMP='${k.tmp}'; $env:TMP='${k.tmp}'; ` +
            `$env:MAGERIE_APP='${k.app}'; $env:MAGERIE_HEADLESS_PORT='${port}'; Set-Location '${k.root}'; $ps = (Get-Process -Id $PID).Path; ${tag("ENV", "0")}`
        : "unset MAGERIE_MCP_URL MAGERIE_MCP_HELPER MAGERIE_MCP_PID MAGERIE_MCP_WINDOW MAGERIE_MCP_SHELL_TOKEN MAGERIE_TARGET MAGERIE_INSTANCE MAGERIE_HOST; " +
            `export HOME='${k.home}' MAGERIE_AGENT_DIR='${agentDirOf(k.home)}' TMPDIR='${k.tmp}' MAGERIE_APP='${k.app}' MAGERIE_HEADLESS_PORT=${port}; ` +
            `cd '${k.root}'; ${tag("ENV", "0")}`
}

/** Runs `command` in the shell with both streams into a file; its text. */
async function said(id: string, k: Kit, name: string, command: string, timeoutMs = 15000): Promise<string> {
    const file = fs().join(k.root, `${name}.txt`)
    send(WINDOWS ? `${command} > '${file}' 2>&1; ${tag(name, "$LASTEXITCODE")}` : `${command} >'${file}' 2>&1; ${tag(name, "$?")}`)
    await waitReal(`${name}: the exit`, () => tagOf(id, name) >= 0, timeoutMs)
    const read = fs().readFile(file)
    return (read.ok ? read.value : "").replace(/\r\n/g, "\n").trim()
}

async function withShell(k: Kit, body: (id: string) => Promise<void>) {
    const id = magerie.terminal.createSession(240, 40)
    try {
        await openShell(id)
        send(kitEnv(k))
        await waitReal("the kit's environment", () => tagOf(id, "ENV") >= 0, 15000)
        await body(id)
    } finally {
        // A run still going ends with its shell: its pipe closes, its app quits.
        magerie.terminal.killSession(id)
        clearWindow(k)
    }
}

const NOTE = "magerie: Built in a separate Magerie."

describeIf(AVAILABLE, "magerie run beside an open window says the board did not change", () => {
    test("the note: one window by its board name, several, a server off, none, and never the run's own app", { timeout: 60000 }, async () => {
        const k = makeKit()
        const route = routePath()
        const ask = (self: string, exit = 0) => WINDOWS
            ? `& '${route}' off-board --self ${self} --script build.js --exit ${exit}`
            : `'${route}' off-board --self ${self} --script build.js --exit ${exit}`
        await withShell(k, async (id) => {
            expect(await said(id, k, "NA", ask("0"))).toBe("")

            writeWindow(k, ["w1 port=7999 focused=5 dirty=no board=Board%203 document=untitled"])
            expect(await said(id, k, "NB", ask("0"))).toBe(
                "magerie: Built in a separate Magerie. Your open board did not change. To build on it: magerie --target \"Board 3\" run build.js")

            const pid = writeWindow(k, ["w1 port=7999 focused=5 dirty=no board=Rock document=untitled"])
            expect(await said(id, k, "NC", ask(String(pid)))).toBe("")

            writeWindow(k, ["w1 port=7999 focused=5 dirty=no board=Rock document=untitled",
                "w2 port=8000 focused=9 dirty=no board=Sea document=untitled"])
            expect(await said(id, k, "ND", ask("0"))).toBe(
                "magerie: Built in a separate Magerie. Your open boards did not change. To build on one: magerie --target <board> run build.js (magerie list names them)")

            writeWindow(k, ["w1 port=7999 focused=5 dirty=no board=Rock document=untitled"], "off")
            expect(await said(id, k, "NE", ask("0"))).toBe(
                "magerie: Built in a separate Magerie. Your open board did not change. To build on it, turn on Settings > Integrations > Agent Server, then: magerie --target <board> run build.js")

            // A failed run (exit 22: the script or a tool refused) ran on an
            // empty board: it says so, and names the open one.
            expect(await said(id, k, "NF", ask("0", 22))).toBe(
                "magerie: Ran on a new empty board, not the one you have open. Turn on Settings > Integrations > Agent Server, then add --target <board>.")

            writeWindow(k, ["w1 port=7999 focused=5 dirty=no board=Board%203 document=untitled"])
            expect(await said(id, k, "NG", ask("0", 22))).toBe(
                "magerie: Ran on a new empty board, not the one you have open (\"Board 3\"). Add --target \"Board 3\", or use the board verbs.")
            expect(await said(id, k, "NH", ask("0", 3))).toBe("")

            writeWindow(k, ["w1 port=7999 focused=5 dirty=no board=Rock document=untitled",
                "w2 port=8000 focused=9 dirty=no board=Sea document=untitled"])
            // Named frontmost first (Sea was focused last).
            expect(await said(id, k, "NI", ask("0", 22))).toBe(
                "magerie: Ran on a new empty board, not the ones you have open (\"Sea\", \"Rock\"). Add --target <board>, or use the board verbs.")

            // Another headless board counts as open; the run's own never does.
            const own = writeWindow(k, ["w1 port=7999 dirty=no board=Grades document=untitled"], "on", "headless")
            expect(await said(id, k, "NJ", ask("0", 22))).toBe(
                "magerie: Ran on a new empty board, not the one you have open (\"Grades\"). Add --target Grades, or use the board verbs.")
            expect(await said(id, k, "NK", ask(String(own), 22))).toBe("")
        })
    })

    test("a real run says it beside a window, a failed one says where it ran, and nothing without one", { timeout: 240000 }, async () => {
        const k = makeKit()
        fs().writeFile(fs().join(k.root, "quick.js"), "return \"rr-ob-done\"\n")
        fs().writeFile(fs().join(k.root, "fail.js"), "throw new Error(\"rr-ob-fail\")\n")
        const cli = fs().join(k.bin, WINDOWS ? "magerie.cmd" : "magerie")
        const runs = WINDOWS
            // magerie.cmd hands run to the router (run.cpp); the launcher is
            // what runs it when the router declines.
            ? [{ name: "RA", how: "the router", cmd: `& '${cli}' run quick.js` },
               { name: "RB", how: "the launcher", cmd: `& $ps -NoProfile -File '${fs().join(k.bin, "magerie-launcher.ps1")}' run quick.js` }]
            : [{ name: "RA", how: "the launcher", cmd: `'${cli}' run quick.js` }]
        await withShell(k, async (id) => {
            for (const r of runs) {
                writeWindow(k, ["w1 port=7999 focused=5 dirty=no board=Board%203 document=untitled"])
                const out = await said(id, k, r.name, r.cmd, 60000)
                expect(`${r.how}: exit ${tagOf(id, r.name)}, ${out.includes("rr-ob-done") ? "answered" : out.slice(-300)}`).toBe(`${r.how}: exit 0, answered`)
                const line = out.split("\n").find(l => l.startsWith(NOTE)) ?? `no note in: ${out.slice(-300)}`
                expect(`${r.how}: ${line}`).toBe(`${r.how}: magerie: Built in a separate Magerie. Your open board did not change. To build on it: magerie --target "Board 3" run quick.js`)

                const failed = await said(id, k, `${r.name}F`, r.cmd.replace("quick.js", "fail.js"), 60000)
                expect(`${r.how}, failing: exit ${tagOf(id, `${r.name}F`)}, ${failed.includes("rr-ob-fail") ? "its error" : failed.slice(-300)}`)
                    .toBe(`${r.how}, failing: exit 22, its error`)
                const where = failed.split("\n").find(l => l.startsWith("magerie: Ran on")) ?? `no note in: ${failed.slice(-300)}`
                expect(`${r.how}, failing: ${where}`).toBe(`${r.how}, failing: magerie: Ran on a new empty board, not the one you have open ("Board 3"). Add --target "Board 3", or use the board verbs.`)

                clearWindow(k)
                const alone = await said(id, k, `${r.name}N`, r.cmd, 60000)
                expect(`${r.how}, no window: exit ${tagOf(id, `${r.name}N`)}, ${alone.includes("rr-ob-done") ? "answered" : alone.slice(-300)}`)
                    .toBe(`${r.how}, no window: exit 0, answered`)
                expect(`${r.how}, no window: ${alone.includes(NOTE) ? "a note" : "no note"}`).toBe(`${r.how}, no window: no note`)
            }
        })
    })
})
