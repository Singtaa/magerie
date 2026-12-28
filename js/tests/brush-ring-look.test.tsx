// The in-frame brush ring looks like the OS-cursor ring (#911 follow-up).
//
// Up to a 128 px diameter a mouse gets the ring as an OS cursor bitmap
// (generateBrushCursorImage); under a pen on Windows, and above 128 px, the
// ring is two Paths in the frame (BrushCursor). On the pen build the ring was
// distracting, its black outline too dark. The in-frame ring drew its dark
// halo 3 px wide and centred on the white ring, dark on both sides of it,
// where the bitmap has one dark pixel just outside the white one. This draws
// the bitmap itself in the frame beside the in-frame ring, over a light, a
// mid and a dark canvas, and compares the two across the ring's edge, device
// pixel by device pixel. The screenshot (build/explore-screenshots) is the
// side-by-side.

import React, { useMemo } from "react"
import { View, Image } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames } from "./framework"
import { screenshot } from "./framework/explore"
import { BrushCursor } from "../src/node-graph"
import { useSharedValue } from "../src/animation"
import { generateBrushCursorImage, clearCursorImageCache, useBrushSettingsSource } from "../src/brush"
import type { BrushSettings } from "../src/brush"

const DIAMETERS = [24, 60, 120]
const BACKGROUNDS = ["#ffffff", "#808080", "#1e1e1e"]
const ROOT_BG = "#000000"
const PANEL_W = 300
const OS_X = 20      // the bitmap's left edge, in its panel
const FRAME_X = 160  // the in-frame ring's left edge, in its panel
const ROW_GAP = 16

function rowTops(): number[] {
    const tops: number[] = []
    let y = 20
    for (const d of DIAMETERS) { tops.push(y); y += d + ROW_GAP }
    return tops
}

/** The OS bitmap, premultiplied, as a texture at the display scale. */
function osRingTexture(d: number, dpr: number): string {
    clearCursorImageCache()
    const { buffer, size } = generateBrushCursorImage(d, dpr)
    const src = new Uint8Array(buffer)
    const px = new Uint8Array(src.length)
    for (let i = 0; i < src.length; i += 4) {
        const a = src[i + 3] / 255
        px[i] = Math.round(src[i] * a)
        px[i + 1] = Math.round(src[i + 1] * a)
        px[i + 2] = Math.round(src[i + 2] * a)
        px[i + 3] = src[i + 3]
    }
    return magerie.gpu!.createTextureFromRGBA(px, size, size)
}

function FrameRing({ x, y, d }: { x: number; y: number; d: number }) {
    const tx = useSharedValue(x + d / 2)
    const ty = useSharedValue(y + d / 2)
    // Size is a radius: the ring is 2 x size across (the Size Max multiplier is 1).
    const brush = useMemo((): BrushSettings => ({ size: d / 2, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal" }), [d])
    const settings = useBrushSettingsSource(brush)
    return (
        <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0 }}>
            <BrushCursor visible settings={settings} cursorTranslateX={tx} cursorTranslateY={ty} softwareOnly />
        </View>
    )
}

function Look({ textures }: { textures: string[] }) {
    const tops = rowTops()
    return (
        <View testID="ring-look-root" style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800, backgroundColor: ROOT_BG }}>
            {BACKGROUNDS.map((bg, j) => (
                <View key={bg} style={{ position: "absolute", left: j * PANEL_W, top: 0, width: PANEL_W, height: 400, backgroundColor: bg }} />
            ))}
            {BACKGROUNDS.map((bg, j) => DIAMETERS.map((d, i) => (
                <Image key={`os-${bg}-${d}`} textureId={textures[i]} style={{ position: "absolute", left: j * PANEL_W + OS_X, top: tops[i], width: d, height: d }} />
            )))}
            {BACKGROUNDS.map((bg, j) => DIAMETERS.map((d, i) => (
                <FrameRing key={`frame-${bg}-${d}`} x={j * PANEL_W + FRAME_X} y={tops[i]} d={d} />
            )))}
        </View>
    )
}

const luma = (p: { r: number; g: number; b: number } | null) => p ? Math.round(0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b) : -1

/** Device-pixel luma across the ring's left edge, from 2 logical px outside
 *  the box to 5 inside it, on the row just below the centre. */
function edgeProfile(left: number, top: number, d: number, dpr: number): number[] {
    const py = Math.floor((top + d / 2) * dpr)
    const out: number[] = []
    for (let px = Math.round((left - 2) * dpr); px < Math.round((left + 5) * dpr); px++) out.push(luma(magerie.readDevicePixel(px, py)))
    return out
}

/** How much the ring darkens and lightens the canvas, summed over the edge. */
function ink(profile: number[], bg: number): { dark: number; light: number } {
    let dark = 0, light = 0
    for (const l of profile) { if (l < bg) dark += bg - l; else light += l - bg }
    return { dark, light }
}

const close = (a: number, b: number) => Math.abs(a - b) <= 0.25 * Math.max(a, b) + 20

describe("the in-frame brush ring looks like the OS-cursor ring (#911)", () => {
    test("over a light, a mid and a dark canvas, at 24, 60 and 120 px, it darkens and lightens the canvas as the bitmap does, in the same place", () => {
        const dpr = magerie.getDevicePixelRatio()
        const textures = DIAMETERS.map(d => osRingTexture(d, dpr))
        // Liveness: the bitmap uploaded.
        expect(textures.every(t => t !== "")).toBe(true)
        mountTestHarness(<Look textures={textures} />)
        advanceFrames(2)
        flushAll()
        magerie.forceRender()
        screenshot("brush-ring-look")

        const tops = rowTops()
        const wrong: string[] = []
        BACKGROUNDS.forEach((bgHex, j) => {
            DIAMETERS.forEach((d, i) => {
                const os = edgeProfile(j * PANEL_W + OS_X, tops[i], d, dpr)
                const frame = edgeProfile(j * PANEL_W + FRAME_X, tops[i], d, dpr)
                const bg = os[0]
                const a = ink(os, bg), b = ink(frame, bg)
                console.log(`[ring look] ${bgHex} d=${d}: os ${os.join(",")} | frame ${frame.join(",")} | ink os ${a.dark}/${a.light} frame ${b.dark}/${b.light}`)
                if (!close(a.dark, b.dark)) wrong.push(`${bgHex} d=${d}: darkens by ${b.dark}, the bitmap by ${a.dark}`)
                if (!close(a.light, b.light)) wrong.push(`${bgHex} d=${d}: lightens by ${b.light}, the bitmap by ${a.light}`)
                const at = (p: number[], f: (x: number, y: number) => boolean) => p.reduce((k, l, n) => f(l, p[k]) ? n : k, 0)
                if (a.light > 60) {
                    const ok = Math.abs(at(os, (x, y) => x > y) - at(frame, (x, y) => x > y)) <= 1
                    if (!ok) wrong.push(`${bgHex} d=${d}: white peak at ${at(frame, (x, y) => x > y)}, the bitmap's at ${at(os, (x, y) => x > y)}`)
                }
                if (a.dark > 60) {
                    const ok = Math.abs(at(os, (x, y) => x < y) - at(frame, (x, y) => x < y)) <= 1
                    if (!ok) wrong.push(`${bgHex} d=${d}: darkest at ${at(frame, (x, y) => x < y)}, the bitmap's at ${at(os, (x, y) => x < y)}`)
                }
            })
        })
        expect(wrong).toEqual([])
    })
})
