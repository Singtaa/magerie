// video.thumbnail and video.filmstrip show the frame on screen at t (#463).
//
// Both platforms floor a time to the frame whose display interval holds it
// (#424). On the Mac, AVAssetImageGenerator ran with a zero tolerance before
// and an INFINITE one after: "any frame at or after t" lets it hand back
// whatever frame is cheapest to reach, and on a frame-export H.264 (30 fps,
// one keyframe at the start) that was the same frame for every t, so a baked
// clip's poster and every filmstrip tile showed one picture. A 4 fps clip
// written the same way probed right, which is why it hid.
//
// The clip is written here at 30 fps through the same frame exporter a bake
// uses: frame k lights band k of a black row, so a decoded frame names its
// own index. Times sit mid-interval, (k + 0.5) / fps, where floor is
// unambiguous.

import { describeIf, test, expect, advanceFrames, wallSleep } from "./framework"

const FPS = 30
const FRAMES = 30
const BAND = 8
const W = BAND * FRAMES
const H = 48

async function until(check: () => boolean, timeoutMs = 10000): Promise<boolean> {
    const start = Date.now()
    while (!check()) {
        if (Date.now() - start > timeoutMs) return false
        advanceFrames(1)
        await wallSleep(4)
    }
    return true
}

let clip: Promise<string> | null = null

/** One 30 fps band clip per run, written through the bake's frame exporter
 *  into the temp folder (like test-helpers' bandClip). */
function bandClip30(): Promise<string> {
    if (clip) return clip
    clip = (async () => {
        const path = magerie.fs.join(magerie.fs.tempDir, `magerie-463-bands-${Date.now()}.mp4`)
        const id = magerie.video.createFrameExport(path, W, H, FPS)
        if (!id) throw new Error("the frame exporter would not start")
        for (let i = 0; i < FRAMES; i++) {
            const rgba = new Uint8Array(W * H * 4)
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const o = (y * W + x) * 4
                    const v = x >= BAND * i && x < BAND * (i + 1) ? 255 : 0
                    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255
                }
            }
            const tex = magerie.gpu!.createTextureFromRGBA(rgba, W, H)
            const ok = magerie.video.appendFrameExport(id, tex)
            magerie.gpu!.releaseTexture(tex)
            if (!ok) { magerie.video.cancelFrameExport(id); throw new Error(`frame ${i} refused`) }
        }
        let done: string | undefined
        magerie.video.finishFrameExport(id, p => { done = p })
        if (!(await until(() => done !== undefined)) || !done) throw new Error("the export never finished")
        return done
    })()
    return clip
}

/** The lit band in the row at `y`, between pixel columns x0 and x0 + W. */
function bandAt(data: Uint8Array, stride: number, x0: number, y: number): number {
    let best = -1, bestSum = -1
    for (let bin = 0; bin < FRAMES; bin++) {
        let sum = 0
        for (let x = bin * BAND + 2; x < (bin + 1) * BAND - 2; x++) sum += data[(y * stride + x0 + x) * 4 + 1]
        if (sum > bestSum) { bestSum = sum; best = bin }
    }
    return bestSum < 255 ? -1 : best
}

async function thumbnailFrame(path: string, t: number): Promise<number> {
    let got: { textureId: string; width: number; height: number } | null | undefined
    magerie.video.thumbnail(path, t, W, r => { got = r })
    if (!(await until(() => got !== undefined)) || !got) throw new Error(`no thumbnail at t=${t}`)
    try {
        const rb = magerie.gpu!.readbackTexture(got.textureId)
        if (!rb || rb.width !== W) throw new Error(`thumbnail is ${rb?.width}x${rb?.height}, expected ${W}x${H}`)
        return bandAt(rb.data, rb.width, 0, Math.floor(rb.height / 2))
    } finally {
        magerie.gpu!.releaseTexture(got.textureId)
    }
}

describeIf(!!magerie.video?.isAvailable?.() && !!magerie.gpu, "video thumbnails show the frame on screen at t (#463)", () => {
    test("thumbnail at the middle of frame k is frame k, on a 30 fps frame-export clip", async () => {
        const path = await bandClip30()
        const ks = [0, 4, 11, 17, 25, 29]
        const got: number[] = []
        for (const k of ks) got.push(await thumbnailFrame(path, (k + 0.5) / FPS))
        expect(got.join(",")).toBe(ks.join(","))
    })

    test("filmstrip tiles are the frames at their sample times", async () => {
        const path = await bandClip30()
        const count = 6
        let strip: { textureId: string; width: number; height: number; tileWidth: number; tileCount: number } | null | undefined
        magerie.video.filmstrip(path, count, H, r => { strip = r as typeof strip })
        if (!(await until(() => strip !== undefined)) || !strip) throw new Error("no filmstrip")
        try {
            expect(strip.tileCount).toBe(count)
            expect(strip.tileWidth).toBe(W)
            const rb = magerie.gpu!.readbackTexture(strip.textureId)!
            const got: number[] = []
            for (let i = 0; i < count; i++) got.push(bandAt(rb.data, rb.width, i * strip.tileWidth, Math.floor(rb.height / 2)))
            // Tile i samples duration * (i + 0.5) / count: frames 2, 7, 12, 17, 22, 27.
            const want = Array.from({ length: count }, (_, i) => Math.floor(FRAMES * (i + 0.5) / count))
            expect(got.join(",")).toBe(want.join(","))
        } finally {
            magerie.gpu!.releaseTexture(strip.textureId)
        }
    })
})
