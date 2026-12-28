// Talking over a browser window (docs/design/voice-notes-any-app.md section
// 12): Magerie's extension shows Cursor and Laser in its page while the talk
// goes on, and an app over the window adds what it knows over the App Link.
// The extension and a local app speak the protocol as the real ones do
// (browser-extension/, docs/design/app-link.md); the native side, the sockets
// and the speech engine are stand-ins (voice-window-fixture.ts).

import {
    closeVoicePanel, getVoiceState, readVoiceNote, resetVoiceDelivery, setVoiceHost, voiceLinkState, voiceNoteTrack, voiceTrackAt, voiceWindowOff, voiceWindowOn,
    voiceWindowState, waitForVoicePoke,
} from "../src/voice"
import {
    _dropVoiceNotesForTests, _EXTENSION_ORIGIN_FOR_TESTS, _standInVoiceLinkForTests, _standInVoiceWindowForTests, _voiceLinkTokenForTests,
} from "../src/voice/testing"
import { describeIf, test, expect, beforeEach, afterEach, settle } from "./framework"
import { board, CHROME, nativeWindow, sockets, speech } from "./voice-window-fixture"
import type { SocketStand } from "./voice-window-fixture"

const EXT = 1
const APP = 3

const allowedFile = () => magerie.fs.join(magerie.fs.appDataDir, "voice-notes", "app-link.json")
const read = (path: string) => {
    const r = magerie.fs.readFile(path)
    return r.ok ? r.value : null
}

/** The extension connects, as worker.js does at once. */
function extension(link: SocketStand): void {
    link.open(EXT, "ws", _EXTENSION_ORIGIN_FOR_TESTS)
    link.say(EXT, { hello: 1, app: { id: "magerie-extension", name: "Magerie extension" } })
}

/** A local game on the window's process asks in. */
function game(link: SocketStand): void {
    link.open(APP, "line", "")
    link.say(APP, { hello: 1, token: _voiceLinkTokenForTests(), app: { id: "lantern", name: "Lantern Quest" }, pid: 42, offers: { ask: ["under", "under.path"] } })
}

/** A loop drawn with the toolbar's laser, round x 0.2-0.3, y 0.4-0.5 of the window. */
function circle(link: SocketStand, release: Record<string, unknown> = {}): void {
    const url = "https://lantern.example/play"
    link.say(EXT, { laser: { phase: "down", u: 0.25, v: 0.4, x: 200, y: 150, url } })
    for (let i = 1; i <= 16; i++) {
        const a = (i / 16) * Math.PI * 2
        link.say(EXT, { laser: { phase: "move", u: 0.25 + 0.05 * Math.sin(a), v: 0.45 - 0.05 * Math.cos(a), x: 200, y: 150 } })
    }
    link.say(EXT, { laser: { phase: "up", u: 0.25, v: 0.4, x: 201, y: 151, url, ...release } })
}

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "voice notes over a browser window: the toolbar and the App Link", () => {
    beforeEach(() => {
        resetVoiceDelivery()
        magerie.fs.deleteRecursive(allowedFile())
    })
    afterEach(() => {
        voiceWindowOff()
        closeVoicePanel()
        _standInVoiceWindowForTests(null)
        _standInVoiceLinkForTests(null)
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
        magerie.fs.deleteRecursive(allowedFile())
    })

    function ready() {
        const link = sockets()
        const w = nativeWindow()
        const engine = speech()
        board()
        expect(voiceWindowOn()).toBe(true)
        expect(voiceLinkState().on).toBe(true)
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        extension(link)
        w.send(CHROME)
        return { link, w, engine }
    }
    const note = async () => {
        await settle("the note went", () => getVoiceState().pieces.length === 1, { budgetMs: 4000 })
        return getVoiceState().pieces[0].n
    }

    test("a circle in the page while saying this one: the note says where, what the page and the game had there, and shows it at twice its size", async () => {
        const { link, w, engine } = ready()
        expect(link.sent(EXT)[0].welcome).toBe(1)
        w.press()
        // The extension hears which window gets the toolbar, and says it shows.
        const toolbar = link.sent(EXT).find((m) => m.toolbar)!.toolbar as { window: Record<string, unknown> }
        expect(toolbar.window).toEqual({ app: "Google Chrome", bundle: "com.google.Chrome", title: "Lantern Quest", x: 100, y: 80, width: 800, height: 600 })
        link.say(EXT, { toolbar: { shown: true } })
        expect(voiceWindowState().toolbar).toBe(true)

        // The game asks in; the pill asks the person once.
        game(link)
        expect(link.sent(APP)[0].welcome).toBe(1)
        expect(w.pills[w.pills.length - 1].asking).toBe(true)
        expect(w.says()).toContain("Let Lantern Quest add")
        w.send({ kind: "pill", action: "allow" })
        expect(w.pills[w.pills.length - 1].asking).toBe(false)
        expect(link.sent(APP).find((m) => m.record !== undefined)!.record === null).toBe(false)
        // An event outside its envelope is not one; inside it, a field named hello is only a field.
        link.say(APP, { t: Date.now(), kind: "entity", id: "e8" })
        link.say(APP, { event: { t: Date.now(), kind: "entity", id: "e7", name: "Lantern", at: [3, 4], hello: 1 } })

        engine.quiet(1000)
        engine.say("make this one brighter")
        circle(link, {
            under: ["<iframe#play-frame> \"Lantern Quest\": a frame from https://frame.lantern.example, what it shows is its own"],
            frame: { origin: "https://frame.lantern.example", box: { x0: 120, y0: 60, x1: 260, y1: 170 }, uv: { u0: 0.15, v0: 0.12, u1: 0.325, v1: 0.34 } },
        })
        expect(w.calls).toContain("still 1")
        // The game was asked what is under the press, and at the release what the ring went round: the whole path in
        // its own points (no view: the window's 800x600), x 160-240, y 240-300.
        const press = link.sent(APP).find((m) => m.ask !== undefined)!
        link.say(APP, { answer: press.ask, hits: [{ id: "e7", name: "Lantern" }] })
        const ring = link.sent(APP).find((m) => (m.under as { path?: unknown } | undefined)?.path !== undefined)!
        const under = ring.under as { path: number[][]; shape: string; size: number[] }
        expect([under.shape, under.size]).toEqual(["ring", [800, 600]])
        expect(under.path.length).toBeLessThanOrEqual(64)
        const xs = under.path.map((q) => q[0]), ys = under.path.map((q) => q[1])
        expect(Math.min(...xs)).toBeGreaterThanOrEqual(158)
        expect(Math.max(...xs)).toBeLessThanOrEqual(242)
        expect(Math.min(...ys)).toBeGreaterThanOrEqual(238)
        expect(Math.max(...ys)).toBeLessThanOrEqual(302)

        // The talk ends with that answer still to come: the note waits for it, though it is late.
        w.press()
        expect(link.sent(EXT)[link.sent(EXT).length - 1]).toEqual({ toolbar: null })
        expect(link.sent(APP).some((m) => m.record === null)).toBe(true)
        engine.quiet(300)
        expect(getVoiceState().pieces.length).toBe(0)
        link.say(APP, { answer: ring.ask, late: true, hits: [
            { id: "e7", kind: "prop", name: "Lantern", share: 0.46, inside: "whole", pos: [3, 0, 4] },
            { id: "grass:c1", kind: "grass", share: 0.18, inside: "part", group: { kind: "grass", chunk: "c1", count: 214 } }] })
        engine.quiet(300)
        const n = await note()

        const text = readVoiceNote(n)!
        expect(text).toContain(`Voice note ${n}, over the window Google Chrome "Lantern Quest" (800x600 points), board "Pairs"`)
        expect(text).toContain(`"this one"`)
        expect(text).toContain(`circled with the laser in Google Chrome "Lantern Quest", x 0.20-0.30, y 0.40-0.50 of the window (middle left)`)
        expect(text).toContain("Stroke 1, circle")
        expect(text).toContain(`Under it on the page: <iframe#play-frame> "Lantern Quest": a frame from https://frame.lantern.example, what it shows is its own.`)
        expect(text).toContain("In the frame from https://frame.lantern.example: its CSS px x 120-260, y 60-170; 0.150-0.325 across, 0.120-0.340 down.")
        expect(text).toContain("Page https://lantern.example/play, CSS px x 200-201, y 150-151.")
        expect(text).toContain("Lantern (prop, e7) 46% whole, grass:c1 (grass) 18% part, 214 of them.")
        expect(text).toContain("laser-1-zoom.png")
        expect(text).toContain("Lantern Quest sent 1 event while they talked")

        const track = voiceNoteTrack(n)!
        expect([track.laser[0].window, track.laser[0].page?.url]).toEqual([true, "https://lantern.example/play"])
        const app = track.window!.apps![0]
        expect(app.events).toBe(1)
        // A line starts with its time on the note's clock, which starts at the talk.
        const line = JSON.parse(read(app.file)!.trim()) as { t: number; id: string }
        expect(line.id).toBe("e7")
        expect(line.t).toBeGreaterThanOrEqual(-50)
        expect(line.t).toBeLessThanOrEqual(track.laser[0].tEnd)
        expect(track.window!.answers![0].hits).toEqual([{ id: "e7", name: "Lantern" }])
        const path = track.window!.answers!.find((a) => a.why === "ring")!
        expect([path.stroke, path.shape, path.hits?.length]).toEqual([1, "ring", 2])
        // The still is 200x150 for the 800x600 window, so the ring is about 20 px of it: with its margin, twice that.
        const zoom = track.laser[0].zoom!
        expect(track.pictures.some((p) => p.path === zoom && p.zoom === true)).toBe(true)
        const big = magerie.imaging!.decodeFileStraightRGBA8(zoom, 4096)
        if ("error" in big) throw new Error(big.error)
        expect(big.width).toBeGreaterThanOrEqual(80)
        expect(big.width).toBeLessThanOrEqual(100)
        const at = voiceTrackAt(track, track.laser[0].t, read)
        expect(at).toContain("laser circle 1")
        expect(at).toContain(`"name":"Lantern"`)
        // The person's Allow is kept: next time the game is not asked about.
        expect(read(allowedFile())).toContain("lantern")
    })

    test("outside a talk the page has no toolbar, a stroke is nobody's, and the game is not told to record", async () => {
        const { link, w, engine } = ready()
        game(link)
        circle(link)
        expect(w.calls.some((c) => c.startsWith("still"))).toBe(false)
        expect(w.says().startsWith("Let ")).toBe(false)
        expect(link.sent(EXT).some((m) => m.toolbar !== undefined)).toBe(false)
        expect(link.sent(APP).some((m) => m.record !== undefined)).toBe(false)
        w.press()
        engine.say("only words")
        w.press()
        engine.quiet(300)
        const n = await note()
        expect(voiceNoteTrack(n)!.laser).toEqual([])
    })

    test("a wrong token and another extension's origin are refused", () => {
        const { link } = ready()
        link.open(8, "line", "")
        link.say(8, { hello: 1, token: "wrong", app: { id: "lantern", name: "Lantern Quest" }, pid: 42 })
        expect(link.sent(8)[0].refused).toBe("token")
        link.open(9, "ws", "chrome-extension://someoneelse")
        link.say(9, { laser: { phase: "down", u: 0.5, v: 0.5 } })
        link.say(9, { hello: 1, app: { id: "x" } })
        expect(link.sent(9)[0].refused).toBe("token")
    })
})
