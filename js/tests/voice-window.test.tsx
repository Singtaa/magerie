// Voice Notes over another app's window (docs/design/voice-notes-any-app.md
// section 12): off until its switch in Settings is on, and off means no key,
// no picker, no port and nothing on screen; on, Control-Option-V picks a
// window once, then starts and ends a talk over it, each talk one note. The
// native side, the sockets and the speech engine are stand-ins
// (voice-window-fixture.ts); the browser's toolbar and the App Link are
// voice-browser.test.tsx.

import React from "react"
import { registerUiIcons, View } from "../src/components"
import { loadSettings, saveSettingsKeys, SettingsProvider } from "../src/settings"
import { VoiceNotesBridge, VoiceNotesSettingsRow } from "../src/app/testing"
import {
    closeVoicePanel, getVoiceState, openVoicePanel, pickVoiceWindow, readVoiceNote, resetVoiceDelivery, setVoiceHost, VoiceNotesPanel, voiceNoteTrack, voiceTrackAt,
    voiceWindowOff, voiceWindowOn, voiceWindowState, waitForVoicePoke,
} from "../src/voice"
import { _dropVoiceNotesForTests, _setAnyAppForCustomersForTests, _setVoiceNotesForCustomersForTests, _setVoiceSkillHomeForTests, _standInVoiceLinkForTests, _standInVoiceWindowForTests } from "../src/voice/testing"
import {
    describeIf, test, expect, beforeEach, afterEach, settle, mountWithProviders, releaseTestHarness, advanceFrames, flushAll, expectElement, auditLayout, getText, click,
    elementExists as has, stubNative,
} from "./framework"
import { board, CHROME, nativeWindow, sockets, speech } from "./voice-window-fixture"

const NATIVE = typeof magerie.voice !== "undefined" && magerie.isDevBuild

function clean(): void {
    voiceWindowOff()
    closeVoicePanel()
    releaseTestHarness()
    _standInVoiceWindowForTests(null)
    _standInVoiceLinkForTests(null)
    setVoiceHost(null)
    resetVoiceDelivery()
    _dropVoiceNotesForTests()
    _setVoiceSkillHomeForTests(null)
    saveSettingsKeys({ voiceAnyApp: undefined })
}

/** The app's own wiring: the bridge, Settings' rows and the panel, open; in the person's own window unless told. */
function mountApp(as: "own" | "headless" | "agent" = "own"): void {
    registerUiIcons()
    _setVoiceSkillHomeForTests(magerie.fs.join(magerie.fs.tempDir, "voice-window-no-agents"))
    stubNative(magerie.window, "isHeadless", () => as === "headless")
    stubNative(magerie.window, "isAgentWindow", () => as === "agent")
    const ref = <T,>(current: T) => ({ current })
    const refs = {
        filePathRef: ref(null), documentNameRef: ref("Voice test"), subgraphPathRef: ref([]), graphBridgeRef: ref(null), graphRef: ref({ nodes: [], connections: [] }),
        playbackStore: { videoPlaybackAt: () => null, videoSessionsNow: () => [], videoSessionClips: () => [], subscribeVideoActions: () => () => {} },
    } as unknown as React.ComponentProps<typeof VoiceNotesBridge>["boardRefs"]
    mountWithProviders(
        <SettingsProvider>
            <View testID="window-board" style={{ flex: 1 }}>
                <VoiceNotesBridge boardRefs={refs} activeTool={"pointer" as never} pickTool={() => {}} documentSwitchKey={0} />
                <VoiceNotesSettingsRow />
                <VoiceNotesPanel />
            </View>
        </SettingsProvider>,
    )
    flushAll()
    openVoicePanel()
    advanceFrames(2)
}

describeIf(NATIVE, "voice notes over other apps: the switch", () => {
    afterEach(clean)

    for (const [name, value] of [["never touched", undefined], ["off", false]] as const) {
        test(`${name}: no key is taken, nothing listens, no port, nothing on the panel, and the shell's feed is refused`, () => {
            saveSettingsKeys({ voiceAnyApp: value })
            const link = sockets()
            const w = nativeWindow()
            speech()
            mountApp()
            // The rest of Voice Notes is there: this is no absence of everything.
            expectElement("voice-notes-panel").toBeVisible()
            expectElement("settings-voice-any-app").toBeVisible()
            magerie.injectWindowDeactivate()
            advanceFrames(2)
            expect(w.calls).toEqual([])
            expect(link.calls).toEqual([])
            expect(w.pills).toEqual([])
            expect(voiceWindowState().on).toBe(false)
            expect(has("voice-notes-window-row")).toBe(false)
            expect(pickVoiceWindow()).toBe(false)
            expect(w.calls).toEqual([])
        })
    }

    test("on, then off again: the key, the port and the panel's line come and go with it, and the choice is kept", () => {
        const link = sockets()
        const w = nativeWindow()
        speech()
        mountApp()
        expectElement("settings-voice-any-app").toBeInsideOf("window-board")
        click("settings-voice-any-app")
        advanceFrames(2)
        expect(loadSettings().voiceAnyApp).toBe(true)
        expect([w.calls, link.calls]).toEqual([["on"], ["start"]])
        expectElement("voice-notes-window-row").toBeVisible()
        // Turned on, it still opens no picker and shows no pill by itself.
        expect(w.says()).toBe("")
        w.send(CHROME)
        click("settings-voice-any-app")
        advanceFrames(2)
        expect(loadSettings().voiceAnyApp).toBe(false)
        expect([w.calls, link.calls]).toEqual([["on", "off"], ["start", "stop"]])
        expect(has("voice-notes-window-row")).toBe(false)
        expect(voiceWindowState().picked).toBe(null)
    })

    test("on, and Voice Notes itself turned off: it goes too", () => {
        saveSettingsKeys({ voiceAnyApp: true })
        const link = sockets()
        const w = nativeWindow()
        speech()
        mountApp()
        expect([w.calls, link.calls]).toEqual([["on"], ["start"]])
        click("settings-voice-notes")
        advanceFrames(2)
        expect([w.calls, link.calls]).toEqual([["on", "off"], ["start", "stop"]])
        expect(has("settings-voice-any-app")).toBe(false)
        saveSettingsKeys({ voiceNotes: undefined })
    })

    test("a customer's build without Voice Notes: on in the settings it does nothing, and there is no switch for it", () => {
        saveSettingsKeys({ voiceAnyApp: true })
        const link = sockets()
        const w = nativeWindow()
        speech()
        stubNative(magerie, "isDevBuild", false)
        _setVoiceNotesForCustomersForTests(false)
        mountApp()
        // Liveness: the app is up.
        expectElement("window-board").toBeVisible()
        expect([w.calls, link.calls]).toEqual([[], []])
        expect(has("settings-voice-any-app")).toBe(false)
        expect(has("voice-notes-window-row")).toBe(false)
    })

    test("a customer's build with Voice Notes: no switch for it, and on in the settings no key, no port and no line", () => {
        saveSettingsKeys({ voiceAnyApp: true })
        const link = sockets()
        const w = nativeWindow()
        speech()
        stubNative(magerie, "isDevBuild", false)
        _setVoiceNotesForCustomersForTests(true)
        mountApp()
        // Liveness: the rest of Voice Notes is there.
        expectElement("settings-voice-notes").toBeVisible()
        expectElement("voice-notes-panel").toBeVisible()
        magerie.injectWindowDeactivate()
        advanceFrames(2)
        expect([w.calls, link.calls, w.pills]).toEqual([[], [], []])
        expect(has("settings-voice-any-app")).toBe(false)
        expect(has("voice-notes-window-row")).toBe(false)
        expect(pickVoiceWindow()).toBe(false)
        // The same build with its own switch on has it, so that switch alone kept it away.
        releaseTestHarness()
        _setAnyAppForCustomersForTests(true)
        mountApp()
        expect([w.calls, link.calls]).toEqual([["on"], ["start"]])
    })

    test("a computer it cannot run on (Windows): no switch, and on in the settings it still does nothing", () => {
        saveSettingsKeys({ voiceAnyApp: true })
        const link = sockets()
        speech()
        stubNative(magerie.voice.window, "availability", () => "Talking over another app's window is on the Mac only for now.")
        stubNative(magerie.voice.window, "on", () => { throw new Error("asked the native side on") })
        mountApp()
        expectElement("settings-voice-notes").toBeVisible()
        expect(has("settings-voice-any-app")).toBe(false)
        expect(has("voice-notes-window-row")).toBe(false)
        expect(link.calls).toEqual([])
    })

    for (const not of ["headless", "agent"] as const) {
        test(`${not === "headless" ? "a headless app" : "an agent's window"} never takes the key`, () => {
            saveSettingsKeys({ voiceAnyApp: true })
            const link = sockets()
            const w = nativeWindow()
            speech()
            mountApp(not)
            expectElement("voice-notes-panel").toBeVisible()
            expect([w.calls, link.calls]).toEqual([[], []])
        })
    }
})

describeIf(NATIVE, "voice notes over other apps: a talk", () => {
    beforeEach(() => { registerUiIcons(); resetVoiceDelivery() })
    afterEach(clean)

    function ready() {
        sockets()
        const w = nativeWindow()
        const engine = speech()
        board()
        expect(voiceWindowOn()).toBe(true)
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        return { w, engine }
    }
    const last = () => getVoiceState().pieces[getVoiceState().pieces.length - 1]

    test("the first press picks, and the mic stays shut; the next starts a talk, the one after sends it: a note over that window with its video", async () => {
        const { w, engine } = ready()
        w.press()
        expect(w.calls).toEqual(["on", "pick"])
        w.send(CHROME)
        expect(w.says()).toBe("Press Control-Option-V to talk over this window.")
        expect(voiceWindowState().talking).toBe(false)
        expect(getVoiceState().held).toBe("")

        w.press()
        expect(voiceWindowState().talking).toBe(true)
        expect(getVoiceState().held).toBe("talking")
        expect(w.calls).toContain("startVideo")
        expect(w.pills[w.pills.length - 1].talking).toBe(true)
        engine.quiet(200)
        expect(w.says()).toBe("Listening. Press Control-Option-V again to send.")
        w.send({ kind: "pointer", u: 0.5, v: 0.5 })
        const t = engine.now()
        engine.say("the lantern is too dark")
        w.send({ kind: "pointer", u: 0.6, v: 0.7 })
        w.press()
        expect(w.calls).toContain("stopVideo")
        engine.quiet(300)
        await settle("the note went", () => getVoiceState().pieces.length === 1)
        expect(voiceWindowState().talking).toBe(false)
        expect(voiceWindowState().picked?.title).toBe("Lantern Quest")
        expect(w.says()).toBe("Sent to Builder.")
        expect(last().text).toBe("the lantern is too dark")

        const n = last().n
        const note = readVoiceNote(n)!
        expect(note).toContain(`Voice note ${n}, over the window Google Chrome "Lantern Quest" (800x600 points), board "Pairs"`)
        expect(note).toContain("the lantern is too dark")
        expect(note).toContain("The person talked over another app's window, not the board")
        expect(note).toContain("--frame")
        const track = voiceNoteTrack(n)!
        expect([track.window?.app, track.window?.video?.fps]).toEqual(["Google Chrome", 8])
        expect(magerie.fs.exists(track.window!.video!.path)).toBe(true)
        expect(track.cursor.map((p) => [p.u, p.v])).toEqual([[0.5, 0.5], [0.6, 0.7]])
        expect(voiceTrackAt(track, track.cursor[0].t, () => null)).toContain("0.50")
        expect(t).toBeGreaterThan(0)
    })

    test("held past half a second, letting go sends it; a tap leaves it open", async () => {
        const { w, engine } = ready()
        w.send(CHROME)
        w.send({ kind: "talk", down: true })
        const at = Date.now()
        engine.say("make it brighter")
        await settle("held", () => Date.now() - at >= 650, { budgetMs: 2000 })
        w.send({ kind: "talk", down: false })
        expect(voiceWindowState().talking).toBe(false)
        engine.quiet(300)
        await settle("the note went", () => getVoiceState().pieces.length === 1)
        expect(last().text).toBe("make it brighter")
        w.press()
        expect(voiceWindowState().talking).toBe(true)
    })

    test("Send and Cancel on the pill: one goes, the other leaves no note and no file", async () => {
        const { w, engine } = ready()
        w.send(CHROME)
        w.press()
        engine.say("not this")
        const dir = takeDirs()
        expect(dir.length).toBe(1)
        w.send({ kind: "pill", action: "cancel" })
        engine.quiet(300)
        await settle("it is dropped", () => takeDirs().length === 0)
        expect(w.says()).toBe("Cancelled.")
        expect(getVoiceState().pieces).toEqual([])
        w.press()
        engine.say("this one")
        w.send({ kind: "pill", action: "send" })
        engine.quiet(300)
        await settle("the note went", () => getVoiceState().pieces.length === 1)
        expect(last().text).toBe("this one")
        expect(takeDirs()).toEqual([])
    })

    test("a talk while the last one's video is still being written gets its own as soon as it can, and the last note still gets its", async () => {
        const { w, engine } = ready()
        w.send(CHROME)
        const written = w.holdVideo()
        w.press()
        engine.say("first")
        w.press()
        engine.quiet(300)
        await settle("the first note went", () => getVoiceState().pieces.length === 1)
        const first = voiceNoteTrack(last().n)!.window!.video!.path
        expect(magerie.fs.exists(first)).toBe(false)
        w.press()
        engine.say("second")
        expect(w.calls.filter((c) => c === "startVideo").length).toBe(1)
        written()
        expect(magerie.fs.exists(first)).toBe(true)
        expect(w.calls.filter((c) => c === "startVideo").length).toBe(2)
        w.press()
        engine.quiet(300)
        await settle("the second note went", () => getVoiceState().pieces.length === 2)
        expect(voiceNoteTrack(last().n)!.window!.video!.path === first).toBe(false)
        expect(takeDirs()).toEqual([])
    })

    test("the window closes while it is talked over: what was said goes, and the next press picks again", async () => {
        const { w, engine } = ready()
        w.send(CHROME)
        w.press()
        engine.say("look at this")
        w.send({ kind: "unpicked", why: "closed" })
        engine.quiet(300)
        await settle("the note went", () => getVoiceState().pieces.length === 1)
        expect(voiceWindowState().picked).toBe(null)
        expect(voiceWindowState().error).toBe("The window closed.")
        w.press()
        expect(w.calls[w.calls.length - 1]).toBe("pick")
    })

    test("nothing said: no note, and the pill says so", async () => {
        const { w, engine } = ready()
        w.send(CHROME)
        w.press()
        engine.quiet(400)
        w.press()
        engine.quiet(300)
        await settle("it is over", () => takeDirs().length === 0)
        expect(getVoiceState().pieces).toEqual([])
        expect(w.says()).toBe("Didn't hear anything.")
    })

    test("another Magerie window takes it: this one lets go without turning the other's off", () => {
        const { w } = ready()
        w.send(CHROME)
        w.send({ kind: "taken" })
        expect(voiceWindowState()).toEqual({ on: false, picked: null, error: "", talking: false, toolbar: false })
        expect(w.calls.includes("off")).toBe(false)
        // Used again, it takes it back, with the window that is picked and no word on the pill.
        expect(voiceWindowOn()).toBe(true)
        w.send({ ...CHROME, kept: true })
        expect(voiceWindowState().picked?.app).toBe("Google Chrome")
        expect(w.says()).toBe("")
    })

    test("the panel: pick, then the window by name with Change and Forget, and neither while talking", () => {
        const { w } = ready()
        mountWithProviders(<View testID="root" style={{ flex: 1 }}><VoiceNotesPanel /></View>)
        openVoicePanel()
        advanceFrames(2)
        const looks = (ids: string[]) => {
            for (const id of ids) {
                expectElement(id).toBeVisible()
                expectElement(id).toBeInsideOf("voice-notes-panel")
            }
            expectElement("voice-notes-window").toMeetWCAG("AA")
            auditLayout("voice-notes-panel")
        }
        looks(["voice-notes-window", "voice-notes-window-key", "voice-notes-pick-window"])
        expect(has("voice-notes-forget-window")).toBe(false)
        click("voice-notes-pick-window")
        expect(w.calls[w.calls.length - 1]).toBe("pick")
        w.send(CHROME)
        advanceFrames(2)
        expect(getText("voice-notes-window")).toBe(`Talks over Google Chrome "Lantern Quest".`)
        looks(["voice-notes-window", "voice-notes-pick-window", "voice-notes-forget-window"])
        w.press()
        advanceFrames(2)
        expect(getText("voice-notes-window")).toBe(`Over Google Chrome "Lantern Quest".`)
        expect(has("voice-notes-pick-window")).toBe(false)
        expect(pickVoiceWindow()).toBe(false)
        w.press()
        advanceFrames(2)
        click("voice-notes-forget-window")
        advanceFrames(2)
        expect(w.calls[w.calls.length - 1]).toBe("unpick")
        expect(getText("voice-notes-window")).toBe("Talk over another app's window.")
    })
})

/** The folders of talks over a window that are still on disk. */
function takeDirs(): string[] {
    const fs = magerie.fs
    const root = fs.join(fs.appDataDir, "voice-notes")
    const names = (dir: string) => { const r = fs.readDir(dir, { includeHidden: false }); return r.ok ? r.value.map((e) => e.name) : [] }
    return names(root).flatMap((run) => names(fs.join(root, run)).filter((d) => d.startsWith("take-")))
}
