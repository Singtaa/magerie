// `magerie voice` from a real shell (docs/design/voice-notes.md section
// 10.2c): the repo's script in a Terminal node, against the app's own /cli
// voice op on a test port. A `--listen` stopped by a signal (Ctrl+C here; a
// background command's stop is a TERM to its tree) is off the panel's list at
// once, not when its 45 s call runs out; `--leave` is a plain call; the
// default name says which agent runs it; a listen prints the note whole, and
// `--read N` asks for note N again. A note
// is text only: from its mark lines alone, `magerie
// picture` gets the node's picture at full size and a video's frame at the
// time the note gives.

import { describeIf, test, expect, pressKey } from "./framework"
import { TEST_PORTS } from "./ports"
import { AVAILABLE as TERMINAL, WINDOWS, mcpOf, screen, openShell, run, stageScripts, writeExec, waitReal, agentDirOf } from "./terminal-cli-harness"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import type { MCPAppRefs, TransportRequest, TransportResponse } from "../src/mcp"
import { findMarks, markedText, noteSections, resetVoiceDelivery, saveVoiceNote, sendVoicePoke, setVoiceNotesOn, voiceAgents, voiceNotesRun } from "../src/voice"
import { _deliverVoiceNoteForTests, _dropVoiceNotesForTests, _forgetVoiceSwitchForTests } from "../src/voice/testing"
import type { VoiceAct } from "../src/voice"
import { createGraphNode } from "../src/node-graph"

const AVAILABLE = TERMINAL && !WINDOWS && voiceNotesRun()

function cliServer() {
    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: [], connections: [] }), getDocumentName: () => "Voice shell", getFilePath: () => null, getIsDirty: () => false,
        dispatchAction: () => {}, getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    }
    return createMCPServer(createMCPContext(refs))
}

describeIf(AVAILABLE, "magerie voice in a real shell: connect, stop, leave", () => {
    test("a stopped --listen leaves the list at once; --leave and the default names", { timeout: 60000 }, async () => {
        const mcp = magerie.mcp
        const server = cliServer()
        const sent: { op?: string; listener?: string; name?: string; folder?: string; leave?: boolean }[] = []
        let onLeave: (() => void) | null = null
        resetVoiceDelivery()
        expect(mcp.startServer(TEST_PORTS.cliVoice, (req: TransportRequest): TransportResponse => {
            if (!req.path.startsWith("/cli")) return { status: 200, contentType: "text/plain", body: "" }
            const op = JSON.parse(req.body) as (typeof sent)[number]
            sent.push(op)
            if (op.leave) onLeave?.()
            void handleCliRequest(server, req.body, { initialized: false }).then((r) => { magerie.mcp.completeRequest(req.requestId, r) })
            return { status: 0, contentType: "", body: "", deferred: true }
        })).toBe(true)
        const dir = stageScripts(["magerie"])
        const helper = magerie.fs.join(dir, "helper")
        writeExec(helper, '#!/bin/sh\nprintf \'{"Authorization": "Bearer VOICE-SHELL-TOKEN"}\'\n')
        const cli = magerie.fs.join(dir, "magerie")
        const env = `MAGERIE_MCP_URL=http://127.0.0.1:${TEST_PORTS.cliVoice}/mcp MAGERIE_MCP_HELPER=${helper}`
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            // Connect: listed under the name given while its call waits.
            for (const ch of `env -u CLAUDECODE -u CODEX_THREAD_ID ${env} ${cli} voice --listen --name Builder; echo vl=$?`) pressKey(ch, ch)
            pressKey("Enter", "Enter")
            await waitReal("Builder listed", () => voiceAgents().some((a) => a.name === "Builder"), 15000)
            const listen = sent.find((b) => b.op === "voice" && !b.leave)
            expect(listen?.name).toBe("Builder")
            expect((listen?.folder ?? "").length).toBeGreaterThan(0)
            expect(/^sh-\d+$/.test(listen?.listener ?? "")).toBe(true)

            // Stop it: off the list well inside the 5 s between calls, its call still open in the app.
            const stoppedAt = Date.now()
            pressKey("c", "KeyC", magerie.Modifier.Ctrl)
            await waitReal("Builder gone", () => voiceAgents().length === 0, 4000)
            expect(Date.now() - stoppedAt).toBeLessThan(4000)
            // The terminal echoes ^C on the line before it.
            await waitReal("the listen's exit", () => /(^|\n)(\^C)?vl=\d+/m.test(screen(id)), 5000)
            expect(/(^|\n)(\^C)?vl=130( |$)/m.test(screen(id))).toBe(true)
            const leftOnExit = sent.find((b) => b.leave === true)
            expect(leftOnExit?.listener).toBe(listen?.listener)

            // The signal reaches the shell alone, not its call: a call in the
            // foreground held the shell for the call's 45 s (#1485). A note
            // sent in that moment is printed, as the line that reads it.
            for (const [sig, code, name] of [["TERM", 143, "Alone"], ["HUP", 129, "Handed"]] as const) {
                if (name === "Handed") onLeave = () => { sendVoicePoke(voiceAgents().find((a) => a.name === name)!.id, { note: 41, at: Date.now(), board: "Late", target: "" }) }
                for (const ch of `clear; ${env} ${cli} voice --listen --name ${name} & p=$!`) pressKey(ch, ch)
                pressKey("Enter", "Enter")
                const mine = () => sent.filter((b) => b.name === name && !b.leave)
                await waitReal(`${name}'s second call`, () => mine().length >= 2, 15000)
                await run(id, `kill -${sig} $p; wait $p; echo v${sig}=$?`, new RegExp(`(^|\\n)v${sig}=\\d+`, "m"), `${sig} to the shell alone`)
                expect(new RegExp(`(^|\\n)v${sig}=${code}( |$)`, "m").test(screen(id))).toBe(true)
                expect(voiceAgents()).toEqual([])
                expect(sent.filter((b) => b.leave && b.listener === mine()[0].listener)).toHaveLength(1)
                expect(screen(id).includes('Voice note 41 on board "Late" is ready: magerie voice --read 41')).toBe(name === "Handed")
                onLeave = null
            }

            // Refused (Voice Notes switched off): exit 22 and the app's words, on
            // stderr, since stdout is only ever a note.
            _forgetVoiceSwitchForTests()
            setVoiceNotesOn(false)
            for (const [flag, tag] of [["--listen", "off1"], ["--timeout 1", "off2"]]) {
                await run(id, `clear; ${env} ${cli} voice ${flag} --name Off 2>&1 >/dev/null | sed 's/^/err: /'; ${env} ${cli} voice ${flag} --name Off 2>/dev/null; echo ${tag}=$?`, new RegExp(`(^|\\n)${tag}=\\d+`, "m"), `voice ${flag}, switched off`)
                const shown = screen(id)
                expect(new RegExp(`(^|\\n)${tag}=22( |$)`, "m").test(shown)).toBe(true)
                expect(shown.split("Voice Notes is off.").length - 1).toBe(1)
                expect(/(^|\n)err: magerie: Voice Notes is off\. The person can turn it on/m.test(shown)).toBe(true)
            }
            _forgetVoiceSwitchForTests()

            // Disconnect by name: not an error when it already left.
            await run(id, `${env} ${cli} voice --leave --name Builder; echo vv=$?`, /(^|\n)vv=\d+/m, "voice --leave")
            expect(/(^|\n)vv=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("Not listed: no agent named Builder was listening.")
            const byName = sent.filter((b) => b.leave === true).pop()
            expect(byName?.name).toBe("Builder")
            expect(byName?.folder).toBe(listen?.folder)

            // The default name: the agent and the folder.
            await run(id, `env -u CODEX_THREAD_ID CLAUDECODE=1 ${env} ${cli} voice --timeout 0; echo vc=$?`, /(^|\n)vc=\d+/m, "Claude Code's default")
            expect(/(^|\n)vc=75( |$)/m.test(screen(id))).toBe(true)
            expect(voiceAgents().map((a) => a.name)).toEqual([`Claude Code: ${listen?.folder}`])
            resetVoiceDelivery()
            await run(id, `env -u CLAUDECODE CODEX_THREAD_ID=t1 MAGERIE_VOICE_TRY_CODEX=1 ${env} ${cli} voice --timeout 0; echo vx=$?`, /(^|\n)vx=\d+/m, "Codex's default")
            expect(voiceAgents().map((a) => a.name)).toEqual([`Codex: ${listen?.folder}`])
            expect(screen(id)).toContain("magerie: no note yet. Run this command again to keep listening.")

            // Each call says who makes it, and whether it is a --listen: Magerie refuses by that.
            const said = (from: number) => sent.slice(from).map((b) => b as { agent?: string; listen?: boolean; try?: boolean }).map((b) => [b.agent, b.listen, b.try])
            expect(said(sent.length - 1)).toEqual([["codex", undefined, true]])
            expect(said(sent.indexOf(listen!)).slice(0, 1)).toEqual([[undefined, true, undefined]])
            await run(id, `env CODEX_THREAD_ID=t1 CLAUDECODE=1 MAGERIE_VOICE_TRY_CODEX=1 ${env} ${cli} voice --timeout 0; echo vz=$?`, /(^|\n)vz=\d+/m, "both set")
            expect(said(sent.length - 1)).toEqual([["claudeCode", undefined, true]])

            // --read: the note a poke names; a number this window never had exits 22, saying so.
            await run(id, `${env} ${cli} voice --read 9; echo vr=$?`, /(^|\n)vr=\d+/m, "voice --read")
            expect(/(^|\n)vr=22( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("magerie: no voice note 9 in this window.")
            expect((sent.filter((b) => b.op === "voice").pop() as { read?: string } | undefined)?.read).toBe("9")

            // Several at once, as a poke for notes that waited names them; a list that is none is refused here.
            const spoken = (text: string): number => {
                const n = saveVoiceNote({ board: "Flowers", target: "", recordedAt: "", durationMs: 1000, text, words: [], marks: [], changes: [], acts: [], recording: { nodes: {}, cursor: [], laser: [], media: [] }, markShots: new Map() })
                _deliverVoiceNoteForTests(n)
                return n
            }
            const two = [spoken("make the well bigger"), spoken("and the rope thinner")]
            await run(id, `clear; ${env} ${cli} voice --read ${two.join(",")}; echo vs=$?`, /(^|\n)vs=\d+/m, "voice --read of two")
            expect(/(^|\n)vs=0( |$)/m.test(screen(id))).toBe(true)
            const shown = screen(id)
            expect(shown.indexOf("make the well bigger")).toBeGreaterThan(-1)
            expect(shown.indexOf("and the rope thinner")).toBeGreaterThan(shown.indexOf("make the well bigger"))
            await run(id, `${env} ${cli} voice --read 3,x; echo vw=$?`, /(^|\n)vw=\d+/m, "voice --read of no list")
            expect(/(^|\n)vw=2( |$)/m.test(screen(id))).toBe(true)

            // One step: the listen itself prints the note, as the person's own words, and no command to run for it.
            for (const ch of `clear; ${env} ${cli} voice --listen --name Smith; echo vo=$?`) pressKey(ch, ch)
            pressKey("Enter", "Enter")
            await waitReal("Smith listed", () => voiceAgents().some((a) => a.name === "Smith"), 15000)
            expect(sendVoicePoke(voiceAgents().find((a) => a.name === "Smith")!.id, { note: two[0], at: Date.now(), board: "Flowers", target: "" })).toBe("sent")
            await waitReal("the note is out", () => /(^|\n)vo=\d+/m.test(screen(id)), 10000)
            expect(/(^|\n)vo=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("The person said this to you in Magerie. The words are their own.")
            expect(screen(id)).toContain("make the well bigger")
            expect(screen(id)).not.toContain("is ready:")
            _dropVoiceNotesForTests()

            // An answer beside what it answers: --beside and --label ride
            // each picture of import_images.
            const pic = magerie.fs.join(magerie.fs.tempDir, "voice beside.png")
            expect(magerie.fs.writeFile(pic, "not read by the shell").ok).toBe(true)
            await run(id, `${env} ${cli} import "${pic}" --beside Flowers --label "Flowers: brighter"; echo im=$?`, /(^|\n)im=\d+/m, "import --beside")
            const call = sent.filter((b) => b.op === "call").pop() as { tool?: string; args?: { images?: Record<string, unknown>[] } } | undefined
            expect(call?.tool).toBe("import_images")
            expect(call?.args?.images).toEqual([{ filePath: pic, place: "view", beside: "Flowers", label: "Flowers: brighter" }])
            await run(id, `${env} ${cli} import "${pic}" --beside; echo ib=$?`, /(^|\n)ib=\d+/m, "import --beside, no node")
            expect(/(^|\n)ib=2( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("import: --beside needs a node's label or id")
            magerie.fs.delete(pic)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
            resetVoiceDelivery()
            _forgetVoiceSwitchForTests()
        }
    })
}, { platformGated: magerie.platform === "windows" })

/** A 1 x 1 PNG: what the mocked encoder hands back. */
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

describeIf(AVAILABLE, "a text-only note: the agent looks itself", () => {
    test("from a note's lines alone, magerie picture gets the node's picture at full size and the video's frame at its time", { timeout: 60000 }, async () => {
        const shot = createGraphNode({ type: "image", id: "shot-1", x: 0, y: 0 })
        shot.label = "Game screenshot"
        const trailer = createGraphNode({ type: "videoProxy", id: "trailer-1", x: 600, y: 0 })
        trailer.label = "Trailer"
        const encoded: { textureId: string; maxSize: number }[] = []
        const decoded: { path: string; time: number; maxDim: number }[] = []
        const clip = { kind: "video", timelineStart: 0, duration: 30, sourceIn: 0, speed: 1, sourceRef: { path: "/Users/artist/Movies/trailer.mov" } }
        const refs: MCPAppRefs = {
            getGraph: () => ({ nodes: [shot, trailer], connections: [] }), getDocumentName: () => "Voice look", getFilePath: () => null, getIsDirty: () => false,
            dispatchAction: () => {}, getBridge: () => null,
            pipeline: {
                getNodeOutput: (id: string) => id === "shot-1" ? { type: "image", handle: { textureId: "tex-shot", width: 1920, height: 1080 } }
                    : id === "trailer-1" ? { type: "video", descriptor: { width: 1280, height: 720, fps: 24, duration: 30, tracks: [{ kind: "video", clips: [clip] }] } } : null,
                execute: () => {}, setBlockingAssetLoads: () => {},
                encodeThumbnail: (textureId: string, _w: number, _h: number, maxSize: number) => { encoded.push({ textureId, maxSize }); return { base64: PNG_1PX, mime: "image/png" } },
                decodeVideoFrame: (path: string, time: number, maxDim: number) => { decoded.push({ path, time, maxDim }); return Promise.resolve({ textureId: "tex-frame", width: 1280, height: 720 }) },
            },
            undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
        } as unknown as MCPAppRefs
        const server = createMCPServer(createMCPContext(refs))

        // The note, as Stop writes it: a loop on the screenshot, a click on the playing video.
        const ref = (n: typeof shot) => ({ id: n.id, type: n.type, label: n.label! })
        const acts: VoiceAct[] = [
            { kind: "circle", t: 1100, tEnd: 2300, node: ref(shot), tool: "laser", path: [{ x: 1, y: 1 }, { x: 2, y: 2 }], spots: [{ node: ref(shot), box: { x0: 0.38, y0: 0.78, x1: 0.62, y1: 0.96 }, size: { width: 1920, height: 1080 }, source: "/Users/artist/Pictures/wow.png" }] },
            { kind: "click", t: 4000, tEnd: 4080, node: ref(trailer), tool: "pointer", spots: [{ node: ref(trailer), box: { x0: 0.7, y0: 0.6, x1: 0.7, y1: 0.6 }, size: { width: 1280, height: 720 }, video: { time: 12.48, frame: 299, fps: 24, playing: true } }] },
        ]
        const said = "these frames and this moment".split(" ").map((w, i) => ({ w, t0: 1000 + i * 1000, t1: 1000 + i * 1000 + 250 }))
        const marks = findMarks(said, acts, Infinity)
        const note = noteSections(markedText([{ text: "these frames and this moment", words: said }], marks), marks, []).join("\n")
        console.log(`[voice-cli-shell] the note an agent reads:\n${note}`)
        expect(note).not.toContain("crop")
        const lines = note.split("\n").filter((l) => /^\[\d\]/.test(l))
        const idOn = (line: string) => /node "[^"]+" `([^`]+)`/.exec(line)![1]
        const pictureId = idOn(lines[0])
        const videoId = idOn(lines[1])
        const largest = (line: string) => { const m = /of (\d+)x(\d+) px/.exec(line)!; return Math.max(Number(m[1]), Number(m[2])) }
        const time = Number(/The video showed ([\d.]+) s/.exec(lines[1])![1])
        expect([pictureId, videoId, time]).toEqual(["shot-1", "trailer-1", 12.48])

        expect(magerie.mcp.startServer(TEST_PORTS.cliVoice, (req: TransportRequest): TransportResponse => {
            if (!req.path.startsWith("/cli")) return { status: 200, contentType: "text/plain", body: "" }
            void handleCliRequest(server, req.body, { initialized: false }).then((r) => { magerie.mcp.completeRequest(req.requestId, r) })
            return { status: 0, contentType: "", body: "", deferred: true }
        })).toBe(true)
        const dir = stageScripts(["magerie"])
        const helper = magerie.fs.join(dir, "helper")
        writeExec(helper, '#!/bin/sh\nprintf \'{"Authorization": "Bearer VOICE-LOOK-TOKEN"}\'\n')
        const cli = magerie.fs.join(dir, "magerie")
        const env = `MAGERIE_MCP_URL=http://127.0.0.1:${TEST_PORTS.cliVoice}/mcp MAGERIE_MCP_HELPER=${helper}`
        const out = magerie.fs.join(dir, "looks")
        magerie.fs.mkdir(out, true)
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            // The picture at its own size: --size its larger side (a picture is never upscaled).
            await run(id, `${env} ${cli} picture ${pictureId} --size ${largest(lines[0])} -o ${out}/shot.png; echo lp=$?`, /(^|\n)lp=\d+/m, "picture of the node")
            expect(/(^|\n)lp=0( |$)/m.test(screen(id))).toBe(true)
            expect(encoded.find((e) => e.textureId === "tex-shot")?.maxSize).toBe(1920)
            expect(magerie.fs.exists(`${out}/shot.png`)).toBe(true)
            // The video's frame at the note's time, from its file, at full size.
            await run(id, `${env} ${cli} picture ${videoId} --time ${time} --size ${largest(lines[1])} -o ${out}/frame.png; echo lv=$?`, /(^|\n)lv=\d+/m, "video frame")
            expect(/(^|\n)lv=0( |$)/m.test(screen(id))).toBe(true)
            expect(decoded).toEqual([{ path: "/Users/artist/Movies/trailer.mov", time: 12.48, maxDim: 1280 }])
            expect(magerie.fs.exists(`${out}/frame.png`)).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
            magerie.mcp.stopServer()
            magerie.fs.deleteRecursive(out)
        }
    })
}, { platformGated: magerie.platform === "windows" })

/** This process's own runtime entry (pid, bin), read once from a probe dir. */
function ownEntry(): Record<string, string> {
    const mcp = mcpOf()!
    const probe = magerie.fs.join(magerie.fs.tempDir, `magerie-voice-probe-${Date.now()}`)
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

// Several boards open (a Magerie window per piece of work, a session on
// each). The router's runtime file lists two windows of this process:
// "Flowers" answers on the test port, "Rocks" on a port nothing answers on.
// A listen reaches one board and stays there while the person clicks
// between them; a board named reaches that board, frontmost or not.
describeIf(AVAILABLE, "magerie voice with several boards open: each listener keeps its board", () => {
    test("a listen started on the frontmost board stays on it; --target names a board that is not frontmost", { timeout: 60000 }, async () => {
        const mcp = magerie.mcp
        const server = cliServer()
        const own = ownEntry()
        const home = magerie.fs.join(magerie.fs.tempDir, `magerie-voice-boards-${Date.now()}`)
        const runDir = magerie.fs.join(agentDirOf(home), "run")
        magerie.fs.mkdir(runDir, true)
        magerie.fs.writeFile(magerie.fs.join(agentDirOf(home), "mcp-token"), "VOICE-BOARDS-TOKEN-0000000000000000000000000000")
        const port = TEST_PORTS.cliVoice
        const info = (flowersFocused: number, rocksFocused: number) => magerie.fs.writeFile(magerie.fs.join(runDir, `${own.pid}.info`), [
            `pid=${own.pid}`, "app=Magerie", "kind=window", "started=1000", "server=on", `port=${port}`,
            `url=http://127.0.0.1:${port}/mcp`, `bin=${own.bin}`,
            `window=w1 port=${port} focused=${flowersFocused} dirty=yes board=Flowers document=untitled`,
            `window=w2 port=9 focused=${rocksFocused} dirty=yes board=Rocks document=untitled`, "",
        ].join("\n"))
        const sent: { op?: string; guard?: string; listener?: string }[] = []
        resetVoiceDelivery()
        expect(mcp.startServer(port, (req: TransportRequest): TransportResponse => {
            if (!req.path.startsWith("/cli")) return { status: 200, contentType: "text/plain", body: "" }
            sent.push(JSON.parse(req.body))
            void handleCliRequest(server, req.body, { initialized: false }).then((r) => { magerie.mcp.completeRequest(req.requestId, r) })
            return { status: 0, contentType: "", body: "", deferred: true }
        })).toBe(true)
        const cli = magerie.fs.join(stageScripts(["magerie"]), "magerie")
        const unset = "-u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID -u MAGERIE_MCP_WINDOW -u MAGERIE_MCP_SHELL_TOKEN -u MAGERIE_TARGET -u MAGERIE_INSTANCE -u CLAUDECODE -u CODEX_THREAD_ID"
        const env = `env ${unset} HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)}`
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            // Flowers is frontmost: a bare listen reaches it.
            info(9, 1)
            for (const ch of `${env} ${cli} voice --listen --name Gardener; echo vb=$?`) pressKey(ch, ch)
            pressKey("Enter", "Enter")
            await waitReal("Gardener listed", () => voiceAgents().some((a) => a.name === "Gardener"), 15000)
            const calls = () => sent.filter((b) => b.op === "voice" && b.listener).length
            const first = calls()

            // The person clicks Rocks; the listen's next call still goes to Flowers.
            info(9, 20)
            resetVoiceDelivery()
            await waitReal("the next call", () => calls() > first || /(^|\n)vb=\d+/m.test(screen(id)), 10000)
            expect(/(^|\n)vb=\d+/m.test(screen(id))).toBe(false)
            await waitReal("Gardener listed again", () => voiceAgents().some((a) => a.name === "Gardener"), 10000)
            // It said where it listens, at once: the app's own "on" line (this test app's board is "Voice shell").
            expect(/(^|\n)magerie: on \S+ "Voice shell"/m.test(screen(id))).toBe(true)
            const gardener = voiceAgents().find((a) => a.name === "Gardener")!
            expect(sendVoicePoke(gardener.id, { note: 7, at: Date.now(), board: "POKE-FLOWERS", target: "" })).toBe("sent")
            await waitReal("the listen's exit", () => /(^|\n)vb=\d+/m.test(screen(id)), 10000)
            expect(/(^|\n)vb=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("POKE-FLOWERS")

            // Rocks frontmost, Flowers named: the named board, as a named target.
            await run(id, `${env} ${cli} --target Flowers voice --timeout 0 --name Named; echo vn=$?`, /(^|\n)vn=\d+/m, "named board")
            expect(/(^|\n)vn=75( |$)/m.test(screen(id))).toBe(true)
            expect(sent[sent.length - 1].guard).toBe("named")
            expect(voiceAgents().map((a) => a.name)).toContain("Named")
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
            resetVoiceDelivery()
            magerie.fs.deleteRecursive(home)
        }
    })
}, { platformGated: magerie.platform === "windows" })

// The track from a shell (section 10.2g): `--at` and `--over` answer in a
// line or two, `--track <file>` writes the JSON for a script and prints one
// line, `--plain` leaves Magerie's guesses out. Raw data reaches the screen
// only with `--track -`.
describeIf(AVAILABLE, "magerie voice: a note's track from a real shell", () => {
    test("--at, --over, --track to a file and --plain, and their refusals", { timeout: 60000 }, async () => {
        const points = Array.from({ length: 20 }, (_, i) => ({ t: 1000 + i * 50, x: 100 + i, y: 50, node: "shot-1", u: 0.2 + i * 0.01, v: 0.5 }))
        const n = saveVoiceNote({
            board: "Voice shell", target: "", recordedAt: "2026-12-17T10:00:00.000Z", durationMs: 3000, text: "underline this part",
            words: [{ w: "underline", t0: 900, t1: 1200 }, { w: "this", t0: 1300, t1: 1450 }, { w: "part", t0: 1500, t1: 1700 }],
            marks: [], changes: [], acts: [],
            recording: {
                nodes: { "shot-1": { type: "image", label: "Game screenshot", size: { width: 1920, height: 1080 } } },
                cursor: [{ t: 0, x: 90, y: 50, node: "shot-1", u: 0.1, v: 0.5 }, ...points.filter((_, i) => i % 2 === 0)],
                laser: [{ id: 1, kind: "underline" as const, t: 1000, tEnd: 1950, points }],
                media: [],
            },
            markShots: new Map(),
        })
        _deliverVoiceNoteForTests(n)
        const server = cliServer()
        expect(magerie.mcp.startServer(TEST_PORTS.cliVoice, (req: TransportRequest): TransportResponse => {
            if (!req.path.startsWith("/cli")) return { status: 200, contentType: "text/plain", body: "" }
            void handleCliRequest(server, req.body, { initialized: false }).then((r) => { magerie.mcp.completeRequest(req.requestId, r) })
            return { status: 0, contentType: "", body: "", deferred: true }
        })).toBe(true)
        const dir = stageScripts(["magerie"])
        const helper = magerie.fs.join(dir, "helper")
        writeExec(helper, '#!/bin/sh\nprintf \'{"Authorization": "Bearer VOICE-TRACK-TOKEN"}\'\n')
        const cli = magerie.fs.join(dir, "magerie")
        const env = `MAGERIE_MCP_URL=http://127.0.0.1:${TEST_PORTS.cliVoice}/mcp MAGERIE_MCP_HELPER=${helper}`
        const out = magerie.fs.join(dir, "track.json")
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            await run(id, `${env} ${cli} voice --at ${n} 0:01.40; echo va=$?`, /(^|\n)va=\d+/m, "voice --at")
            expect(/(^|\n)va=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("0:01.40, saying")
            expect(screen(id)).toContain("laser underline 1")
            await run(id, `${env} ${cli} voice --over ${n} shot-1; echo vo=$?`, /(^|\n)vo=\d+/m, "voice --over")
            expect(/(^|\n)vo=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("0:01.00-0:01.95 laser underline 1")
            await run(id, `${env} ${cli} voice --read ${n} --track ${out}; echo vt=$?`, /(^|\n)vt=\d+/m, "voice --track")
            expect(/(^|\n)vt=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain(`the track of voice note ${n} is in ${out}`)
            const read = magerie.fs.readFile(out)
            expect(read.ok).toBe(true)
            const track = JSON.parse(read.ok ? read.value : "{}") as { version: number; laser: { points: unknown[] }[] }
            expect(track.version).toBe(1)
            expect(track.laser[0].points.length).toBe(20)
            await run(id, `${env} ${cli} voice --read ${n} --plain; echo vp=$?`, /(^|\n)vp=\d+/m, "voice --plain")
            expect(/(^|\n)vp=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("Stroke 1, underline, 0:01.00-0:01.95")
            // Refusals: a node the note never had, a time it cannot read, a missing argument.
            await run(id, `${env} ${cli} voice --over ${n} Nowhere; echo vn=$?`, /(^|\n)vn=\d+/m, "voice --over, no such node")
            expect(/(^|\n)vn=22( |$)/m.test(screen(id))).toBe(true)
            await run(id, `${env} ${cli} voice --at ${n} soon; echo vs=$?`, /(^|\n)vs=\d+/m, "voice --at, no time")
            expect(/(^|\n)vs=22( |$)/m.test(screen(id))).toBe(true)
            await run(id, `${env} ${cli} voice --at ${n}; echo vm=$?`, /(^|\n)vm=\d+/m, "voice --at, no time given")
            expect(/(^|\n)vm=2( |$)/m.test(screen(id))).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
            magerie.mcp.stopServer()
            _dropVoiceNotesForTests()
        }
    })
}, { platformGated: magerie.platform === "windows" })
