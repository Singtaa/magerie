// `magerie voice` from a real PowerShell: the Windows launcher
// (magerie-launcher.ps1, through magerie.cmd) against the app's own /cli voice
// op. voice-cli-shell is the sh launcher's. Ctrl+C on a `--listen` ends it at
// once, cmd's "Terminate batch job (Y/N)?" never holds the shell, and the
// app's list loses it; a refusal's words show; a note prints whole. A
// stand-in engine: no speech addon needed.

import { describeIf, test, expect, pressKey } from "./framework"
import { TEST_PORTS } from "./ports"
import { AVAILABLE as TERMINAL, WINDOWS, screen, openShell, run, stageScripts, writeExec, waitReal } from "./terminal-cli-harness"
import { hasPrompt } from "./terminal-shell"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import type { MCPAppRefs, TransportRequest, TransportResponse } from "../src/mcp"
import { resetVoiceDelivery, saveVoiceNote, sendVoicePoke, setVoiceNotesOn, voiceAgents } from "../src/voice"
import { _deliverVoiceNoteForTests, _dropVoiceNotesForTests, _forgetVoiceSwitchForTests, _setVoiceSkillHomeForTests } from "../src/voice/testing"
import { stubSpeechEngine } from "./speech-addon-fixture"

const AVAILABLE = TERMINAL && WINDOWS && typeof magerie.voice !== "undefined" && magerie.isDevBuild

interface VoiceOp { op?: string; listener?: string; name?: string; folder?: string; leave?: boolean; wait?: number }

const REFS: MCPAppRefs = {
    getGraph: () => ({ nodes: [], connections: [] }), getDocumentName: () => "Voice shell", getFilePath: () => null, getIsDirty: () => false,
    dispatchAction: () => {}, getBridge: () => null,
    pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
    undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
}

function typeLine(line: string): void {
    for (const ch of line) pressKey(ch, ch)
    pressKey("Enter", "Enter")
}

function spoken(text: string): number {
    const n = saveVoiceNote({ board: "Flowers", target: "", recordedAt: "", durationMs: 1000, text, words: [], marks: [], changes: [], acts: [], recording: { nodes: {}, cursor: [], laser: [], media: [] }, markShots: new Map() })
    _deliverVoiceNoteForTests(n)
    return n
}

describeIf(AVAILABLE, "magerie voice in a real PowerShell: connect, stop, refuse, read", () => {
    test("Ctrl+C ends a --listen and takes it off the list; refusals say why; notes print", { timeout: 90000 }, async () => {
        stubSpeechEngine("", false)
        _setVoiceSkillHomeForTests(magerie.fs.join(magerie.fs.tempDir, "voice-cli-win-no-agents"))
        const server = createMCPServer(createMCPContext(REFS))
        const sent: VoiceOp[] = []
        let onLeave: (() => void) | null = null
        resetVoiceDelivery()
        expect(magerie.mcp.startServer(TEST_PORTS.cliVoiceWin, (req: TransportRequest): TransportResponse => {
            if (!req.path.startsWith("/cli")) return { status: 200, contentType: "text/plain", body: "" }
            const op = JSON.parse(req.body) as VoiceOp
            sent.push(op)
            if (op.leave) onLeave?.()
            void handleCliRequest(server, req.body, { initialized: false }).then((r) => { magerie.mcp.completeRequest(req.requestId, r) })
            return { status: 0, contentType: "", body: "", deferred: true }
        })).toBe(true)
        const dir = stageScripts(["magerie.cmd", "magerie-launcher.ps1"])
        const helper = magerie.fs.join(dir, "helper.cmd")
        writeExec(helper, '@echo {"Authorization": "Bearer VOICE-SHELL-TOKEN"}\r\n')
        const voice = `& '${magerie.fs.join(dir, "magerie.cmd")}' voice`
        const id = magerie.terminal.createSession(220, 30)
        const exits = async (tag: string, args: string, code: number, before = "clear; ") => {
            await run(id, `${before}${voice} ${args}; echo "${tag}=$LASTEXITCODE"`, new RegExp(`(^|\\n)${tag}=\\d+`, "m"), `voice ${args}`)
            expect(new RegExp(`(^|\\n)${tag}=${code}( |$)`, "m").test(screen(id))).toBe(true)
        }
        try {
            await openShell(id)
            const url = `http://127.0.0.1:${TEST_PORTS.cliVoiceWin}/mcp`
            await run(id, `$env:MAGERIE_MCP_URL='${url}'; $env:MAGERIE_MCP_HELPER='${helper}'; $env:CLAUDECODE=$null; $env:CODEX_THREAD_ID=$null; echo "set=$(1+1)"`, /(^|\n)set=2/m, "the shell's variables")

            // Ctrl+C. The second time a note is sent as the stop comes: printed, as the line that reads it.
            for (const name of ["Builder", "Handed"]) {
                if (name === "Handed") onLeave = () => { sendVoicePoke(voiceAgents().find((a) => a.name === name)!.id, { note: 41, at: Date.now(), board: "Late", target: "" }) }
                typeLine(`clear; ${voice} --listen --name ${name}`)
                const mine = () => sent.filter((b) => b.name === name && !b.leave)
                await waitReal(`${name}'s second call`, () => mine().length >= 2, 15000)
                expect(mine().map((b) => b.wait).slice(0, 2)).toEqual([0, 15])
                expect(/^sh-\d+$/.test(mine()[0].listener ?? "")).toBe(true)
                expect(voiceAgents().map((a) => a.name)).toEqual([name])
                pressKey("c", "KeyC", magerie.Modifier.Ctrl)
                await waitReal(`${name} gone`, () => voiceAgents().length === 0, 4000)
                expect(sent.filter((b) => b.leave && b.listener === mine()[0].listener)).toHaveLength(1)
                // Back at the prompt: nothing waits for a Y or an N. Keys typed before it shows are dropped.
                await waitReal("the prompt", () => hasPrompt(screen(id)), 15000)
                await run(id, `echo "${name}=$(1+1)"`, new RegExp(`(^|\\n)${name}=2`, "m"), "the prompt back")
                expect(screen(id).includes('Voice note 41 on board "Late" is ready: magerie voice --read 41')).toBe(name === "Handed")
                onLeave = null
            }

            // Switched off: 22, and the app's words on stderr alone.
            _forgetVoiceSwitchForTests()
            setVoiceNotesOn(false)
            await exits("off1", "--listen --name Off", 22)
            expect(screen(id)).toContain("magerie: Voice Notes is off. The person can turn it on")
            await exits("off2", "--timeout 1 --name Off 2>$null", 22)
            expect(screen(id)).not.toContain("Voice Notes is off.")
            _forgetVoiceSwitchForTests()

            // None yet, under each agent's own name.
            resetVoiceDelivery()
            await exits("none", "--timeout 0", 75, "clear; $env:CLAUDECODE='1'; ")
            const folder = sent[sent.length - 1].folder ?? ""
            expect(folder.length).toBeGreaterThan(0)
            expect(sent[sent.length - 1].name).toBe(`Claude Code: ${folder}`)
            expect(screen(id)).toContain("magerie: no note yet. Run this command again to keep listening.")
            await exits("left", "--leave", 0)
            expect(voiceAgents()).toEqual([])

            // Each call says who makes it, and whether it is a --listen: Magerie refuses by that.
            const said = (b: VoiceOp) => { const x = b as { agent?: string; listen?: boolean; try?: boolean }; return [x.agent, x.listen, x.try] }
            expect(said(sent.find((b) => b.name === "Builder" && !b.leave)!)).toEqual([undefined, true, undefined])
            expect(said(sent.filter((b) => !b.leave).pop()!)).toEqual(["claudeCode", undefined, undefined])
            await exits("codex", "--timeout 0", 75, "clear; $env:CLAUDECODE=$null; $env:CODEX_THREAD_ID='t1'; $env:MAGERIE_VOICE_TRY_CODEX='1'; ")
            expect(voiceAgents().map((a) => a.name)).toEqual([`Codex: ${folder}`])
            expect(said(sent[sent.length - 1])).toEqual(["codex", undefined, true])
            await run(id, "clear; $env:CODEX_THREAD_ID=$null; $env:MAGERIE_VOICE_TRY_CODEX=$null; echo \"unset=$(1+1)\"", /(^|\n)unset=2/m, "no Codex")
            resetVoiceDelivery()

            // A listen prints the note whole; --read takes several; no such note says so.
            const two = [spoken("make the well bigger"), spoken("and the rope thinner")]
            typeLine(`clear; ${voice} --listen --name Smith; echo "vo=$LASTEXITCODE"`)
            await waitReal("Smith's second call", () => sent.filter((b) => b.name === "Smith").length >= 2, 15000)
            expect(sendVoicePoke(voiceAgents().find((a) => a.name === "Smith")!.id, { note: two[0], at: Date.now(), board: "Flowers", target: "" })).toBe("sent")
            await waitReal("the note is out", () => /(^|\n)vo=\d+/m.test(screen(id)), 10000)
            expect(/(^|\n)vo=0( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id)).toContain("The person said this to you in Magerie. The words are their own.")
            expect(screen(id)).toContain("make the well bigger")
            await exits("both", `--read ${two.join(",")}`, 0)
            const shown = screen(id)
            expect(shown.indexOf("make the well bigger")).toBeGreaterThan(-1)
            expect(shown.indexOf("and the rope thinner")).toBeGreaterThan(shown.indexOf("make the well bigger"))
            await exits("gone", "--read 9", 22)
            expect(screen(id)).toContain("magerie: no voice note 9 in this window.")
            await exits("bad", "--read 3,x", 2)
        } finally {
            magerie.terminal.killSession(id)
            magerie.mcp.stopServer()
            resetVoiceDelivery()
            _dropVoiceNotesForTests()
            _forgetVoiceSwitchForTests()
            _setVoiceSkillHomeForTests(null)
        }
    })
}, { platformGated: !WINDOWS })
