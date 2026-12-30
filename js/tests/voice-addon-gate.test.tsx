// Voice Notes on Windows is there only while its speech addon is installed and
// on: the mic button, the panel, the talk key and the
// Settings row come and go at once. The Mac asks no addon. A fake addon and a
// fake engine, both computers' rules on either machine.

import React from "react"
import { View } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { VoiceNotesBridge, VoiceNotesSettingsRow } from "../src/app/testing"
import {
    SPEECH_OFF, VoiceNotesPanel, beginHold, closeVoicePanel, endHold, getVoiceState, holdMayBegin, openVoicePanel, resetVoiceDelivery, startVoiceNote,
    talkKey, voiceNotesRun, voiceUnavailable,
} from "../src/voice"
import { _dropVoiceNotesForTests, _setVoiceGateForTests, _setVoiceNotesForCustomersForTests, _setVoiceSkillHomeForTests } from "../src/voice/testing"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp"
import type { AddonDescriptor } from "../src/addons"
import { hasNativeFS } from "../src/fs"
import { _setCustomersTalksRecordedForTests, _setRecordModeHiddenForTests } from "../src/record/testing"
import {
    describeIf, test, expect, afterEach, mountWithProviders, releaseTestHarness, click, expectElement, elementExists as has, auditLayout, settle,
    advanceFrames, flushAll, getText, stubNative,
} from "./framework"
import { SPEECH_ID, speechManager, stubSpeechEngine, toneWav } from "./speech-addon-fixture"

const NATIVE = hasNativeFS() && !!magerie.crypto && typeof magerie.voice !== "undefined" && magerie.isDevBuild

let undo: Array<() => unknown> = []
/** The key the app listens for, "" for none. */
let key = ""

function mountBoard(): void {
    // Never this computer's own mics: the panel warns of one.
    stubNative(magerie.voice, "mics", () => [])
    _setVoiceSkillHomeForTests(magerie.fs.join(magerie.fs.tempDir, "voice-gate-no-agents"))
    resetVoiceDelivery()
    key = ""
    stubNative(magerie, "setHoldKey", ((code: string | null) => { key = code ?? "" }) as typeof magerie.setHoldKey)
    const ref = <T,>(current: T) => ({ current })
    const refs = {
        filePathRef: ref(null), documentNameRef: ref("Voice test"), subgraphPathRef: ref([]), graphBridgeRef: ref(null), graphRef: ref({ nodes: [], connections: [] }),
        playbackStore: { videoPlaybackAt: () => null, videoSessionsNow: () => [], videoSessionClips: () => [], subscribeVideoActions: () => () => {} },
    } as unknown as React.ComponentProps<typeof VoiceNotesBridge>["boardRefs"]
    mountWithProviders(
        <SettingsProvider>
            <View testID="gate-board" style={{ flex: 1 }}>
                <VoiceNotesBridge boardRefs={refs} activeTool={"pointer" as never} pickTool={() => {}} documentSwitchKey={0} />
                <VoiceNotesSettingsRow />
                <VoiceNotesPanel />
            </View>
        </SettingsProvider>,
    )
    flushAll()
    advanceFrames(2)
}

/** How often the list answered what the speech addon is called. */
let named = 0

/** The Windows rules with the fake speech addon, installed or not; `addons`: what the list has. */
async function onWindows(install = true, addons?: AddonDescriptor[]) {
    const engine = stubSpeechEngine()
    const speech = speechManager({ addons })
    undo.push(speech.drop)
    named = 0
    const name = speech.manager.featureAddonName.bind(speech.manager)
    speech.manager.featureAddonName = async (feature) => { const n = await name(feature); named++; return n }
    await speech.manager.fetchRegistry()
    if (install) await speech.manager.install(SPEECH_ID)
    _setVoiceGateForTests(speech.manager)
    mountBoard()
    return { engine, manager: speech.manager, net: speech.net }
}

/** All that shows of Voice Notes with its panel closed. */
const shown = () => [has("voice-notes-button"), key !== "", has("settings-voice-notes"), voiceNotesRun()]
const ALL = [true, true, true, true]
const NONE = [false, false, false, false]

/** The panel open and the talk key held. */
function holdOpen(): void {
    openVoicePanel()
    expect(startVoiceNote({ listening: true })).toBe(true)
    expect(beginHold(holdMayBegin())).toBe(true)
}

async function clean(): Promise<void> {
    closeVoicePanel()
    releaseTestHarness()
    resetVoiceDelivery()
    _dropVoiceNotesForTests()
    _setVoiceSkillHomeForTests(null)
    _setVoiceGateForTests(null)
    for (const u of undo.splice(0)) await u()
}

function cli(op: Record<string, unknown>) {
    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: [], connections: [] }), getDocumentName: () => "Voice test", getFilePath: () => null, getIsDirty: () => false,
        dispatchAction: () => {}, getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    }
    return handleCliRequest(createMCPServer(createMCPContext(refs)), JSON.stringify({ op: "voice", ...op }), { initialized: false })
}

describeIf(NATIVE, "voice notes: on Windows with the speech addon", () => {
    afterEach(clean)

    test("no addon: no mic button, no talk key, no panel, no Settings row, and the shell says what to turn on", async () => {
        await onWindows(false)
        expectElement("gate-board").toBeVisible()
        expect(shown()).toEqual(NONE)
        expect(voiceUnavailable()).toBe(SPEECH_OFF)
        // Where its switch would be, one line names the addon as the Addons page does.
        await settle("the addon's name", () => has("settings-voice-unavailable-text") && getText("settings-voice-unavailable-text") !== SPEECH_OFF)
        expect(getText("settings-voice-unavailable-text")).toBe('Voice Notes lets you talk to your agent about your board. Turn on "Speech (English)" in Addons to get it.')
        expectElement("settings-voice-unavailable-text").toBeVisible()
        expectElement("settings-voice-unavailable-text").toMeetWCAG("AA")
        expect(beginHold(-1)).toBe(false)
        expect(startVoiceNote()).toBe(false)
        advanceFrames(2)
        expect(has("voice-notes-panel")).toBe(false)
        const said = await cli({ listener: "sh-x", name: "Builder", wait: 0 })
        expect(said.status).toBe(422)
        expect(said.body).toContain("Settings > Addons")
    })

    test("installed, off, on, removed: the button, the key and the Settings row follow at once", async () => {
        const { manager } = await onWindows(false)
        const shows = async (on: boolean) => {
            await settle(on ? "the button came" : "the button went", () => has("voice-notes-button") === on)
            advanceFrames(1)
            expect(shown()).toEqual(on ? ALL : NONE)
        }
        await manager.install(SPEECH_ID)
        await shows(true)
        expect(key).toBe(talkKey())
        await manager.setEnabled(SPEECH_ID, false)
        await shows(false)
        await manager.setEnabled(SPEECH_ID, true)
        await shows(true)
        await manager.remove(SPEECH_ID)
        await shows(false)
    })

    test("Settings has Saved talks only where talks are recorded, which Windows does not do", async () => {
        await onWindows()
        await settle("the switch", () => has("settings-voice-notes"))
        expect(has("settings-voice-talks")).toBe(true)
        // Neither does a customer's Mac with that switched off.
        for (const off of [() => stubNative(magerie, "isDevBuild", false), () => stubNative(magerie, "record", undefined as never)]) {
            releaseTestHarness()
            _setRecordModeHiddenForTests(true)
            _setCustomersTalksRecordedForTests(false)
            _setVoiceNotesForCustomersForTests(true)
            off()
            mountBoard()
            expect(has("settings-voice-notes")).toBe(true)
            expect(has("settings-voice-talk-key")).toBe(true)
            expect(has("settings-voice-talks")).toBe(false)
        }
    })

    test("while the model downloads there is no button", async () => {
        const { manager, net } = await onWindows(false)
        let go = () => {}
        net.gate = new Promise((r) => { go = r })
        const done = manager.install(SPEECH_ID)
        await settle("the download runs", () => net.fetches === 1)
        advanceFrames(2)
        expect(shown()).toEqual(NONE)
        go()
        await done
        await settle("the button", () => has("voice-notes-button"))
    })

    test("turned off with the panel idle: it closes", async () => {
        const { manager } = await onWindows()
        openVoicePanel()
        advanceFrames(2)
        expectElement("voice-notes-panel").toBeVisible()
        await manager.setEnabled(SPEECH_ID, false)
        await settle("the panel closed", () => !has("voice-notes-panel"))
        expect(shown()).toEqual(NONE)
        expect(getVoiceState().phase).toBe("off")
    })

    test("turned off while the key is held: it ends as the panel's X does, the last words come in, and the note still reads", async () => {
        const { manager, engine } = await onWindows()
        holdOpen()
        engine.say("Turn the green down.")
        await manager.setEnabled(SPEECH_ID, false)
        advanceFrames(2)
        expect(engine.calls).toEqual(["start", "stop"])
        expect(getVoiceState().phase).toBe("stopping")
        expectElement("voice-notes-panel").toBeVisible()
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        expect([key, voiceNotesRun()]).toEqual(["", false])
        expect(beginHold(-1)).toBe(false)
        engine.finish()
        advanceFrames(2)
        expect(getVoiceState().phase).toBe("off")
        expect(has("voice-notes-panel")).toBe(false)
        expect(shown()).toEqual(NONE)

        const read = await cli({ read: "1" })
        expect(read.status).toBe(200)
        expect(read.body).toContain("Turn the green down.")
        expect((await cli({ listener: "sh-x", name: "Builder", wait: 0 })).status).toBe(422)
    })

    test("removed while the key is held: the files wait for the last words", async () => {
        const { manager, engine } = await onWindows()
        holdOpen()
        engine.say("Keep my words.")
        const model = magerie.fs.join(manager.installedList()[0].path, "model.onnx")
        const removed = manager.remove(SPEECH_ID)
        await settle("the recording stops", () => getVoiceState().phase === "stopping")
        expect(magerie.fs.exists(model)).toBe(true)
        engine.finish()
        await removed
        expect(magerie.fs.exists(model)).toBe(false)
        expect((await cli({ read: "1" })).body).toContain("Keep my words.")
    })

    test("a recording is told the installed addon's folder", async () => {
        const { manager, engine } = await onWindows()
        holdOpen()
        const dir = manager.installedList()[0].path
        expect(engine.started[0].modelDir).toBe(dir)
        expect(magerie.fs.exists(magerie.fs.join(dir, "model.onnx"))).toBe(true)
        engine.finish()
    })

    test("a recording says its files are in use, for the clean-up to pass by", async () => {
        const { manager, engine } = await onWindows()
        const asked = manager.watchFeature.bind(manager)
        let inUse: (() => boolean) | undefined
        stubNative(manager, "watchFeature", (f, w) => { inUse = w.inUse; return asked(f, w) })
        _setVoiceGateForTests(manager)
        expect(voiceNotesRun()).toBe(true)
        openVoicePanel()
        expect(inUse?.()).toBe(false)
        startVoiceNote()
        expect(inUse?.()).toBe(true)
        engine.finish()
        expect(inUse?.()).toBe(false)
    })

    test("on again after a talk was cut off: the next hold is a note", async () => {
        const { manager, engine } = await onWindows()
        holdOpen()
        engine.say("First take.")
        await manager.setEnabled(SPEECH_ID, false)
        engine.finish()
        await manager.setEnabled(SPEECH_ID, true)
        await settle("the button", () => has("voice-notes-button"))
        openVoicePanel()
        expect(getVoiceState().unavailable).toBe("")
        expect(startVoiceNote({ listening: true })).toBe(true)
        expect(beginHold(holdMayBegin())).toBe(true)
        engine.say("Second take.")
        endHold()
        engine.finish()
        advanceFrames(2)
        expect(getText("voice-notes-note-2")).toContain("Second take.")
        click("voice-notes-close")
        advanceFrames(2)
        expect(shown()).toEqual(ALL)
    })

    test("a customer's build: all of it with the addon; without it, only a line in Settings that names it", async () => {
        const { manager } = await onWindows(false)
        // Liveness: a development build says what to turn on.
        expect(has("settings-voice-unavailable")).toBe(true)
        stubNative(magerie, "isDevBuild", false)
        _setVoiceNotesForCustomersForTests(true)
        await manager.install(SPEECH_ID)
        await settle("the button came", () => has("voice-notes-button"))
        advanceFrames(1)
        expect(shown()).toEqual(ALL)
        await manager.setEnabled(SPEECH_ID, false)
        await settle("the button went", () => !has("voice-notes-button"))
        advanceFrames(1)
        expect(shown()).toEqual(NONE)
        await settle("the list's name for it", () => has("settings-voice-unavailable"))
        expect(getText("settings-voice-unavailable-text")).toBe('Voice Notes lets you talk to your agent about your board. Turn on "Speech (English)" in Addons to get it.')
        expect((await cli({ listener: "sh-x", name: "Builder", wait: 0 })).body).toBe(`magerie: Voice Notes is off. ${SPEECH_OFF}`)
    })

    test("a customer's build while the addon is on no list: Settings says nothing", async () => {
        stubNative(magerie, "isDevBuild", false)
        _setVoiceNotesForCustomersForTests(true)
        await onWindows(false, [])
        await settle("the list has answered", () => named > 0)
        advanceFrames(2)
        expect(shown()).toEqual(NONE)
        expect(has("settings-voice-unavailable")).toBe(false)
    })

    test("a customer's build of a version without Voice Notes: nothing, addon or not", async () => {
        const { manager } = await onWindows()
        // Liveness: a development build has all of it.
        expect(shown()).toEqual(ALL)
        _setVoiceNotesForCustomersForTests(false)
        stubNative(magerie, "isDevBuild", false)
        // Neither flag changes while an app runs, so nobody is told: the addon's switch is what draws the board again.
        await manager.setEnabled(SPEECH_ID, false)
        await manager.setEnabled(SPEECH_ID, true)
        await settle("the button went", () => !has("voice-notes-button"))
        advanceFrames(1)
        expect(shown()).toEqual(NONE)
        expect(voiceNotesRun()).toBe(false)
        expect(has("settings-voice-unavailable")).toBe(false)
        expect((await cli({ listener: "sh-x", name: "Builder", wait: 0 })).body).toBe("magerie: Voice Notes is not in this version of Magerie yet.")
        // The one switch brings it back.
        _setVoiceNotesForCustomersForTests(true)
        expect(voiceNotesRun()).toBe(true)
    })

    test("the addon is on but the engine cannot run: nothing shows", async () => {
        await onWindows()
        expect(voiceNotesRun()).toBe(true)
        stubSpeechEngine("No microphone here.")
        expect(voiceNotesRun()).toBe(false)
        expect(voiceUnavailable()).toBe("No microphone here.")
    })
})

// The real engine, its decoder faked: it opens the model's file, as the speech
// model does, and takes its time to load and to close it.
describeIf(NATIVE && !!magerie._fakeSpeechForTests, "voice notes: the addon goes right after a recording", () => {
    let wav = ""
    afterEach(async () => {
        closeVoicePanel()
        await settle("the files are closed", () => !magerie.voice.holdsFiles())
        magerie._fakeSpeechForTests!(null)
        if (wav) magerie.fs.delete(wav)
        await clean()
    })

    /** The board on the Windows rules, the key held, hearing a file at its pace. */
    async function record() {
        const speech = speechManager()
        undo.push(speech.drop)
        await speech.manager.fetchRegistry()
        await speech.manager.install(SPEECH_ID)
        magerie._fakeSpeechForTests!({ tokens: [[" RED", 1200]], lateMs: 700, pauseMs: 1200, loadMs: 100, unloadMs: 200, opens: "model.onnx" })
        _setVoiceGateForTests(speech.manager)
        wav = magerie.fs.join(magerie.fs.tempDir, `magerie-speech-gone-${Date.now()}.wav`)
        magerie.fs.writeFileBuffer(wav, toneWav([[500, 0], [1000, 0.5], [500, 0]]))
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote({ wavPath: wav, realtime: true, listening: true })).toBe(true)
        expect(beginHold(0)).toBe(true)
        return { manager: speech.manager, model: magerie.fs.join(speech.manager.installedList()[0].path, "model.onnx") }
    }

    test("the panel closed while the model still loads, then Remove: the files go", async () => {
        const { manager, model } = await record()
        closeVoicePanel()
        expect(magerie.voice.holdsFiles()).toBe(true)
        await manager.remove(SPEECH_ID)
        expect(magerie.voice.holdsFiles()).toBe(false)
        expect(magerie.fs.exists(model)).toBe(false)
    })

    test("Remove while it records: the words are kept, then the files go", async () => {
        const { manager, model } = await record()
        await settle("the word is said", () => magerie.voice.nowMs() >= 1500, { budgetMs: 8000 })
        await manager.remove(SPEECH_ID)
        expect(magerie.fs.exists(model)).toBe(false)
        expect(getVoiceState().phase).toBe("off")
        expect((await cli({ read: "1" })).body).toContain("Red.")
    })
})

describeIf(NATIVE, "voice notes: on a Mac no addon is asked", () => {
    afterEach(clean)

    test("all of it is there with no addon, and only where the engine runs", () => {
        stubSpeechEngine("", false)
        const asked: string[] = []
        _setVoiceGateForTests({
            ensureLoaded: async () => { asked.push("load") },
            featureAddonName: async () => { asked.push("name"); return "" },
            isFeatureReady: () => { asked.push("ready"); return false },
            featureDir: () => { asked.push("dir"); return "" },
            watchFeature: () => { asked.push("watch"); return { unsubscribe() {} } },
            markFeatureUsed: () => { asked.push("used") },
        })
        mountBoard()
        expect(shown()).toEqual(ALL)
        openVoicePanel()
        expect(startVoiceNote({ listening: true })).toBe(true)
        expect(asked).toEqual([])
        closeVoicePanel()

        stubSpeechEngine("Voice Notes needs macOS 26.", false)
        mountBoard()
        expect(shown()).toEqual(NONE)
    })
})
