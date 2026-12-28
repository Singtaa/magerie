// Named boards (docs/design/driving-magerie.md, "Names"): a window is reached
// by its board name, the title bar pill, from any shell. One runtime file for
// this live process with three windows, each on its own port; `magerie
// --target <spec> env` prints the URL the router chose, so no server has to
// answer. Pins: case-insensitive, exact before prefix before part, a file
// name too, ambiguity refused with what tells them apart, the frontmost for
// a bare read, a Terminal node's home window, the list with the name first,
// and a board named like another window's file refused with both.

import { describeIf, test, expect } from "./framework"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec, agentDirOf } from "./terminal-cli-harness"
import { buildCliShim } from "../src/mcp"

function scratchHome(): string {
    const home = magerie.fs.join(magerie.fs.tempDir, `magerie-names-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(magerie.fs.join(magerie.fs.join(home, ".magerie"), "run"), true)
    return home
}

/** This process's own runtime entry, read once from a probe dir. */
function ownEntry(): Record<string, string> {
    const mcp = mcpOf()!
    const probe = magerie.fs.join(magerie.fs.tempDir, `magerie-names-probe-${Date.now()}`)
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

/** A shell outside any Terminal node (or, with home, inside one). */
function cmd(cli: string, home: string, argv: string, tag: string, homeWindow?: { pid: string; window: string }): string {
    const unset = "-u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID -u MAGERIE_MCP_WINDOW -u MAGERIE_MCP_SHELL_TOKEN -u MAGERIE_TARGET -u MAGERIE_INSTANCE"
    const homeVars = homeWindow ? `MAGERIE_MCP_PID=${homeWindow.pid} MAGERIE_MCP_WINDOW=${homeWindow.window} ` : ""
    return `env ${unset} HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} ${homeVars}${cli} ${argv}; echo ${tag}=$?`
}

const exitOf = (tag: string, id: string): number => {
    const m = new RegExp(`(^|\\n)${tag}=(\\d+)`, "m").exec(screen(id))
    return m ? Number(m[2]) : -1
}
/** The port of the URL printed after the tag's command, from `env`. */
const portAfter = (tag: string, id: string): string => {
    const text = screen(id)
    const end = text.search(new RegExp(`(^|\\n)${tag}=\\d+`, "m"))
    const before = end >= 0 ? text.slice(0, end) : text
    const urls = [...before.matchAll(/MAGERIE_MCP_URL=http:\/\/127\.0\.0\.1:(\d+)\/mcp/g)]
    return urls.length ? urls[urls.length - 1][1] : ""
}

describeIf(AVAILABLE && !WINDOWS, "magerie CLI: windows by board name (named boards)", () => {
    test("exact, prefix, part, a file name, ambiguity, frontmost, home, and the list", { timeout: 120000 }, async () => {
        const own = ownEntry()
        expect(own.pid > "").toBe(true)
        const home = scratchHome()
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        magerie.fs.writeFile(magerie.fs.join(runDir, `${own.pid}.info`), [
            `pid=${own.pid}`, "app=Magerie", "kind=window", "started=1000", "server=on", "port=7101",
            "url=http://127.0.0.1:7101/mcp", `bin=${own.bin}`,
            "window=w1 port=7101 focused=5 dirty=no board=Foobar document=untitled",
            "window=w2 port=7102 focused=9 dirty=yes board=Foobar%20Two document=/tmp/names/ogre-head.mage",
            "window=w3 port=7103 focused=1 dirty=no board=Board%203 document=untitled", "",
        ].join("\n"))
        const dir = stageScripts(["magerie"])
        const cli = magerie.fs.join(dir, "magerie")
        const id = magerie.terminal.createSession(220, 40)
        try {
            await openShell(id)
            let clears = 0
            // The typed line holds "cl%s", the output "clN": wait for the output.
            const clearScreen = async (label: string) => {
                clears++
                await run(id, `clear; printf 'cl%s\\n' ${clears}x`, new RegExp(`(^|\\n)cl${clears}x`, "m"), label)
            }
            const resolveTo = async (argv: string, tag: string, port: string, homeWindow?: { pid: string; window: string }) => {
                await run(id, cmd(cli, home, argv, tag, homeWindow), new RegExp(`(^|\\n)${tag}=\\d+`, "m"), tag)
                expect(exitOf(tag, id)).toBe(0)
                expect(portAfter(tag, id)).toBe(port)
                await clearScreen(`${tag} clear`)
            }

            // Exact, in any case, wins over the prefix "Foobar Two".
            await resolveTo("--target foobar env", "n1", "7101")
            // A prefix of one name; a part of one name; the file's stem.
            await resolveTo("--target 'foobar t' env", "n2", "7102")
            await resolveTo("--target 'rd 3' env", "n3", "7103")
            await resolveTo("--target ogre-head env", "n4", "7102")
            // An id from the list.
            await resolveTo(`--target ${own.pid}/w3 env`, "n5", "7103")

            // A part two names share: exit 4, both candidates by name.
            await run(id, cmd(cli, home, "--target oba env", "n6"), /(^|\n)n6=\d+/m, "n6")
            expect(exitOf("n6", id)).toBe(4)
            expect(screen(id).includes("matches 2 windows")).toBe(true)
            expect(screen(id).includes("\"Foobar\"") && screen(id).includes("\"Foobar Two\"")).toBe(true)
            await clearScreen("n6 clear")

            // Nothing matches: exit 3, and what is open.
            await run(id, cmd(cli, home, "--target nosuch env", "n7"), /(^|\n)n7=\d+/m, "n7")
            expect(exitOf("n7", id)).toBe(3)
            expect(screen(id).includes("No running Magerie matches --target nosuch")).toBe(true)
            expect(screen(id).includes("\"Board 3\"")).toBe(true)
            await clearScreen("n7 clear")

            // Nothing named: the frontmost (focused last); a Terminal node's
            // shell, its own window.
            await resolveTo("env", "n8", "7102")
            await resolveTo("env", "n9", "7103", { pid: own.pid, window: "w3" })

            // The list: the board name first, each window once; JSON too.
            await run(id, cmd(cli, home, "list", "n10"), /(^|\n)n10=\d+/m, "n10")
            expect(exitOf("n10", id)).toBe(0)
            expect(new RegExp(`(^|\\n)"Foobar"  ${own.pid}/w1  window`, "m").test(screen(id))).toBe(true)
            expect(new RegExp(`(^|\\n)"Foobar Two"  ${own.pid}/w2  window  .*unsaved  frontmost`, "m").test(screen(id))).toBe(true)
            await clearScreen("n10 clear")
            await run(id, cmd(cli, home, "list --json", "n11"), /(^|\n)n11=\d+/m, "n11")
            expect(exitOf("n11", id)).toBe(0)
            expect(screen(id).includes("\"board\":\"Board 3\"")).toBe(true)

            // The ~/.magerie/bin shim reaches the same router: through the
            // live Magerie's own bundle CLI (its run file's bin=).
            const shimDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "bin")
            magerie.fs.mkdir(shimDir, true)
            writeExec(magerie.fs.join(shimDir, "magerie"), buildCliShim(false, cli))
            await resolveTo("--target foobar env", "n13", "7101")
            const viaShim = cmd(`${shimDir}/magerie`, home, "--target 'board 3' env", "n14")
            await run(id, viaShim, /(^|\n)n14=\d+/m, "n14")
            expect(exitOf("n14", id)).toBe(0)
            expect(portAfter("n14", id)).toBe("7103")

            // A board renamed to another window's file name: both answer to
            // it, so a change is refused with both, not sent to the file.
            magerie.fs.writeFile(magerie.fs.join(runDir, `${own.pid}.info`), [
                `pid=${own.pid}`, "app=Magerie", "kind=window", "started=1000", "server=on", "port=7101",
                "url=http://127.0.0.1:7101/mcp", `bin=${own.bin}`,
                "window=w2 port=7102 focused=9 dirty=yes board=Ogre%20board document=/tmp/names/ogre-head.mage",
                "window=w4 port=7104 focused=2 dirty=no board=ogre-head document=untitled", "",
            ].join("\n"))
            await clearScreen("n15 pre")
            await run(id, cmd(cli, home, "--target ogre-head env", "n15"), /(^|\n)n15=\d+/m, "n15")
            expect(exitOf("n15", id)).toBe(4)
            expect(screen(id).includes("matches 2 windows")).toBe(true)
            expect(screen(id).includes(`${own.pid}/w2`) && screen(id).includes(`${own.pid}/w4`)).toBe(true)
            await clearScreen("n15 clear")
            // The file's full path still names the one window.
            await resolveTo("--target /tmp/names/ogre-head.mage env", "n16", "7102")

            // The help fits one screen.
            await run(id, `${cli} help | wc -l | tr -d ' ' | sed 's/^/lines=/'`, /(^|\n)lines=\d+/m, "help lines")
            const lines = Number(/(^|\n)lines=(\d+)/m.exec(screen(id))![2])
            expect(lines > 10 && lines <= 40).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
        }
    })
}, { platformGated: WINDOWS })
