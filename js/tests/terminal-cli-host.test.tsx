// `magerie --host <machine> ...` (docs/design/driving-magerie.md, Road 1): the
// same command against a Magerie on another machine, over ssh. A stand-in
// `ssh` (MAGERIE_SSH) runs the far command right here under a second HOME,
// so the real parts run end to end with no network: the local CLI, the far
// shell's command line, the far ~/.magerie/bin shim, magerie-route call, the
// far token and runtime file, and this process's agent server answering.
// Pins: the far end resolves and guards; a picture to import travels as
// bytes and the far copy is gone after; a picture and a ui screenshot come
// back as bytes in the answer (pictureBack: the far app writes no file) to a
// local path; --target and --host work after the command too; 409 / 422 /
// not found keep the CLI's exit codes; verbs that need this machine's files
// are refused; an unreachable host says so.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec, agentDirOf } from "./terminal-cli-harness"

const PORT = TEST_PORTS.cliHost
const TOKEN = "h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0h0"
const PICTURE_BACK = "application/x-magerie-picture"

function scratch(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-host-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

interface Seen { path: string; auth: string; body: Record<string, unknown>; fileText: string | null }

describeIf(AVAILABLE && !WINDOWS, "magerie --host: another machine's Magerie over ssh", () => {
    test("list, guard, import bytes, picture bytes, exit codes, refusals", { timeout: 120000 }, async () => {
        const mcp = mcpOf()!
        const far = scratch("far")
        const farMagerie = magerie.fs.join(far, ".magerie")
        const farRun = magerie.fs.join(farMagerie, "run")
        const farTmp = magerie.fs.join(far, "tmp")
        magerie.fs.mkdir(farRun, true)
        magerie.fs.mkdir(farTmp, true)
        magerie.fs.writeFile(magerie.fs.join(farMagerie, "mcp-token"), TOKEN)
        const local = scratch("local")
        const localTmp = magerie.fs.join(local, "tmp")
        magerie.fs.mkdir(localTmp, true)

        const dir = stageScripts(["magerie"])
        const cli = magerie.fs.join(dir, "magerie")
        // The far machine's shim, as Magerie writes it there.
        magerie.fs.mkdir(magerie.fs.join(farMagerie, "bin"), true)
        writeExec(magerie.fs.join(magerie.fs.join(farMagerie, "bin"), "magerie"), `#!/bin/sh\nexec '${cli}' "$@"\n`)
        // The stand-in ssh: options dropped, the far command run by sh there.
        const sshLog = magerie.fs.join(local, "ssh.log")
        const fakeSsh = magerie.fs.join(local, "fake-ssh")
        writeExec(fakeSsh, [
            "#!/bin/sh",
            "while [ $# -gt 0 ]; do case \"$1\" in -o) shift 2 ;; -*) shift ;; *) break ;; esac; done",
            "host=\"$1\"; shift",
            `printf '%s %s\\n' "$host" "$*" >> '${sshLog}'`,
            "[ \"$host\" = pc ] || { echo 'ssh: Could not resolve hostname' \"$host\" >&2; exit 255; }",
            `HOME='${far}' MAGERIE_AGENT_DIR='${agentDirOf(far)}' TMPDIR='${farTmp}' exec sh -c "$*"`,
            "",
        ].join("\n"))
        const picture = magerie.fs.join(local, "seed.png")
        magerie.fs.writeFile(picture, "SEED-PICTURE-BYTES 1234")

        const seen: Seen[] = []
        const unset = "-u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID -u MAGERIE_MCP_WINDOW -u MAGERIE_MCP_SHELL_TOKEN -u MAGERIE_TARGET -u MAGERIE_INSTANCE -u MAGERIE_HOST"
        const cmd = (argv: string, tag: string) =>
            `cd '${local}'; env ${unset} HOME='${local}' MAGERIE_AGENT_DIR='${agentDirOf(local)}' TMPDIR='${localTmp}' MAGERIE_SSH='${fakeSsh}' ${cli} ${argv}; echo ${tag}=$?`
        const exitOf = (tag: string, id: string): number => {
            const m = new RegExp(`(^|\\n)${tag}=(\\d+)`, "m").exec(screen(id))
            return m ? Number(m[2]) : -1
        }
        const id = magerie.terminal.createSession(220, 50)
        let clears = 0
        const step = async (argv: string, tag: string) => {
            clears++
            await run(id, `clear; printf 'cl%s\\n' ${clears}x`, new RegExp(`(^|\\n)cl${clears}x`, "m"), `${tag} clear`)
            await run(id, cmd(argv, tag), new RegExp(`(^|\\n)${tag}=\\d+`, "m"), tag)
            return exitOf(tag, id)
        }
        try {
            await openShell(id)
            mcp._setRuntimeDirForTests(farRun)
            expect(mcp.startServer(PORT, (req) => {
                // The busy probe (GET /): answered at once.
                if (req.path !== "/cli") return { status: 200, contentType: "text/plain", body: "ok" }
                const body = JSON.parse(req.body || "{}") as Record<string, unknown>
                const args = (body.args ?? {}) as Record<string, unknown>
                const images = (args.images ?? []) as Array<{ filePath: string }>
                const inPath = images[0]?.filePath
                const read = inPath ? magerie.fs.readFile(inPath) : null
                seen.push({ path: req.path, auth: req.authorization ?? "", body, fileText: read && read.ok ? read.value : null })
                const acted = [{ key: "X-Magerie-Target", value: "far/w1 \"Foobar\" untitled" }]
                // As the app answers pictureBack (transport.ts): the PNG's
                // base64, then the text with the near path's stand-in.
                if (body.tool === "picture" && body.pictureBack === true) {
                    return { status: 200, contentType: PICTURE_BACK, headers: acted, body: "RkFSLVBORy1CWVRFUyA1Njc4" /* FAR-PNG-BYTES 5678 */ + `\n${JSON.stringify({ nodeId: "n1", filePath: "@MAGERIE_OUT@" }, null, 2)}` }
                }
                if (body.op === "ui" && body.pictureBack === true) {
                    return { status: 200, contentType: PICTURE_BACK, headers: acted, body: "RkFSLVNDUkVFTiA0Mg==" /* FAR-SCREEN 42 */ + "\n@MAGERIE_OUT@" }
                }
                if (body.tool === "refuse_change") return { status: 409, contentType: "text/plain", body: "magerie: 2 Magerie windows are open, so a change needs --target." }
                if (body.tool === "bad_tool") return { status: 422, contentType: "text/plain", headers: acted, body: "Unknown tool: bad_tool" }
                return { status: 200, contentType: "text/plain", headers: acted, body: "{\"imported\":1}" }
            })).toBe(true)

            // The list of the far machine, through its own router.
            expect(await step("--host pc list", "h1")).toBe(0)
            expect(/(^|\n)\S.*\d+\/w\d+\s+window/m.test(screen(id)) || /\d+\s+window/.test(screen(id))).toBe(true)

            // An import: the bytes travel; the far end posts its own token, the
            // guard it resolved, and nothing naming the caller (the title bar
            // chip that showed it is gone).
            expect(await step("--host pc import seed.png", "h2")).toBe(0)
            const imp = seen[seen.length - 1]
            expect(imp.path).toBe("/cli")
            expect(imp.auth).toBe(`Bearer ${TOKEN}`)
            expect(imp.body.guard).toBe("only")
            expect(imp.body.client).toBe(undefined)
            expect(imp.body.tool).toBe("import_images")
            expect(imp.fileText).toBe("SEED-PICTURE-BYTES 1234")
            const farIn = String(((imp.body.args as Record<string, unknown>).images as Array<{ filePath: string }>)[0].filePath)
            expect(farIn.startsWith(magerie.fs.join(farTmp, "magerie-incoming"))).toBe(true)
            expect(magerie.fs.exists(farIn)).toBe(false)
            expect(screen(id).includes("magerie: on pc: far/w1 \"Foobar\" untitled")).toBe(true)

            // A video travels the same way and keeps its own name (the far
            // copy is renamed); --link needs the file where Magerie runs, so
            // it is refused here; a video's address goes as it is, no bytes.
            magerie.fs.writeFile(magerie.fs.join(local, "Harbour Dawn.mp4"), "SEED-VIDEO-BYTES")
            expect(await step("--host pc import 'Harbour Dawn.mp4'", "h2v")).toBe(0)
            const vid = seen[seen.length - 1]
            const vidItem = ((vid.body.args as Record<string, unknown>).images as Array<{ filePath: string; label?: string }>)[0]
            expect(vidItem.label).toBe("Harbour Dawn")
            expect(vidItem.filePath.startsWith(magerie.fs.join(farTmp, "magerie-incoming"))).toBe(true)
            expect(vid.fileText).toBe("SEED-VIDEO-BYTES")
            // A sound too (audio as video).
            magerie.fs.writeFile(magerie.fs.join(local, "Morning Birds.m4a"), "SEED-SOUND-BYTES")
            expect(await step("--host pc import 'Morning Birds.m4a'", "h2a")).toBe(0)
            const snd = seen[seen.length - 1]
            const sndItem = ((snd.body.args as Record<string, unknown>).images as Array<{ filePath: string; label?: string }>)[0]
            expect(sndItem.label).toBe("Morning Birds")
            expect(sndItem.filePath.endsWith(".m4a")).toBe(true)
            expect(snd.fileText).toBe("SEED-SOUND-BYTES")
            // Under the label given, beside the node it answers: the file's
            // name gives way to --label.
            expect(await step("--host pc import 'Morning Birds.m4a' --beside Flowers --label 'Flowers: the hum'", "h2b")).toBe(0)
            const sndBeside = ((seen[seen.length - 1].body.args as Record<string, unknown>).images as Array<{ label?: string; beside?: string }>)[0]
            expect([sndBeside.label, sndBeside.beside]).toEqual(["Flowers: the hum", "Flowers"])
            const sentBefore = seen.length
            expect(await step("--host pc import --link 'Harbour Dawn.mp4'", "h2l")).toBe(2)
            expect(screen(id).includes("with --host the file is on this machine")).toBe(true)
            expect(seen.length).toBe(sentBefore)
            expect(await step("--host pc import https://cdn.example.com/a.mp4", "h2u")).toBe(0)
            expect(seen.length).toBe(sentBefore + 1)
            expect(((seen[sentBefore].body.args as Record<string, unknown>).images as unknown[])[0]).toEqual({ url: "https://cdn.example.com/a.mp4", place: "view" })
            expect(seen[sentBefore].fileText).toBe(null)

            // A picture comes back as bytes in the answer: the far app is
            // asked for no file (nothing there for its write guard to refuse),
            // and the local path is printed where the far answer left room.
            expect(await step("--host pc picture n1", "h3")).toBe(0)
            const pic = seen[seen.length - 1]
            expect(pic.body.pictureBack).toBe(true)
            expect("filePath" in (pic.body.args as Record<string, unknown>)).toBe(false)
            const printed = /"filePath": "([^"]+)"/.exec(screen(id))
            expect(printed !== null).toBe(true)
            expect(printed![1].startsWith(far)).toBe(false)
            const back = magerie.fs.readFile(printed![1])
            expect(back.ok && back.value).toBe("FAR-PNG-BYTES 5678")
            expect(magerie.fs.exists(magerie.fs.join(farTmp, "magerie-pictures"))).toBe(false)

            // A ui screenshot too: its path is this machine's, -o or not.
            expect(await step("--host pc ui screenshot shot.png", "h3s")).toBe(0)
            const shot = seen[seen.length - 1]
            expect(shot.body.op).toBe("ui")
            expect(shot.body.pictureBack).toBe(true)
            expect(shot.body.argv).toEqual(["screenshot"])
            const shotPath = magerie.fs.join(local, "shot.png")
            expect(screen(id).includes(shotPath)).toBe(true)
            const shotBack = magerie.fs.readFile(shotPath)
            expect(shotBack.ok && shotBack.value).toBe("FAR-SCREEN 42")
            expect(await step("--host pc ui screenshot", "h3t")).toBe(0)
            const dflt = /(\S+\/ui-\d{8}-\d{6}\.png)/.exec(screen(id))
            expect(dflt !== null && !dflt[1].startsWith(far)).toBe(true)
            const dfltBack = magerie.fs.readFile(dflt![1])
            expect(dfltBack.ok && dfltBack.value).toBe("FAR-SCREEN 42")

            // --host and --target after the command, as an agent types them.
            expect(await step("import seed.png --host pc", "h3a")).toBe(0)
            expect(seen[seen.length - 1].fileText).toBe("SEED-PICTURE-BYTES 1234")
            expect(await step("import seed.png --target nosuch --host pc", "h3b")).toBe(3)
            expect(screen(id).includes("No running Magerie matches --target nosuch")).toBe(true)
            expect(await step("board --host=pc --target=nosuch", "h3c")).toBe(3)
            expect(screen(id).includes("No running Magerie matches --target nosuch")).toBe(true)

            // The CLI's exit codes hold across the wire.
            expect(await step("--host pc call refuse_change '{}'", "h4")).toBe(4)
            expect(screen(id).includes("a change needs --target")).toBe(true)
            expect(await step("--host pc call bad_tool '{}'", "h5")).toBe(22)
            expect(screen(id).includes("Unknown tool: bad_tool")).toBe(true)
            expect(await step("--host pc --target nosuch board", "h6")).toBe(3)
            expect(screen(id).includes("No running Magerie matches --target nosuch")).toBe(true)

            // This machine's files: not over --host yet. No such host: exit 3.
            expect(await step("--host pc start", "h7")).toBe(2)
            expect(screen(id).includes("does not run over --host yet")).toBe(true)
            expect(await step("--host nohost board", "h8")).toBe(3)
            expect(screen(id).includes("could not reach nohost over ssh")).toBe(true)

            // One shell probe for pc, kept: every later call is the call alone.
            const log = magerie.fs.readFile(sshLog)
            const probes = (log.ok ? log.value : "").split("\n").filter(l => l.startsWith("pc echo"))
            expect(probes.length).toBe(1)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
            mcp._setRuntimeDirForTests("")
        }
    })
}, { platformGated: WINDOWS })
