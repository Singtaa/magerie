// A pen draws, and Alt picks, through the REAL WindowProc (#911 follow-up).
//
// On the #911 build, drawing with the brush tool hung or crashed the app, and
// pressing Alt did not show the color picker cursor. #911 made the brush ring
// an in-frame View under a pen (Windows stops drawing the OS cursor while a
// pen is in use), and its own tests only HOVERED the pen. These draw real
// strokes with the fake Windows Ink pen and the fake
// Wintab context (WM_MAGERIE_TEST_INPUT, WinMain.cpp), the driver's own mouse
// messages included, at sizes on both sides of the 128 px hardware handoff,
// and hold Alt under the pen and under the mouse.
//
// Win32 only: the Mac's native-message sender refuses the Win32 probe.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { View } from "magerie-react"
import { describeIf, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, getElement, stubNative } from "./framework"
import { NodeGraph, useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode } from "../src/node-graph"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import type { BrushSettings } from "../src/brush"
import { clearCursorImageCache } from "../src/brush"
import { isWindowsPlatform } from "../src/utils"
import { usePenEraserEnd } from "../src/app"
import { getPaintSession } from "../src/canvas"
import type { ActiveTool } from "../src/document"

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

// WinMain.cpp, "Test-only input"; WintabInput.h.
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
const TEST_KEY_STATE = 5
const TEST_PEN_ID = 0x767
const TEST_WINTAB_OPEN = 9
const TEST_WINTAB_PRESSURE = 10
const TEST_WINTAB_BUTTONS = 11
const TEST_WINTAB_PACKET = 13
const TEST_WINTAB_INVERTED = 17
const VK_MENU = 0x12
const TIP = 1

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}
function testInput(op: number, lParam = 0): void {
    send(WM_MAGERIE_TEST_INPUT, op, lParam)
}
const xy = (x: number, y: number) => (Math.round(y) << 16) | Math.round(x)
/** Client PHYSICAL pixels, as a mouse message's lParam carries them. */
function mouseLParam(x: number, y: number): number {
    const dpr = magerie.getDevicePixelRatio()
    return ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF)
}
function inkPen(msg: number, x: number, y: number): void {
    testInput(TEST_PEN_FRAME)
    testInput(TEST_PEN_SAMPLE, xy(x, y))
    send(msg, TEST_PEN_ID, 0)
    flushAll()
}
let serial = 1
function wintab(x: number, y: number): void {
    testInput(TEST_WINTAB_PACKET, xy(x, y))
    send(WT_PACKET, serial++, FAKE_CONTEXT)
    flushAll()
}

type Rgb = { r: number; g: number; b: number }
const INK: Rgb = { r: 0.6, g: 0.2, b: 0.2 }
function brush(size: number): BrushSettings {
    return { size, color: INK, opacity: 1, spacing: 0.1, blendMode: "normal", dynamics: { size: { min: 1, max: 1, curve: 1 } }, smoothing: 0 }
}
const emptyRegistry = new CommandRegistry<{}>()

function boardGraph(): Graph {
    const img = createGraphNode({ type: "image", id: "img", x: 60, y: 80 })
    img.width = 520
    img.height = 420
    Object.assign(img.params as Record<string, unknown>, { canvasWidth: 512, canvasHeight: 512 })
    return { nodes: [img], connections: [] }
}

interface Api { pipe: UsePipelineResult; setBrush: (b: BrushSettings) => void; setTool: (t: ToolMode) => void }
const probe = { picks: [] as Rgb[], strokes: 0, toolChanges: 0, api: null as Api | null }

function Harness() {
    const initialGraph = useRef(boardGraph()).current
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const [tool, setToolState] = useState<ToolMode>("brush")
    // The pen's eraser end switches the tool, as App wires it (index.tsx, #899).
    const toolRef = useRef<ActiveTool>("brush")
    toolRef.current = tool === "select" ? "pointer" : tool
    const canEraseRef = useRef(true)
    const setTool = (t: ToolMode) => setToolState(t)
    usePenEraserEnd({
        activeToolRef: toolRef,
        // Stable, like App's useState setter: the hook re-subscribes on a new
        // callback, and a re-subscription forgets the tool to return to.
        setActiveTool: useCallback((t: ActiveTool) => { probe.toolChanges++; setToolState(t as ToolMode) }, []),
        canEraseRef,
    })
    const [settings, setBrush] = useState<BrushSettings>(brush(12))
    const { graph, handleAction } = useGraphActions(initialGraph, {
        onActionApplied: (action) => {
            if (action.type === "paramChange") pipe.updateNodeParams(action.nodeId, { [action.paramKey]: action.value } as Record<string, unknown>)
        },
    })
    useEffect(() => {
        pipe.setGraph(initialGraph.nodes.map(n => ({ ...n, params: (n.params ?? {}) as ExecutableNode["params"] }) as ExecutableNode), initialGraph.connections)
        probe.api = { pipe, setBrush, setTool }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 760 }}>
                        <NodeGraph
                            initialGraph={graph}
                            toolMode={tool}
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            brushSettings={settings}
                            onPickColor={(c: Rgb) => { probe.picks.push(c) }}
                            onPaintStroke={(nodeId, paintVersion) => {
                                probe.strokes++
                                handleAction({ type: "paramChange", nodeId, paramKey: "paintVersion", value: paintVersion, interim: false, transient: true })
                            }}
                            onRegisterPaintCanvas={(nodeId, textureId, stateKey) => {
                                pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
                            }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

const sleep = async (ms: number): Promise<void> => {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) { advanceFrames(1); await Promise.resolve() }
}

async function mountBoard(): Promise<Api> {
    probe.picks = []
    probe.strokes = 0
    probe.toolChanges = 0
    probe.api = null
    clearCursorImageCache()
    mountTestHarness(<Harness />)
    advanceFrames(3)
    flushAll()
    const api = probe.api!
    await api.pipe.execute()
    await sleep(100)
    return api
}

function imgCentre(): { x: number; y: number } {
    const r = getElement("node-img")!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

let customCalls = 0
function countCustomCursor(): void {
    const realSet = magerie.setCustomCursor
    customCalls = 0
    stubNative(magerie, "setCustomCursor", (buf, w, h, hx, hy, scale) => { customCalls++; realSet.call(magerie, buf, w, h, hx, hy, scale) })
}

function reset(): void {
    magerie.injectModifierState(0)
    if (canSend) {
        testInput(TEST_KEY_STATE, VK_MENU)
        testInput(TEST_INPUT_RESET)
    }
    magerie.clearCustomCursor()
    magerie.setCursorOverride("")
}

const inFrame = (id: string) => !!magerie.findElementByTestId(id)

/** A Windows Ink stroke: hover in, contact, 30 moves, lift, hover out. */
function inkStroke(c: { x: number; y: number }): number {
    const t0 = Date.now()
    testInput(TEST_PEN_CONTACT, 0)
    for (let i = 0; i < 5; i++) inkPen(WM_POINTERUPDATE, c.x - 160 + i, c.y)
    testInput(TEST_PEN_CONTACT, 1)
    inkPen(WM_POINTERDOWN, c.x - 150, c.y)
    for (let i = 1; i <= 30; i++) inkPen(WM_POINTERUPDATE, c.x - 150 + i * 10, c.y + Math.round(20 * Math.sin(i / 5)))
    inkPen(WM_POINTERUP, c.x + 150, c.y)
    testInput(TEST_PEN_CONTACT, 0)
    for (let i = 0; i < 5; i++) inkPen(WM_POINTERUPDATE, c.x + 150 + i, c.y)
    return Date.now() - t0
}

/** A Wintab stroke, each packet followed by the driver's own mouse message
 *  for the same spot (Windows Ink off: the driver moves the mouse too). */
function wintabStroke(c: { x: number; y: number }): number {
    const t0 = Date.now()
    const both = (x: number, y: number, buttons: number) => {
        wintab(x, y)
        send(WM_MOUSEMOVE, buttons, mouseLParam(x, y))
        flushAll()
    }
    for (let i = 0; i < 5; i++) both(c.x - 160 + i, c.y, 0)
    testInput(TEST_WINTAB_BUTTONS, TIP)
    testInput(TEST_WINTAB_PRESSURE, 700)
    wintab(c.x - 150, c.y)
    send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(c.x - 150, c.y))
    for (let i = 1; i <= 30; i++) both(c.x - 150 + i * 10, c.y + Math.round(20 * Math.sin(i / 5)), MK_LBUTTON)
    testInput(TEST_WINTAB_BUTTONS, 0)
    testInput(TEST_WINTAB_PRESSURE, 0)
    wintab(c.x + 150, c.y)
    send(WM_LBUTTONUP, 0, mouseLParam(c.x + 150, c.y))
    flushAll()
    for (let i = 0; i < 5; i++) both(c.x + 150 + i, c.y, 0)
    return Date.now() - t0
}

/** A mouse stroke through the real WindowProc. */
function mouseStroke(c: { x: number; y: number }): number {
    const t0 = Date.now()
    send(WM_MOUSEMOVE, 0, mouseLParam(c.x - 160, c.y)); flushAll()
    send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(c.x - 150, c.y)); flushAll()
    for (let i = 1; i <= 30; i++) { send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(c.x - 150 + i * 10, c.y + Math.round(20 * Math.sin(i / 5)))); flushAll() }
    send(WM_LBUTTONUP, 0, mouseLParam(c.x + 150, c.y)); flushAll()
    send(WM_MOUSEMOVE, 0, mouseLParam(c.x + 160, c.y)); flushAll()
    return Date.now() - t0
}

/** A Wintab stroke whose packets report the eraser end (TPS_INVERT) as
 *  `inverted(i)` says, each followed by the driver's mouse message. */
function wintabStrokeInverted(c: { x: number; y: number }, inverted: (i: number) => boolean): number {
    const t0 = Date.now()
    const packet = (i: number, x: number, y: number, buttons: number) => {
        testInput(TEST_WINTAB_INVERTED, inverted(i) ? 1 : 0)
        wintab(x, y)
        send(WM_MOUSEMOVE, buttons, mouseLParam(x, y))
        flushAll()
    }
    // From the tip: App keeps the pen's last end, so a stroke that starts
    // inverted flips only if the pen was on its tip before.
    testInput(TEST_WINTAB_INVERTED, 0)
    wintab(c.x - 170, c.y)
    for (let i = 0; i < 5; i++) packet(i, c.x - 160 + i, c.y, 0)
    testInput(TEST_WINTAB_BUTTONS, TIP)
    testInput(TEST_WINTAB_PRESSURE, 700)
    for (let i = 0; i <= 30; i++) packet(5 + i, c.x - 150 + i * 10, c.y + Math.round(20 * Math.sin(i / 5)), MK_LBUTTON)
    testInput(TEST_WINTAB_BUTTONS, 0)
    testInput(TEST_WINTAB_PRESSURE, 0)
    packet(36, c.x + 150, c.y, 0)
    for (let i = 0; i < 5; i++) packet(37 + i, c.x + 150 + i, c.y, 0)
    // Back on the tip, so the next test starts there too.
    testInput(TEST_WINTAB_INVERTED, 0)
    wintab(c.x + 170, c.y)
    return Date.now() - t0
}

const SIZES = [12, 100]   // ring diameters 24 (OS cursor for a mouse) and 200 (in-frame)

describeIf(canSend, "Win32: a pen and a mouse draw with the brush, and Alt shows the picker (#911)", () => {
    afterEach(reset)

    for (const size of SIZES) {
        test(`size ${size}: Windows Ink, Wintab and mouse strokes each paint, and the board answers`, async () => {
            const api = await mountBoard()
            api.setBrush(brush(size))
            flushAll()
            await sleep(50)
            const c = imgCentre()
            const ms: Record<string, number> = {}
            ms.ink = inkStroke(c)
            await sleep(100)
            expect(probe.strokes).toBe(1)

            testInput(TEST_WINTAB_OPEN)
            send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
            ms.wintab = wintabStroke({ x: c.x, y: c.y + 60 })
            send(WT_PROXIMITY, FAKE_CONTEXT, 0)
            await sleep(100)
            expect(probe.strokes).toBe(2)

            ms.mouse = mouseStroke({ x: c.x, y: c.y - 60 })
            await sleep(100)
            expect(probe.strokes).toBe(3)
            console.log(`[#911 stroke] size ${size}: ink ${ms.ink} ms, wintab ${ms.wintab} ms, mouse ${ms.mouse} ms`)
            for (const k of Object.keys(ms)) expect(ms[k]).toBeLessThan(3000)
        })
    }

    // A pen's end changes only when it leaves and comes back: WinMain decides a
    // Wintab pen's end on the first packet in range and keeps it until the pen
    // leaves (#899). A driver whose TPS_INVERT bit flickers mid-stroke (or
    // sticks) switched the tool on every packet, each switch a whole-tree
    // render inside the pointer dispatch: the leading suspect for the freeze.
    for (const [name, inverted] of [
        ["flickers every other packet", (i: number) => i % 2 === 1],
        ["sticks on mid-stroke", () => true],
    ] as const) {
        test(`a Wintab stroke whose eraser-end bit ${name} switches nothing and costs what a plain stroke does`, async () => {
            await mountBoard()
            const c = imgCentre()
            testInput(TEST_WINTAB_OPEN)
            send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
            const plain = wintabStrokeInverted({ x: c.x, y: c.y - 60 }, () => false)
            const odd = wintabStrokeInverted(c, inverted)
            send(WT_PROXIMITY, FAKE_CONTEXT, 0)
            await sleep(100)
            const switches = probe.toolChanges
            console.log(`[#911 invert] ${name}: ${odd} ms against a plain ${plain} ms, ${switches} tool changes, ${probe.strokes} strokes`)
            expect(probe.strokes).toBe(2)

            // Liveness: a real flip, the pen out of range and back on its
            // eraser end, does switch.
            send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
            testInput(TEST_WINTAB_INVERTED, 1)
            wintab(c.x, c.y + 60)
            wintab(c.x + 10, c.y + 60)
            send(WT_PROXIMITY, FAKE_CONTEXT, 0)
            testInput(TEST_WINTAB_INVERTED, 0)
            flushAll()
            expect(probe.toolChanges).toBe(1)
            expect(switches).toBe(0)
            expect(odd).toBeLessThanOrEqual(plain * 2 + 20)
        })
    }

    test("a hovering Wintab pen, its driver moving the mouse too, does not flip the ring every move", async () => {
        await mountBoard()
        const c = imgCentre()
        testInput(TEST_WINTAB_OPEN)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        wintab(c.x, c.y)
        countCustomCursor()
        for (let i = 0; i < 60; i++) {
            wintab(c.x + i, c.y)
            send(WM_MOUSEMOVE, 0, mouseLParam(c.x + i, c.y))
            flushAll()
        }
        // Liveness: the pen hovered (the in-frame ring shows on Windows).
        if (isWindowsPlatform()) expect(inFrame("brush-cursor")).toBe(true)
        expect(customCalls).toBeLessThanOrEqual(1)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0)
    })

    // On c815c54b6 with a Wintab pen the crosshair icon was always present.
    // Some tablets leave the OS cursor on under the pen, and BrushCursor
    // asked for the crosshair while the frame drew the ring (and the
    // eyedropper, and through the stroke). Under a pen the in-frame cursor is
    // the whole cursor, as the bitmap is for the mouse; a brush too small for
    // a ring gets the precise cursor there, not the OS crosshair, which is
    // fairly thick and big.
    test("under a Wintab pen the OS cursor stays hidden while the frame draws the cursor; a brush too small for a ring gets the precise cursor in the frame", async () => {
        const api = await mountBoard()
        const c = imgCentre()
        const seen: string[] = []
        const look = (label: string) => seen.push(`${label}: OS ${magerie._cursorStateForTests?.()?.cursor}, ring ${inFrame("brush-cursor")}, precise ${inFrame("brush-cursor-precise")}, eyedropper ${inFrame("brush-cursor-eyedropper")}`)
        const stroke = async (size: number, y: number) => {
            api.setBrush(brush(size))
            flushAll()
            testInput(TEST_WINTAB_BUTTONS, TIP)
            testInput(TEST_WINTAB_PRESSURE, 700)
            for (let i = 0; i <= 10; i++) {
                wintab(c.x - 50 + i * 10, y)
                send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(c.x - 50 + i * 10, y))
                flushAll()
            }
            look(`size ${size} drawing`)
            testInput(TEST_WINTAB_BUTTONS, 0)
            testInput(TEST_WINTAB_PRESSURE, 0)
            wintab(c.x + 60, y)
            send(WM_MOUSEMOVE, 0, mouseLParam(c.x + 60, y))
            flushAll()
            await sleep(50)
        }
        testInput(TEST_WINTAB_OPEN)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        for (const size of [12, 100, 1]) {
            api.setBrush(brush(size))
            flushAll()
            wintab(c.x + size, c.y)
            await sleep(20)
            look(`size ${size} hover`)
        }
        api.setBrush(brush(12))
        flushAll()
        wintab(c.x, c.y)
        magerie.injectModifierState(magerie.Modifier.Alt)
        await sleep(50)
        look("Alt")
        magerie.injectModifierState(0)
        await sleep(50)
        await stroke(12, c.y - 60)
        await stroke(1, c.y + 60)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0)
        // Liveness: both strokes painted.
        expect(probe.strokes).toBe(2)
        expect(seen).toEqual([
            "size 12 hover: OS none, ring true, precise false, eyedropper false",
            "size 100 hover: OS none, ring true, precise false, eyedropper false",
            "size 1 hover: OS none, ring false, precise true, eyedropper false",
            "Alt: OS none, ring false, precise false, eyedropper true",
            // The ring stays up through the stroke, as while hovering.
            "size 12 drawing: OS none, ring true, precise false, eyedropper false",
            "size 1 drawing: OS none, ring false, precise true, eyedropper false",
        ])
    })

    test("Alt with the mouse over the canvas: the eyedropper is the OS cursor", async () => {
        await mountBoard()
        const c = imgCentre()
        send(WM_MOUSEMOVE, 0, mouseLParam(c.x, c.y))
        flushAll()
        // Liveness: the brush ring is the OS cursor.
        expect(magerie._cursorStateForTests?.()?.cursor).toBe("custom")
        magerie.injectModifierState(magerie.Modifier.Alt)
        await sleep(50)
        const os = magerie._cursorStateForTests?.()
        expect(os?.cursor).toBe("custom")
        expect(os?.width).toBe(Math.round(24 * magerie.getDevicePixelRatio()))
        magerie.injectModifierState(0)
        await sleep(50)
    })

    test("Alt with a pen hovering: the eyedropper is drawn in the frame, where a pen can see it", async () => {
        await mountBoard()
        const c = imgCentre()
        const seen = () => `ring ${inFrame("brush-cursor")}, eyedropper ${inFrame("brush-cursor-eyedropper")}`
        testInput(TEST_PEN_CONTACT, 0)
        inkPen(WM_POINTERUPDATE, c.x, c.y)
        await sleep(20)
        // Liveness first: under the pen the ring is in the frame.
        const states = [`pen: ${seen()}`]
        magerie.injectModifierState(magerie.Modifier.Alt)
        await sleep(50)
        states.push(`alt: ${seen()}`)
        magerie.injectModifierState(0)
        await sleep(50)
        states.push(`released: ${seen()}`)
        expect(states).toEqual([
            "pen: ring true, eyedropper false",
            "alt: ring false, eyedropper true",
            "released: ring true, eyedropper false",
        ])
    })

    test("Alt and a pen tap picks the canvas colour, and paints nothing", async () => {
        const api = await mountBoard()
        const c = imgCentre()
        inkStroke(c)
        await sleep(100)
        expect(probe.strokes).toBe(1)   // liveness: ink is on the canvas
        api.setBrush({ ...brush(12), color: { r: 0, g: 0, b: 1 } })
        flushAll()
        testInput(TEST_KEY_STATE, VK_MENU | 0x100)
        magerie.injectModifierState(magerie.Modifier.Alt)
        await sleep(50)
        testInput(TEST_PEN_CONTACT, 0)
        inkPen(WM_POINTERUPDATE, c.x, c.y)
        testInput(TEST_PEN_CONTACT, 1)
        inkPen(WM_POINTERDOWN, c.x, c.y)
        inkPen(WM_POINTERUP, c.x, c.y)
        testInput(TEST_PEN_CONTACT, 0)
        await sleep(100)
        expect(probe.picks.length).toBe(1)
        expect(probe.strokes).toBe(1)
    })
}, { platformGated: !isWindowsPlatform() })

const TEST_PEN_PRESSURE = 8
// The Simple-mode Taper macro's ends (brush-simple/categories.ts).
const TAPERS = {
    blunt: {},
    pointed: { taperStartLength: 0.3, taperEndLength: 0.35, taperSize: 1, taperOpacity: 0.6, taperPressure: 0.4 },
}

/** A Windows Ink stroke at 600 of 1024 that fades to 0 over its last ten
 *  moves and lifts, as a pen leaving the paper does. ms of the lift. */
function fadingInkStroke(c: { x: number; y: number }): number {
    testInput(TEST_PEN_CONTACT, 0)
    inkPen(WM_POINTERUPDATE, c.x - 160, c.y)
    testInput(TEST_PEN_PRESSURE, 600)
    testInput(TEST_PEN_CONTACT, 1)
    inkPen(WM_POINTERDOWN, c.x - 150, c.y)
    for (let i = 1; i <= 30; i++) {
        testInput(TEST_PEN_PRESSURE, i <= 20 ? 600 : Math.round(600 * (30 - i) / 10))
        inkPen(WM_POINTERUPDATE, c.x - 150 + i * 10, c.y)
    }
    const t0 = Date.now()
    inkPen(WM_POINTERUP, c.x + 150, c.y)
    advanceFrames(1)
    const lift = Date.now() - t0
    testInput(TEST_PEN_CONTACT, 0)
    inkPen(WM_POINTERUPDATE, c.x + 160, c.y)
    return lift
}

/** Per canvas column, the most ink in it: the layer starts opaque white, so
 *  ink is 255 less the darkest channel (any channel order). */
function columnInk(): number[] {
    const session = getPaintSession("img")
    if (!session) throw new Error("no paint session for img")
    const handle = magerie.canvas!.get(session.canvasId)!
    const tex = magerie.gpu!.readbackTexture(handle.layerTextureId(handle.activeLayer()))!
    const cols = new Array<number>(tex.width).fill(0)
    for (let y = 0; y < tex.height; y++) {
        for (let x = 0; x < tex.width; x++) {
            const i = (y * tex.width + x) * 4
            cols[x] = Math.max(cols[x], 255 - Math.min(tex.data[i], tex.data[i + 1], tex.data[i + 2]))
        }
    }
    return cols
}

describeIf(canSend, "Win32: a pen stroke that fades as it lifts ends faded", () => {
    afterEach(reset)

    for (const [name, taper] of Object.entries(TAPERS)) {
        test(`${name}: no full-pressure dab where the pen leaves the paper`, async () => {
            const api = await mountBoard()
            api.setBrush({ ...brush(12), dynamics: { opacity: { min: 0, max: 1, curve: 1 } }, ...taper })
            flushAll()
            await sleep(50)
            const liftMs = fadingInkStroke(imgCentre())
            await sleep(200)
            expect(probe.strokes).toBe(1)
            const cols = columnInk()
            const end = cols.reduce((last, a, x) => a > 0 ? x : last, -1)
            // Liveness: the stroke painted, not the whole width, and its
            // full-pressure body is dense.
            expect(cols.filter(a => a > 0).length, "ink in only the stroke's columns").toBeLessThan(cols.length)
            expect(end).toBeGreaterThan(0)
            const at = (from: number, to: number) => Math.max(...cols.slice(Math.max(0, end - from), end - to + 1))
            // Around the last dab's centre, one radius (12) in from the edge.
            const tail = at(16, 8)
            const body = at(220, 160)
            console.log(`[pen-lift] ${name}: body ${body}, before the tail ${at(60, 36)}, tail ${tail}, lift ${liftMs} ms`)
            expect(body).toBeGreaterThan(80)
            expect(tail, "the last dab is no denser than the fade before it").toBeLessThanOrEqual(at(60, 36))
        })
    }
}, { platformGated: !isWindowsPlatform() })

// #965: outside a stroke a pen in contact delivers each message's newest
// sample, as the mouse and the Mac do; a stroke sets low-latency input itself
// (usePainting's beginStroke), so it keeps every sample. An arc whose bumps
// lie between the messages' ends, delivered in bursts, paints what the same
// samples one per message paint, byte for byte; the ends alone paint a line.

const ARC_RUNS = 4
const ARC_RUN = 128     // a full Wintab queue; Ink sends two runs a message

/** The arc's samples, oldest first: each run is a bump that ends on the chord. */
function arcPoints(c: { x: number; y: number }): Array<[number, number]> {
    const pts: Array<[number, number]> = []
    for (let r = 0; r < ARC_RUNS; r++) {
        for (let k = 1; k <= ARC_RUN; k++) {
            const i = r * ARC_RUN + k
            pts.push([Math.round(c.x - 150 + 300 * i / (ARC_RUNS * ARC_RUN)), Math.round(c.y + 40 * Math.sin(Math.PI * k / ARC_RUN))])
        }
    }
    return pts
}

type Delivery = "burst" | "each" | "ends"

/** Which samples go in which message: `burst` is `per` samples a message. */
function messagesOf(pts: Array<[number, number]>, delivery: Delivery, per: number): Array<Array<[number, number]>> {
    if (delivery === "each") return pts.map(p => [p])
    const out: Array<Array<[number, number]>> = []
    for (let i = 0; i < pts.length; i += per) {
        const msg = pts.slice(i, i + per)
        out.push(delivery === "burst" ? msg : [msg[msg.length - 1]])
    }
    return out
}

function inkArc(c: { x: number; y: number }, delivery: Delivery): void {
    const pts = arcPoints(c)
    testInput(TEST_PEN_CONTACT, 1)
    inkPen(WM_POINTERDOWN, c.x - 150, c.y)
    for (const msg of messagesOf(pts, delivery, 2 * ARC_RUN)) {
        testInput(TEST_PEN_FRAME)
        for (const [x, y] of msg) testInput(TEST_PEN_SAMPLE, xy(x, y))
        send(WM_POINTERUPDATE, TEST_PEN_ID, 0)
        flushAll()
    }
    const [lx, ly] = pts[pts.length - 1]
    inkPen(WM_POINTERUP, lx, ly)
    testInput(TEST_PEN_CONTACT, 0)
}

/** The down shares the first burst: the stroke's own down sets the gate. */
function wintabArc(c: { x: number; y: number }, delivery: Delivery): void {
    const pts = arcPoints(c)
    testInput(TEST_WINTAB_OPEN)
    send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
    testInput(TEST_WINTAB_BUTTONS, TIP)
    testInput(TEST_WINTAB_PRESSURE, 700)
    testInput(TEST_WINTAB_PACKET, xy(c.x - 150, c.y))
    if (delivery !== "burst") { send(WT_PACKET, serial++, FAKE_CONTEXT); flushAll() }
    for (const msg of messagesOf(pts, delivery, ARC_RUN)) {
        for (const [x, y] of msg) testInput(TEST_WINTAB_PACKET, xy(x, y))
        send(WT_PACKET, serial++, FAKE_CONTEXT)
        flushAll()
    }
    const [lx, ly] = pts[pts.length - 1]
    testInput(TEST_WINTAB_BUTTONS, 0)
    testInput(TEST_WINTAB_PRESSURE, 0)
    wintab(lx, ly)
    send(WT_PROXIMITY, FAKE_CONTEXT, 0)
}

function layerBytes(): Uint8Array {
    const session = getPaintSession("img")
    if (!session) throw new Error("no paint session for img")
    const handle = magerie.canvas!.get(session.canvasId)!
    return magerie.gpu!.readbackTexture(handle.layerTextureId(handle.activeLayer()))!.data
}

function differing(a: Uint8Array, b: Uint8Array): number {
    let n = Math.abs(a.length - b.length)
    for (let i = 0, len = Math.min(a.length, b.length); i < len; i++) if (a[i] !== b[i]) n++
    return n
}

describeIf(canSend, "Win32: a pen stroke keeps every coalesced sample (#965)", () => {
    afterEach(reset)

    for (const [name, arc] of [["Windows Ink", inkArc], ["Wintab", wintabArc]] as const) {
        test(`${name}: an arc in bursts paints what it paints one sample a message; its ends alone paint less`, async () => {
            const painted: Partial<Record<Delivery, Uint8Array>> = {}
            for (const delivery of ["each", "burst", "ends"] as Delivery[]) {
                reset()
                await mountBoard()
                arc(imgCentre(), delivery)
                await sleep(200)
                expect(probe.strokes, `${delivery}: one stroke`).toBe(1)
                painted[delivery] = layerBytes()
            }
            const burst = differing(painted.burst!, painted.each!)
            const ends = differing(painted.ends!, painted.each!)
            console.log(`[#965 arc] ${name}: bytes differing from one-a-message: bursts ${burst}, ends only ${ends}`)
            // Liveness: the compare sees the samples between the ends.
            expect(ends).toBeGreaterThan(1000)
            expect(burst).toBe(0)
        })
    }
}, { platformGated: !isWindowsPlatform() })
