// The laser's Alt capture, as the tests read it back (laser-pointer-overlay,
// mesh-laser, laser-capture-views): the clipboard's PNG size and picture,
// the size the capture should be, and the check that it is the window.

import { expect, readRegion, readTexture } from "./framework"
import type { Pixels, RGBA } from "./framework"

/** Width and height of the clipboard's image (its PNG's IHDR), or null. */
export function clipboardPngSize(): { width: number; height: number } | null {
    const dest = magerie.fs.join(magerie.fs.tempDir, `laser-capture-${Date.now()}.png`)
    if (magerie.getClipboardImagePath(dest) === "") return null
    const read = magerie.fs.readFileBuffer(dest)
    magerie.fs.delete(dest)
    if (!read.ok) return null
    const b = new Uint8Array(read.value)
    const magic = [0x89, 0x50, 0x4e, 0x47]
    if (b.length < 24 || magic.some((m, i) => b[i] !== m)) return null
    const be = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
    return { width: be(16), height: be(20) }
}

/** Claude's visual tokens: 28 x 28 px patches. */
export function visualTokens(size: { width: number; height: number }): number {
    return Math.ceil(size.width / 28) * Math.ceil(size.height / 28)
}

/** The capture's longest edge for this window: its device pixels, at most
 *  2000 (what a paste into Claude Code sends unchanged). The test window's
 *  shape stays inside the token limit at 2000. */
export function expectedCaptureEdge(): number {
    const full = magerie.window!.pictureRegion(0, 0, 1e5, 1e5, 1e5)!
    return Math.min(2000, Math.max(full.width, full.height))
}

/** The clipboard's picture, decoded the way a paste reads it. Null when the
 *  clipboard holds no image. */
export function clipboardPicture(): Pixels | null {
    const dest = magerie.fs.join(magerie.fs.tempDir, `laser-picture-${Date.now()}.png`)
    if (magerie.getClipboardImagePath(dest) === "") return null
    const gpu = magerie.gpu!
    const img = gpu.loadImageFromFile(dest)
    magerie.fs.delete(dest)
    if (!img) return null
    const px = readTexture(img.textureId)
    gpu.releaseTexture(img.textureId)
    return px
}

/** The whole test window (1280 x 800 points) in device pixels, freshly drawn. */
export function windowFrame(): Pixels {
    return readRegion({ x: 0, y: 0, width: TEST_WINDOW.width, height: TEST_WINDOW.height }, { device: true })
}

const TEST_WINDOW = { width: 1280, height: 800 }

/** The capture pixel's colour as the window frame makes it: the area mean of
 *  the device pixels its footprint covers, edges weighted by the part
 *  covered. Worked out here on its own, apart from the native shrink. */
function footprintMean(frame: Pixels, sx: number, sy: number, cx: number, cy: number): RGBA {
    const fx0 = cx * sx, fx1 = fx0 + sx, fy0 = cy * sy, fy1 = fy0 + sy
    const acc = [0, 0, 0, 0]
    let total = 0
    for (let y = Math.floor(fy0); y < Math.min(frame.height, Math.ceil(fy1)); y++) {
        const wy = Math.min(fy1, y + 1) - Math.max(fy0, y)
        for (let x = Math.floor(fx0); x < Math.min(frame.width, Math.ceil(fx1)); x++) {
            const w = wy * (Math.min(fx1, x + 1) - Math.max(fx0, x))
            const p = frame.at(x, y)
            acc[0] += w * p.r; acc[1] += w * p.g; acc[2] += w * p.b; acc[3] += w * p.a
            total += w
        }
    }
    return { r: acc[0] / total, g: acc[1] / total, b: acc[2] / total, a: acc[3] / total }
}

/**
 * The capture is the window as it was drawn: the whole frame at its device
 * size shrunk to the capture's edge (the picture's shape is the window's), and
 * at every sampled pixel the colour the frame has there. `frame` is the
 * window read while the strokes were held, the scene the capture was taken
 * of; `points` (logical) are sampled too, a stroke's say, beside a 40 x 25
 * grid over the whole picture.
 */
export function expectCaptureIsTheWindow(shot: Pixels, frame: Pixels, points: Array<{ x: number; y: number }> = []): void {
    const dpr = magerie.getDevicePixelRatio()
    expect(frame.width, "the frame is the window at its device size").toBe(Math.round(TEST_WINDOW.width * dpr))
    expect(frame.height).toBe(Math.round(TEST_WINDOW.height * dpr))
    const scale = Math.min(1, 2000 / Math.max(frame.width, frame.height))
    expect({ width: shot.width, height: shot.height }, "the capture is the whole window at the capture size")
        .toEqual({ width: Math.round(frame.width * scale), height: Math.round(frame.height * scale) })
    const sx = frame.width / shot.width, sy = frame.height / shot.height
    const samples: Array<[number, number]> = []
    for (let gy = 0; gy < 25; gy++) {
        for (let gx = 0; gx < 40; gx++) samples.push([Math.floor((gx + 0.5) * shot.width / 40), Math.floor((gy + 0.5) * shot.height / 25)])
    }
    for (const p of points) samples.push([Math.floor(p.x * dpr / sx), Math.floor(p.y * dpr / sy)])
    const misses: string[] = []
    for (const [cx, cy] of samples) {
        const want = footprintMean(frame, sx, sy, cx, cy)
        const got = shot.at(cx, cy)
        const d = Math.max(Math.abs(got.r - want.r), Math.abs(got.g - want.g), Math.abs(got.b - want.b))
        if (d > 3) misses.push(`(${cx}, ${cy}) ${got.r},${got.g},${got.b} for ${Math.round(want.r)},${Math.round(want.g)},${Math.round(want.b)}`)
    }
    expect(misses.length, `capture pixels unlike the window (${misses.length} of ${samples.length}): ${misses.slice(0, 6).join("; ")}`).toBe(0)
}

/**
 * The share of a 10 x 10 grid over `area` (logical) where the capture is
 * unlike `other`, a window read with something changed (a viewport emptied):
 * near 0 when the capture never had what changed.
 */
export function shareUnlike(shot: Pixels, other: Pixels, area: { x: number; y: number; width: number; height: number }): number {
    const dpr = magerie.getDevicePixelRatio()
    const sx = other.width / shot.width, sy = other.height / shot.height
    let unlike = 0
    for (let gy = 0; gy < 10; gy++) {
        for (let gx = 0; gx < 10; gx++) {
            const cx = Math.floor((area.x + (gx + 0.5) * area.width / 10) * dpr / sx)
            const cy = Math.floor((area.y + (gy + 0.5) * area.height / 10) * dpr / sy)
            const was = footprintMean(other, sx, sy, cx, cy)
            const got = shot.at(cx, cy)
            if (Math.max(Math.abs(got.r - was.r), Math.abs(got.g - was.g), Math.abs(got.b - was.b)) > 12) unlike++
        }
    }
    return unlike / 100
}
