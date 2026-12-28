// #679 (part B): a Text that cannot put a pixel on the current target is not
// drawn, so it never rasterizes glyphs into the shared glyph atlas.
//
// Why it matters beyond draw work: on the CoreText path every Text packs its
// glyphs into ONE atlas in first-request order, and a glyph does not sample
// bit-identically in every atlas cell. Hidden debug-state Text parked at
// `left: -9999` was printing a random layer id, which moved a VISIBLE
// caption's glyphs to another cell and flipped two AA pixels between takes
// (#673). Skipping offscreen Text removes that whole family of invisible
// inputs, and the atlas space and raster work they cost every frame.
//
// "Offscreen" is conservative: the Text's drawn extent (its layout rect
// unioned with its measured text box, padded by one font size for glyph
// overhang, and widened by any text shadow's offset and blur) must lie wholly
// outside the current draw area - the render target after transforms, and the
// active rectangular clip. The decision is made per render pass, so a Text
// moved back into view draws on the very first frame it is visible.
//
// The atlas suite is CoreText's (DirectWrite has no atlas). The D2D suite
// below pins the same culling on Windows by counting text draws (#685): D2D
// had kept the renderer's never-cull default, so every parked debug-state Text
// and every node title scrolled off the board still went through DirectWrite.

import React, { useState } from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, flushAll, getRect } from "./framework"
import { View, Text } from "../src/magerie-react"
import { isWindowsPlatform } from "../src/utils"

const HAS_ATLAS = typeof magerie.debugGlyphAtlas === "function" && magerie.debugGlyphAtlas() !== null

function glyphCount(): number {
    const s = magerie.debugGlyphAtlas()
    if (!s) throw new Error("glyph atlas stats unavailable mid-suite")
    return s.glyphCount
}

function mountAndRender(children: React.ReactNode) {
    mountTestHarness(
        <View testID="cull-root" style={{ flex: 1, backgroundColor: "#101010" }}>
            {children}
        </View>
    )
    advanceFrames(2)
    magerie.forceRender()
}

function litPixels(rect: { x: number; y: number; width: number; height: number }): number {
    let n = 0
    for (let x = Math.max(0, rect.x); x < rect.x + rect.width; x += 2) {
        for (let y = Math.max(0, rect.y); y < rect.y + rect.height; y += 2) {
            const px = magerie.readPixel(x, y)
            if (px && px.r > 200 && px.g > 200 && px.b > 200) n++
        }
    }
    return n
}

// Every test uses a font size nothing else in the suite uses, so its glyphs are
// fresh atlas entries and a glyph-count delta is attributable to it alone.
const WHITE = "#ffffff"

describeIf(HAS_ATLAS, "offscreen Text is not drawn (#679)", () => {
    test("Text parked at left:-9999 packs nothing into the atlas", () => {
        expect(magerie.debugConfigureGlyphAtlas(2048, 8)).toBe(true)
        mountAndRender(null)
        const s0 = glyphCount()

        mountAndRender(
            <Text testID="parked" style={{ position: "absolute", left: -9999, top: 20, color: WHITE, fontSize: 43 }}>
                parked debug state
            </Text>
        )
        expect(glyphCount()).toBe(s0)

        // Liveness: the same Text on screen does take the atlas path.
        mountAndRender(
            <Text testID="parked" style={{ position: "absolute", left: 20, top: 20, color: WHITE, fontSize: 43 }}>
                parked debug state
            </Text>
        )
        expect(glyphCount()).toBeGreaterThan(s0)
    })

    test("Text clipped away by an overflow:hidden parent packs nothing", () => {
        mountAndRender(null)
        const s0 = glyphCount()

        const clipped = (top: number) => (
            <View style={{ position: "absolute", left: 20, top: 20, width: 300, height: 60, overflow: "hidden" }}>
                <Text testID="clipped" style={{ position: "absolute", left: 0, top, color: WHITE, fontSize: 47 }}>
                    clipped away
                </Text>
            </View>
        )
        // Inside the WINDOW but wholly below the clip: only the clip test culls it.
        mountAndRender(clipped(400))
        expect(glyphCount()).toBe(s0)

        mountAndRender(clipped(0))
        expect(glyphCount()).toBeGreaterThan(s0)
    })

    test("a Text moved into view by layout draws on the first visible frame", () => {
        let move: (left: number) => void = () => {}
        function Mover() {
            const [left, setLeft] = useState(-9999)
            move = setLeft
            return (
                <Text testID="mover" style={{ position: "absolute", left, top: 40, color: WHITE, fontSize: 53 }}>
                    HELLO
                </Text>
            )
        }
        mountAndRender(<Mover />)
        const s0 = glyphCount()

        move(40)
        flushAll()
        magerie.forceRender()   // exactly one render pass since the move
        const rect = getRect("mover")
        expect(rect.x).toBe(40)
        const firstFrame = litPixels(rect)
        expect(firstFrame > 0).toBe(true)
        expect(glyphCount()).toBeGreaterThan(s0)

        // Not a partial first frame: identical to a settled one.
        advanceFrames(2)
        magerie.forceRender()
        expect(litPixels(rect)).toBe(firstFrame)
    })

    test("a Text moved into view by a TRANSFORM draws on the first visible frame", () => {
        let shift: (x: number) => void = () => {}
        function Panner() {
            const [tx, setTx] = useState(-3000)
            shift = setTx
            return (
                <View style={{ position: "absolute", left: 0, top: 0, width: 400, height: 200, transform: [{ translateX: tx }] }}>
                    <Text testID="panned" style={{ position: "absolute", left: 40, top: 40, color: WHITE, fontSize: 59 }}>
                        PAN
                    </Text>
                </View>
            )
        }
        mountAndRender(null)
        const s0 = glyphCount()
        mountAndRender(<Panner />)
        expect(glyphCount()).toBe(s0)   // panned 3000px off: nothing packed

        shift(0)
        flushAll()
        magerie.forceRender()
        // Layout rect is transform-free, so it is the on-screen rect at tx=0.
        const rect = getRect("panned")
        const firstFrame = litPixels(rect)
        expect(firstFrame > 0).toBe(true)
        expect(glyphCount()).toBeGreaterThan(s0)
    })

    test("a shadow that reaches the screen keeps its offscreen Text drawn", () => {
        // The Text box sits wholly ABOVE the window; only its hard shadow,
        // offset 320 down, lands in view. Culling on the box alone (even padded by
        // one font size) would drop it.
        mountAndRender(
            <Text
                testID="shadowed"
                style={{
                    position: "absolute", left: 40, top: -300, color: "#000000", fontSize: 61,
                    textShadow: { offsetX: 0, offsetY: 320, blurRadius: 0, color: WHITE },
                }}
            >
                SHADOW
            </Text>
        )
        const rect = getRect("shadowed")
        expect(rect.y + rect.height <= 0).toBe(true)   // liveness: the box really is offscreen
        const shadowRect = { x: rect.x, y: rect.y + 320, width: rect.width, height: rect.height }
        expect(litPixels(shadowRect) > 0).toBe(true)
    })
}, { platformGated: magerie.platform !== "macos" })

// D2D counts each DirectWrite draw as one SDF draw call, the same as a rounded
// fill, so every case compares the same tree with and without the Text: the
// delta is the Text's own draws.
function sdfDraws(): number {
    const s = magerie.getRenderStats()
    if (!s) throw new Error("render stats unavailable")
    return s.drawCallsSDF
}

function textDraws(children: React.ReactNode): number {
    mountAndRender(null)
    const base = sdfDraws()
    mountAndRender(children)
    return sdfDraws() - base
}

// Stops at the first lit pixel: on D2D every readPixel is a framebuffer read.
function anyLit(rect: { x: number; y: number; width: number; height: number }): boolean {
    for (let y = Math.max(0, rect.y); y < rect.y + rect.height; y += 2) {
        for (let x = Math.max(0, rect.x); x < rect.x + rect.width; x += 2) {
            const px = magerie.readPixel(x, y)
            if (px && px.r > 200 && px.g > 200 && px.b > 200) return true
        }
    }
    return false
}

describeIf(isWindowsPlatform(), "offscreen Text is not drawn on D2D (#685)", () => {
    test("Text parked at left:-9999 issues no draw", () => {
        const parked = (left: number) => (
            <Text testID="parked" style={{ position: "absolute", left, top: 20, color: WHITE, fontSize: 43 }}>
                parked debug state
            </Text>
        )
        expect(textDraws(parked(20))).toBeGreaterThan(0)   // liveness: on screen it draws
        expect(textDraws(parked(-9999))).toBe(0)
    })

    test("Text clipped away by an overflow:hidden parent issues no draw", () => {
        const clipped = (top: number) => (
            <View style={{ position: "absolute", left: 20, top: 20, width: 300, height: 60, overflow: "hidden" }}>
                <Text testID="clipped" style={{ position: "absolute", left: 0, top, color: WHITE, fontSize: 47 }}>
                    clipped away
                </Text>
            </View>
        )
        expect(textDraws(clipped(0))).toBeGreaterThan(0)
        // Inside the WINDOW but wholly below the clip: only the clip test culls it.
        expect(textDraws(clipped(400))).toBe(0)
    })

    test("Text near the far corner of the window still draws", () => {
        // The cull compares DEVICE pixels: a logical rect tested against the
        // physical target (or the reverse) would drop this on a scaled display.
        const corner = (
            <Text testID="corner" style={{ position: "absolute", left: 1180, top: 740, color: WHITE, fontSize: 31 }}>
                EDGE
            </Text>
        )
        expect(textDraws(corner)).toBeGreaterThan(0)
        const rect = getRect("corner")
        expect(anyLit({ x: rect.x, y: rect.y, width: Math.min(rect.width, 1280 - rect.x), height: Math.min(rect.height, 800 - rect.y) })).toBe(true)
    })

    test("a scaled ancestor maps the Text before the cull test", () => {
        // Local x 2000 is past the window, but a 0.25 scale about the origin
        // puts it at 500 on screen: culling on the local rect would drop it.
        const scaled = (
            <View style={{ position: "absolute", left: 0, top: 0, width: 4000, height: 400, transformOrigin: [0, 0], transform: [{ scale: 0.25 }] }}>
                <Text testID="scaled" style={{ position: "absolute", left: 2000, top: 200, color: WHITE, fontSize: 120 }}>
                    FAR
                </Text>
            </View>
        )
        expect(textDraws(scaled)).toBeGreaterThan(0)
    })

    test("a Text moved into view by a TRANSFORM draws on the first visible frame", () => {
        let shift: (x: number) => void = () => {}
        function Panner() {
            const [tx, setTx] = useState(-3000)
            shift = setTx
            return (
                <View style={{ position: "absolute", left: 0, top: 0, width: 400, height: 200, transform: [{ translateX: tx }] }}>
                    <Text testID="panned" style={{ position: "absolute", left: 40, top: 40, color: WHITE, fontSize: 59 }}>
                        PAN
                    </Text>
                </View>
            )
        }
        expect(textDraws(<Panner />)).toBe(0)   // panned 3000px off

        shift(0)
        flushAll()
        magerie.forceRender()   // exactly one render pass since the move
        expect(anyLit(getRect("panned"))).toBe(true)
    })

    test("a shadow that reaches the screen keeps its offscreen Text drawn", () => {
        const shadowed = (
            <Text
                testID="shadowed"
                style={{
                    position: "absolute", left: 40, top: -300, color: "#000000", fontSize: 61,
                    textShadow: { offsetX: 0, offsetY: 320, blurRadius: 0, color: WHITE },
                }}
            >
                SHADOW
            </Text>
        )
        expect(textDraws(shadowed)).toBeGreaterThan(0)
        const rect = getRect("shadowed")
        expect(rect.y + rect.height <= 0).toBe(true)   // liveness: the box really is offscreen
        expect(anyLit({ x: rect.x, y: rect.y + 320, width: rect.width, height: rect.height })).toBe(true)
    })
}, { platformGated: magerie.platform !== "windows" })
