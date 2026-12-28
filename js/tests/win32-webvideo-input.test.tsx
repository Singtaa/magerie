// The Windows video player's own input (WindowsWebVideoPlayer, HandleMouse /
// HandleKey): the WebView2 view has no window of its own, so WinMain hands it
// the main window's mouse and key messages before the board sees them. Sent
// through the REAL WindowProc with _sendNativeMessageForTests, as the person's
// mouse would. A local page stands in for the player and reports each click
// it gets in the URL it tries to open (openExternal), so nothing here reaches
// the network.
//
// Win32 only: the Mac's native-message sender refuses the Win32 probe
// (message 0), and the Mac's tracking areas are AppKit's own.

import React, { useState } from "react"
import type { KeyboardEvent } from "magerie-react"
import { describeIf, test, expect, afterEach, mountTestHarness, advanceFrames, wallSleep, skip, optIn } from "./framework"
import { View } from "../src/primitives"
import { PLAYER_BASE_URL } from "../src/webvideo"
import type { WebVideoEvent } from "../src/webvideo"
import { isWindowsPlatform } from "../src/utils"

const WM_KEYDOWN = 0x0100
const WM_KEYUP = 0x0101
const WM_CHAR = 0x0102
const WM_MOUSEMOVE = 0x0200
// WM_MAGERIE_TEST_INPUT (WindowsTestInput.h): the players' renderers end.
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_WEBVIDEO_RENDERER_EXIT = 23
const TEST_WEBVIDEO_LAG_PIN_START = 24   // lParam: frames to hold each commit (the red check)
const TEST_WEBVIDEO_LAG_PIN_REPORT = 25
const TEST_WEBVIDEO_SCALE = 26              // lParam: percent, 0 for the window's real DPI
const TEST_WEBVIDEO_PLACEMENT_REPORT = 27
const TEST_WEBVIDEO_GPU_EXIT = 28
const WM_LBUTTONDOWN = 0x0201
const WM_LBUTTONUP = 0x0202
const MK_LBUTTON = 0x0001
const VK_ESCAPE = 0x1B
const VK_B = 0x42
const SC_ESCAPE = 0x01
const SC_B = 0x30

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true
// Read before any test here runs: the activations this file's presses make.
const activationsBefore = magerie._testWindowForTests?.()?.activations ?? 0
const hasPlayer = canSend && magerie.webVideo.maxLive() > 0

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

/** Client PHYSICAL pixels, as a mouse message's lParam carries them. */
function mouseLParam(x: number, y: number): number {
    const dpr = magerie.getDevicePixelRatio()
    return ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF)
}

function keyLParam(scanCode: number, up: boolean): number {
    return up ? (0xC0000001 | (scanCode << 16)) >>> 0 : (1 | (scanCode << 16))
}

function press(x: number, y: number): void {
    send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(x, y))
    send(WM_LBUTTONUP, 0, mouseLParam(x, y))
}

/** A key as Windows sends it: down, the character it types, up. */
function key(vk: number, scanCode: number, char: string): void {
    send(WM_KEYDOWN, vk, keyLParam(scanCode, false))
    send(WM_CHAR, char.charCodeAt(0), keyLParam(scanCode, false))
    send(WM_KEYUP, vk, keyLParam(scanCode, true))
}

// One link over the whole page: a click reports its point, count and trust.
// FULLSCREEN_PAGE's click asks for fullscreen until it has had it once, reported
// as "fs". Never again after: a press that reaches the page once Escape has left
// fullscreen, before the host hears of it, would put it back for good.
const REPORT = "this.href='https://example.com/'+event.clientX+'x'+event.clientY+'x'+event.detail+'x'+event.isTrusted"
const LINK = "style=\"display:block;width:100vw;height:100vh\" href=\"https://example.com/\""
const CLICK_PAGE = `<!doctype html><body style="margin:0"><a ${LINK} onclick="${REPORT}"></a></body>`
const FULLSCREEN_PAGE = `<!doctype html><body style="margin:0"><script>document.addEventListener('fullscreenchange',()=>{window.hadFullscreen=true})</script><a ${LINK} `
    + `onclick="if(!window.hadFullscreen&&!document.fullscreenElement){document.documentElement.requestFullscreen();this.href='https://example.com/fs';return}${REPORT}"></a></body>`

// The anchor: window points 100,120, 320 x 240.
const LEFT = 100
const TOP = 120
const STRIP = 48

let board: string[] = []
const opened: number[] = []
let events: WebVideoEvent[] = []

/** Moves the first player's anchor, for the pan. */
let moveA: ((left: number) => void) | null = null

function Board() {
    const [left, setLeft] = useState(LEFT)
    moveA = setLeft
    const log = (kind: string) => () => { board.push(kind) }
    return (
        <View testID="wv-board" focusable={true} style={{ width: 1280, height: 800, overflow: "hidden" }}
            onPointerDown={log("down")} onPointerMove={log("move")} onPointerUp={log("up")}
            onKeyDown={(e: KeyboardEvent) => { board.push(`key:${e.key}`) }}>
            <View testID="wv-a" style={{ position: "absolute", left, top: TOP, width: 320, height: 240 }} />
            {/* A second player's place, for the renderer test: clear of every point the other tests press. */}
            <View testID="wv-b" style={{ position: "absolute", left: 700, top: TOP, width: 320, height: 240 }} />
        </View>
    )
}

function mountPlayer(html: string): number {
    board = []
    events = []
    mountTestHarness(<Board />)
    magerie.setFocusByTestId("wv-board")
    advanceFrames(2)
    const id = magerie.webVideo.open({ anchorTestId: "wv-a", html, baseUrl: PLAYER_BASE_URL }, e => { events.push(e) })
    expect(id > 0).toBe(true)
    opened.push(id)
    advanceFrames(1)
    return id
}

const reported = () => (events.filter(e => e.type === "openExternal") as Array<{ url: string }>).map(e => e.url)

/** Frames and wall time until `done`, at most `ms`. */
async function until(done: () => boolean, ms: number): Promise<void> {
    for (let t = 0; t < ms && !done(); t += 50) {
        advanceFrames(1)
        await wallSleep(50)
    }
}

/** The page loads in its own process: act until it answers, the tries spaced
 *  past the double-click time so Chromium counts each as a single click. */
async function untilReported(act: () => void, tries = 20): Promise<void> {
    for (let i = 0; i < tries && reported().length === 0; i++) {
        act()
        await until(() => reported().length > 0, 600)
    }
}

const count = (kind: string) => board.filter(k => k === kind).length

/** Once the page answered: one act, then its report (the wait also spaces
 *  it past the double-click time from the last). */
async function nextReport(act: () => void): Promise<string | undefined> {
    const before = reported().length
    await until(() => false, 600)
    act()
    await until(() => reported().length > before, 3000)
    return reported()[before]
}

describeIf(hasPlayer, "Windows video player: the control strip, a held press, fullscreen, a renderer crash, the lag pin, a DPI change, a GPU reset", () => {
    afterEach(() => {
        // A press a failed test left held would keep the mouse captured.
        if (canSend) send(WM_LBUTTONUP, 0, mouseLParam(5, 5))
        for (const id of opened.splice(0)) magerie.webVideo.close(id)
        advanceFrames(1)
    })

    test("a press on the selected player's strip reaches the page, as a trusted click at that point; the board never sees it", async () => {
        const id = mountPlayer(CLICK_PAGE)
        magerie.webVideo.setPassthroughBottom(id, STRIP)
        // The strip, 20 points above the bottom edge. Until the view exists
        // a press there is the board's; once the page answers, it is not.
        await untilReported(() => press(LEFT + 160, TOP + 240 - 20))
        expect(reported()[0]).toBe("https://example.com/160x220x1xtrue")
        board = []
        expect(await nextReport(() => press(LEFT + 60, TOP + 240 - 5))).toBe("https://example.com/60x235x1xtrue")
        expect(board).toEqual([])
        // Liveness: above the strip the board takes the press, and the page
        // hears nothing.
        press(LEFT + 160, TOP + 100)
        advanceFrames(1)
        expect(count("down")).toBe(1)
        // Not selected: the strip is the board's again.
        magerie.webVideo.setPassthroughBottom(id, 0)
        press(LEFT + 160, TOP + 240 - 20)
        await until(() => false, 300)
        expect(count("down")).toBe(2)
        expect(reported().length).toBe(2)
    })

    test("a press the strip took stays the player's until the button comes up, wherever the pointer goes", async () => {
        const id = mountPlayer(CLICK_PAGE)
        magerie.webVideo.setPassthroughBottom(id, STRIP)
        await untilReported(() => press(LEFT + 160, TOP + 240 - 20))
        expect(reported().length).toBe(1)
        board = []
        // Down in the strip (a scrub), moved well off the player, up there:
        // all of it is the player's, so the board gets nothing at all.
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(LEFT + 100, TOP + 240 - 10))
        send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(LEFT + 200, TOP + 240 - 10))
        send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(900, 600))
        send(WM_LBUTTONUP, 0, mouseLParam(900, 600))
        advanceFrames(1)
        expect(board).toEqual([])
        // Liveness: the same move with no press held is the board's.
        send(WM_MOUSEMOVE, 0, mouseLParam(900, 600))
        advanceFrames(1)
        expect(count("move")).toBe(1)
    })

    // The press opened a link, the browser took the foreground and
    // the up went there. Every later move and press stayed the player's.
    test("a held strip press whose up went to another app ends at the next move with no button: the board has its input back", async () => {
        const id = mountPlayer(CLICK_PAGE)
        magerie.webVideo.setPassthroughBottom(id, STRIP)
        await untilReported(() => press(LEFT + 160, TOP + 240 - 20))
        expect(reported().length).toBe(1)
        board = []
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(LEFT + 100, TOP + 240 - 10))
        // Liveness: held, a move off the player is still the player's.
        send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(900, 600))
        advanceFrames(1)
        expect(board).toEqual([])
        // No up: the next move has no button held.
        send(WM_MOUSEMOVE, 0, mouseLParam(900, 600))
        advanceFrames(1)
        expect(count("move"), "the board's moves after the unseen up").toBe(1)
        press(900, 600)
        advanceFrames(1)
        expect(count("down"), "the board's press after the unseen up").toBe(1)
    })

    test("fullscreen fills the window and takes every press and key; Escape leaves it and gives them back", async () => {
        const id = mountPlayer(FULLSCREEN_PAGE)
        // Liveness: a press and a key well off the player are the board's.
        press(40, 300)
        key(VK_B, SC_B, "b")
        advanceFrames(1)
        expect(count("down")).toBe(1)
        expect(board.filter(k => k.startsWith("key:")).length).toBe(1)
        // The person's click asks for fullscreen (it needs a trusted click).
        // Its report is not always the "fs" one: WebView2 can drop that
        // navigation as fullscreen starts, and the next click reports instead.
        await untilReported(() => { magerie.webVideo.click(id, 160, 120, 1) })
        expect(reported().length > 0).toBe(true)
        // Once the view fills the window, a press off the player lands in
        // the page at its window point.
        let got: string | undefined
        for (let i = 0; i < 6 && !got; i++) got = await nextReport(() => press(40, 300))
        expect(got).toBe("https://example.com/40x300x1xtrue")
        board = []
        key(VK_B, SC_B, "b")
        press(50, 320)
        advanceFrames(1)
        expect(board).toEqual([])
        // Escape leaves it: a press off the player is the board's again.
        key(VK_ESCAPE, SC_ESCAPE, "\x1b")
        await until(() => { press(40, 300); return count("down") > 0 }, 3000)
        expect(count("down") > 0).toBe(true)
        key(VK_B, SC_B, "b")
        advanceFrames(1)
        expect(board.filter(k => k.startsWith("key:")).length).toBe(1)
    })
    test("a renderer crash stops every player, and each says so; a click on any loads them all again", async () => {
        const a = mountPlayer(CLICK_PAGE)
        const other: WebVideoEvent[] = []
        const b = magerie.webVideo.open({ anchorTestId: "wv-b", html: CLICK_PAGE, baseUrl: PLAYER_BASE_URL }, e => { other.push(e) })
        expect(b > 0).toBe(true)
        opened.push(b)
        advanceFrames(1)
        const clicks = (list: WebVideoEvent[]) => list.filter(e => e.type === "openExternal").length
        const stopped = (list: WebVideoEvent[]) => list.some(e => e.type === "error" && e.message === "The player stopped. Click it to load it again.")
        // Liveness: both pages are up and answer a click.
        await untilReported(() => { magerie.webVideo.click(a, 160, 120, 1) })
        for (let i = 0; i < 20 && clicks(other) === 0; i++) {
            magerie.webVideo.click(b, 160, 120, 1)
            await until(() => clicks(other) > 0, 600)
        }
        expect(`${clicks(events)} ${clicks(other)}`).toBe("1 1")
        expect(`${stopped(events)} ${stopped(other)}`).toBe("false false")
        // The renderers end, as in a crash: both players stop and say so.
        send(WM_MAGERIE_TEST_INPUT, TEST_WEBVIDEO_RENDERER_EXIT, 0)
        await until(() => stopped(events) && stopped(other), 5000)
        expect(`${stopped(events)} ${stopped(other)}`).toBe("true true")
        expect(magerie.webVideo._liveForTests().length).toBe(2)
        // A click on one loads both again (it reaches no page: it is the reload's).
        expect(magerie.webVideo.click(b, 160, 120, 1)).toBe(true)
        await until(() => false, 600)
        expect(`${clicks(events)} ${clicks(other)}`).toBe("1 1")
        // Both pages answer clicks again, with no app restart.
        for (let i = 0; i < 20 && (clicks(events) < 2 || clicks(other) < 2); i++) {
            if (clicks(events) < 2) magerie.webVideo.click(a, 160, 120, 1)
            if (clicks(other) < 2) magerie.webVideo.click(b, 160, 120, 1)
            await until(() => clicks(events) >= 2 && clicks(other) >= 2, 600)
        }
        expect(`${clicks(events)} ${clicks(other)}`).toBe("2 2")
    })
    test("the player keeps up with a pan: its visual's commit is never more than one frame behind the board's Present", async () => {
        const id = mountPlayer(CLICK_PAGE)
        // The view exists once the page answers a click.
        await untilReported(() => { magerie.webVideo.click(id, 160, 120, 1) })
        expect(reported().length).toBe(1)
        interface LagPin { frames: number; commits: number; shown: number; maxTrail: number; trails: number[] }
        const pan = async (holdFrames: number): Promise<LagPin> => {
            const before = events.filter(e => e.type === "frameReport").length
            send(WM_MAGERIE_TEST_INPUT, TEST_WEBVIDEO_LAG_PIN_START, holdFrames)
            // A scripted pan, one step a frame, slow enough that every Present shows.
            for (let i = 1; i <= 40; i++) {
                moveA!(LEFT + i * 4)
                advanceFrames(1)
                await wallSleep(25)
            }
            moveA!(LEFT)
            advanceFrames(1)
            send(WM_MAGERIE_TEST_INPUT, TEST_WEBVIDEO_LAG_PIN_REPORT, 0)
            await until(() => events.filter(e => e.type === "frameReport").length > before, 2000)
            const report = events.filter(e => e.type === "frameReport")[before] as { type: "frameReport"; message: string } | undefined
            expect(report !== undefined).toBe(true)
            return (JSON.parse(report!.message) as { lagPin: LagPin }).lagPin
        }
        // The pin can fail: commits held three frames trail by more than one.
        const held = await pan(3)
        expect(held.frames >= 10).toBe(true)
        expect(`held: max trail ${held.maxTrail > 1 ? "over 1" : held.maxTrail} ${JSON.stringify(held.trails)}`.startsWith("held: max trail over 1")).toBe(true)
        // As shipped: the commit and the Present show together, or a frame apart at most.
        const live = await pan(0)
        expect(`frames ${live.frames >= 20 ? "20+" : live.frames} of ${live.commits} commits, ${live.shown} shown`.startsWith("frames 20+")).toBe(true)
        expect(`max trail ${live.maxTrail <= 1 ? "1 or less" : live.maxTrail} ${JSON.stringify(live.trails)}`.startsWith("max trail 1 or less")).toBe(true)
    })
    test("a DPI change re-places the player at the new scale, though its rect in points is the same", async () => {
        const id = mountPlayer(CLICK_PAGE)
        await untilReported(() => { magerie.webVideo.click(id, 160, 120, 1) })
        expect(reported().length).toBe(1)
        interface Placement { scale: number; players: Array<{ x: number; y: number; w: number; h: number; raster: number }> }
        const placement = async (): Promise<Placement> => {
            const before = events.filter(e => e.type === "frameReport").length
            send(WM_MAGERIE_TEST_INPUT, TEST_WEBVIDEO_PLACEMENT_REPORT, 0)
            await until(() => events.filter(e => e.type === "frameReport").length > before, 1000)
            const report = events.filter(e => e.type === "frameReport")[before] as { type: "frameReport"; message: string } | undefined
            expect(report !== undefined).toBe(true)
            return (JSON.parse(report!.message) as { placement: Placement }).placement
        }
        const at = (s: number) => `${Math.round(LEFT * s)},${Math.round(TOP * s)} ${Math.round(320 * s)}x${Math.round(240 * s)} raster ${s.toFixed(2)}`
        const shown = (p: Placement) => { const q = p.players[0]; return `${q.x},${q.y} ${q.w}x${q.h} raster ${q.raster.toFixed(2)}` }
        const real = await placement()
        expect(shown(real)).toBe(at(real.scale))
        const step = Math.round(real.scale * 100) + 50
        try {
            // A move to a monitor 50 points of scale denser: the node's rect in points does not change.
            send(WM_MAGERIE_TEST_INPUT, TEST_WEBVIDEO_SCALE, step)
            await until(() => false, 200)
            const dense = await placement()
            expect(dense.scale.toFixed(2)).toBe((step / 100).toFixed(2))
            expect(shown(dense)).toBe(at(step / 100))
        } finally {
            send(WM_MAGERIE_TEST_INPUT, TEST_WEBVIDEO_SCALE, 0)
        }
        // And back.
        await until(() => false, 200)
        expect(shown(await placement())).toBe(at(real.scale))
    })
    test("a GPU reset (WebView2's GPU process ends) leaves the player playing: no stop, and the page still answers", async () => {
        const id = mountPlayer(CLICK_PAGE)
        await untilReported(() => { magerie.webVideo.click(id, 160, 120, 1) })
        expect(reported().length).toBe(1)
        const stops = () => events.filter(e => e.type === "error").length
        send(WM_MAGERIE_TEST_INPUT, TEST_WEBVIDEO_GPU_EXIT, 0)
        // Liveness: a GPU process was there and ended.
        const gpuEnded = () => events.filter(e => e.type === "frameReport")
            .map(e => JSON.parse((e as { message: string }).message) as { ended?: number; gpu?: boolean })
            .find(r => r.gpu === true)?.ended ?? -1
        await until(() => gpuEnded() >= 0, 1000)
        expect(gpuEnded() > 0 ? "ended some" : `ended ${gpuEnded()}`).toBe("ended some")
        // WebView2 starts a new GPU process itself; the page lives in the renderer.
        await until(() => false, 1500)
        expect(stops()).toBe(0)
        const url = await nextReport(() => { magerie.webVideo.click(id, 200, 100, 1) })
        expect(url ?? "no answer").toBe("https://example.com/200x100x1xtrue")
        expect(stops()).toBe(0)
    })
    // A press on a player has the view SetFocus the window, which activates it:
    // a hidden test window then takes the keyboard of whoever is at the machine,
    // and their keys reach the test (m104's red, 3 Nov: one real key on the board
    // after the fullscreen Escape). Each take goes straight back.
    test("the presses above never leave the test window holding the keyboard of whoever is at the machine", () => {
        const s = magerie._testWindowForTests()
        expect(s !== null).toBe(true)
        if (s!.forced) return skip(optIn("MAGERIE_TEST_WINDOW", "the run chose the window's placement"))
        // Liveness: the presses did activate the window (whether Windows let it
        // become the foreground one depends on who launched the run).
        expect(s!.activations > activationsBefore, "the players' presses activated the window").toBe(true)
        expect(s!.foreground, `the test window is the foreground window (taken ${s!.foregroundTakes} time(s))`).toBe(false)
    })
}, { platformGated: !isWindowsPlatform() })
