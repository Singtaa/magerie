// A fired JS timer marks no frame by itself (#932). What its callback changes
// marks the frame: a commit, a painted setter, a layout setter (Yoga), a write
// into a texture on screen. So an idle timer draws nothing, and a timer that
// changes something draws it.

import React, { useState } from "react"
import { View, Image } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, wallSleep } from "./framework"
import type { BoxElement } from "../src/magerie"

const counters = () => magerie.getActivityCounters()!

const ORANGE = { r: 0.88, g: 0.63, b: 0.13, a: 1 }
const BOX_STYLE = { position: "absolute", left: 40, top: 40, width: 80, height: 80, backgroundColor: "#2040c0" } as const
const IMAGE_STYLE = { position: "absolute", left: 200, top: 40, width: 80, height: 80 } as const

let setColor: (c: string) => void = () => {}
let textureId = ""

function Scene() {
    const [color, set] = useState("#2040c0")
    setColor = set
    return (
        <View>
            <View testID="timer-box" style={{ ...BOX_STYLE, backgroundColor: color }} />
            <Image testID="timer-image" textureId={textureId} style={IMAGE_STYLE} />
        </View>
    )
}

function blueTexture(): string {
    const px = new Uint8Array(16 * 16 * 4)
    for (let i = 0; i < px.length; i += 4) { px[i] = 0x20; px[i + 1] = 0x40; px[i + 2] = 0xc0; px[i + 3] = 255 }
    return magerie.gpu!.createTextureFromRGBA(px, 16, 16)
}

/** Mount the scene, then wait until the frame loop stops drawing. */
async function mountSettled(): Promise<boolean> {
    textureId = blueTexture()
    mountTestHarness(<Scene />)
    flushAll()
    magerie.forceRender()
    for (let i = 0; i < 40; i++) {
        const f = counters().framesRendered
        await wallSleep(50)
        if (counters().framesRendered === f) return true
    }
    return false
}

/** Reads the frame forceRender draws: on Windows readPixel samples a mirror
 *  only a requested readback refreshes, not the loop's own frames. */
function isOrange(testId: string): boolean {
    const r = magerie.findElementByTestId(testId)!.getScreenRect()
    const p = magerie.readPixel(r.x + r.width / 2, r.y + r.height / 2)
    return !!p && p.r > 200 && p.g > 120 && p.g < 200 && p.b < 80
}

describe("a fired timer marks no frame by itself (#932)", () => {
    test("timers whose callbacks change nothing draw no frame", async () => {
        const settled = await mountSettled()
        const before = counters()
        let ran = 0
        for (let i = 0; i < 5; i++) setTimeout(() => { ran++ }, 10 + i * 15)
        await wallSleep(200)
        const after = counters()
        // Liveness: the five timers fired; then the claim: nothing was drawn.
        expect(JSON.stringify({ settled, ran, fired: after.timerFires - before.timerFires >= 5, drawn: after.framesRendered - before.framesRendered }))
            .toBe(JSON.stringify({ settled: true, ran: 5, fired: true, drawn: 0 }))
    })

    test("a timer that changes something draws it", async () => {
        const cases: [string, () => void, () => boolean][] = [
            // The harness commits on flushAll; production on the scheduler's own timer.
            ["commit", () => { setColor("#e0a020"); flushAll() }, () => isOrange("timer-box")],
            ["painted setter", () => (magerie.findElementByTestId("timer-box") as BoxElement).setBackgroundColor(ORANGE), () => isOrange("timer-box")],
            ["layout setter", () => (magerie.findElementByTestId("timer-box") as BoxElement).setWidth(160),
                () => magerie.findElementByTestId("timer-box")!.getScreenRect().width === 160],
            ["texture write", () => magerie.gpu!.clearTexture(textureId, ORANGE.r, ORANGE.g, ORANGE.b, ORANGE.a), () => isOrange("timer-image")],
        ]
        for (const [name, change, shown] of cases) {
            const settled = await mountSettled()
            // The stale-frame check compares what the loop drew with the scene.
            magerie.setStaleFrameCheck(true)
            let check: ReturnType<typeof magerie.checkStaleFrame> = null
            let ran = false, drawn = false
            try {
                magerie.forceRender()
                const before = counters().framesRendered
                setTimeout(() => { change(); ran = true }, 0)
                for (let waited = 0; waited < 2000 && !(ran && counters().framesRendered > before); waited += 25) {
                    await wallSleep(25)
                }
                drawn = counters().framesRendered > before
                check = magerie.checkStaleFrame()
            } finally {
                magerie.setStaleFrameCheck(false)
            }
            magerie.forceRender()
            const reading = { settled, ran, drawn, current: !!check && !check.pending && !check.stale, shown: shown() }
            expect(`${name}: ${JSON.stringify(reading)}`)
                .toBe(`${name}: ${JSON.stringify({ settled: true, ran: true, drawn: true, current: true, shown: true })}`)
        }
    })
})
