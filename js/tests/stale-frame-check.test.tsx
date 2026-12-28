// The stale-frame check (#760 phase 0).
//
// Tests force a render before they read pixels, so a frame that the app would
// never redraw still passes. The check closes that gap: with it on, every
// rendered frame is read back, and checkStaleFrame() compares that frame (what
// the screen shows) with the scene redrawn as it is now, without an Update.
// A difference while nothing marked the frame dirty is a stale frame: the
// scene changed and the app would keep showing the old picture.
//
// What makes a frame dirty: every reconciler commit that changes something
// visible (#760 phase 1: layout only when a layout key CHANGED, the frame
// alone for a color, an opacity, a transform); every native element setter
// that changes something painted (#760 phase 2, Element::SetPainted); and
// App::Update marks the whole frame dirty whenever a timer or
// requestAnimationFrame callback ran, an MCP request was served, or input
// arrived; and every write into an existing texture (#932; a fired timer
// alone marks nothing). The cases below pin it: a commit inside a timer is redrawn; the
// same commit outside every frame source is redrawn too (phase 1's red test,
// stale before it); an imperative native setter outside them is redrawn
// (phase 2's red test, stale before it), for each element kind; and the
// check still catches a stale frame (a mark planted away, below).
//
// While the check is on, Metal renders single-sample (MSAA is not
// bit-stable on identical input; see mesh-redraw-determinism.test.tsx), so
// these cases also show the planted stale frame is caught in that mode.

import React, { useState } from "react"
import { View, Text, Image } from "magerie-react"
import { Path } from "../src/components"
import { describe, test, expect, mountTestHarness, flushAll, wallSleep } from "./framework"
import type { BoxElement, TextElement, PathElement } from "../src/magerie"

const realSetTimeout = globalThis.setTimeout

let setColor: (c: string) => void = () => {}

// The positioned View's style is one object (an inline literal would be a new
// one each render, and its left / top would mark layout); the Text's style
// carries no layout key.
const SWATCH_POS = { position: "absolute", left: 40, top: 40 } as const

// A box no commit touches after mount: only an imperative setter changes it.
const BOX_STYLE = { position: "absolute", left: 400, top: 40, width: 80, height: 80, backgroundColor: "#2040c0" } as const
const PATH_POS = { position: "absolute", left: 560, top: 40, width: 80, height: 80 } as const
const PATH_STYLE = { width: 80, height: 80, fill: "#2040c0" } as const
const IMAGE_STYLE = { position: "absolute", left: 720, top: 40, width: 80, height: 80 } as const
// Blue pixels, written once: the planted stale case clears them in place.
let imageTextureId = ""
function blueTexture(): string {
    if (imageTextureId) return imageTextureId
    const px = new Uint8Array(16 * 16 * 4)
    for (let i = 0; i < px.length; i += 4) { px[i] = 0x20; px[i + 1] = 0x40; px[i + 2] = 0xc0; px[i + 3] = 255 }
    imageTextureId = magerie.gpu!.createTextureFromRGBA(px, 16, 16)
    return imageTextureId
}

function Swatch() {
    const [color, set] = useState("#2040c0")
    setColor = set
    return (
        <View>
            <View style={SWATCH_POS}>
                <Text testID="stale-swatch" style={{ fontSize: 48, color }}>MMMM</Text>
            </View>
            <View testID="stale-box" style={BOX_STYLE} />
            <View style={PATH_POS}>
                <Path testID="stale-path" d="M0 0 L80 0 L80 80 L0 80 Z" style={PATH_STYLE} />
            </View>
            <Image testID="stale-image" textureId={blueTexture()} style={IMAGE_STYLE} />
        </View>
    )
}

let setSized: (s: { color: string; width: number }) => void = () => {}

// A sized View with an inline style: every render hands the reconciler a new
// style object that CONTAINS layout keys.
function SizedSwatch() {
    const [s, set] = useState({ color: "#2040c0", width: 120 })
    setSized = set
    return <View testID="sized-swatch" style={{ position: "absolute", left: 40, top: 160, width: s.width, height: 60, backgroundColor: s.color }} />
}

/** Whether any pixel of the swatch's glyphs is the new orange. */
function swatchShowsOrange(): boolean {
    const r = magerie.findElementByTestId("stale-swatch")!.getScreenRect()
    for (let y = Math.ceil(r.y); y < r.y + r.height; y += 2) {
        for (let x = Math.ceil(r.x); x < r.x + r.width; x += 2) {
            const p = magerie.readPixel(x, y)
            if (p && p.r > 200 && p.g > 120 && p.g < 200 && p.b < 80) return true
        }
    }
    return false
}

/** Mount the swatch with the check on and one frame on screen to compare against. */
function mountChecked(): void {
    mountTestHarness(<Swatch />)
    flushAll()
    magerie.setStaleFrameCheck(true)
    magerie.forceRender()
}

describe("stale-frame check (#760 phase 0)", () => {
    test("a color change inside a timer is redrawn by the next frame", async () => {
        mountChecked()
        try {
            const first = magerie.checkStaleFrame()!
            // Liveness: the check is on and has a frame to compare against.
            expect(first.enabled).toBe(true)
            expect(first.baseline).toBe(true)
            expect(first.stale).toBe(false)
            // The change happens where the app makes most of them: in a timer.
            let changed = false, framesAtChange = 0
            realSetTimeout(() => {
                setColor("#e0a020")
                flushAll()
                changed = true
                framesAtChange = magerie.getActivityCounters()!.framesRendered
            }, 0)
            // Check only once the frame loop has drawn a frame AFTER the
            // change. A check made in the same timer pass as the change runs
            // before App::Update marks the frame for that pass, and rightly
            // reports the change as not yet drawn: under load the old fixed
            // 150 ms wait could land there (the 0 ms and the 150 ms timer
            // firing in one late pass) and failed the suite now and then.
            let after = magerie.checkStaleFrame()!
            for (let waited = 0; waited < 3000; waited += 25) {
                await wallSleep(25)
                if (!changed || magerie.getActivityCounters()!.framesRendered <= framesAtChange) continue
                after = magerie.checkStaleFrame()!
                if (!after.pending) break
            }
            // One assertion over the whole reading, so a failure says why.
            const reading = { changed, framesDrawn: magerie.getActivityCounters()!.framesRendered - framesAtChange, pending: after.pending, stale: after.stale,
                diffPixels: after.diffPixels, maxDelta: after.maxDelta, box: after.stale ? after.box : null, orange: swatchShowsOrange() }
            // ...and the screen really shows the new color (the frame loop drew it).
            expect(JSON.stringify({ ...reading, framesDrawn: reading.framesDrawn > 0 }))
                .toBe(JSON.stringify({ changed: true, framesDrawn: true, pending: false, stale: false, diffPixels: reading.diffPixels, maxDelta: reading.maxDelta, box: null, orange: true }))
        } finally {
            magerie.setStaleFrameCheck(false)
        }
    })

    test("a color-only commit outside every frame source marks the frame dirty", () => {
        // No timer, no rAF, no input, no MCP request around this commit. Before
        // phase 1 the reconciler marked only layout, a color is not layout, and
        // this frame stayed stale (this was the check's planted stale case).
        mountChecked()
        try {
            expect(magerie.checkStaleFrame()!.stale).toBe(false)
            setColor("#e0a020")
            flushAll()
            // The commit marked the frame: the check defers to the frame loop.
            expect(magerie.checkStaleFrame()!.pending).toBe(true)
            magerie.forceRender()
            const r = magerie.checkStaleFrame()!
            expect(r.baseline).toBe(true)
            expect(r.pending).toBe(false)
            expect(r.stale).toBe(false)
            expect(swatchShowsOrange()).toBe(true)
        } finally {
            magerie.setStaleFrameCheck(false)
        }
    })

    test("an imperative setter outside every frame source marks the frame dirty", () => {
        // A native setter called from JS outside the reconciler (gesture code,
        // the playback lane) or from native code. Before phase 2 it marked
        // nothing and this frame stayed stale.
        const orange = { r: 0.88, g: 0.63, b: 0.13, a: 1 }
        const cases: [string, () => void][] = [
            ["Box background", () => (magerie.findElementByTestId("stale-box") as BoxElement).setBackgroundColor(orange)],
            ["Box opacity", () => (magerie.findElementByTestId("stale-box") as BoxElement).setOpacity(0.4)],
            ["Text color", () => (magerie.findElementByTestId("stale-swatch") as TextElement).setTextColor(orange)],
            ["Path fill", () => (magerie.findElementByTestId("stale-path") as PathElement).setFill(orange)],
        ]
        for (const [name, change] of cases) {
            mountChecked()
            try {
                expect(magerie.checkStaleFrame()!.stale).toBe(false)
                change()
                // The setter marked the frame: the check defers to the frame loop.
                const marked = magerie.checkStaleFrame()!
                expect(`${name}: ${marked.pending ? "marked" : marked.stale ? "stale" : "unchanged"}`).toBe(`${name}: marked`)
                magerie.forceRender()
                const r = magerie.checkStaleFrame()!
                expect(r.pending).toBe(false)
                expect(r.stale).toBe(false)
            } finally {
                magerie.setStaleFrameCheck(false)
            }
        }
    })

    test("a setter that changes nothing marks nothing", () => {
        // An idle board must stay idle: a setter called with the value it
        // already holds (every frame, by native code) must not repaint.
        mountChecked()
        try {
            const box = magerie.findElementByTestId("stale-box") as BoxElement
            box.setOpacity(1)
            const r = magerie.checkStaleFrame()!
            expect(r.pending).toBe(false)
            expect(r.stale).toBe(false)
            // Liveness: a real change on the same element does mark it.
            box.setOpacity(0.5)
            expect(magerie.checkStaleFrame()!.pending).toBe(true)
        } finally {
            magerie.setStaleFrameCheck(false)
        }
    })

    test("a texture written in place marks the frame dirty", () => {
        // Before #932 an in-place write marked nothing, and only the timer
        // blanket hid it. This was the check's planted stale case.
        mountChecked()
        try {
            expect(magerie.checkStaleFrame()!.stale).toBe(false)
            magerie.gpu!.clearTexture(imageTextureId, 0.88, 0.63, 0.13, 1)
            expect(magerie.checkStaleFrame()!.pending).toBe(true)
            magerie.forceRender()
            const r = magerie.checkStaleFrame()!
            expect(r.pending).toBe(false)
            expect(r.stale).toBe(false)
            const rect = magerie.findElementByTestId("stale-image")!.getScreenRect()
            const p = magerie.readPixel(rect.x + rect.width / 2, rect.y + rect.height / 2)!
            expect(p.r > 200 && p.g > 120 && p.g < 200 && p.b < 80).toBe(true)
        } finally {
            imageTextureId = ""
            magerie.setStaleFrameCheck(false)
        }
    })

    test("a change nothing reports is still caught as stale", () => {
        // The check's planted stale case: a texture cleared past the registry
        // marks nothing, so the screen keeps the old picture.
        mountChecked()
        try {
            const r = magerie.checkStaleFrame()!
            expect(r.baseline).toBe(true)
            expect(r.stale).toBe(false)
            expect(magerie._clearTextureUnmarkedForTests(imageTextureId, 0.88, 0.63, 0.13, 1)).toBe(true)
            const after = magerie.checkStaleFrame({ boxPixels: true })!
            expect(after.pending).toBe(false)
            expect(after.stale).toBe(true)
            // The difference is the image, and only the image (physical px).
            const rect = magerie.findElementByTestId("stale-image")!.getScreenRect()
            const s = magerie.getDevicePixelRatio()
            expect(after.box.minX).toBeGreaterThan(rect.x * s - 2)
            expect(after.box.maxX).toBeLessThan((rect.x + rect.width) * s + 2)
            expect(after.box.minY).toBeGreaterThan(rect.y * s - 2)
            expect(after.box.maxY).toBeLessThan((rect.y + rect.height) * s + 2)
            // boxPixels (#760): both frames' pixels in the box's corner, so a
            // stale frame names what it showed and what it should have. Here
            // the screen still shows the blue the texture held and the redraw
            // the orange it was cleared to.
            const bp = after.boxPixels!
            expect(`${bp.x},${bp.y} ${bp.width}x${bp.height}`).toBe(`${after.box.minX},${after.box.minY} 32x32`)
            expect(bp.shown.length).toBe(32 * 32 * 4)
            expect(bp.redraw.length).toBe(32 * 32 * 4)
            const near = (px: Uint8Array, i: number, r: number, g: number, b: number) =>
                Math.abs(px[i] - r) <= 3 && Math.abs(px[i + 1] - g) <= 3 && Math.abs(px[i + 2] - b) <= 3 && px[i + 3] === 255
            let blueShown = 0, orangeRedrawn = 0
            for (let i = 0; i < bp.shown.length; i += 4) {
                if (near(bp.shown, i, 0x20, 0x40, 0xc0)) blueShown++
                if (near(bp.redraw, i, 224, 161, 33)) orangeRedrawn++
            }
            expect(`shown blue ${blueShown}, redraw orange ${orangeRedrawn}`).toBe(`shown blue ${32 * 32}, redraw orange ${32 * 32}`)
            // The check redrew it: the screen now matches the scene, and a
            // frame that is not stale carries no box pixels.
            const again = magerie.checkStaleFrame({ boxPixels: true })!
            expect(again.stale).toBe(false)
            expect(again.boxPixels).toBe(undefined)
        } finally {
            magerie.setStaleFrameCheck(false)
        }
    })

    test("a read-back that changes at rest is named, a steady one is not (#760)", () => {
        // With nothing drawn between two checks, the second check's read of
        // the screen reads again the pixels the first check's redraw left, so
        // they must be the same bytes. On the Windows box's RTX 3080 they
        // sometimes were not: a frame at rest came back with a bit cleared or
        // a whole 4x4 tile scrambled (#760). Drawing code cannot do that, so
        // the check reports it as resident, apart from a stale frame. Planted
        // here: one kept pixel's red bit 3 flipped, as the card does.
        mountChecked()
        try {
            expect(magerie.checkStaleFrame()!.stale).toBe(false)
            // Liveness: with nothing drawn since, the next check compares.
            const steady = magerie.checkStaleFrame()!
            expect(`checked ${steady.resident.checked}, changed ${steady.resident.changedPixels}`).toBe("checked true, changed 0")
            const rect = magerie.findElementByTestId("stale-box")!.getScreenRect()
            const s = magerie.getDevicePixelRatio()
            const px = Math.round((rect.x + 10) * s), py = Math.round((rect.y + 10) * s)
            expect(magerie._plantResidentChangeForTests(px, py)).toBe(true)
            const planted = magerie.checkStaleFrame()!
            const rb = planted.resident.box
            expect(`changed ${planted.resident.changedPixels} (max ${planted.resident.maxDelta}) in [${rb.minX},${rb.minY}]-[${rb.maxX},${rb.maxY}]`)
                .toBe(`changed 1 (max 8) in [${px},${py}]-[${px},${py}]`)
            // The scene did not change, so the frame is not stale.
            expect(planted.stale).toBe(false)
            // A frame drawn in between is a new picture: nothing to compare.
            setColor("#e0a020")
            flushAll()
            magerie.forceRender()
            const after = magerie.checkStaleFrame()!
            expect(`stale ${after.stale}, resident checked ${after.resident.checked}`).toBe("stale false, resident checked false")
        } finally {
            magerie.setStaleFrameCheck(false)
        }
    })

    test("a color-only commit on a sized View costs no layout pass", () => {
        // An inline style with width / height is a new object every render; a
        // commit that changes only its color used to mark layout because the
        // object CONTAINED layout keys (#760 phase 1 compares their values).
        mountTestHarness(<SizedSwatch />)
        flushAll()
        magerie.forceRender()
        const before = magerie.getActivityCounters()!.layoutPasses
        setSized({ color: "#e0a020", width: 120 })
        flushAll()
        magerie.forceRender()
        const colorOnly = magerie.getActivityCounters()!.layoutPasses - before
        const p = magerie.readPixel(60, 180)!
        // The new color is on screen...
        expect(p.r > 200 && p.g > 120 && p.g < 200 && p.b < 80).toBe(true)
        // ...without a Yoga pass.
        expect(colorOnly).toBe(0)
        // Liveness: a width change on the same View does run one.
        const beforeWidth = magerie.getActivityCounters()!.layoutPasses
        setSized({ color: "#e0a020", width: 200 })
        flushAll()
        magerie.forceRender()
        expect(magerie.getActivityCounters()!.layoutPasses - beforeWidth).toBe(1)
        expect(magerie.findElementByTestId("sized-swatch")!.getScreenRect().width).toBe(200)
    })
})

// A SharedValue moves what reads it at draw time (a SharedTransform: the
// board's pan and zoom, a glide), with no element setter to mark. Its
// animation's last step lands the value on its target: a timing animation
// jumps from its last eased value, a spring snaps the rest. That step must
// mark the frame like every other; it did not (#1116: the registry's Tick
// reported only whether animations were left, so the step that ended the last
// one drew nothing, and a retained board kept the picture from before it).
const SV_BOX_STYLE = { position: "absolute", left: 40, top: 300, width: 60, height: 60, backgroundColor: "#2040c0" } as const

describe("stale-frame check: SharedValue animations (#1116)", () => {
    test("the step that ends a SharedValue animation marks the frame", async () => {
        mountTestHarness(<View testID="stale-sv-box" style={SV_BOX_STYLE} />)
        flushAll()
        const tx = magerie.createSharedValue(0), ty = magerie.createSharedValue(0), scale = magerie.createSharedValue(1)
        magerie.findElementByTestId("stale-sv-box")!.setSharedTransform(tx, ty, scale)
        magerie.setStaleFrameCheck(true)
        magerie.forceRender()
        try {
            expect(magerie.checkStaleFrame()!.stale).toBe(false)
            // The frame loop runs it, as in the app: a frame is drawn only when
            // something marked it, so the end step draws only if it marked.
            const framesAtStart = magerie.getActivityCounters()!.framesRendered
            magerie.animateSharedValueTiming(tx, 200, { duration: 300, easing: "linear" })
            for (let waited = 0; waited < 3000 && magerie.isSharedValueAnimating(tx); waited += 25) await wallSleep(25)
            await wallSleep(150)
            const r = magerie.checkStaleFrame()!
            const reading = { animating: magerie.isSharedValueAnimating(tx), value: magerie.getSharedValue(tx),
                drewWhileMoving: magerie.getActivityCounters()!.framesRendered - framesAtStart > 2, pending: r.pending, stale: r.stale,
                diffPixels: r.diffPixels }
            // Liveness: it ran in drawn frames and ended on its target. The
            // target: the screen shows where it ended.
            expect(JSON.stringify(reading)).toBe(JSON.stringify({ animating: false, value: 200, drewWhileMoving: true, pending: false, stale: false, diffPixels: 0 }))
        } finally {
            magerie.setStaleFrameCheck(false)
            for (const id of [tx, ty, scale]) magerie.destroySharedValue(id)
        }
    })
})
