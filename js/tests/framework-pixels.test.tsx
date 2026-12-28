// The shared pixel reader (#922 M16 B): one reader for textures, one for the
// screen, the checks tests kept writing by hand (ink bounds, a pixel diff,
// the largest neighbour step), and messages that say where a read went wrong.

import React from "react"
import { View } from "magerie-react"
import {
    describe, describeIf, test, expect, mountTestHarness, flushAll, getRect,
    Pixels, readTexture, readRegion, pixelAt, expectPixel, inkBounds, diffPixels, diffCounts, diffTextures, maxAdjacentStep,
    assertElementColor, screenshot, repoPath,
} from "./framework"
import { isGPUAvailable } from "../src/pipeline"

const RED = { r: 255, g: 0, b: 0 }
const BLUE = { r: 0, g: 0, b: 255 }

/** A w x h grid from a per-pixel colour. */
function grid(w: number, h: number, at: (x: number, y: number) => [number, number, number, number]): Pixels {
    const data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(at(x, y), (y * w + x) * 4)
    return new Pixels(w, h, data, "grid")
}

/** A 200x120 red box with a 40x20 blue patch at (60, 50) in it. */
function mountPatch() {
    mountTestHarness(
        <View testID="px-root" style={{ position: "absolute", left: 0, top: 0, width: 400, height: 300, backgroundColor: "#000000" }}>
            <View testID="px-box" style={{ position: "absolute", left: 100, top: 80, width: 200, height: 120, backgroundColor: "#ff0000" }}>
                <View testID="px-patch" style={{ position: "absolute", left: 60, top: 50, width: 40, height: 20, backgroundColor: "#0000ff" }} />
            </View>
        </View>,
    )
    flushAll()
}

describe("pixels: Pixels and its checks (#922 M16)", () => {
    test("at() reads a pixel and names the source and the grid when off it", () => {
        const p = grid(3, 2, (x, y) => [x * 10, y * 10, 0, 255])
        expect(p.at(2, 1)).toEqual({ r: 20, g: 10, b: 0, a: 255 })
        expect(() => p.at(3, 0)).toThrow("grid: no pixel at (3, 0) in 3x2")
        expect(() => p.at(0.5, 0)).toThrow("no pixel at (0.5, 0)")
    })

    test("channel() lists one channel row by row", () => {
        const p = grid(2, 2, (x, y) => [0, 0, 0, x + 2 * y])
        expect(p.channel("a")).toEqual([0, 1, 2, 3])
    })

    test("maxAdjacentStep: the largest jump between horizontal neighbours, row by row", () => {
        expect(maxAdjacentStep([0, 10, 15, 15])).toBe(10)
        // Two rows of 2: the jump from one row's end to the next row's start
        // is not a neighbour pair.
        expect(maxAdjacentStep([0, 1, 100, 101], 2)).toBe(1)
        expect(() => maxAdjacentStep([1, 2, 3], 2)).toThrow("3 values do not fill rows of 2")
    })

    test("expectPixel(...).toBeNear passes within the tolerance and names the pixel when not", () => {
        const p = grid(2, 1, () => [250, 5, 0, 255])
        expectPixel(p, 1, 0).toBeNear(RED, 5)
        expect(() => expectPixel(p, 1, 0).toBeNear(RED, 4)).toThrow("grid (1, 0)")
        expect(() => expectPixel(p, 1, 0).toBeNear(BLUE, 4)).toThrow("b off by 255")
    })

    test("inkBounds: the box of the pixels that differ from the background", () => {
        // Background is the corner pixel unless given.
        const p = grid(10, 8, (x, y) => (x >= 3 && x < 6 && y >= 2 && y < 7 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
        expect(inkBounds(p)).toEqual({ x: 3, y: 2, width: 3, height: 5 })
        const blank = grid(4, 4, () => [9, 9, 9, 255])
        expect(inkBounds(blank)).toBe(null)
        // Within the tolerance counts as background.
        const faint = grid(4, 1, x => (x === 2 ? [12, 9, 9, 255] : [9, 9, 9, 255]))
        expect(inkBounds(faint, { tolerance: 3 })).toBe(null)
        expect(inkBounds(faint, { tolerance: 2 })).toEqual({ x: 2, y: 0, width: 1, height: 1 })
    })

    test("diffPixels: how many differ, by how much at most, and where", () => {
        const a = grid(5, 5, () => [0, 0, 0, 255])
        const b = grid(5, 5, (x, y) => (x === 1 && y === 3 ? [0, 40, 0, 255] : x === 4 && y === 0 ? [0, 0, 3, 255] : [0, 0, 0, 255]))
        expect(diffPixels(a, b)).toEqual({ count: 2, maxDelta: 40, bounds: { x: 1, y: 0, width: 4, height: 4 } })
        expect(diffPixels(a, b, 3)).toEqual({ count: 1, maxDelta: 40, bounds: { x: 1, y: 3, width: 1, height: 1 } })
        expect(diffPixels(a, a)).toEqual({ count: 0, maxDelta: 0, bounds: null })
        expect(() => diffPixels(a, grid(4, 5, () => [0, 0, 0, 255]))).toThrow("5x5 against 4x5")
    })

    // Each channel once, either sign: the loop reads all four and both ways round.
    const base = () => grid(4, 2, () => [100, 100, 100, 200])
    const varied = () => grid(4, 2, (x, y) => {
        const p: [number, number, number, number] = [100, 100, 100, 200]
        if (y === 0) p[x] += x % 2 ? -(x + 1) : x + 1
        else if (x === 3) p[3] = 0
        return p
    })

    test("diffPixels reads every channel, either sign", () => {
        expect(diffPixels(base(), varied())).toEqual({ count: 5, maxDelta: 200, bounds: { x: 0, y: 0, width: 4, height: 2 } })
        expect(diffPixels(varied(), base(), 2)).toEqual({ count: 3, maxDelta: 200, bounds: { x: 2, y: 0, width: 2, height: 2 } })
    })

    test("diffCounts: diffPixels' counts for several tolerances in one pass", () => {
        const a = base(), b = varied()
        const tolerances = [0, 1, 2, 3, 4, 199, 200]
        expect(diffCounts(a, b, tolerances)).toEqual({ counts: tolerances.map(t => diffPixels(a, b, t).count), maxDelta: 200 })
        expect(diffCounts(a, b, [0, 1, 3]).counts).toEqual([5, 4, 2])
        expect(diffCounts(a, a, [0])).toEqual({ counts: [0], maxDelta: 0 })
        expect(() => diffCounts(a, grid(4, 3, () => [0, 0, 0, 255]), [0])).toThrow("4x2 against 4x3")
    })
})

describe("pixels: textures (#922 M16)", () => {
    test("readTexture names a missing id", () => {
        expect(() => readTexture(undefined)).toThrow("readTexture: no texture id (undefined)")
    })
})

describeIf(isGPUAvailable(), "pixels: GPU textures (#922 M16)", () => {
    test("readTexture reads a texture's texels; diffTextures compares two", () => {
        const red = magerie.gpu!.createBlankTexture(4, 3, 1, 0, 0, 1)
        const blue = magerie.gpu!.createBlankTexture(4, 3, 0, 0, 1, 1)
        try {
            const p = readTexture(red)
            expect({ width: p.width, height: p.height }).toEqual({ width: 4, height: 3 })
            expectPixel(p, 3, 2).toBeNear({ ...RED, a: 255 }, 1)
            expect(diffTextures(red, red).count).toBe(0)
            expect(diffTextures(red, blue)).toEqual({ count: 12, maxDelta: 255, bounds: { x: 0, y: 0, width: 4, height: 3 } })
        } finally {
            magerie.gpu!.releaseTexture(red)
            magerie.gpu!.releaseTexture(blue)
        }
    })
})

describe("pixels: the screen (#922 M16)", () => {
    test("readRegion of an element: one pixel per point, its colours where they are drawn", () => {
        mountPatch()
        const box = readRegion("px-box")
        expect({ width: box.width, height: box.height, scale: box.scale }).toEqual({ width: 200, height: 120, scale: 1 })
        expectPixel(box, 5, 5).toBeNear(RED, 2)
        expectPixel(box, 70, 55).toBeNear(BLUE, 2)
        // The blue patch, found by its ink against the red.
        expect(inkBounds(box)).toEqual({ x: 60, y: 50, width: 40, height: 20 })
    })

    test("readRegion with { device: true } reads every device pixel", () => {
        mountPatch()
        const s = magerie.getDevicePixelRatio()
        const box = readRegion("px-box", { device: true })
        expect({ width: box.width, height: box.height, scale: box.scale }).toEqual({ width: 200 * s, height: 120 * s, scale: s })
        expect(inkBounds(box)).toEqual({ x: 60 * s, y: 50 * s, width: 40 * s, height: 20 * s })
    })

    test("readRegion of a rect agrees with readPixel point for point", () => {
        mountPatch()
        const r = getRect("px-patch")
        const area = readRegion({ x: r.x - 3, y: r.y - 2, width: 8, height: 6 })
        for (const [x, y] of [[0, 0], [3, 2], [7, 5], [2, 1]]) {
            expect(area.at(x, y), `(${x}, ${y})`).toEqual(pixelAt(r.x - 3 + x, r.y - 2 + y))
        }
    })

    test("a read past the window names the frame's size", () => {
        mountPatch()
        const s = magerie.getDevicePixelRatio()
        const frameH = Math.round(800 * s)
        expect(() => pixelAt(10, 5000)).toThrow(`device-pixel frame`)
        expect(() => pixelAt(10, 5000)).toThrow(`pixelAt(10, 5000)`)
        expect(() => readRegion({ x: 0, y: 790, width: 10, height: 40 })).toThrow(`x${frameH} device-pixel frame`)
    })

    test("assertElementColor reads the element's centre", () => {
        mountPatch()
        assertElementColor("px-patch", BLUE, 2)
        expect(() => assertElementColor("px-patch", RED, 2)).toThrow("screen pixel")
    })
})

// #532: on Windows every screenshot() failed (the binary runs in
// build\Release\, the folder was never made, and the printed path was not
// where a written file went). The path it returns is the PNG, from the repo
// root, on both platforms.
describe("pixels: screenshot() (#532)", () => {
    test("writes the PNG at the path it returns", () => {
        mountPatch()
        const path = screenshot("framework-532")
        try {
            expect(path.startsWith("build/explore-screenshots/"), path).toBe(true)
            expect(magerie.fs.exists(repoPath(path)), `${path} exists`).toBe(true)
        } finally {
            magerie.fs.delete(repoPath(path))
        }
    })
})
