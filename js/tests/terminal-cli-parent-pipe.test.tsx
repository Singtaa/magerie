// A headless Magerie the CLI starts is a child it holds (#1286, row 2).
//
// `magerie run` and `magerie export-take` start a headless Magerie of their
// own and end it when they are done. They ended it by the pid it printed:
// SIGTERM, then SIGKILL 15 s on, to whatever process held that pid by then.
// And a CLI killed or interrupted mid-run left its app running for good. Now
// the app is the CLI's own child, its stdin a pipe the CLI holds
// (--parent-pipe, src/core/runtime/TestConfig.h): the pipe closing quits it,
// and a quit not finished 15 s later ends it. The CLI signals nothing. An
// app told it is held so, with no pipe on stdin (run by hand from a shell),
// refuses to start, exit 2: nothing could end it.
//
// Real parts end to end: the repo's CLI, this tree's app booted headless (its
// bundle.js, which test.sh builds), a scratch HOME and TMPDIR. The issue's
// stand-in stranger is not here: the fixed CLI holds no pid to aim at one, and
// scripts/check-cli-signals.mjs keeps every signal out of it.
// The Windows suites below drive magerie-launcher.ps1 and magerie-route.

import { describeIf, test, expect, wallSleep, pressKey } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, screen, openShell, routePath, stageScripts, waitReal, agentDirOf } from "./terminal-cli-harness"

const fs = () => magerie.fs

/** The watchdog's wait in the wedge cases (MAGERIE_PARENT_GRACE_MS); the
 *  others run with the app's own 15 s (TestConfig::parentGraceMs). */
const GRACE_MS = 3000

interface Kit { root: string; home: string; tmp: string; runDir: string; out: string; cli: string; app: string; env: string }

function makeKit(): Kit {
    const root = fs().join(fs().tempDir, `magerie-pp-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    const home = fs().join(root, "home")
    const tmp = fs().join(root, "tmp")
    fs().mkdir(home, true)
    fs().mkdir(tmp, true)
    const cli = fs().join(stageScripts(["magerie"]), "magerie")
    // This app's own binary, beside the router.
    const route = routePath()
    const app = route.slice(0, route.length - "magerie-route".length) + "Magerie"
    const unset = "-u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID -u MAGERIE_MCP_WINDOW -u MAGERIE_MCP_SHELL_TOKEN -u MAGERIE_TARGET -u MAGERIE_INSTANCE -u MAGERIE_HOST"
    const env = `env ${unset} HOME='${home}' MAGERIE_AGENT_DIR='${agentDirOf(home)}' TMPDIR='${tmp}' MAGERIE_APP='${app}' MAGERIE_HEADLESS_PORT=${TEST_PORTS.cliParentPipe}`
    return { root, home, tmp, runDir: fs().join(fs().join(home, ".magerie"), "run"), out: fs().join(root, "out.txt"), cli, app, env }
}

function script(k: Kit, name: string, body: string): string {
    const path = fs().join(k.root, name)
    fs().writeFile(path, body)
    return path
}

/** Types a command into the focused shell (openShell focuses it). */
function send(command: string) {
    for (const ch of command) pressKey(ch, ch)
    pressKey("Enter", "Enter")
}

const tagOf = (id: string, tag: string): number => {
    const m = new RegExp(`(^|\\n)${tag}=(\\d+)`, "m").exec(screen(id))
    return m ? Number(m[2]) : -1
}

const alive = (pid: number) => magerie.mcp._isProcessAliveForTests(pid)

/** The headless app's pid once its runtime file says its server is on; on a
 *  time-out, what the CLI printed. */
async function appUp(k: Pick<Kit, "runDir" | "out">): Promise<number> {
    let pid = 0
    await waitReal("the headless app's runtime file", () => {
        const listed = fs().readDir(k.runDir)
        const file = listed.ok ? listed.value.find(e => /^\d+\.info$/.test(e.name)) : undefined
        const read = file ? fs().readFile(file.path) : undefined
        if (!file || !read?.ok || !/(^|\n)server=on(\n|$)/.test(read.value)) return false
        pid = Number(file.name.slice(0, -5))
        return pid > 1
    }, 60000).catch((e: Error) => {
        const out = fs().readFile(k.out)
        throw new Error(`${e.message}; the CLI printed: ${out.ok ? out.value.slice(-600) : "nothing"}`)
    })
    return pid
}

/** The app's start-up log: the CLI's mktemp in TMPDIR; on Windows the
 *  launcher's magerie-headless-<id>.log in TEMP (its stdout beside it,
 *  .out.log, is not the log). */
function startLog(k: Pick<Kit, "tmp">): string {
    const listed = fs().readDir(k.tmp)
    const file = listed.ok ? listed.value.find(e => e.name.startsWith("magerie-headless.") ||
        (e.name.startsWith("magerie-headless-") && !e.name.endsWith(".out.log"))) : undefined
    const read = file ? fs().readFile(file.path) : undefined
    return read?.ok ? read.value : ""
}

/** What the app wrote: the CLI's start-up log, then the app's own log beside
 *  its runtime file (where stderr goes once the app is up, AgentLog::OpenFile;
 *  a hard end leaves it). */
function appLog(k: Pick<Kit, "tmp" | "runDir">, pid: number): string {
    const own = fs().readFile(fs().join(k.runDir, `${pid}.log`))
    return `${startLog(k)}\n${own.ok ? own.value : ""}`
}

/** Waits until `pid` is gone or `ms` is up; how long it took, or -1. */
async function goneWithin(pid: number, ms: number): Promise<number> {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
        if (!alive(pid)) return Date.now() - t0
        await wallSleep(100)
    }
    return alive(pid) ? -1 : Date.now() - t0
}

/** A session with a shell, and every process the test saw, ended at the end
 *  whatever happened: a red run leaves an app running (the bug). */
async function withShell(body: (id: string, seen: number[]) => Promise<void>) {
    const id = magerie.terminal.createSession(220, 40)
    const seen: number[] = []
    try {
        await openShell(id)
        await body(id, seen)
    } finally {
        const left = seen.filter(alive)
        if (left.length) {
            send(`kill -KILL ${left.join(" ")}; echo SWEPT=$?`)
            await waitReal("the sweep", () => tagOf(id, "SWEPT") >= 0, 10000).catch(() => undefined)
        }
        magerie.terminal.killSession(id)
    }
}

describeIf(AVAILABLE && !WINDOWS, "magerie run holds its headless app by a pipe, not a pid (#1286)", () => {
    test("a run ends the app it started: no process, no runtime file", { timeout: 90000 }, async () => {
        const k = makeKit()
        const file = script(k, "quick.js", "const t = Date.now()\nwhile (Date.now() - t < 1500) {}\nreturn \"pp-quick-done\"\n")
        await withShell(async (id, seen) => {
            send(`${k.env} '${k.cli}' run '${file}' </dev/null >'${k.out}' 2>&1; echo RA=$?`)
            const pid = await appUp(k)
            seen.push(pid)
            await waitReal("the run's exit", () => tagOf(id, "RA") >= 0, 60000)
            const out = fs().readFile(k.out)
            expect(tagOf(id, "RA") === 0 ? "the run answered" : `exit ${tagOf(id, "RA")}: ${out.ok ? out.value : ""}`).toBe("the run answered")
            expect(out.ok && out.value.includes("pp-quick-done")).toBe(true)
            // At once: the CLI waited for its own child.
            expect(alive(pid) ? "its app still runs" : "its app is gone").toBe("its app is gone")
            expect(fs().exists(fs().join(k.runDir, `${pid}.info`))).toBe(false)
        })
    })

    // The board race: with the person's board open, a run
    // with no --target started its own app and then asked which of the two
    // to use (exit 4): it aimed its call at no target, not at its own pid.
    test("with another Magerie open, a run with no --target answers on the app it started", { timeout: 120000 }, async () => {
        const k = makeKit()
        const file = script(k, "beside.js", "return \"pp-beside-done\"\n")
        // A plain shell's: no agent session to tell the apps apart by.
        const env = `env -u MAGERIE_SESSION -u CLAUDE_CODE_SESSION_ID ${k.env}`
        await withShell(async (id, seen) => {
            // The person's board, a headless Magerie left running.
            send(`${env} '${k.cli}' start --name other-board </dev/null >'${k.out}' 2>&1; echo RS=$?`)
            await waitReal("the board's start", () => tagOf(id, "RS") >= 0, 60000)
            expect(tagOf(id, "RS")).toBe(0)
            const other = await appUp(k)
            seen.push(other)
            send(`${env} '${k.cli}' run '${file}' </dev/null >'${k.out}' 2>&1; echo RB=$?`)
            await waitReal("the run's exit", () => tagOf(id, "RB") >= 0, 60000)
            const out = fs().readFile(k.out)
            expect(tagOf(id, "RB") === 0 ? "the run answered" : `exit ${tagOf(id, "RB")}: ${out.ok ? out.value : ""}`).toBe("the run answered")
            expect(out.ok && out.value.includes("pp-beside-done")).toBe(true)
            // The board it did not name is left as it was.
            expect(alive(other)).toBe(true)
            send(`${env} '${k.cli}' -i other-board stop --discard </dev/null >/dev/null 2>&1; echo RQ=$?`)
            await waitReal("the board's stop", () => tagOf(id, "RQ") >= 0, 30000)
        })
    })

    test("run --light answers as any run on the Mac: no GPU queue here to skip", { timeout: 90000 }, async () => {
        const k = makeKit()
        const file = script(k, "light.js", "return \"pp-light-done\"\n")
        await withShell(async (id, seen) => {
            send(`${k.env} '${k.cli}' run --light '${file}' </dev/null >'${k.out}' 2>&1; echo RL=$?`)
            const pid = await appUp(k)
            seen.push(pid)
            await waitReal("the run's exit", () => tagOf(id, "RL") >= 0, 60000)
            const out = fs().readFile(k.out)
            expect(tagOf(id, "RL") === 0 ? "the run answered" : `exit ${tagOf(id, "RL")}: ${out.ok ? out.value : ""}`).toBe("the run answered")
            expect(out.ok && out.value.includes("pp-light-done")).toBe(true)
        })
    })

    test("headless Mesh pixels and picture show the second material slot's texture", { timeout: 90000 }, async () => {
        const k = makeKit()
        const file = script(k, "mesh-slots.js", `
const node = board.add("mesh")
const mesh = node.mesh
mesh.clear()
mesh.build({
    verts: [[-0.9, 0.1, 0], [-0.1, 0.1, 0], [-0.1, 0.9, 0], [-0.9, 0.9, 0],
        [0.1, 0.1, 0], [0.9, 0.1, 0], [0.9, 0.9, 0], [0.1, 0.9, 0]],
    faces: [[0, 1, 2, 3], [4, 5, 6, 7]],
    uvs: [[[0, 0], [1, 0], [1, 1], [0, 1]], [[0, 0], [1, 0], [1, 1], [0, 1]]],
})
mesh.part({ part: 2, faces: [mesh.elements().faces[1].id] })
mesh.slots({ set: [{ slot: 1, name: "second" }] })
mesh.parts({ set: [{ part: 2, slot: 1 }] })
function wire(rgba, port) {
    const image = board.addPicture({ size: 1, rgba: new Uint8Array(rgba) })
    const material = board.add("material")
    board.connect(image, [material, "in-albedo"])
    board.connect(material, [node, port])
}
wire([255, 0, 0, 255], "in-material")
wire([0, 255, 0, 255], "in-material-2")
const view = { yaw: 0, pitch: 0, distance: 3, fovY: 35, ortho: true, target: [0, 0.5, 0] }
const p = pixels(node, { view, size: 64 })
const at = x => [...p.rgba.subarray((32 * 64 + x) * 4, (32 * 64 + x) * 4 + 4)]
const [left, right] = [at(16), at(48)]
if (left[0] < 80 || left[1] > 10 || left[3] !== 255) throw Error("first slot pixel: " + left)
if (right[1] < 80 || right[0] > 10 || right[3] !== 255) throw Error("second slot pixel: " + right)
picture(node, { view, size: 64, file: args[0] })
`)
        const png = fs().join(k.root, "mesh-slots.png")
        await withShell(async id => {
            send(`${k.env} '${k.cli}' run '${file}' -- '${png}' </dev/null >'${k.out}' 2>&1; echo MESH=$?`)
            await waitReal("the Mesh script's exit", () => tagOf(id, "MESH") >= 0, 60000)
            const out = fs().readFile(k.out)
            expect(tagOf(id, "MESH") === 0 ? "the Mesh script passed" : out.ok && out.value).toBe("the Mesh script passed")
            const imaging = magerie.imaging
            if (!imaging) throw new Error("Missing imaging binding for the Mesh picture")
            const image = imaging.decodeFileStraightRGBA8(png, 64)
            if ("error" in image) throw new Error(image.error)
            const rgba = new Uint8Array(image.data)
            const right = (32 * image.width + 48) * 4
            expect(rgba[right + 1]).toBeGreaterThan(80)
            expect(rgba[right]).toBeLessThan(11)
            expect(rgba[right + 3]).toBe(255)
        })
    })

    test("headless run -o names the Magerie holding its output and how to retry", { timeout: 120000 }, async () => {
        const k = makeKit()
        const file = script(k, "output.js", 'board.add("noise")\n')
        const output = fs().join(k.root, "shared board.mage")
        await withShell(async (id, seen) => {
            const save = `${k.env} '${k.cli}' run '${file}' -o '${output}' </dev/null >'${k.out}' 2>&1`
            send(`${save}; echo CREATE=$?`)
            await waitReal("the output's first save", () => tagOf(id, "CREATE") >= 0, 30000)
            expect(tagOf(id, "CREATE")).toBe(0)

            send(`${k.env} '${k.cli}' start --name output-holder '${output}' </dev/null >'${k.out}' 2>&1; echo HOLD=$?`)
            await waitReal("the output holder", () => tagOf(id, "HOLD") >= 0, 30000)
            expect(tagOf(id, "HOLD")).toBe(0)
            const holder = await appUp(k)
            seen.push(holder)

            send(`${save}; echo BUSY=$?`)
            await waitReal("the competing save", () => tagOf(id, "BUSY") >= 0, 30000)
            const out = fs().readFile(k.out)
            expect(tagOf(id, "BUSY")).toBe(22)
            expect(out.ok ? out.value : "").toContain(`open in another Magerie (PID ${holder})`)
            expect(out.ok ? out.value : "").toContain("Close the document there and retry, or choose another output path.")

            send(`${k.env} '${k.cli}' -i output-holder stop --discard </dev/null >/dev/null 2>&1; echo STOP=$?`)
            await waitReal("the output holder to stop", () => tagOf(id, "STOP") >= 0, 30000)
            expect(tagOf(id, "STOP")).toBe(0)
            expect(await goneWithin(holder, 5000)).toBeGreaterThanOrEqual(0)
            send(`${save}; echo RETRY=$?`)
            await waitReal("the save after closing the output", () => tagOf(id, "RETRY") >= 0, 30000)
            expect(tagOf(id, "RETRY")).toBe(0)
        })
    })

    test("a CLI killed mid-run leaves no app: the pipe closes and the app quits", { timeout: 90000 }, async () => {
        const k = makeKit()
        const file = script(k, "spin.js", "const t = Date.now()\nwhile (Date.now() - t < 4000) {}\nreturn \"pp-spin-done\"\n")
        await withShell(async (id, seen) => {
            send(`${k.env} '${k.cli}' run '${file}' </dev/null >'${k.out}' 2>&1 & echo CLI=$!`)
            await waitReal("the CLI's pid", () => tagOf(id, "CLI") > 1, 10000)
            const cli = tagOf(id, "CLI")
            seen.push(cli)
            const pid = await appUp(k)
            seen.push(pid)
            await wallSleep(500)
            send(`kill -KILL ${cli}; echo KILLED=$?`)
            await waitReal("the kill", () => tagOf(id, "KILLED") >= 0, 10000)
            expect(tagOf(id, "KILLED")).toBe(0)
            // The script ends 4 s after it started, then the quit runs: well
            // inside the watchdog's 15 s.
            const took = await goneWithin(pid, 12000)
            expect(took >= 0 ? "the app went with its CLI" : "the app outlived its CLI").toBe("the app went with its CLI")
            const log = appLog(k, pid)
            expect(log).toContain("[headless] the parent's pipe closed: quitting")
            expect(log.includes("ending it") ? "the watchdog ended it" : "it quit").toBe("it quit")
        })
    })

    test("an app whose main thread never comes back is ended once its grace is up", { timeout: 90000 }, async () => {
        const k = makeKit()
        // A script that never returns holds the main thread (run_script's own
        // limit is 60 s), so the quit the pipe's close asks for cannot run.
        // It writes a mark first (a build script's writeFile lands at once):
        // the pipe closes only once the wedge holds the thread (#1357: under
        // load, a fixed second after the app came up was not proof the script
        // had started, and the app quit normally 102 ms after the close).
        const file = script(k, "wedge.js", "writeFile(\"wedge-up.txt\", \"up\")\nwhile (true) {}\n")
        const mark = fs().join(k.root, "wedge-up.txt")
        await withShell(async (id, seen) => {
            send(`${k.env} MAGERIE_PARENT_GRACE_MS=${GRACE_MS} '${k.cli}' run '${file}' </dev/null >'${k.out}' 2>&1 & echo CLI=$!`)
            await waitReal("the CLI's pid", () => tagOf(id, "CLI") > 1, 10000)
            const cli = tagOf(id, "CLI")
            seen.push(cli)
            const pid = await appUp(k)
            seen.push(pid)
            await waitReal("the wedge's mark (the script holds the main thread)", () => fs().exists(mark), 30000)
            send(`kill -KILL ${cli}; echo KILLED=$?`)
            await waitReal("the kill", () => tagOf(id, "KILLED") >= 0, 10000)
            // The margin past the grace: the watchdog's thread sleeps it out
            // and then ends the process, and on a box running the 4-shard
            // suite that wake can come late by more than a second.
            const took = await goneWithin(pid, GRACE_MS + 5000)
            expect(took >= 0 ? "ended" : `still running ${(GRACE_MS + 5000) / 1000} s after its pipe closed`).toBe("ended")
            // By the watchdog: the quit could not run. Its own line says so.
            expect(appLog(k, pid)).toContain(`[headless] still running ${GRACE_MS} ms after the parent's pipe closed: ending it`)
        })
    })

    test("an app held by a pipe, started with none on stdin, refuses to start: exit 2", { timeout: 60000 }, async () => {
        const k = makeKit()
        const job = fs().join(k.root, "job")
        const cases = [
            { tag: "RP", flag: "--parent-pipe", named: "--parent-pipe" },
            { tag: "RE", flag: `--export-job='${job}'`, named: "--export-job" },
        ]
        await withShell(async (id, seen) => {
            for (const c of cases) {
                const out = fs().join(k.root, `${c.tag}.txt`)
                // In the background and waited on, so a red run's app has a
                // pid for the sweep.
                send(`${k.env} '${k.app}' --headless ${c.flag} </dev/null >'${out}' 2>&1 & echo ${c.tag}PID=$!; wait $!; echo ${c.tag}=$?`)
                await waitReal(`${c.named}'s pid`, () => tagOf(id, `${c.tag}PID`) > 1, 10000)
                seen.push(tagOf(id, `${c.tag}PID`))
                await waitReal(`${c.named}'s exit`, () => tagOf(id, c.tag) >= 0, 20000)
                const said = fs().readFile(out)
                const text = said.ok ? said.value : ""
                const code = tagOf(id, c.tag)
                expect(code === 2 ? `${c.named}: refused` : `${c.named}: exit ${code}: ${text.slice(-400)}`).toBe(`${c.named}: refused`)
                expect(text).toContain(`Magerie: ${c.named} runs only with its launcher's pipe on stdin`)
            }
            // Before anything started: no runtime file, so no agent server.
            const listed = fs().readDir(k.runDir)
            expect(listed.ok ? listed.value.filter(e => e.name.endsWith(".info")).map(e => e.name) : []).toEqual([])
        })
    })
}, { platformGated: WINDOWS })

// Windows: the pipe through magerie-launcher.ps1 (Start-Child holds the app's
// pipe and its process handle; Wait-Child closes the one and waits on the
// other). The wedge case ends the launcher mid-run, so it also proves its pipe
// closes with it; a launcher's run that ends by itself is in
// terminal-cli-run-off-board, and the router's two are below.
// The shell's own PowerShell runs the launcher: magerie.cmd's stub
// puts a cmd.exe between, and ending that would leave the launcher running.
// USERPROFILE, MAGERIE_AGENT_DIR and TEMP point at the kit's folders; the
// launcher and the app both find the kit's .magerie through MAGERIE_AGENT_DIR.

interface WinKit { root: string; home: string; tmp: string; runDir: string; out: string; err: string; launcher: string; app: string }

function makeWinKit(): WinKit {
    const root = fs().join(fs().tempDir, `magerie-ppw-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    const home = fs().join(root, "home")
    const tmp = fs().join(root, "tmp")
    fs().mkdir(home, true)
    fs().mkdir(tmp, true)
    const launcher = fs().join(stageScripts(["magerie.cmd", "magerie-launcher.ps1"]), "magerie-launcher.ps1")
    // This app's own binary, beside the router.
    const route = routePath()
    const app = route.slice(0, route.length - "magerie-route.exe".length) + "Magerie.exe"
    return {
        root, home, tmp, runDir: fs().join(fs().join(home, ".magerie"), "run"),
        out: fs().join(root, "out.txt"), err: fs().join(root, "err.txt"), launcher, app,
    }
}

function winScript(k: WinKit, name: string, body: string): string {
    const path = fs().join(k.root, name)
    fs().writeFile(path, body)
    return path
}

/** A tag the shell prints, built at run time ("R" + "A=0"), so the typed
 *  command never shows the finished tag itself on the screen, wrapped or not. */
const winTag = (tag: string, value: string) => `echo ("${tag.slice(0, 1)}" + "${tag.slice(1)}=${value}")`

/** The kit's environment in this shell: no Terminal-node connection, the
 *  kit's profile and temp folder, this app's binary, the test's port, and the
 *  moment the kit began (the sweep's proof that a process is the test's). */
function winEnv(k: WinKit): string {
    return "Remove-Item Env:MAGERIE_MCP_URL,Env:MAGERIE_MCP_HELPER,Env:MAGERIE_MCP_PID,Env:MAGERIE_MCP_WINDOW," +
        "Env:MAGERIE_MCP_SHELL_TOKEN,Env:MAGERIE_TARGET,Env:MAGERIE_INSTANCE,Env:MAGERIE_HOST -ErrorAction SilentlyContinue; " +
        `$env:USERPROFILE='${k.home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(k.home)}'; $env:TEMP='${k.tmp}'; $env:TMP='${k.tmp}'; $env:MAGERIE_APP='${k.app}'; ` +
        `$env:MAGERIE_HEADLESS_PORT='${TEST_PORTS.cliParentPipe}'; $kitStart = Get-Date; $ps = (Get-Process -Id $PID).Path; ${winTag("ENV", "0")}`
}

/** The launcher's run in the background, held by the shell as $cli (the
 *  Process object, so ending it goes through its handle); prints CLI=<pid>. */
function winRunBackground(k: WinKit, file: string): string {
    return `$cli = Start-Process -PassThru -NoNewWindow -FilePath $ps -ArgumentList @('-NoProfile', '-File', '"${k.launcher}"', 'run', '"${file}"') ` +
        `-RedirectStandardOutput '${k.out}' -RedirectStandardError '${k.err}'; ${winTag("CLI", "$($cli.Id)")}`
}

/** A session with a shell set to the kit, and every process the test saw
 *  ended at the end whatever happened: a red run leaves an app running (the
 *  bug). Never by a bare pid: the CLI through $cli, and an app only while it
 *  is this app's binary, started since the kit began. */
async function withWinShell(k: WinKit, body: (id: string, seen: number[]) => Promise<void>) {
    const id = magerie.terminal.createSession(220, 40)
    const seen: number[] = []
    try {
        await openShell(id)
        send(winEnv(k))
        await waitReal("the kit's environment", () => tagOf(id, "ENV") >= 0, 15000)
        await body(id, seen)
    } finally {
        const left = seen.filter(alive)
        if (left.length) {
            send("if ($cli -and -not $cli.HasExited) { $cli.Kill() }; $own = [IO.Path]::GetFullPath($env:MAGERIE_APP); " +
                `foreach ($n in @(${left.join(",")})) { $p = Get-Process -Id $n -ErrorAction SilentlyContinue; ` +
                // Both paths made full: main's launcher starts Resources\bin\..\..\Magerie.exe and
                // Process.Path keeps the dots, so a plain compare missed two of the red run's apps.
                `if ($p -and $p.Path -and [IO.Path]::GetFullPath($p.Path) -eq $own -and $p.StartTime -ge $kitStart) { $p.Kill() } }; ${winTag("SWEPT", "0")}`)
            await waitReal("the sweep", () => tagOf(id, "SWEPT") >= 0, 10000).catch(() => undefined)
        }
        magerie.terminal.killSession(id)
    }
}

/** What the CLI printed, both streams. */
function winCliOut(k: WinKit): string {
    const out = fs().readFile(k.out)
    const err = fs().readFile(k.err)
    return `${out.ok ? out.value : ""}${err.ok ? err.value : ""}`
}

describeIf(AVAILABLE && WINDOWS, "magerie run holds its headless app by a pipe, not a pid: the Windows launcher (#1286)", () => {
    test("an app whose main thread never comes back is ended once its grace is up", { timeout: 90000 }, async () => {
        const k = makeWinKit()
        // A script that never returns holds the main thread (run_script's own
        // limit is 60 s), so the quit the pipe's close asks for cannot run.
        // Its mark says the wedge holds the thread, as on the Mac (#1357).
        const file = winScript(k, "wedge.js", "writeFile(\"wedge-up.txt\", \"up\")\nwhile (true) {}\n")
        const mark = fs().join(k.root, "wedge-up.txt")
        await withWinShell(k, async (id, seen) => {
            send(`$env:MAGERIE_PARENT_GRACE_MS='${GRACE_MS}'; ${winRunBackground(k, file)}`)
            await waitReal("the launcher's pid", () => tagOf(id, "CLI") > 1, 15000)
            seen.push(tagOf(id, "CLI"))
            const pid = await appUp({ runDir: k.runDir, out: k.err })
            seen.push(pid)
            await waitReal("the wedge's mark (the script holds the main thread)", () => fs().exists(mark), 30000)
            send(`try { $cli.Kill(); $cli.WaitForExit(); ${winTag("KILLED", "0")} } catch { ${winTag("KILLED", "1")} }`)
            await waitReal("the end of the launcher", () => tagOf(id, "KILLED") >= 0, 15000)
            expect(tagOf(id, "KILLED")).toBe(0)
            // The margin past the grace, as on the Mac.
            const took = await goneWithin(pid, GRACE_MS + 5000)
            expect(took >= 0 ? "ended" : `still running ${(GRACE_MS + 5000) / 1000} s after its pipe closed`).toBe("ended")
            // By the watchdog: the quit could not run. Its own line says so.
            expect(appLog(k, pid)).toContain(`[headless] still running ${GRACE_MS} ms after the parent's pipe closed: ending it`)
        })
    })

    // The Mac's fourth case, for --parent-pipe only: here --export-job is
    // refused before it (no video file writer), with its own line.
    test("an app held by a pipe, started with no pipe on stdin, refuses to start: exit 2", { timeout: 90000 }, async () => {
        const k = makeWinKit()
        const empty = winScript(k, "empty.txt", "")
        const line = "Magerie: --parent-pipe runs only with its launcher's pipe on stdin"
        const cases = [
            // stdin a disk file, through Start-Process.
            {
                tag: "RF", stdin: "a file", said: fs().join(k.root, "RF.txt"),
                start: (said: string) => `$r = Start-Process -PassThru -NoNewWindow -FilePath $env:MAGERIE_APP -ArgumentList '--headless','--parent-pipe' ` +
                    `-RedirectStandardInput '${empty}' -RedirectStandardOutput '${said}.out' -RedirectStandardError '${said}'`,
            },
            // stdin NUL, a character device, through cmd (/s keeps the inner quotes).
            {
                tag: "RN", stdin: "NUL", said: fs().join(k.root, "RN.txt"),
                start: (said: string) => `$r = Start-Process -PassThru -NoNewWindow -FilePath $env:ComSpec ` +
                    `-ArgumentList ('/d /s /c ""' + $env:MAGERIE_APP + '" --headless --parent-pipe <NUL 2>"${said}""')`,
            },
        ]
        await withWinShell(k, async (id, seen) => {
            for (const c of cases) {
                // Waited on with a cap, so a red run's app is still found
                // (the started process, or cmd's child) for the sweep.
                send(`${c.start(c.said)}; $null = $r.Handle; ${winTag(`${c.tag}PID`, "$($r.Id)")}; ` +
                    `$t0 = Get-Date; $done = $r.WaitForExit(20000); ${winTag(`${c.tag}MS`, "$([int]((Get-Date) - $t0).TotalMilliseconds)")}; ` +
                    `$kid = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($r.Id)" | ForEach-Object ProcessId) + 0; ${winTag(`${c.tag}KID`, "$($kid[0])")}; ` +
                    `if ($done) { ${winTag(c.tag, "$($r.ExitCode)")} } else { ${winTag(c.tag, "999")} }`)
                await waitReal(`stdin ${c.stdin}: the pid`, () => tagOf(id, `${c.tag}PID`) > 1, 15000)
                seen.push(tagOf(id, `${c.tag}PID`))
                await waitReal(`stdin ${c.stdin}: the exit`, () => tagOf(id, c.tag) >= 0, 40000)
                if (tagOf(id, `${c.tag}KID`) > 0) seen.push(tagOf(id, `${c.tag}KID`))
                const read = fs().readFile(c.said)
                const text = read.ok ? read.value : ""
                const code = tagOf(id, c.tag)
                expect(code === 2 ? `stdin ${c.stdin}: refused` : `stdin ${c.stdin}: exit ${code} after ${tagOf(id, `${c.tag}MS`)} ms: ${text.slice(-400)}`)
                    .toBe(`stdin ${c.stdin}: refused`)
                expect(text).toContain(line)
            }
            // Before anything started: no runtime file, so no agent server.
            const listed = fs().readDir(k.runDir)
            expect(listed.ok ? listed.value.filter(e => e.name.endsWith(".info")).map(e => e.name) : []).toEqual([])
        })
    })
}, { platformGated: !WINDOWS })

// Windows: `magerie run` with no PowerShell between (src/tools/route/run.cpp).
// magerie.cmd hands `run` to magerie-route first; the same pipe-held contract
// as the launcher above, and a decline (exit 120, nothing printed) for what
// only the launcher does.
describeIf(AVAILABLE && WINDOWS, "magerie run through magerie-route, no PowerShell (#1286)", () => {
    test("a run answers and ends the app it started: no process, no runtime file", { timeout: 90000 }, async () => {
        const k = makeWinKit()
        const file = winScript(k, "quick.js", "const t = Date.now()\nwhile (Date.now() - t < 1500) {}\nreturn \"rr-quick-done\"\n")
        await withWinShell(k, async (id, seen) => {
            send(`& '${routePath()}' run '${file}' -- 'a b' > '${k.out}' 2>&1; ${winTag("RA", "$LASTEXITCODE")}`)
            const pid = await appUp(k)
            seen.push(pid)
            await waitReal("the run's exit", () => tagOf(id, "RA") >= 0, 60000)
            const out = fs().readFile(k.out)
            expect(tagOf(id, "RA") === 0 ? "the run answered" : `exit ${tagOf(id, "RA")}: ${out.ok ? out.value : ""}`).toBe("the run answered")
            expect(out.ok && out.value.includes("rr-quick-done")).toBe(true)
            expect(out.ok && out.value.includes(`magerie: on ${pid}`) ? "the target named" : (out.ok ? out.value.slice(-300) : "")).toBe("the target named")
            expect(alive(pid) ? "its app still runs" : "its app is gone").toBe("its app is gone")
            expect(fs().exists(fs().join(k.runDir, `${pid}.info`))).toBe(false)
        })
    })

    test("a run ended mid-script leaves no app: the pipe closes and the app quits", { timeout: 90000 }, async () => {
        const k = makeWinKit()
        const file = winScript(k, "spin.js", "const t = Date.now()\nwhile (Date.now() - t < 4000) {}\nreturn \"rr-spin-done\"\n")
        await withWinShell(k, async (id, seen) => {
            send(`$cli = Start-Process -PassThru -NoNewWindow -FilePath '${routePath()}' -ArgumentList @('run', '"${file}"') ` +
                `-RedirectStandardOutput '${k.out}' -RedirectStandardError '${k.err}'; ${winTag("CLI", "$($cli.Id)")}`)
            await waitReal("the run's pid", () => tagOf(id, "CLI") > 1, 15000)
            seen.push(tagOf(id, "CLI"))
            const pid = await appUp({ runDir: k.runDir, out: k.err })
            seen.push(pid)
            await wallSleep(500)
            send(`try { $cli.Kill(); $cli.WaitForExit(); ${winTag("KILLED", "0")} } catch { ${winTag("KILLED", "1")} }`)
            await waitReal("the end of the run", () => tagOf(id, "KILLED") >= 0, 15000)
            expect(tagOf(id, "KILLED")).toBe(0)
            // The script ends 4 s after it started, then the quit runs: well
            // inside the watchdog's 15 s.
            const took = await goneWithin(pid, 12000)
            expect(took >= 0 ? "the app went with its run" : `the app outlived its run; it printed: ${winCliOut(k).slice(-300)}`)
                .toBe("the app went with its run")
            const log = appLog(k, pid)
            expect(log).toContain("[headless] the parent's pipe closed: quitting")
            expect(log.includes("ending it") ? "the watchdog ended it" : "it quit").toBe("it quit")
        })
    })

    test("run --light: the app's Direct3D device is WARP, off the graphics card", { timeout: 90000 }, async () => {
        const k = makeWinKit()
        const file = winScript(k, "light.js", "return \"rr-light-done\"\n")
        await withWinShell(k, async (id, seen) => {
            send(`& '${routePath()}' run --light '${file}' > '${k.out}' 2>&1; ${winTag("RL", "$LASTEXITCODE")}`)
            const pid = await appUp(k)
            seen.push(pid)
            await waitReal("the run's exit", () => tagOf(id, "RL") >= 0, 60000)
            const out = fs().readFile(k.out)
            expect(tagOf(id, "RL") === 0 ? "the run answered" : `exit ${tagOf(id, "RL")}: ${out.ok ? out.value : ""}`).toBe("the run answered")
            expect(out.ok && out.value.includes("rr-light-done")).toBe(true)
            expect(appLog(k, pid)).toContain("no window, on the CPU (WARP)")
        })
    })

    test("what only the launcher does declines with 120 and prints nothing", { timeout: 60000 }, async () => {
        const k = makeWinKit()
        const file = winScript(k, "never.js", "return 1\n")
        const cases = [
            { tag: "DT", args: "run --types" },
            { tag: "DM", args: `run '${fs().join(k.root, "missing.js")}'` },
            { tag: "DU", args: `run '${file}' --bogus` },
            { tag: "DE", args: `run '${file}'`, env: "$env:MAGERIE_TARGET = 'someone'; " },
        ]
        await withWinShell(k, async (id) => {
            for (const c of cases) {
                const said = fs().join(k.root, `${c.tag}.txt`)
                send(`${c.env ?? ""}& '${routePath()}' ${c.args} > '${said}' 2>&1; ${winTag(c.tag, "$LASTEXITCODE")}; Remove-Item Env:MAGERIE_TARGET -ErrorAction SilentlyContinue`)
                await waitReal(`${c.args}: the exit`, () => tagOf(id, c.tag) >= 0, 15000)
                const read = fs().readFile(said)
                expect(`${c.args}: exit ${tagOf(id, c.tag)}, printed "${(read.ok ? read.value : "").trim()}"`).toBe(`${c.args}: exit 120, printed ""`)
            }
            const listed = fs().readDir(k.runDir)
            expect(listed.ok ? listed.value.filter(e => e.name.endsWith(".info")).map(e => e.name) : []).toEqual([])
        })
    })
}, { platformGated: !WINDOWS })
