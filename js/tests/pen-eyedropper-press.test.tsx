// The pen-lift crash (#1118): painting with the pen on Windows, then I (the
// eyedropper). The real App, a Windows Ink pen through the real WindowProc
// (WM_MAGERIE_TEST_INPUT), and the real screen sampler with only its overlay
// replaced (the #766 present probe). After every event the app must not hold
// a press on an unmounted element: the up walks the holder's parents, and an
// unmounted element is freed the next frame.
//
// Win32 only: the Mac's native-message sender refuses the Win32 probe.

import { describeIf, test, expect, afterEach, flushAll, advanceFrames, getElement, settle, elementExists, pressKey, click, type, primaryModifier, getText } from "./framework"
import { mountProductionApp } from "./test-helpers"

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

// WinMain.cpp, "Test-only input".
const WM_CAPTURECHANGED = 0x0215
const WM_POINTERUPDATE = 0x0245
const WM_POINTERDOWN = 0x0246
const WM_POINTERUP = 0x0247
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_PEN_CONTACT = 1
const TEST_PEN_FRAME = 2
const TEST_PEN_SAMPLE = 3
const TEST_PEN_ID = 0x767

const sampler = (op: "arm" | "complete" | "cancel" | "disarm" | "state") => magerie.dialog._presentProbeForTests(op)

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}
const testInput = (op: number, lParam = 0) => send(WM_MAGERIE_TEST_INPUT, op, lParam)
const xy = (x: number, y: number) => (Math.round(y) << 16) | Math.round(x)

const seen: string[] = []
function check(step: string): void {
    const holder = magerie._pressHolderForTests()
    if (holder === "unmounted") seen.push(step)
}
function pen(msg: number, x: number, y: number, step: string): void {
    testInput(TEST_PEN_FRAME)
    testInput(TEST_PEN_SAMPLE, xy(x, y))
    send(msg, TEST_PEN_ID, 0)
    check(`${step}: pen ${msg === WM_POINTERDOWN ? "down" : msg === WM_POINTERUP ? "up" : "move"}`)
    flushAll()
    check(`${step}: after flush`)
}
async function frames(n: number, step: string): Promise<void> {
    for (let i = 0; i < n; i++) {
        await new Promise(r => setTimeout(r, 16))
        advanceFrames(1)
        flushAll()
        check(`${step}: frame ${i}`)
    }
}
function pressI(step: string): void {
    magerie.setFocusByTestId("node-graph")
    pressKey("i", "KeyI")
    check(`${step}: I`)
}

type Pt = { x: number; y: number }
function hoverIn(c: Pt, step: string): void {
    testInput(TEST_PEN_CONTACT, 0)
    for (let i = 0; i < 3; i++) pen(WM_POINTERUPDATE, c.x - 160 + i, c.y, step)
    testInput(TEST_PEN_CONTACT, 1)
    pen(WM_POINTERDOWN, c.x - 150, c.y, step)
}
function moves(c: Pt, from: number, to: number, step: string): void {
    for (let i = from; i <= to; i++) pen(WM_POINTERUPDATE, c.x - 150 + i * 10, c.y + Math.round(20 * Math.sin(i / 5)), step)
}
function lift(c: Pt, step: string): void {
    pen(WM_POINTERUP, c.x + 150, c.y, step)
    testInput(TEST_PEN_CONTACT, 0)
    for (let i = 0; i < 3; i++) pen(WM_POINTERUPDATE, c.x + 150 + i, c.y, step)
}
function tap(c: Pt, step: string): void {
    testInput(TEST_PEN_CONTACT, 1)
    pen(WM_POINTERDOWN, c.x, c.y, step)
    pen(WM_POINTERUP, c.x, c.y, step)
    testInput(TEST_PEN_CONTACT, 0)
}

const selectedNodes = (): string[] => JSON.parse(getText("debug-selected-nodes") || "[]")

async function paintBoard(): Promise<Pt> {
    mountProductionApp()
    await settle("the board", () => elementExists("node-graph"))
    magerie.setFocusByTestId("node-graph")
    pressKey("p", "KeyP", primaryModifier())
    await settle("the omni menu", () => elementExists("omni-search"))
    type("omni-search", "image")
    await settle("the image row", () => elementExists("omni-item-image"))
    expect(click("omni-item-image")).toBe(true)
    await settle("a selected node", () => selectedNodes().length === 1)
    const id = selectedNodes()[0]
    magerie.setFocusByTestId("node-graph")
    pressKey("b", "KeyB")
    await settle("the brush tool", () => getText("debug-tool-mode") === "brush")
    await frames(5, "setup")
    const r = getElement(`node-${id}`)!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

describeIf(canSend, "a pen stroke, then I (#1118)", () => {
    afterEach(() => {
        sampler("disarm")
        if (canSend) testInput(TEST_INPUT_RESET)
    })

    test("I during and after strokes never leaves the press on an unmounted element", async () => {
        seen.length = 0
        const c = await paintBoard()
        sampler("arm")

        // 1. I mid-stroke, the sampler opens under the pen, the stroke goes on and lifts; then a pick.
        hoverIn(c, "mid")
        moves(c, 1, 10, "mid")
        // The pen holds the press on a live element mid-stroke, and I opens the sampler.
        expect(magerie._pressHolderForTests()).toBe("mounted")
        pressI("mid")
        await frames(4, "mid sampler")
        expect(sampler("state").presented).toBe(1)
        expect(sampler("state").alive).toBe(true)
        moves(c, 11, 20, "mid")
        lift(c, "mid")
        await frames(2, "mid")
        sampler("complete")
        await frames(3, "mid picked")

        // 2. A stroke, then I right after it, then a pen tap while the sampler is up.
        hoverIn(c, "after")
        moves(c, 1, 20, "after")
        lift(c, "after")
        pressI("after")
        await frames(4, "after sampler")
        tap(c, "after tap")
        await frames(2, "after tap")
        sampler("complete")
        await frames(3, "after picked")

        // 3. I twice.
        pressI("twice 1")
        await frames(2, "twice")
        pressI("twice 2")
        await frames(4, "twice")
        sampler("cancel")
        await frames(3, "twice cancelled")

        // 4. I, then a click on the board.
        pressI("click")
        await frames(4, "click sampler")
        tap(c, "click tap")
        sampler("cancel")
        await frames(3, "click done")

        // 5. I mid-stroke while the real sampler takes the mouse capture.
        hoverIn(c, "capture")
        moves(c, 1, 8, "capture")
        pressI("capture")
        await frames(2, "capture sampler")
        send(WM_CAPTURECHANGED, 0, 0)
        flushAll()
        check("capture: lost")
        moves(c, 9, 20, "capture")
        lift(c, "capture")
        sampler("complete")
        await frames(3, "capture picked")

        // 6. A fresh stroke after all of it paints and lifts cleanly.
        hoverIn(c, "last")
        moves(c, 1, 20, "last")
        lift(c, "last")
        await frames(3, "last")

        if (seen.length > 0) console.log(`[#1118] press on an unmounted element at: ${seen.slice(0, 12).join(" | ")}`)
        expect(seen).toEqual([])
    })
}, { platformGated: magerie.platform !== "windows" })
