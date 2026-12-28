// A task completion marks no frame by itself (#940), as a fired timer marks
// none (#932). What the completion changes marks the frame: an Image whose
// file decode lands marks itself. So an idle board's periodic tasks (autosave
// ticks, document-owner beats) draw nothing, and a picture that lands draws.

import React from "react"
import { View, Image } from "magerie-react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, wallSleep } from "./framework"
import type { ImageElement } from "../src/magerie"
import { isWindowsPlatform } from "../src/utils"

const counters = () => magerie.getActivityCounters()!
const windowEvents = () => magerie._frameLoopCountsForTests().windowEvents

const IMAGE_STYLE = { position: "absolute", left: 200, top: 40, width: 80, height: 80 } as const

function Scene() {
    return (
        <View>
            <Image testID="completion-image" style={IMAGE_STYLE} />
        </View>
    )
}

/** PNG bytes of an orange square, from the GPU's own encoder. `grain` puts
 *  noise in the low bits so the PNG barely compresses and its decode is slow. */
function orangePng(size = 16, grain = false): ArrayBuffer {
    const px = new Uint8Array(size * size * 4)
    let seed = 940
    const noise = () => grain ? ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 27) : 0
    for (let i = 0; i < px.length; i += 4) { px[i] = 0xe0 + noise(); px[i + 1] = 0xa0 + noise(); px[i + 2] = 0x20 + noise(); px[i + 3] = 255 }
    const id = magerie.gpu!.createTextureFromRGBA(px, size, size)
    const png = magerie.gpu!.encodeTextureToPng(id)!
    magerie.gpu!.releaseTexture(id)
    return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
}

const QUIET_WINDOWS = 3

/** Mount the scene, then wait until the frame loop stops drawing: three
 *  50 ms windows in a row with no frame (#1016: one window let a late mount
 *  frame under four-shard load fall into the counted window). A window a
 *  frame broke is logged with its count. */
async function mountSettled(): Promise<boolean> {
    mountTestHarness(<Scene />)
    flushAll()
    magerie.forceRender()
    let quiet = 0
    for (let i = 0; i < 60; i++) {
        const f = counters().framesRendered
        await wallSleep(50)
        const drew = counters().framesRendered - f
        if (drew === 0) {
            if (++quiet === QUIET_WINDOWS) return true
        } else {
            if (quiet > 0) console.log(`[completion-render-dirty] ${drew} frame(s) after ${quiet} quiet window(s)`)
            quiet = 0
        }
    }
    return false
}

/** Reads the frame forceRender draws (on Windows readPixel samples a mirror
 *  only a requested readback refreshes). */
function isOrange(testId: string): boolean {
    const r = magerie.findElementByTestId(testId)!.getScreenRect()
    const p = magerie.readPixel(r.x + r.width / 2, r.y + r.height / 2)
    return !!p && p.r > 200 && p.g > 120 && p.g < 200 && p.b < 80
}

/** One measurement: five uncached decodes on a settled board, and the frames
 *  drawn from the first completion on. windowEvents: the window's own
 *  changes in that time (a screen change, becoming key), each of which
 *  draws a frame of its own (#1112). */
async function completionsWindow(bytes: ArrayBuffer): Promise<{ settled: boolean; ran: number; decoded: number; drawn: number; windowEvents: number }> {
    const settled = await mountSettled()
    // Uncached decodes: each lands as a TaskQueue completion that mints a
    // texture nothing shows, then calls back into JS, which commits nothing.
    // Counted from the first completion: a frame before it cannot be one's
    // doing (#1016).
    const ids: string[] = []
    let ran = 0
    let atFirst = -1
    const eventsBefore = windowEvents()
    for (let i = 0; i < 5; i++) {
        magerie.gpu!.loadImageFromBytesAsync(bytes, "", (r) => {
            if (ran++ === 0) atFirst = counters().framesRendered
            if (r) ids.push(r.textureId)
        })
    }
    for (let waited = 0; waited < 2000 && ran < 5; waited += 25) await wallSleep(25)
    await wallSleep(150)
    const drawn = atFirst < 0 ? -1 : counters().framesRendered - atFirst
    for (const id of ids) magerie.gpu!.releaseTexture(id)
    return { settled, ran, decoded: ids.length, drawn, windowEvents: windowEvents() - eventsBefore }
}

describe("a task completion marks no frame by itself (#940)", () => {
    // #1112: a full beside two others, with a person at the Mac, drew 1. A frame
    // the window's own change marks (measured: a screen change and becoming
    // key each draw one on this settled board) is not a completion's, so a
    // window that had one is measured again. A completion that marks a frame
    // marks one in every window.
    test("completions that change nothing on screen draw no frame", async () => {
        const bytes = orangePng()
        const windows: string[] = []
        let reading = await completionsWindow(bytes)
        for (let again = 0; again < 2 && reading.windowEvents > 0; again++) {
            windows.push(JSON.stringify(reading))
            reading = await completionsWindow(bytes)
        }
        if (windows.length > 0) console.log(`[completion-render-dirty] measured again after a window event: ${windows.join(" ")}`)
        // Liveness: all five completions ran and decoded; then the claim: nothing was drawn.
        const { settled, ran, decoded, drawn } = reading
        expect(JSON.stringify({ settled, ran, decoded, drawn }))
            .toBe(JSON.stringify({ settled: true, ran: 5, decoded: 5, drawn: 0 }))
    })

    test("an Image whose file decode lands draws it", async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-940-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        magerie.fs.mkdir(dir)
        const path = magerie.fs.join(dir, "orange.png")
        // Large and grainy: the decode cannot land inside the next main-thread
        // step, so the frame setSource marks is drawn before it on every platform.
        const wrote = magerie.fs.writeFileBuffer(path, orangePng(1024, true)).ok
        const settled = await mountSettled()
        magerie.setStaleFrameCheck(true)
        let check: ReturnType<typeof magerie.checkStaleFrame> = null
        let clearedFirst = false
        let frames = 0
        try {
            // setSource marks the frame that clears the old picture, drawn
            // here at once; the decode then lands as a completion, which must
            // draw the new one with no other mark.
            const image = magerie.findElementByTestId("completion-image") as ImageElement
            image.setSource(path)
            magerie.forceRender()
            clearedFirst = !isOrange("completion-image")
            const before = counters().framesRendered
            for (let waited = 0; waited < 2000 && counters().framesRendered === before; waited += 25) await wallSleep(25)
            await wallSleep(100)
            frames = counters().framesRendered - before
            // #1112: pending means a frame is marked and not yet drawn (a
            // 5 s main-queue stall straddled the landing beside two fulls);
            // the claim is about the frame that then lands, so wait for it.
            check = magerie.checkStaleFrame()
            for (let waited = 0; waited < 2000 && check?.pending; waited += 25) {
                await wallSleep(25)
                check = magerie.checkStaleFrame()
            }
        } finally {
            magerie.setStaleFrameCheck(false)
        }
        magerie.forceRender()
        // Liveness: the picture was not up before the landing; then the claim.
        const reading = { wrote, settled, clearedFirst, landingDrawn: frames >= 1, pending: !check || check.pending, stale: !!check?.stale, shown: isOrange("completion-image") }
        magerie.fs.deleteRecursive(dir)
        expect(JSON.stringify(reading))
            .toBe(JSON.stringify({ wrote: true, settled: true, clearedFirst: true, landingDrawn: true, pending: false, stale: false, shown: true }))
    })
})

// #1112: what the re-measure above reads. A window's own change (here the Mac's
// screen change, as when the window moves to another display) is counted, and
// draws a frame on a board where nothing else does.
describeIf(!isWindowsPlatform(), "a window's own change is counted (#1112)", () => {
    test("a screen change on a settled board: one window event, and its frame", async () => {
        const settled = await mountSettled()
        const before = counters().framesRendered
        const eventsBefore = windowEvents()
        const sent = magerie._simulateScreenChangeForTests()
        await wallSleep(150)
        expect(JSON.stringify({ settled, sent, windowEvents: windowEvents() - eventsBefore, drew: counters().framesRendered - before > 0 }))
            .toBe(JSON.stringify({ settled: true, sent: true, windowEvents: 1, drew: true }))
    })
}, { platformGated: isWindowsPlatform() })
