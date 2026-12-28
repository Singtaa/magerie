// #965: a pen delivers every coalesced sample only where the gesture asks
// for the full stream (setLowLatencyInput), as the mouse and the Mac do.
//
// The bug: dragging a layer's opacity with the XP-Pen froze the app for about
// a minute; the mouse was fine. A pen in contact replayed every coalesced
// sample (Windows Ink history, up to 256 a WM_POINTERUPDATE; Wintab, every
// queued packet), each its own pointer move, and each move on the slider a
// layer op and a whole-board render (since #967 a move is the popover and the
// native layer only, so the moves are counted where they reach the board).
// Outside a stroke the pen now delivers each message's newest sample. A
// paint stroke sets the gate itself (win32-brush-pen-stroke pins that it
// keeps every sample), and so does the calibration pad, whose curve fit
// wants every pressure.
//
// The fake pen is WM_MAGERIE_TEST_INPUT (WindowsPointer.cpp), Win32 only;
// the pad's gate pin runs on both platforms.

import React from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, flushAll, click, getRect, settle, stubNative, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode, getNodeGraphRenderCount } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { PressureScratchCanvas } from "../src/app"
import { isWindowsPlatform } from "../src/utils"

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

const WM_MOUSEMOVE = 0x0200
const WM_LBUTTONDOWN = 0x0201
const WM_LBUTTONUP = 0x0202
const WM_POINTERUPDATE = 0x0245
const WM_POINTERDOWN = 0x0246
const WM_POINTERUP = 0x0247
const MK_LBUTTON = 0x0001
const WT_PACKET = 0x7FF0
const FAKE_CONTEXT = 0x898
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_PEN_CONTACT = 1
const TEST_PEN_FRAME = 2
const TEST_PEN_SAMPLE = 3
const TEST_PEN_ID = 0x767
const TEST_WINTAB_OPEN = 9
const TEST_WINTAB_BUTTONS = 11
const TEST_WINTAB_PACKET = 13
const TIP = 1

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}
const testInput = (op: number, lParam = 0) => send(WM_MAGERIE_TEST_INPUT, op, lParam)
const xy = (x: number, y: number) => (Math.round(y) << 16) | Math.round(x)
function mouseLParam(x: number, y: number): number {
    const dpr = magerie.getDevicePixelRatio()
    return ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF)
}
const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

const MESSAGES = 3

type Input = "ink" | "wintab" | "mouse"

/** One drag of MESSAGES messages, each carrying `n` samples (mouse: 1), from
 *  x0 to x1; every message ends on its share of the way. */
function drag(input: Input, n: number, x0: number, x1: number, y: number): void {
    const at = (i: number) => x0 + (x1 - x0) * i / (MESSAGES * n)
    if (input === "ink") {
        testInput(TEST_PEN_CONTACT, 1)
        testInput(TEST_PEN_FRAME)
        testInput(TEST_PEN_SAMPLE, xy(x0, y))
        send(WM_POINTERDOWN, TEST_PEN_ID, 0)
    } else if (input === "wintab") {
        testInput(TEST_WINTAB_OPEN)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        testInput(TEST_WINTAB_PACKET, xy(x0, y))
        send(WT_PACKET, 1, FAKE_CONTEXT)
    } else {
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(x0, y))
    }
    flushAll()
    for (let m = 0; m < MESSAGES; m++) {
        if (input === "ink") {
            testInput(TEST_PEN_FRAME)
            for (let k = 1; k <= n; k++) testInput(TEST_PEN_SAMPLE, xy(at(m * n + k), y))
            send(WM_POINTERUPDATE, TEST_PEN_ID, 0)
        } else if (input === "wintab") {
            for (let k = 1; k <= n; k++) testInput(TEST_WINTAB_PACKET, xy(at(m * n + k), y))
            send(WT_PACKET, 2 + m, FAKE_CONTEXT)
        } else {
            send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(at((m + 1) * n), y))
        }
        flushAll()
    }
    if (input === "ink") {
        testInput(TEST_PEN_FRAME)
        testInput(TEST_PEN_SAMPLE, xy(x1, y))
        send(WM_POINTERUP, TEST_PEN_ID, 0)
        testInput(TEST_PEN_CONTACT, 0)
    } else if (input === "wintab") {
        testInput(TEST_WINTAB_BUTTONS, 0)
        testInput(TEST_WINTAB_PACKET, xy(x1, y))
        send(WT_PACKET, 99, FAKE_CONTEXT)
    } else {
        send(WM_LBUTTONUP, 0, mouseLParam(x1, y))
    }
    flushAll()
}

type Cost = { moves: number; boardRenders: number; opacity: number | undefined; ms: number }

async function sliderDrag(input: Input, n: number): Promise<Cost> {
    testInput(TEST_INPUT_RESET)
    magerie.setWindowSize(1100, 900)
    const img = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
    img.width = 240
    img.height = 240
    let moves = 0
    let opacity: number | undefined
    const onAction = (a: NodeGraphAction) => {
        if (a.type !== "layerOp" || a.nodeId !== "img1") return
        opacity = a.layers.find(l => l.id === a.activeLayerId)?.opacity
    }
    mountTestHarness(
        <NodeGraphTestWrapper initialGraph={{ nodes: [img], connections: [] }} toolMode="select" activeDesignTool="pointer" onAction={onAction}
            renderAround={ng => <View style={{ width: 1100, height: 900 }} onPointerMoveCapture={() => { moves++ }}>{ng}</View>} />,
    )
    flushAll()
    click("node-img1")
    await settle("the layers badge", () => hasRect("node-layers-badge-img1"))
    click("node-layers-badge-img1")
    await settle("the layers popover", () => hasRect("layers-popover-img1"))

    const s = getRect("layers-opacity-slider")
    const y = s.y + s.height / 2
    const movesBefore = moves
    const rendersBefore = getNodeGraphRenderCount()
    const t0 = Date.now()
    drag(input, n, s.x + s.width - 4, s.x + 8, y)
    return { moves: moves - movesBefore, boardRenders: getNodeGraphRenderCount() - rendersBefore, opacity, ms: Date.now() - t0 }
}

const PEN_CASES = [["ink", 256], ["wintab", 128]] as const

describeIf(canSend, "Win32: a pen drag on the opacity slider costs what a mouse drag does (#965)", () => {
    afterEach(() => testInput(TEST_INPUT_RESET))

    for (const [input, n] of PEN_CASES) {
        test(`${input}, ${n} samples a message: one move a message, ending where the mouse ends`, async () => {
            const mouse = await sliderDrag("mouse", 1)
            const pen = await sliderDrag(input, n)
            console.log(`[#965 slider] ${input} n=${n}: ${pen.moves} moves, ${pen.boardRenders} board renders, ${pen.ms} ms; mouse ${mouse.moves}, ${mouse.boardRenders}, ${mouse.ms} ms`)
            // Liveness: the mouse drag moved the slider, to near its left end.
            expect(mouse.moves).toBeGreaterThan(MESSAGES - 1)
            expect(mouse.opacity ?? 1).toBeLessThan(0.2)
            // The replay sent one of each per SAMPLE: n times MESSAGES.
            expect(pen.moves).toBeLessThanOrEqual(mouse.moves + 2)
            expect(pen.boardRenders).toBeLessThanOrEqual(mouse.boardRenders + 4)
            // The pen's samples round in logical px, the mouse's in physical.
            expect(pen.opacity ?? 1).toBeCloseTo(mouse.opacity ?? 1, 1)
        })
    }
}, { platformGated: !isWindowsPlatform() })

describeIf(canSend, "Win32: the calibration pad gets every pen sample (#965)", () => {
    afterEach(() => testInput(TEST_INPUT_RESET))

    for (const [input, n] of PEN_CASES) {
        test(`${input}, ${n} samples a message: every pressure reaches the fit`, () => {
            testInput(TEST_INPUT_RESET)
            let pens = 0
            mountTestHarness(<PressureScratchCanvas width={600} height={200} onSample={(_p, type) => { if (type === "pen") pens++ }} />)
            flushAll()
            const r = getRect("pressure-scratch-canvas")
            drag(input, n, r.x + 20, r.x + r.width - 20, r.y + r.height / 2)
            console.log(`[#965 pad] ${input} n=${n}: ${pens} pen samples of ${1 + MESSAGES * n}`)
            // Coalesced, it would be the down and one a message.
            expect(pens).toBeGreaterThanOrEqual(MESSAGES * n)
        })
    }
}, { platformGated: !isWindowsPlatform() })

describe("the calibration pad asks for the full stream while the user is down (#965)", () => {
    test("on at the press, off at the lift, and off when it unmounts mid-stroke", () => {
        const calls: boolean[] = []
        stubNative(magerie.window, "setLowLatencyInput", (on: boolean) => { calls.push(on) })
        mountTestHarness(<PressureScratchCanvas width={320} height={160} />)
        flushAll()
        const r = getRect("pressure-scratch-canvas")
        const y = r.y + r.height / 2
        pointerSequence([{ type: "down", x: r.x + 20, y, pressure: 0.5 }])
        expect(calls).toEqual([true])
        pointerSequence([
            { type: "move", x: r.x + 80, y, pressure: 0.6 },
            { type: "up", x: r.x + 80, y, pressure: 0 },
        ])
        expect(calls).toEqual([true, false])

        pointerSequence([{ type: "down", x: r.x + 20, y, pressure: 0.5 }])
        expect(calls).toEqual([true, false, true])
        mountTestHarness(<React.Fragment />)
        flushAll()
        expect(calls).toEqual([true, false, true, false])
    })
})
