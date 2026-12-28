// Voice Notes' "connect to Magerie" skill looks after itself
// (docs/design/voice-notes.md section 10.2c): written when the panel first
// opens, only for the agents this machine has; brought forward, never back;
// a copy the person changed stays; the switch in Settings takes it away. No
// button in the panel. Every test has a home folder of its own.

import React from "react"
import {
    describe, describeIf, test, expect, beforeEach, afterEach, mountWithProviders, releaseTestHarness, click, expectElement, elementExists, auditLayout,
    advanceFrames, flushAll, getRect, getText, scroll, stubNative,
} from "./framework"
import {
    closeVoicePanel, openVoicePanel, resetVoiceDelivery, setVoiceHost, beginHold, holdMayBegin, getVoiceState, voiceNotesRun, voiceSkillStatus, VoiceNotesPanel,
    VOICE_LISTEN_LINE, VOICE_SKILL_MD,
} from "../src/voice"
import {
    _commandHereForTests as commandHere, _forgetVoiceSwitchForTests, _setVoiceAgentsForTests as offer, _keepVoiceSkillForTests as keepSkill, _removeVoiceSkillForTests as removeSkill, _setVoiceSkillHomeForTests,
    _skillFileTextForTests as fileText, _VOICE_SKILL_VERSION,
} from "../src/voice/testing"
import { SettingsOverlay } from "../src/app"
import { folderUrl, VoiceNotesBridge } from "../src/app/testing"
import { SettingsProvider, loadSettings, saveSettingsKeys } from "../src/settings"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp"

type Agent = ".claude" | ".codex"

let homeSeq = 0
let home = ""

function freshHome(agents: Agent[]): void {
    dropHome()
    home = magerie.fs.join(magerie.fs.tempDir, `voice-skill-${Date.now()}-${++homeSeq}`)
    for (const a of agents) expect(magerie.fs.mkdir(magerie.fs.join(home, a), true).ok).toBe(true)
    if (agents.length === 0) expect(magerie.fs.mkdir(home, true).ok).toBe(true)
    _setVoiceSkillHomeForTests(home)
}

function dropHome(): void {
    _setVoiceSkillHomeForTests(null)
    if (home) magerie.fs.deleteRecursive(home)
    home = ""
}

const folder = (a: Agent) => magerie.fs.join(home, a, "skills", "magerie-voice")
const file = (a: Agent) => magerie.fs.join(folder(a), "SKILL.md")

function copyOf(a: Agent): string | null {
    const read = magerie.fs.exists(file(a)) ? magerie.fs.readFile(file(a)) : null
    return read?.ok ? read.value : null
}

function put(a: Agent, text: string): void {
    expect(magerie.fs.mkdir(folder(a), true).ok).toBe(true)
    expect(magerie.fs.writeFile(file(a), text).ok).toBe(true)
}

/** Nothing can be written there: a file has the skills folder's name. */
function block(a: Agent): void {
    expect(magerie.fs.writeFile(magerie.fs.join(home, a, "skills"), "in the way").ok).toBe(true)
}

function sha(text: string): string {
    return magerie.crypto.sha256(new Uint8Array([...text].map((c) => c.charCodeAt(0))))
}

const states = () => voiceSkillStatus().agents.map((a) => a.state)

describe("voice notes: the connect skill's file", () => {
    beforeEach(() => offer(["claudeCode", "codex"]))
    afterEach(() => { offer(null); dropHome() })

    test("one SKILL.md for Claude Code and Codex: frontmatter, the connect and disconnect commands, nothing private", () => {
        const lines = VOICE_SKILL_MD.split("\n")
        expect(lines[0]).toBe("---")
        expect(lines[1]).toBe("name: magerie-voice")
        expect(lines[2].startsWith("description: ")).toBe(true)
        expect(lines[2]).toContain("connect to Magerie")
        expect(lines[2]).toContain("disconnect from Magerie")
        expect(lines[3]).toBe("---")
        expect(VOICE_SKILL_MD).toContain(commandHere("~/.magerie/bin/magerie voice --listen --name"))
        expect(VOICE_SKILL_MD).toContain(commandHere("~/.magerie/bin/magerie voice --leave --name"))
        expect(VOICE_SKILL_MD).toContain("run_in_background: true")
        // Nothing wakes a Codex when a background command ends: it must read that before the listen's step.
        const [codex, listen] = [VOICE_SKILL_MD.indexOf("**In Codex**, nothing wakes you"), VOICE_SKILL_MD.indexOf("voice --listen --name")]
        expect([codex > 0, codex < listen]).toEqual([true, true])
        // A note is text only: the skill says how to look (16 Dec 2026).
        expect(VOICE_SKILL_MD).toContain("picture --target <the note's target> <node id> --size")
        expect(VOICE_SKILL_MD).toContain("--time 12.48")
        expect(VOICE_SKILL_MD.includes(String.fromCharCode(0x2014))).toBe(false)
        expect([...VOICE_SKILL_MD].every((c) => c.charCodeAt(0) < 128)).toBe(true)
        expect(VOICE_LISTEN_LINE).toBe(commandHere("~/.magerie/bin/magerie voice --listen"))
    })

    test("Windows' command is magerie.cmd, wherever the words name it", () => {
        const mac = VOICE_SKILL_MD.split("/bin/magerie.cmd").join("/bin/magerie")
        expect(commandHere(mac, false)).toBe(mac)
        const windows = commandHere(mac, true)
        expect(windows).toContain("~/.magerie/bin/magerie.cmd voice --listen --name")
        expect(/bin\/magerie(?!\.cmd)/.test(windows)).toBe(false)
        expect(VOICE_SKILL_MD).toBe(magerie.platform === "windows" ? windows : mac)
    })

    test("the words and their version move together", () => {
        // Red after a change of the words? Raise VOICE_SKILL_VERSION, then put
        // both here: without it, no copy out there is ever replaced.
        expect([_VOICE_SKILL_VERSION, sha(VOICE_SKILL_MD.split("/bin/magerie.cmd").join("/bin/magerie"))]).toEqual([5, "c10bb98e8dc884cc6b37141ee81dfb1b1e3c8db8813c161e547b6ab3b681dc89"])
    })

    test("only the agents this machine has get it, once", () => {
        freshHome([])
        expect(voiceSkillStatus().agents).toEqual([])
        expect(keepSkill(true)).toEqual({ ok: true, agents: [], error: "" })
        expect(magerie.fs.exists(magerie.fs.join(home, ".claude"))).toBe(false)

        freshHome([".codex"])
        expect(voiceSkillStatus().agents).toEqual([{ harness: "codex", name: "Codex", dir: "~/.codex/skills/magerie-voice", state: "absent" }])
        expect(keepSkill(true)).toEqual({ ok: true, agents: ["Codex"], error: "" })
        expect(copyOf(".codex")).toBe(fileText())
        expect(fileText().startsWith(VOICE_SKILL_MD)).toBe(true)
        expect(magerie.fs.exists(magerie.fs.join(home, ".claude"))).toBe(false)
        // Up to date: nothing is written again.
        expect(keepSkill(true)).toEqual({ ok: true, agents: [], error: "" })
    })

    test("an older copy is replaced; a newer one is left alone", () => {
        freshHome([".claude", ".codex"])
        put(".claude", fileText("the oldest words\n", 1))
        put(".codex", fileText("older words\n", _VOICE_SKILL_VERSION - 1))
        expect(states()).toEqual(["older", "older"])
        expect(keepSkill(false)).toEqual({ ok: true, agents: ["Claude Code", "Codex"], error: "" })
        expect([copyOf(".claude"), copyOf(".codex")]).toEqual([fileText(), fileText()])

        // Another Magerie, newer, runs beside this one.
        const newer = fileText("newer words\n", _VOICE_SKILL_VERSION + 1)
        put(".claude", newer)
        expect(keepSkill(true)).toEqual({ ok: true, agents: [], error: "" })
        expect(copyOf(".claude")).toBe(newer)
        expect(states()).toEqual(["written", "written"])
    })

    test("a copy the person changed is never replaced or removed", () => {
        freshHome([".claude", ".codex"])
        const mine = fileText("older words\n", 1).replace("older words", "older words, and mine")
        const added = `${VOICE_SKILL_MD}\nAlways answer in Danish: \u00e6\u00f8\u00e5.\n`
        put(".claude", mine)
        put(".codex", added)
        expect(states()).toEqual(["theirs", "theirs"])
        expect(keepSkill(true)).toEqual({ ok: true, agents: [], error: "" })
        expect(removeSkill()).toEqual({ ok: true, agents: [], error: "" })
        expect([copyOf(".claude"), copyOf(".codex")]).toEqual([mine, added])
    })

    test("removing takes Magerie's copies and their folder, and leaves the agent's other skills", () => {
        freshHome([".claude", ".codex"])
        expect(keepSkill(true).ok).toBe(true)
        const theirs = magerie.fs.join(home, ".claude", "skills", "theirs")
        expect(magerie.fs.mkdir(theirs, true).ok).toBe(true)
        expect(removeSkill()).toEqual({ ok: true, agents: ["Claude Code", "Codex"], error: "" })
        expect([magerie.fs.exists(folder(".claude")), magerie.fs.exists(folder(".codex")), magerie.fs.exists(theirs)]).toEqual([false, false, true])
        expect(states()).toEqual(["absent", "absent"])
    })

    test("as a customer gets it, only Claude Code is given the skill; a copy Codex already has is kept up to date and taken away", () => {
        offer(null)
        freshHome([".claude", ".codex"])
        expect(voiceSkillStatus().agents.map((a) => a.name)).toEqual(["Claude Code"])
        expect(keepSkill(true)).toEqual({ ok: true, agents: ["Claude Code"], error: "" })
        expect(copyOf(".codex")).toBe(null)
        put(".codex", fileText("older words\n", _VOICE_SKILL_VERSION - 1))
        expect(keepSkill(false)).toEqual({ ok: true, agents: ["Codex"], error: "" })
        expect(copyOf(".codex")).toBe(fileText())
        expect(removeSkill()).toEqual({ ok: true, agents: ["Claude Code", "Codex"], error: "" })
        expect(copyOf(".codex")).toBe(null)
    })

    test("one agent's folder refuses it: the other still gets its copy, and the failure is told", () => {
        freshHome([".claude", ".codex"])
        block(".claude")
        const r = keepSkill(true)
        expect(r.ok).toBe(false)
        expect(r.agents).toEqual(["Codex"])
        expect(r.error.startsWith("Could not write Claude Code's \"connect to Magerie\" skill (~/.claude/skills/magerie-voice): ")).toBe(true)
        expect(copyOf(".codex")).toBe(fileText())
    })
})

function Board({ settingsOpen = false }: { settingsOpen?: boolean }) {
    const refs = {
        documentNameRef: { current: "Voice test" }, filePathRef: { current: null }, docHandleRef: { current: null },
        subgraphPathRef: { current: [] }, graphBridgeRef: { current: null }, graphRef: { current: { nodes: [], connections: [] } }, historyLogRef: { current: null },
        playbackStore: { videoPlaybackAt: () => null, videoSessionsNow: () => [], videoSessionClips: () => [], subscribeVideoActions: () => () => {} },
    } as unknown as React.ComponentProps<typeof VoiceNotesBridge>["boardRefs"]
    const noop = () => {}
    return (
        <SettingsProvider>
            <VoiceNotesBridge boardRefs={refs} activeTool={"pointer" as never} pickTool={noop} documentSwitchKey={0} />
            <VoiceNotesPanel />
            {settingsOpen && <SettingsOverlay onClose={noop} auth={{ authState: { isAuthenticated: false }, onSignedIn: noop, onSignOut: noop }} />}
        </SettingsProvider>
    )
}

function mountBoard(settingsOpen = false): void {
    mountWithProviders(<Board settingsOpen={settingsOpen} />)
    flushAll()
    advanceFrames(2)
}

function openPanel(): void {
    click("voice-notes-open")
    advanceFrames(2)
}

/** What `magerie voice` in an agent's shell gets. */
async function voiceCall(op: object): Promise<{ status: number; body: string }> {
    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: [], connections: [] }), getDocumentName: () => "Voice test", getFilePath: () => null, getIsDirty: () => false,
        dispatchAction: () => {}, getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    }
    const r = await handleCliRequest(createMCPServer(createMCPContext(refs)), JSON.stringify({ op: "voice", ...op }), { initialized: false })
    return { status: r.status, body: String(r.body) }
}

function panelIsWhole(ids: string[]): void {
    for (const id of ids) {
        expectElement(id).toBeVisible()
        expectElement(id).toMeetWCAG("AA")
        expectElement(id).toBeInsideOf("voice-notes-panel")
    }
    expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
}

describeIf(typeof magerie.voice !== "undefined", "voice notes: the panel and the switch keep the connect skill", () => {
    beforeEach(() => {
        offer(["claudeCode", "codex"])
        stubNative(magerie.voice, "availability", () => "")
        stubNative(magerie.voice, "needsModel", () => false)
        stubNative(magerie.voice, "mics", () => [])
        // An open panel records: never from this Mac's own microphone.
        stubNative(magerie.voice, "nowMs", () => 0)
        stubNative(magerie.voice, "start", () => true)
        stubNative(magerie.voice, "cancel", () => {})
        saveSettingsKeys({ voiceNotes: undefined })
        _forgetVoiceSwitchForTests()
    })
    afterEach(() => {
        closeVoicePanel()
        releaseTestHarness()
        setVoiceHost(null)
        resetVoiceDelivery()
        saveSettingsKeys({ voiceNotes: undefined })
        _forgetVoiceSwitchForTests()
        offer(null)
        dropHome()
    })

    test("a Codex is told that Voice Notes works with Claude Code, and is never on the list; offered, its background listen is refused", async () => {
        offer(null)
        freshHome([".claude", ".codex"])
        mountBoard()
        openPanel()
        const codex = { listener: "sh-1", name: "Codex: site", folder: "site", agent: "codex", wait: 0 }
        const no = "magerie: Voice Notes works with Claude Code for now."
        expect(await voiceCall(codex)).toEqual({ status: 422, body: no })
        expect(await voiceCall({ ...codex, listen: true })).toEqual({ status: 422, body: no })
        expect(getVoiceState().agents).toEqual([])
        // Taking itself off is always right, and so is every other listener.
        expect((await voiceCall({ ...codex, leave: true })).status).toBe(200)
        expect((await voiceCall({ ...codex, listener: "sh-2", name: "Claude Code: site", agent: "claudeCode", listen: true })).status).toBe(200)
        expect(getVoiceState().agents.map((a) => a.name)).toEqual(["Claude Code: site"])

        // A development build lets one in to try it, never with a listen that nobody hears.
        const awake = "magerie: Codex is not woken when a background command ends. Run magerie voice without --listen, and run it again each time it ends."
        expect((await voiceCall({ ...codex, try: true })).status).toBe(magerie.isDevBuild ? 200 : 422)
        expect((await voiceCall({ ...codex, try: true, listen: true })).body).toBe(magerie.isDevBuild ? awake : no)
        offer(["claudeCode", "codex"])
        expect((await voiceCall(codex)).status).toBe(200)
        expect(await voiceCall({ ...codex, listen: true })).toEqual({ status: 422, body: awake })
    })

    test("as a customer gets it, the panel and Settings name Claude Code alone, with a Codex here too", () => {
        offer(null)
        freshHome([".codex"])
        mountBoard(true)
        click("settings-nav-integrations")
        advanceFrames(2)
        expect(getText("settings-voice-notes-description")).toBe("Adds a \"connect to Magerie\" skill to Claude Code on this computer. Turning it off removes it.")
        releaseTestHarness()
        mountBoard()
        openPanel()
        expect(getText("voice-notes-no-agent")).toBe("Voice Notes talks to an AI agent on this computer. Get Claude Code, then open this again.")
        panelIsWhole(["voice-notes-no-agent", "voice-notes-get-claudeCode"])
        expect(getText("voice-notes-get-claudeCode-label")).toBe("Get Claude Code")
        expect(elementExists("voice-notes-get-codex")).toBe(false)
        const opened: string[] = []
        stubNative(magerie.shell, "openUrl", (url) => { opened.push(url) })
        click("voice-notes-get-claudeCode")
        expect(opened).toEqual(["https://claude.com/claude-code"])
        expect(copyOf(".codex")).toBe(null)

        closeVoicePanel()
        advanceFrames(2)
        expect(magerie.fs.mkdir(magerie.fs.join(home, ".claude"), true).ok).toBe(true)
        openPanel()
        expect(getText("voice-notes-to")).toBe("Tell Claude Code \"connect to Magerie\".")
    })

    test("nothing is written until the panel opens; then the skill is there and one line says what to say", () => {
        freshHome([".claude", ".codex"])
        mountBoard()
        expect(states()).toEqual(["absent", "absent"])

        openPanel()
        expect([copyOf(".claude"), copyOf(".codex")]).toEqual([fileText(), fileText()])
        expect(getText("voice-notes-to")).toBe("Tell Claude Code or Codex \"connect to Magerie\".")
        panelIsWhole(["voice-notes-to"])
        for (const gone of ["voice-notes-skill-install", "voice-notes-skill-remove", "voice-notes-copy-listen", "voice-notes-skill-error"]) expect(elementExists(gone)).toBe(false)
    })

    test("only Codex here: the line names Codex alone", () => {
        freshHome([".codex"])
        mountBoard()
        openPanel()
        expect(getText("voice-notes-to")).toBe("Tell Codex \"connect to Magerie\".")
        expect(getText("voice-notes-talk-line")).toBe("to talk to Codex")
        click("voice-notes-fold")
        advanceFrames(2)
        expect(getText("voice-notes-bar-line")).toBe("Codex is not listening.")
    })

    test("neither agent here: which to get, the command that listens for any other, and its copy; one installed since, the next opening names it", () => {
        freshHome([])
        mountBoard()
        openPanel()
        expect(getText("voice-notes-no-agent")).toBe("Voice Notes talks to an AI agent on this computer. Get Claude Code or Codex, then open this again.")
        expect(getText("voice-notes-to")).toBe("Another agent? In its shell, run this in the background:")
        expect(getText("voice-notes-listen-line")).toBe(VOICE_LISTEN_LINE)
        expect(getText("voice-notes-talk-line")).toBe("to talk to your agent")
        panelIsWhole(["voice-notes-no-agent", "voice-notes-to", "voice-notes-listen-line", "voice-notes-talk-line"])
        click("voice-notes-copy-listen")
        advanceFrames(1)
        expect(magerie.getClipboardText()).toBe(VOICE_LISTEN_LINE)
        expect(getText("voice-notes-copy-listen-label")).toBe("Copied")
        click("voice-notes-fold")
        advanceFrames(2)
        expect(getText("voice-notes-bar-line")).toBe("No agent is listening.")

        expect(magerie.fs.mkdir(magerie.fs.join(home, ".claude"), true).ok).toBe(true)
        closeVoicePanel()
        advanceFrames(2)
        openPanel()
        expect(elementExists("voice-notes-no-agent")).toBe(false)
        expect(elementExists("voice-notes-get-claudeCode")).toBe(false)
        expect(getText("voice-notes-to")).toBe("Tell Claude Code \"connect to Magerie\".")
    })

    test("a skill that cannot be written is told in the panel, with the command that works without it", () => {
        freshHome([".claude"])
        block(".claude")
        mountBoard()
        openPanel()
        expect(getText("voice-notes-skill-error")).toContain("Could not write Claude Code's \"connect to Magerie\" skill (~/.claude/skills/magerie-voice): ")
        expect(getText("voice-notes-listen-line")).toBe(VOICE_LISTEN_LINE)
        panelIsWhole(["voice-notes-skill-error", "voice-notes-to"])

        // The way is free again: the next opening writes it, and the line goes.
        expect(magerie.fs.delete(magerie.fs.join(home, ".claude", "skills")).ok).toBe(true)
        closeVoicePanel()
        advanceFrames(2)
        openPanel()
        expect(elementExists("voice-notes-skill-error")).toBe(false)
        expect(copyOf(".claude")).toBe(fileText())
    })

    test("a start brings an older copy forward, and adds none", () => {
        freshHome([".claude", ".codex"])
        put(".claude", fileText("older words\n", _VOICE_SKILL_VERSION - 1))
        mountBoard()
        expect(copyOf(".claude")).toBe(fileText())
        expect(copyOf(".codex")).toBe(null)
    })

    test("a start with Voice Notes off leaves the skill to another Magerie that has it on", () => {
        freshHome([".claude"])
        expect(keepSkill(true).ok).toBe(true)
        saveSettingsKeys({ voiceNotes: false })
        mountBoard()
        expect(voiceNotesRun()).toBe(false)
        expect(copyOf(".claude")).toBe(fileText())
    })

    test("a folder's link is one the system can open, on both platforms", () => {
        expect(folderUrl("/Users/ana maria/a#b/recordings")).toBe("file:///Users/ana%20maria/a%23b/recordings")
        expect(folderUrl("C:\\Users\\Ana María\\100%\\recordings")).toBe("file:///C:/Users/Ana%20María/100%25/recordings")
        expect(folderUrl("\\\\nas\\home\\recordings")).toBe("file://nas/home/recordings")
    })

    test("the switch in Settings: off takes the button, the talk key, the command and the skill away; on brings them back", async () => {
        freshHome([".claude", ".codex"])
        magerie.setWindowSize(1280, 1600)
        mountBoard(true)
        // As opened once before.
        openVoicePanel()
        closeVoicePanel()
        advanceFrames(2)
        expect(states()).toEqual(["written", "written"])
        expect(elementExists("voice-notes-open")).toBe(true)

        click("settings-nav-integrations")
        advanceFrames(2)
        const scrollTo = (id: string) => {
            const inside = () => {
                const row = getRect(id)
                const pane = getRect("settings-content")
                return row.y >= pane.y && row.y + row.height <= pane.y + pane.height
            }
            for (let i = 0; i < 20 && !inside(); i++) scroll("settings-content", 0, -60)
            flushAll()
        }
        scrollTo("settings-voice-notes")
        expectElement("settings-voice-notes").toBeVisible()
        expectElement("settings-voice-notes").toBeInsideOf("settings-content")
        // Talks are saved with what is typed in them: Settings says so, and opens their folder.
        scrollTo("settings-voice-talks")
        expectElement("settings-voice-talks").toBeVisible()
        expectElement("settings-voice-talks-description").toMeetWCAG("AA")
        expectElement("settings-voice-talks-open").toBeInsideOf("settings-voice-talks")
        expect(getText("settings-voice-talks-description")).toContain("30 days")
        const opened: string[] = []
        stubNative(magerie.shell, "openUrl", (url) => { opened.push(url); return true })
        click("settings-voice-talks-open")
        expect(opened.length).toBe(1)
        expect(opened[0]).toMatch(magerie.platform === "windows" ? /^file:\/\/\/[A-Z]:\/[^\\]*\/recordings$/i : /^file:\/\/\/[^\\]*\/recordings$/)
        expect(opened[0]).not.toContain("%5C")
        // The MCP status text above has a contrast of its own, below AA before this row came.
        expect(auditLayout("settings-content").filter((i) => i.severity === "error" && i.testId !== "settings-mcp-status-text")).toHaveLength(0)

        click("settings-voice-notes")
        advanceFrames(2)
        expect(loadSettings().voiceNotes).toBe(false)
        expect(states()).toEqual(["absent", "absent"])
        expect(elementExists("voice-notes-open")).toBe(false)
        expect(beginHold(holdMayBegin())).toBe(false)
        expect(getVoiceState().phase).toBe("off")
        const off = await voiceCall({ name: "Builder", wait: 0 })
        expect([off.status, off.body]).toEqual([422, "magerie: Voice Notes is off. The person can turn it on in Magerie's Settings, under Integrations."])

        click("settings-voice-notes")
        advanceFrames(2)
        expect(loadSettings().voiceNotes).toBe(true)
        expect(states()).toEqual(["written", "written"])
        expect(elementExists("voice-notes-open")).toBe(true)
        expect((await voiceCall({ name: "Builder", wait: 0 })).status).toBe(200)
    })

    test("where it cannot run: no button, no talk key, no switch, and one line in Settings says why", () => {
        freshHome([".claude"])
        const why = "Voice Notes needs macOS 26 or later."
        const keys: (string | null)[] = []
        stubNative(magerie, "setHoldKey", (code) => { keys.push(code) })
        // It can run: the button and the key are there, so their absence below means something.
        mountBoard()
        expect(elementExists("voice-notes-open")).toBe(true)
        expect(keys).toEqual(["Backquote"])
        releaseTestHarness()
        keys.length = 0

        stubNative(magerie.voice, "availability", () => why)
        magerie.setWindowSize(1280, 1600)
        mountBoard(true)
        expect(elementExists("voice-notes-container")).toBe(false)
        expect(elementExists("voice-notes-open")).toBe(false)
        expect(keys.filter((k) => k !== null)).toEqual([])
        expect(beginHold(holdMayBegin())).toBe(false)
        expect(getVoiceState().phase).toBe("off")
        expect(states()).toEqual(["absent"])

        click("settings-nav-integrations")
        advanceFrames(2)
        for (const gone of ["settings-voice-notes", "settings-voice-talk-key", "settings-voice-talks"]) expect(elementExists(gone)).toBe(false)
        expect(getText("settings-voice-unavailable-text")).toBe(why)
        for (let i = 0; i < 20 && getRect("settings-voice-unavailable").y + getRect("settings-voice-unavailable").height > getRect("settings-content").y + getRect("settings-content").height; i++) scroll("settings-content", 0, -60)
        flushAll()
        expectElement("settings-voice-unavailable-text").toBeVisible()
        expectElement("settings-voice-unavailable-text").toMeetWCAG("AA")
        expectElement("settings-voice-unavailable").toBeInsideOf("settings-content")
        expect(auditLayout("settings-content").filter((i) => i.severity === "error" && i.testId !== "settings-mcp-status-text")).toHaveLength(0)
    })
})
