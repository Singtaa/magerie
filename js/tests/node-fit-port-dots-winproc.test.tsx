// The port dots after Alt+Shift+F on a dropped Image node, with the chord
// delivered the way Windows delivers a key: the blue dots stayed at their old
// positions until the cursor went in and out of the node.
//
// What it takes, and why node-fit-port-dots.test.tsx alone did not show it in
// the app: the chord must arrive from the top of the frame loop, before any
// App pass, after an idle pause. That is where a pumped key lands, and where a
// frame callback still saw the pre-idle JS clock, so the ease landed in two
// steps; with the dots computed from the previous frame's rect, the second
// step left them at the first one. An agent's `magerie ui key` runs inside
// App::Service, after the clock moved, and never got there.
//
// So: a PNG dropped into a real document, a click and a resting hover as
// WM_LBUTTON* / WM_MOUSEMOVE through the real WindowProc, a 2 s idle with no
// pass, then WM_SYSKEYDOWN Alt, Shift, F with Alt and Shift held in this
// thread's key state (WM_MAGERIE_TEST_INPUT), sent from the frame loop's top
// MainThreadQueue drain (a delayed _postToMainThreadQueueForTests). The node
// is 1672 x 941.
//
// Win32 only: the Mac's native-message sender refuses the Win32 probe (message 0).

import { describeIf, test, expect, mountTestHarness, flushAll, fileDrop, advanceFrames, wallSleep } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import type { NodeGraphAction } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"

const WM_KEYUP = 0x0101
const WM_SYSKEYDOWN = 0x0104
const WM_SYSKEYUP = 0x0105
const WM_MOUSEMOVE = 0x0200
const WM_LBUTTONDOWN = 0x0201
const WM_LBUTTONUP = 0x0202
const MK_LBUTTON = 0x0001
// WinMain.cpp, "Test-only input (#767)".
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_KEY_STATE = 5
const VK_SHIFT = 0x10
const VK_MENU = 0x12
const VK_F = 0x46
const SC_SHIFT = 0x2A
const SC_ALT = 0x38
const SC_F = 0x21

const PNG_W = 1672
const PNG_H = 941
const IDLE_MS = 2000

const canSend = typeof magerie !== "undefined" && magerie._sendNativeMessageForTests?.(0, 0, 0) === true
const canPost = typeof magerie !== "undefined" && typeof magerie._postToMainThreadQueueForTests === "function"
const realSetTimeout = globalThis.setTimeout

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}
const setKey = (vk: number, down: boolean) => send(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE, vk | (down ? 0x100 : 0))

/** Client PHYSICAL pixels, as a mouse message's lParam carries them. */
function mouseLParam(x: number, y: number): number {
    const dpr = magerie.getDevicePixelRatio()
    return ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF)
}

/** A WM_SYSKEY* lParam: repeat 1, the scan code, context bit 29 (Alt held). */
const sysKeyLParam = (scanCode: number, up: boolean) => (((up ? 0xC0000000 : 0) | 0x20000000 | (scanCode << 16) | 1) >>> 0)

function rectOf(testId: string): { x: number; y: number; w: number; h: number } | null {
    const el = magerie.findElementByTestId(testId)
    if (!el) return null
    const r = el.getScreenRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
}

/** The output dot's centre from the body's right edge. */
function edgeOffset(nodeId: string, portTestId: string): number | null {
    const b = rectOf(`node-${nodeId}`)
    const d = rectOf(portTestId)
    return b && d ? d.x + d.w / 2 - (b.x + b.w) : null
}

/** Alt+Shift+F as Windows sends it, Alt and Shift held while F goes down. */
function sendAltShiftF(): void {
    setKey(VK_MENU, true)
    send(WM_SYSKEYDOWN, VK_MENU, sysKeyLParam(SC_ALT, false))
    setKey(VK_SHIFT, true)
    send(WM_SYSKEYDOWN, VK_SHIFT, sysKeyLParam(SC_SHIFT, false))
    send(WM_SYSKEYDOWN, VK_F, sysKeyLParam(SC_F, false))
    send(WM_SYSKEYUP, VK_F, sysKeyLParam(SC_F, true))
    setKey(VK_SHIFT, false)
    send(WM_SYSKEYUP, VK_SHIFT, sysKeyLParam(SC_SHIFT, true))
    setKey(VK_MENU, false)
    send(WM_KEYUP, VK_MENU, sysKeyLParam(SC_ALT, true))
}

describeIf(canSend && canPost, "node fit ease through the WindowProc: the port dots land with a dropped Image", () => {
    test("Alt+Shift+F after an idle pause, pointer resting on the node: the dot lands on the body's edge", { timeout: 30000 }, async () => {
        const gpu = magerie.gpu
        expect(!!gpu).toBe(true)
        if (!gpu) return
        const dir = magerie.fs.join(magerie.fs.tempDir, `fit-winproc-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const png = magerie.fs.join(dir, "fit-winproc.png")
        const tex = gpu.createTextureFromRGBA(new Uint8Array(PNG_W * PNG_H * 4).fill(180), PNG_W, PNG_H)
        const exported = gpu.exportTexture(tex, png, "png", 100)
        gpu.releaseTexture(tex)
        expect(exported).toBe(true)
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const doc = created.value
        try {
            const added: GraphNode[] = []
            mountTestHarness(
                <DocumentProvider handle={doc}>
                    <NodeGraphWithProviders
                        initialGraph={{ nodes: [], connections: [] }}
                        animateTransitions={true}
                        initialViewport={{ x: 0, y: 0, scale: 1 }}
                        onAction={(a: NodeGraphAction) => { if (a.type === "addNodes") added.push(...(a as { nodes: GraphNode[] }).nodes) }}
                    />
                </DocumentProvider>,
            )
            advanceFrames(3)
            expect(fileDrop("node-graph", [png])).toBe(true)
            const dropAt = Date.now()
            while (added.length === 0 && Date.now() - dropAt < 8000) { await wallSleep(5); flushAll() }
            const img = added[0]
            expect(img?.type).toBe("image")
            if (!img) return
            // Decode, the first pipeline passes, the paint session.
            await wallSleep(2500)
            flushAll()
            const body0 = rectOf(`node-${img.id}`)
            expect(body0 !== null).toBe(true)
            if (!body0) return
            // A click at its centre (selects it), the pointer left resting there.
            const cx = body0.x + body0.w / 2
            const cy = body0.y + body0.h / 2
            send(WM_MOUSEMOVE, 0, mouseLParam(cx, cy))
            send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(cx, cy))
            send(WM_LBUTTONUP, 0, mouseLParam(cx, cy))
            send(WM_MOUSEMOVE, 0, mouseLParam(cx + 1, cy))
            await wallSleep(500)
            const outId = img.outputs?.[0]?.id
            expect(!!outId).toBe(true)
            const port = `port-${img.id}-${outId}`
            const edgeBefore = edgeOffset(img.id, port)
            expect(edgeBefore !== null).toBe(true)

            // The idle, then the chord from the loop-top drain, before any pass.
            let fired = false
            try {
                await new Promise<void>(resolve => {
                    magerie._postToMainThreadQueueForTests(() => {
                        fired = true
                        sendAltShiftF()
                        resolve()
                    }, IDLE_MS)
                })
                // Read the rects every 40 ms for 1.2 s, rendering nothing. A
                // timer pass dirties the app, so a frame follows each read:
                // with vsync off under --test, a lone 1.2 s wait leaves the
                // ease waiting for its second frame.
                const t0 = Date.now()
                while (Date.now() - t0 < 1200) {
                    rectOf(`node-${img.id}`)
                    await wallSleep(40)
                }
            } finally {
                send(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0)
            }
            const body1 = rectOf(`node-${img.id}`)!
            const edgeAfter = edgeOffset(img.id, port)!            // Liveness: the chord arrived and resized the node.
            expect(fired).toBe(true)
            expect(body1.w !== body0.w ? "the chord resized the node" : "the node kept its size").toBe("the chord resized the node")
            const drift = edgeAfter - edgeBefore!
            expect(Math.abs(drift) <= 0.5 ? "the dot is on the body's edge" : `the dot is ${drift.toFixed(1)} px off the body's edge`).toBe("the dot is on the body's edge")
        } finally {
            doc.close()
        }
    })
}, { platformGated: magerie.platform !== "windows" })
