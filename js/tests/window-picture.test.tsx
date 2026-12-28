// magerie.window.pictureRegionLater: the picture pictureRegion gives, with the
// person going on meanwhile. Voice Notes takes one at each pointing word, and
// pictureRegion there stopped a pan for 40 to 75 ms each time (22 Dec 2026).

import React, { useState } from "react"
import { View, Text } from "../src/components"
import { describe, test, expect, beforeEach, mountTestHarness, settle, readTexture, skip } from "./framework"
import { platform } from "./framework/skips"
import { isWindowsPlatform } from "../src/utils"

declare const performance: { now(): number }

let paint: ((color: string) => void) | null = null

function Scene() {
    const [color, set] = useState("#ff0000")
    paint = set
    return (
        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixels under test
        <View testID="scene" style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800, backgroundColor: "#000000" }}>
            <View testID="scene-box" style={{ position: "absolute", left: 100, top: 80, width: 300, height: 200, backgroundColor: color }} />
            <Text style={{ position: "absolute", left: 120, top: 320, fontSize: 24, color }}>Words with thin edges</Text>
        </View>
    )
}

const REGION = [60.5, 40, 500, 400, 333] as const

function middle(png: Uint8Array): string {
    const gpu = magerie.gpu!
    const img = gpu.loadImageFromBytes(png.slice().buffer as ArrayBuffer)!
    try {
        const px = readTexture(img.textureId)
        // The box's middle: 250, 180 in the window.
        const p = px.at(Math.floor((250 - 60.5) / 500 * px.width), Math.floor((180 - 40) / 400 * px.height))
        return `${p.r},${p.g},${p.b}`
    } finally {
        gpu.releaseTexture(img.textureId)
    }
}

describe("window.pictureRegionLater", () => {
    beforeEach(async () => {
        mountTestHarness(<Scene />)
        await settle("the scene mounted", () => magerie.findElementByTestId("scene-box") !== null)
    })

    test("gives pictureRegion's picture, byte for byte, as often as it is asked", () => {
        const now = magerie.window!.pictureRegion(...REGION)!
        const later = magerie.window!.pictureRegionLater(...REGION)!
        const first = later.take()!
        expect([first.width, first.height]).toEqual([333, 266])
        expect([now.width, now.height]).toEqual([333, 266])
        expect(Array.from(first.png).join()).toBe(Array.from(now.png).join())
        expect(later.take()!.png.length).toBe(now.png.length)
    })

    test("is of the moment it was asked for, whatever is drawn before it is taken", async () => {
        const later = magerie.window!.pictureRegionLater(...REGION)!
        paint!("#0000ff")
        await settle("the box is blue", () => middle(magerie.window!.pictureRegion(...REGION)!.png) === "0,0,255")
        magerie.forceRender()
        expect(middle(later.take()!.png)).toBe("255,0,0")
    })

    test("the ring lies on what it rings, also in a region cut by the window's edge", () => {
        // From 100 points left of the window: 300 points of it are there.
        const at = (ring: number[], x: number, y: number) => {
            const got = magerie.window!.pictureRegionLater(-100, 0, 400, 300, 300, ring)!.take()!
            const img = magerie.gpu!.loadImageFromBytes(got.png.slice().buffer as ArrayBuffer)!
            const p = readTexture(img.textureId).at(Math.round(x / 300 * got.width), Math.round(y / 300 * got.height))
            magerie.gpu!.releaseTexture(img.textureId)
            return `${p.r},${p.g},${p.b}`
        }
        const path = [150, 100, 250, 100, 250, 200]
        expect(at(path, 200, 100)).toBe("0,229,255")
        expect(at(path, 250, 150)).toBe("0,229,255")
        expect(at(path, 200, 150)).toBe("255,0,0")
        // One point: a dot, and nothing between it and its ring.
        expect(at([200, 150], 200, 150)).toBe("0,229,255")
        expect(at([200, 150], 208, 150)).toBe("255,0,0")
    })

    test("a region off the window gives nothing", () => {
        expect(magerie.window!.pictureRegionLater(5000, 5000, 100, 100, 100)!.take()).toBe(null)
        expect(magerie.window!.pictureRegion(5000, 5000, 100, 100, 100)).toBe(null)
    })

    test("leaves the main thread most of the time the picture takes", () => {
        if (isWindowsPlatform()) return skip(platform("macos", "the frame is still read back with a wait there"))
        const whole = [0, 0, 1280, 800, 768] as const
        const ms = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t }
        const now: number[] = [], later: number[] = []
        for (let i = 0; i < 7; i++) {
            now.push(ms(() => { magerie.window!.pictureRegion(...whole) }))
            let coming: { take(): unknown } | null = null
            later.push(ms(() => { coming = magerie.window!.pictureRegionLater(...whole) }))
            coming!.take()
        }
        // Each at its best, so a busy Mac decides nothing.
        const best = { now: Math.min(...now), later: Math.min(...later) }
        console.log(`window-picture: with the wait ${best.now.toFixed(1)} ms, without ${best.later.toFixed(1)} ms`)
        expect(best.later).toBeLessThan(best.now / 3)
    })
})
