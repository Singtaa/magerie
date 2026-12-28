// The window's cursor in each state of the board: one test per row of
// docs/cursor-states.md (the Windows cursor review).
//
// Native keeps one cursor override, and five places wrote it as if it were
// theirs alone: the brush cursor, a pan, a held Space, the lasso transform and
// a scroll. On Windows with an XP-Pen, B then V left no cursor at all; a
// stroke showed the in-frame ring AND the arrow; and the mouse lost its cursor
// until a middle-button pan. Each was one asker's write or clear wiping
// another's: the brush, left, kept its pen "none"; a pan's end cleared it.
// The mouse rows run on both platforms (the precise cursor is the same
// bitmap); the pen rows go through the real WindowProc, on Windows.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, skip, missing, runState, pointerSequence } from "./framework"
import { getNodeGraphDebugState } from "./node-graph-utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode } from "../src/node-graph"
import type { BrushSettings } from "../src/brush"
import { clearCursorImageCache, generateEyedropperCursorImage, generatePreciseCursorImage } from "../src/brush"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { createCursorClaim, useCursorClaim, claimedCursor, isMacOSPlatform, isWindowsPlatform } from "../src/utils"
import { _resetCursorClaimsForTests } from "../src/utils/testing"

const probe = () => magerie._cursorStateForTests?.()
const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

// WindowsTestInput.h, the test-only input ops.
const WM_SETCURSOR = 0x0020
const HTCLIENT = 1
const WM_MOUSEMOVE = 0x0200
const WM_LBUTTONDOWN = 0x0201
const WM_LBUTTONUP = 0x0202
const WM_POINTERUPDATE = 0x0245
const WM_POINTERDOWN = 0x0246
const WM_POINTERUP = 0x0247
const MK_LBUTTON = 0x0001
const WT_PACKET = 0x7FF0
const WT_PROXIMITY = 0x7FF5
const FAKE_CONTEXT = 0x898
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_PEN_CONTACT = 1
const TEST_PEN_FRAME = 2
const TEST_PEN_SAMPLE = 3
const TEST_PEN_ID = 0x767
const TEST_WINTAB_OPEN = 9
const TEST_WINTAB_PRESSURE = 10
const TEST_WINTAB_BUTTONS = 11
const TEST_WINTAB_PACKET = 13
const TEST_WINTAB_AGE = 15
const TEST_CURSOR_MOVE = 20
const TIP = 1

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}
const testInput = (op: number, lParam = 0) => send(WM_MAGERIE_TEST_INPUT, op, lParam)
const xy = (x: number, y: number) => (Math.round(y) << 16) | Math.round(x)
/** Client PHYSICAL pixels, as a mouse message's lParam carries them. */
function mouseLParam(x: number, y: number): number {
    const dpr = magerie.getDevicePixelRatio()
    return ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF)
}

/** The mouse over (x, y): a real WM_MOUSEMOVE where the window takes one. */
function mouseMove(x: number, y: number): void {
    if (canSend) send(WM_MOUSEMOVE, 0, mouseLParam(x, y))
    else magerie.injectPointerEvent("move", x, y)
    flushAll()
}

/** A Windows Ink pen over (x, y), in contact or hovering. */
function inkPen(msg: number, x: number, y: number): void {
    testInput(TEST_PEN_FRAME)
    testInput(TEST_PEN_SAMPLE, xy(x, y))
    send(msg, TEST_PEN_ID, 0)
    flushAll()
}

let serial = 1
/** A Wintab packet at (x, y), then the driver's own mouse message for it. */
function wintab(x: number, y: number, buttons: number): void {
    testInput(TEST_WINTAB_PACKET, xy(x, y))
    send(WT_PACKET, serial++, FAKE_CONTEXT)
    send(WM_MOUSEMOVE, buttons, mouseLParam(x, y))
    flushAll()
}

type Pen = "Windows Ink" | "Wintab"
const PENS: Pen[] = ["Windows Ink", "Wintab"]

function penHover(pen: Pen, x: number, y: number): void {
    if (pen === "Windows Ink") {
        testInput(TEST_PEN_CONTACT, 0)
        inkPen(WM_POINTERUPDATE, x, y)
    } else {
        wintab(x, y, 0)
    }
}

/** A pen drag from a to b with the tip down (a pan while Space is held). */
function penDrag(pen: Pen, a: { x: number; y: number }, b: { x: number; y: number }): void {
    if (pen === "Windows Ink") {
        testInput(TEST_PEN_CONTACT, 1)
        inkPen(WM_POINTERDOWN, a.x, a.y)
        for (let i = 1; i <= 5; i++) inkPen(WM_POINTERUPDATE, a.x + (b.x - a.x) * i / 5, a.y + (b.y - a.y) * i / 5)
        inkPen(WM_POINTERUP, b.x, b.y)
        testInput(TEST_PEN_CONTACT, 0)
        inkPen(WM_POINTERUPDATE, b.x, b.y)
    } else {
        testInput(TEST_WINTAB_BUTTONS, TIP)
        testInput(TEST_WINTAB_PRESSURE, 700)
        testInput(TEST_WINTAB_PACKET, xy(a.x, a.y))
        send(WT_PACKET, serial++, FAKE_CONTEXT)
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(a.x, a.y))
        flushAll()
        for (let i = 1; i <= 5; i++) wintab(a.x + (b.x - a.x) * i / 5, a.y + (b.y - a.y) * i / 5, MK_LBUTTON)
        testInput(TEST_WINTAB_BUTTONS, 0)
        testInput(TEST_WINTAB_PRESSURE, 0)
        testInput(TEST_WINTAB_PACKET, xy(b.x, b.y))
        send(WT_PACKET, serial++, FAKE_CONTEXT)
        send(WM_LBUTTONUP, 0, mouseLParam(b.x, b.y))
        flushAll()
        wintab(b.x, b.y, 0)
    }
}

const emptyRegistry = new CommandRegistry<{}>()

function brush(size: number): BrushSettings {
    return { size, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal" }
}

const BIG = 100     // a 200 px ring: in the frame, the precise cursor at its centre for the mouse
const SMALL = 12    // a 24 px ring: the OS cursor's bitmap for the mouse
const TINY = 1      // a 2 px brush: the precise cursor alone

const board = {
    setTool: null as ((t: ToolMode) => void) | null,
    setLasso: null as ((on: boolean) => void) | null,
    setSize: null as ((size: number) => void) | null,
}

function Board({ size: initialSize, tool: initialTool = "brush", withNoise = false }: { size: number; tool?: ToolMode; withNoise?: boolean }) {
    const [tool, setTool] = useState<ToolMode>(initialTool)
    const [lasso, setLasso] = useState(false)
    const [size, setSize] = useState(initialSize)
    board.setTool = setTool
    board.setLasso = setLasso
    board.setSize = setSize
    const graph = useState<Graph>(() => ({
        nodes: [
            createGraphNode({ type: "image", id: "img", x: 60, y: 80, width: 300, height: 240 }),
            // Its title pill always shows, and takes a press under a paint tool (#912).
            ...(withNoise ? [createGraphNode({ type: "noise", id: "n1", x: 440, y: 40 })] : []),
        ],
        connections: [],
    }))[0]
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View style={{ width: 1200, height: 760 }}>
                        <NodeGraph initialGraph={graph} toolMode={tool} brushSettings={brush(size)} lassoTransformActive={lasso} />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// Empty board, clear of the node and its title pill.
const SPOT = { x: 800, y: 420 }

function mountBoard(size: number, tool: ToolMode = "brush", withNoise = false): void {
    clearCursorImageCache()
    mountTestHarness(<Board size={size} tool={tool} withNoise={withNoise} />)
    advanceFrames(2)
}

function setTool(tool: ToolMode): void {
    board.setTool!(tool)
    flushAll()
    advanceFrames(1)
}

const override = () => probe()!.override
/** What the brush shows the mouse: an override, else its bitmap, else nothing.
 *  Never the OS crosshair: thick and big beside a 1-3 px brush. */
function shows(): string {
    const p = probe()!
    if (p.override) return p.override
    if (!p.hasCustom) return "-"
    const n = generatePreciseCursorImage(magerie.getDevicePixelRatio()).size
    return p.width === n && p.height === n ? "precise" : "ring bitmap"
}
const ringInFrame = () => !!magerie.findElementByTestId("brush-cursor")

function middlePan(from: { x: number; y: number }, to: { x: number; y: number }, during?: () => void): void {
    pointerSequence([{ type: "down", x: from.x, y: from.y, button: 1 }])
    pointerSequence([{ type: "move", x: to.x, y: to.y, button: 1 }])
    during?.()
    pointerSequence([{ type: "up", x: to.x, y: to.y, button: 1 }])
}

function space(type: "down" | "up"): void {
    magerie.injectKeyboardEvent(type, " ", "Space")
    flushAll()
}

function reset(): void {
    mountTestHarness(<View />)
    magerie.clearCustomCursor()
    magerie.setCursorOverride("")
    if (canSend) testInput(TEST_INPUT_RESET)
}

describe("cursor claims: the highest tier's latest ask is the window's override", () => {
    afterEach(() => _resetCursorClaimsForTests())

    test("a gesture beats a mode beats the tool, and a release hands back to the next", () => {
        const tool = createCursorClaim("tool")
        const mode = createCursorClaim("mode")
        const gesture = createCursorClaim("gesture")
        tool.set("crosshair")
        expect(claimedCursor()).toBe("crosshair")
        gesture.set("grabbing")
        mode.set("default")
        expect(claimedCursor()).toBe("grabbing")
        gesture.release()
        expect(claimedCursor()).toBe("default")
        mode.release()
        expect(claimedCursor()).toBe("crosshair")
        tool.set("")
        expect(claimedCursor()).toBe("")
    })

    test("within a tier the latest ask wins; asking the same again keeps its place", () => {
        const spaceHeld = createCursorClaim("gesture")
        const pan = createCursorClaim("gesture")
        spaceHeld.set("grab")
        pan.set("grabbing")
        spaceHeld.set("grab")
        expect(claimedCursor()).toBe("grabbing")
        pan.release()
        expect(claimedCursor()).toBe("grab")
    })

    test("each change reaches native at once", () => {
        if (!probe()) return skip(missing("cursor-probe"))
        const tool = createCursorClaim("tool")
        tool.set("crosshair")
        expect(override()).toBe("crosshair")
        tool.release()
        expect(override()).toBe("")
    })

    test("a component's claim goes when it unmounts", () => {
        function Asker() {
            const claim = useCursorClaim("tool")
            claim.set("crosshair")
            return <View />
        }
        mountTestHarness(<Asker />)
        expect(claimedCursor()).toBe("crosshair")
        mountTestHarness(<View />)
        expect(claimedCursor()).toBe("")
    })
})

// WM_SETCURSOR is how the window takes the resolved cursor (WindowsWindow.cpp).
// Routing dropped, DefWindowProc (wParam names no window) leaves it unchanged.
describeIf(canSend, "the window takes its cursor through WM_SETCURSOR (Windows)", () => {
    afterEach(() => _resetCursorClaimsForTests())

    test("over the client area the window takes each resolved cursor", () => {
        const tool = createCursorClaim("tool")
        for (const style of ["pointer", "crosshair"]) {
            tool.set(style)
            expect(probe()!.cursor).toBe(style)
            // The real pointer over the window takes it without WM_SETCURSOR.
            if (probe()!.current === style) return skip(runState("pointer over window"))
            send(WM_SETCURSOR, 0, (WM_MOUSEMOVE << 16) | HTCLIENT)
            expect(probe()!.current).toBe(style)
        }
        tool.release()
    })
}, { platformGated: !isWindowsPlatform() })

describeIf(probe() !== undefined, "the cursor per state, the mouse (docs/cursor-states.md)", () => {
    beforeEach(reset)
    afterEach(reset)

    test("M2/M3: a big or a tiny brush shows the precise cursor, never the OS crosshair; M1: a ring-sized one the ring bitmap", () => {
        const seen: string[] = []
        for (const size of [BIG, TINY, SMALL]) {
            mountBoard(size)
            mouseMove(SPOT.x, SPOT.y)
            seen.push(`${size}: ${shows()} ${ringInFrame() ? "ring" : "no ring"}`)
        }
        expect(seen).toEqual([`${BIG}: precise ring`, `${TINY}: precise no ring`, `${SMALL}: ring bitmap no ring`])
    })

    test("K1: B then V gives the arrow back, whatever the brush showed", () => {
        const seen: string[] = []
        for (const size of [BIG, TINY, SMALL]) {
            mountBoard(size)
            mouseMove(SPOT.x, SPOT.y)
            const before = shows()
            setTool("select")
            mouseMove(SPOT.x + 4, SPOT.y)
            seen.push(`${size}: ${before} then ${shows()}`)
        }
        expect(seen).toEqual([`${BIG}: precise then -`, `${TINY}: precise then -`, `${SMALL}: ring bitmap then -`])
    })

    test("G1: a middle-button pan grabs, and its end hands the brush's cursor back", () => {
        mountBoard(BIG)
        mouseMove(SPOT.x, SPOT.y)
        expect(shows()).toBe("precise")
        let during = ""
        const x0 = getNodeGraphDebugState().viewport.x
        middlePan(SPOT, { x: SPOT.x + 60, y: SPOT.y + 30 }, () => { during = shows() })
        // Liveness: it panned.
        expect(getNodeGraphDebugState().viewport.x).toBe(x0 + 60)
        expect(`${during} then ${shows()}`).toBe("grabbing then precise")
    })

    test("G2: a held Space grabs, a Space drag grabbing, and the release hands the brush's cursor back", () => {
        mountBoard(BIG)
        mouseMove(SPOT.x, SPOT.y)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        const seen = [shows()]
        space("down")
        seen.push(shows())
        pointerSequence([{ type: "down", x: SPOT.x, y: SPOT.y }])
        const x0 = getNodeGraphDebugState().viewport.x
        pointerSequence([{ type: "move", x: SPOT.x + 50, y: SPOT.y + 20 }])
        seen.push(shows())
        pointerSequence([{ type: "up", x: SPOT.x + 50, y: SPOT.y + 20 }])
        // Liveness: it panned (the readout catches up at the pan's end).
        expect(getNodeGraphDebugState().viewport.x).toBe(x0 + 50)
        seen.push(shows())
        space("up")
        seen.push(shows())
        expect(seen).toEqual(["precise", "grab", "grabbing", "grab", "precise"])
    })

    test("G4: the lasso transform shows the arrow over the tool's cursor, and its end hands it back", () => {
        mountBoard(BIG)
        mouseMove(SPOT.x, SPOT.y)
        const seen = [shows()]
        board.setLasso!(true)
        flushAll()
        seen.push(shows())
        board.setLasso!(false)
        flushAll()
        seen.push(shows())
        expect(seen).toEqual(["precise", "default", "precise"])
    })

    test("C1: a pan the window loses mid-drag ends, and takes its grabbing with it", () => {
        mountBoard(BIG)
        mouseMove(SPOT.x, SPOT.y)
        pointerSequence([{ type: "down", x: SPOT.x, y: SPOT.y, button: 1 }])
        pointerSequence([{ type: "move", x: SPOT.x + 40, y: SPOT.y, button: 1 }])
        expect(override()).toBe("grabbing")
        // Liveness: the board held the capture the OS takes.
        expect(magerie.injectPointerCaptureLoss()).toBe(true)
        flushAll()
        expect(shows()).toBe("precise")
    })

    test("C2: a Space held as the window loses the keyboard is let go, and takes its grab with it (#919)", () => {
        mountBoard(BIG)
        mouseMove(SPOT.x, SPOT.y)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        // The OS's way: the key, then Cmd+Tab away and back (Alt+Tab on Windows).
        expect(magerie._sendOSKeyForTests("Space", 0, "down")).toBe(true)
        flushAll()
        // Liveness: the held Space grabs.
        expect(shows()).toBe("grab")
        expect(magerie._sendOSFocusForTests(false)).toBe(true)
        expect(magerie._sendOSFocusForTests(true)).toBe(true)
        flushAll()
        expect(shows()).toBe("precise")
    })

    // #1097: the window coming back reads which modifiers are held, and C2
    // read the real keyboard there: Option held at the desk as it ran showed
    // the eyedropper. The test now says what the OS reports held.
    test("C2b: Option held in another app comes back with the window, and picks colour (#1097)", () => {
        mountBoard(BIG)
        mouseMove(SPOT.x, SPOT.y)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        // Liveness: the plain brush.
        expect(shows()).toBe("precise")
        expect(magerie._sendOSFocusForTests(false)).toBe(true)
        // Back with Option already down (pressed while another app was in front).
        expect(magerie._sendOSFocusForTests(true, magerie.Modifier.Alt)).toBe(true)
        flushAll()
        const eyedropper = generateEyedropperCursorImage(magerie.getDevicePixelRatio()).size
        const p = probe()!
        expect(`${p.override || "-"} ${p.width}x${p.height}`, "the eyedropper").toBe(`- ${eyedropper}x${eyedropper}`)
        // ...and back with nothing held: the brush again.
        expect(magerie._sendOSFocusForTests(false)).toBe(true)
        expect(magerie._sendOSFocusForTests(true, 0)).toBe(true)
        flushAll()
        expect(shows()).toBe("precise")
    })

    test("C3: the board unmounting takes every cursor it asked for", () => {
        mountBoard(BIG)
        mouseMove(SPOT.x, SPOT.y)
        expect(shows()).toBe("precise")
        mountTestHarness(<View />)
        flushAll()
        expect(shows()).toBe("-")
    })
})

// The scroll pans the board on the Mac only (Windows zooms on the wheel).
describeIf(probe() !== undefined && isMacOSPlatform(), "the cursor per state, a trackpad scroll (Mac)", () => {
    beforeEach(reset)
    afterEach(reset)

    test("G3: a scroll grabs, and 150 ms after the last one the brush's cursor is back", () => {
        mountBoard(BIG)
        mouseMove(SPOT.x, SPOT.y)
        expect(shows()).toBe("precise")
        magerie.injectScroll(SPOT.x, SPOT.y, 0, 12)
        flushAll()
        const during = shows()
        advanceFrames(12)
        expect(`${during} then ${shows()}`).toBe("grabbing then precise")
    })
}, { platformGated: !isMacOSPlatform() })

describeIf(canSend, "the cursor per state, a pen on Windows (docs/cursor-states.md)", () => {
    beforeEach(() => {
        reset()
        testInput(TEST_WINTAB_OPEN)
    })
    afterEach(reset)

    for (const pen of PENS) {
        test(`P1, ${pen}: over the board the ring is in the frame and the OS cursor hidden`, () => {
            mountBoard(SMALL)
            penHover(pen, SPOT.x, SPOT.y)
            expect(`${probe()!.cursor} ${ringInFrame() ? "ring" : "no ring"}`).toBe("none ring")
        })

        test(`P4, ${pen}: B then V gives the arrow back`, () => {
            mountBoard(SMALL)
            penHover(pen, SPOT.x, SPOT.y)
            // Liveness: the pen hid the OS cursor.
            expect(probe()!.cursor).toBe("none")
            setTool("select")
            penHover(pen, SPOT.x + 4, SPOT.y)
            expect(`${probe()!.cursor} ${ringInFrame() ? "ring" : "no ring"}`).toBe("arrow no ring")
        })

        test(`P5, ${pen}: after a Space pan the ring is the whole cursor again, with no arrow beside it`, () => {
            mountBoard(SMALL)
            penHover(pen, SPOT.x, SPOT.y)
            expect(probe()!.cursor).toBe("none")
            magerie.setFocusByTestId("node-graph")
            flushAll()
            space("down")
            const x0 = getNodeGraphDebugState().viewport.x
            penDrag(pen, SPOT, { x: SPOT.x + 60, y: SPOT.y + 30 })
            // Liveness: the drag panned.
            expect(getNodeGraphDebugState().viewport.x).toBeGreaterThan(x0)
            space("up")
            penHover(pen, SPOT.x + 62, SPOT.y + 30)
            expect(`${probe()!.cursor} ${ringInFrame() ? "ring" : "no ring"}`).toBe("none ring")
        })
    }

    test("P6: the mouse after the pen, under V, has its arrow", () => {
        mountBoard(SMALL)
        penHover("Windows Ink", SPOT.x, SPOT.y)
        expect(probe()!.cursor).toBe("none")
        setTool("select")
        mouseMove(SPOT.x + 10, SPOT.y)
        expect(probe()!.cursor).toBe("arrow")
    })

    test("P7: the mouse after the pen, under the Brush, has the mouse's ring from its first move", () => {
        mountBoard(SMALL)
        penHover("Windows Ink", SPOT.x, SPOT.y)
        expect(probe()!.cursor).toBe("none")
        mouseMove(SPOT.x + 10, SPOT.y)
        expect(`${probe()!.cursor} ${ringInFrame() ? "ring" : "no ring"}`).toBe("custom no ring")
    })
}, { platformGated: !isWindowsPlatform() })

// #966: one visible cursor whatever the device, decided by what Magerie draws,
// not by which pen or driver is in use. The ring and the OS pointer
// together under a Wacom on a build whose cursor code matches this one, so the
// rule is pinned on what the window TAKES (WM_SETCURSOR, then GetCursor:
// `current`), beside the ring the frame draws, for each device and each switch.
// A ring-sized brush shows one of the two; a big brush's ring keeps the mouse's
// precise cursor at its centre (M2) and nothing else.
describeIf(canSend, "one visible cursor whatever the device (#966)", () => {
    beforeEach(() => {
        reset()
        testInput(TEST_WINTAB_OPEN)
    })
    afterEach(reset)

    type Device = "mouse" | Pen
    const DEVICES: Device[] = ["mouse", "Windows Ink", "Wintab"]

    function over(device: Device, x: number, y: number): void {
        if (device === "mouse") mouseMove(x, y)
        else penHover(device, x, y)
    }

    /** What is on screen: the cursor the window takes, and the ring in the frame. */
    function onScreen(): string {
        send(WM_SETCURSOR, 0, (WM_MOUSEMOVE << 16) | HTCLIENT)
        return `${probe()!.current} ${ringInFrame() ? "ring" : "no ring"}`
    }

    /** The one cursor a ring-sized and a big brush show per device. */
    const SHOWS: Record<Device, Record<number, string>> = {
        "mouse": { [SMALL]: "custom no ring", [BIG]: "custom ring" },
        "Windows Ink": { [SMALL]: "none ring", [BIG]: "none ring" },
        "Wintab": { [SMALL]: "none ring", [BIG]: "none ring" },
    }

    for (const device of DEVICES) {
        test(`${device}: the window takes one cursor at a ring-sized and a big brush`, () => {
            const seen: string[] = []
            for (const size of [SMALL, BIG]) {
                mountBoard(size)
                over(device, SPOT.x, SPOT.y)
                seen.push(`${size}: ${onScreen()}`)
            }
            expect(seen).toEqual([`${SMALL}: ${SHOWS[device][SMALL]}`, `${BIG}: ${SHOWS[device][BIG]}`])
        })

        test(`${device}: the brush growing past the OS cursor's size and back keeps one cursor`, () => {
            mountBoard(SMALL)
            over(device, SPOT.x, SPOT.y)
            const seen = [onScreen()]
            for (const size of [BIG, SMALL]) {
                board.setSize!(size)
                flushAll()
                advanceFrames(1)
                over(device, SPOT.x + 2, SPOT.y)
                seen.push(onScreen())
            }
            expect(seen).toEqual([SHOWS[device][SMALL], SHOWS[device][BIG], SHOWS[device][SMALL]])
        })
    }

    test("switching mouse, Windows Ink, mouse, Wintab, mouse: each shows one cursor from its first move", () => {
        mountBoard(SMALL)
        const seen: string[] = []
        const step = (label: string, input: () => void) => {
            input()
            seen.push(`${label}: ${onScreen()}`)
        }
        step("mouse", () => mouseMove(SPOT.x, SPOT.y))
        step("Windows Ink", () => penHover("Windows Ink", SPOT.x + 4, SPOT.y))
        step("mouse", () => mouseMove(SPOT.x + 8, SPOT.y))
        // The Ink latch closed the Wintab context; a driver switched to Wintab opens it again.
        testInput(TEST_WINTAB_OPEN)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        step("Wintab", () => penHover("Wintab", SPOT.x + 12, SPOT.y))
        // The pen leaves the tablet: the mouse is live again.
        send(WT_PROXIMITY, FAKE_CONTEXT, 0)
        step("mouse", () => mouseMove(SPOT.x + 16, SPOT.y))
        expect(seen).toEqual([
            "mouse: custom no ring",
            "Windows Ink: none ring",
            "mouse: custom no ring",
            "Wintab: none ring",
            "mouse: custom no ring",
        ])
    })

    test("Wintab: a mouse move past the quiet window hands the cursor to the mouse, and the next packet back to the pen", () => {
        mountBoard(SMALL)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        penHover("Wintab", SPOT.x, SPOT.y)
        const seen = [onScreen()]
        // A driver mouse move inside the window is the pen's own: still the pen's ring.
        testInput(TEST_WINTAB_AGE, 100)
        mouseMove(SPOT.x + 4, SPOT.y)
        seen.push(onScreen())
        // No packet for 350 ms: the next mouse move is another device.
        testInput(TEST_WINTAB_AGE, 250)
        mouseMove(SPOT.x + 8, SPOT.y)
        seen.push(onScreen())
        penHover("Wintab", SPOT.x + 12, SPOT.y)
        seen.push(onScreen())
        expect(seen).toEqual(["none ring", "none ring", "custom no ring", "none ring"])
    })

    // On a Wacom with Windows Ink on, the brush ring showed alone until a
    // stroke or so, then the Windows mouse pointer showed up too. A stroke on
    // the image, its lift, the WM_MOUSEMOVE Windows sends to the window under
    // the pointer when the lift's ReleaseCapture ends the capture, then the
    // hover. `self` is the cursor Magerie set itself (before any
    // WM_SETCURSOR); `takes` what the window takes on the next one.
    const ON_IMAGE = { x: 180, y: 220 }
    const trace = (label: string): string => {
        const self = probe()!.current
        const s = onScreen()
        return `${label}: self ${self}, takes ${s}`
    }
    function inkStroke(a: { x: number; y: number }, b: { x: number; y: number }): void {
        testInput(TEST_PEN_CONTACT, 1)
        inkPen(WM_POINTERDOWN, a.x, a.y)
        for (let i = 1; i <= 5; i++) inkPen(WM_POINTERUPDATE, a.x + (b.x - a.x) * i / 5, a.y + (b.y - a.y) * i / 5)
        inkPen(WM_POINTERUP, b.x, b.y)
        testInput(TEST_PEN_CONTACT, 0)
    }
    for (const size of [SMALL, BIG]) {
        test(`Windows Ink at ${size * 2} px: a stroke's lift and the capture's end leave the ring alone, with no OS cursor beside it`, () => {
            mountBoard(size)
            // The mouse leaves the cursor away from where the pen goes, as in the
            // report.
            mouseMove(SPOT.x, SPOT.y)
            penHover("Windows Ink", ON_IMAGE.x, ON_IMAGE.y)
            const seen = [`hover: takes ${onScreen()}`]
            const end = { x: ON_IMAGE.x + 80, y: ON_IMAGE.y + 20 }
            inkStroke(ON_IMAGE, end)
            seen.push(trace("lift"))
            // The capture ended: Windows' own mouse move, at the cursor.
            testInput(TEST_CURSOR_MOVE)
            flushAll()
            seen.push(trace("capture's end"))
            penHover("Windows Ink", end.x + 4, end.y)
            seen.push(trace("hover after"))
            penHover("Windows Ink", end.x + 8, end.y)
            seen.push(trace("hover on"))
            const pen = "self none, takes none ring"
            expect(seen).toEqual(["hover: takes none ring", `lift: ${pen}`, `capture's end: ${pen}`, `hover after: ${pen}`, `hover on: ${pen}`])
        })

        test(`Wintab at ${size * 2} px: a stroke and its lift leave the ring alone, with no OS cursor beside it`, () => {
            mountBoard(size)
            send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
            penHover("Wintab", ON_IMAGE.x, ON_IMAGE.y)
            const seen = [`hover: takes ${onScreen()}`]
            const end = { x: ON_IMAGE.x + 80, y: ON_IMAGE.y + 20 }
            penDrag("Wintab", ON_IMAGE, end)
            seen.push(trace("lift and hover"))
            penHover("Wintab", end.x + 4, end.y)
            seen.push(trace("hover on"))
            const pen = "self none, takes none ring"
            expect(seen).toEqual(["hover: takes none ring", `lift and hover: ${pen}`, `hover on: ${pen}`])
        })
    }

    // From a Wacom trace (MAGERIE_CURSOR_DIAG): Windows moves the
    // OS cursor for an Ink pen only when it promotes the pen to the mouse, and
    // Magerie takes the pen itself, so the cursor sat where the mouse had left
    // it, never hidden. Over chrome the arrow showed there, away from the pen,
    // and every lift's capture-release move, sent at the cursor, came from
    // there and flashed the mouse's ring bitmap. The cursor follows the pen.
    const at = (): string => {
        const a = probe()!.at!
        return `(${Math.round(a.x)},${Math.round(a.y)})`
    }

    test("Windows Ink: the OS cursor follows the pen, hovering and in a stroke", () => {
        mountBoard(SMALL)
        mouseMove(SPOT.x, SPOT.y)
        const seen = [`mouse ${at()}`]
        penHover("Windows Ink", ON_IMAGE.x, ON_IMAGE.y)
        seen.push(`hover ${at()}`)
        const end = { x: ON_IMAGE.x + 80, y: ON_IMAGE.y + 20 }
        inkStroke(ON_IMAGE, end)
        seen.push(`lift ${at()}`)
        expect(seen).toEqual([`mouse (${SPOT.x},${SPOT.y})`, `hover (${ON_IMAGE.x},${ON_IMAGE.y})`, `lift (${end.x},${end.y})`])
    })

    test("Windows Ink over a node's title pill: the arrow, at the pen; back on the image, the ring alone; then the mouse's own", () => {
        mountBoard(SMALL, "brush", true)
        mouseMove(SPOT.x, SPOT.y)
        penHover("Windows Ink", ON_IMAGE.x, ON_IMAGE.y)
        const seen = [`image: ${onScreen()}`]
        const pill = magerie.findElementByTestId("node-title-pill-n1")!.getScreenRect()
        const p = { x: Math.round(pill.x + pill.width / 2), y: Math.round(pill.y + pill.height / 2) }
        // Liveness: the pill is under that point.
        expect(`${p.x},${p.y} ${magerie.hitTestPath(p.x, p.y).includes("node-title-pill-n1") ? "on the pill" : "off it"}`).toBe(`${p.x},${p.y} on the pill`)
        penHover("Windows Ink", p.x, p.y)
        seen.push(`pill: ${onScreen()} at ${at()}`)
        penHover("Windows Ink", ON_IMAGE.x + 4, ON_IMAGE.y)
        seen.push(`image: ${onScreen()}`)
        mouseMove(SPOT.x, SPOT.y)
        seen.push(`mouse: ${onScreen()} at ${at()}`)
        expect(seen).toEqual([
            "image: none ring",
            `pill: arrow no ring at (${p.x},${p.y})`,
            "image: none ring",
            `mouse: custom no ring at (${SPOT.x},${SPOT.y})`,
        ])
    })

    test("the mouse's ring bitmap, then the pen: Magerie hides the OS cursor itself, never setting the arrow on the way", () => {
        mountBoard(SMALL)
        mouseMove(SPOT.x, SPOT.y)
        // Liveness: the window took the mouse's ring bitmap.
        expect(onScreen()).toBe("custom no ring")
        penHover("Windows Ink", SPOT.x + 20, SPOT.y)
        // Before any WM_SETCURSOR: what Magerie set on its own, beside the frame's ring.
        expect(`self ${probe()!.current} ${ringInFrame() ? "ring" : "no ring"}`).toBe("self none ring")
    })

    test("a pen that hovered in, then a driver serving Ink and Wintab both: the Ink pen alone, one cursor", () => {
        mountBoard(SMALL)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        penHover("Wintab", SPOT.x, SPOT.y)
        const seen = [onScreen()]
        penHover("Windows Ink", SPOT.x + 4, SPOT.y)
        seen.push(onScreen())
        // The driver keeps queueing Wintab packets (no mouse moves: the window
        // takes WM_POINTER, so Windows promotes none); the Ink latch ignores them.
        testInput(TEST_WINTAB_PACKET, xy(SPOT.x + 8, SPOT.y))
        send(WT_PACKET, serial++, FAKE_CONTEXT)
        flushAll()
        penHover("Windows Ink", SPOT.x + 12, SPOT.y)
        seen.push(onScreen())
        expect(seen).toEqual(["none ring", "none ring", "none ring"])
    })
}, { platformGated: !isWindowsPlatform() })
