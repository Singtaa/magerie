// THE PAYOFF (#419): text as a video overlay "the Magerie way". Renders a Text
// image (gpu.renderTextToTexture), bakes it the way Video Render (Alpha ON) does -
// split its PREMULTIPLIED RGBA into a straight-color stream + a luma-matte stream,
// both opaque H.264 - then composites the matted text clip OVER a solid blue clip
// and asserts the glyph-region pixels differ from the background regions (the text
// visibly overlays: ink shows the text colour, transparent gaps show the blue
// underneath). This exercises the whole chain end to end: native text raster ->
// premultiplied image -> two-stream alpha -> the matte compositor. Gated on the
// binding existing, so Windows (DirectWrite RenderToTexture pending) skips it.

import { skip, describe, test, expect, settle, wallSleep, missing } from "./framework"
import { writeTestVideo } from "./test-helpers"
import { isWindowsPlatform } from "../src/utils"
import { unpremultiplyColor, alphaToMatte } from "../src/video"

const FPS = 8
const FRAMES = 6

// Session readback is a platform seam (#206): Windows -> RGBA, Mac -> raw BGRA.
const R_OFF = isWindowsPlatform() ? 0 : 2
const B_OFF = isWindowsPlatform() ? 2 : 0
interface Px { red: number; green: number; blue: number }
function sampleAt(data: Uint8Array, width: number, x: number, y: number): Px {
    const i = (y * width + x) * 4
    return { red: data[i + R_OFF], green: data[i + 1], blue: data[i + B_OFF] }
}

/** Crop an RGBA buffer from (w,h) to even (ew,eh) - H.264 needs even dims. */
function cropEven(src: Uint8Array, w: number, h: number): { data: Uint8Array; w: number; h: number } {
    const ew = w & ~1, eh = h & ~1
    if (ew === w && eh === h) return { data: src, w, h }
    const out = new Uint8Array(ew * eh * 4)
    for (let y = 0; y < eh; y++) out.set(src.subarray((y * w) * 4, (y * w + ew) * 4), y * ew * 4)
    return { data: out, w: ew, h: eh }
}

/** Encode FRAMES identical frames of `rgba` (ew x eh) to an H.264 file. */
const writeVideo = (path: string, rgba: Uint8Array, w: number, h: number) =>
    writeTestVideo(path, rgba, { width: w, height: h, fps: FPS, frames: FRAMES })

/** Find a pixel whose alpha (byte 3) AND its 4-neighbours all match the predicate
 *  - a SOLID interior region that survives 4:2:0 + compression. */
function findSolid(data: Uint8Array, w: number, h: number, wantInk: boolean): { x: number; y: number } | null {
    const ok = (a: number) => wantInk ? a > 250 : a < 5
    for (let y = 2; y < h - 2; y++) {
        for (let x = 2; x < w - 2; x++) {
            const a = data[(y * w + x) * 4 + 3]
            if (!ok(a)) continue
            if (ok(data[(y * w + x - 1) * 4 + 3]) && ok(data[(y * w + x + 1) * 4 + 3]) &&
                ok(data[((y - 1) * w + x) * 4 + 3]) && ok(data[((y + 1) * w + x) * 4 + 3])) {
                return { x, y }
            }
        }
    }
    return null
}

describe("Text as a video overlay end-to-end (#419)", () => {
    test("baked text over blue: glyph pixels show the text, gaps show the blue underneath", async () => {
        if (!magerie.gpu?.renderTextToTexture || !magerie.video.isAvailable()) return skip(missing("gpu", "video"))

        // 1) Render WHITE bold text as a premultiplied RGBA image (the Text node's output).
        const rendered = magerie.gpu.renderTextToTexture("MW", {
            fontSize: 64, weight: 700, color: { r: 1, g: 1, b: 1, a: 1 }, padding: 8,
        })
        expect(rendered).not.toBe(null)
        if (!rendered) return
        let rb: { width: number; height: number; data: Uint8Array } | undefined
        try {
            rb = magerie.gpu.readbackTexture(rendered.textureId)
        } finally {
            magerie.gpu.releaseTexture(rendered.textureId)
        }
        expect(rb).not.toBe(undefined)
        if (!rb) return

        // 2) Split premultiplied RGBA -> straight color + luma matte (what the Alpha-ON
        //    bake does), cropped to even H.264 dimensions.
        const color = cropEven(unpremultiplyColor(rb.data, rb.width, rb.height), rb.width, rb.height)
        const matte = cropEven(alphaToMatte(rb.data, rb.width, rb.height), rb.width, rb.height)
        const W = color.w, H = color.h

        // Locate a solid-ink and a solid-transparent coordinate from the alpha.
        const cropAlpha = cropEven(rb.data, rb.width, rb.height).data
        const inkPt = findSolid(cropAlpha, W, H, true)
        const bgPt = findSolid(cropAlpha, W, H, false)
        expect(inkPt).not.toBe(null)
        expect(bgPt).not.toBe(null)
        if (!inkPt || !bgPt) return

        // 3) Write the color + matte streams and an underlying solid-blue clip.
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-text-overlay-e2e")
        magerie.fs.mkdir(dir, true)
        const stamp = `${Date.now()}`
        const blue = new Uint8Array(W * H * 4)
        for (let i = 0; i < blue.length; i += 4) { blue[i + 2] = 255; blue[i + 3] = 255 }   // RGBA blue
        const colorPath = await writeVideo(magerie.fs.join(dir, `text-color-${stamp}.mp4`), color.data, W, H)
        const mattePath = await writeVideo(magerie.fs.join(dir, `text-matte-${stamp}.mp4`), matte.data, W, H)
        const bluePath = await writeVideo(magerie.fs.join(dir, `blue-${stamp}.mp4`), blue, W, H)
        expect(colorPath && mattePath && bluePath).toBeTruthy()
        if (!colorPath || !mattePath || !bluePath) return

        try {
            // 4) Composite the matted text clip OVER the blue clip.
            const desc = JSON.stringify({
                width: W, height: H, fps: FPS, duration: 1,
                tracks: [
                    { clips: [{ sourceRef: { path: bluePath, guid: "blue", hasAudio: false }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false }] },
                    { clips: [{ sourceRef: { path: colorPath, guid: "text", mattePath, hasAudio: false }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false }] },
                ],
            })
            const sid = magerie.video.createSession(desc)
            expect(sid.length > 0).toBe(true)
            if (!sid) return
            try {
                magerie.video.seek(sid, 0.5)
                let ink: Px | null = null, bg: Px | null = null
                await settle("the frame at 0.5 s", () => {
                    const s = magerie.video.getStatus(sid)
                    if (!s || !s.textureId) return false
                    const frame = magerie.gpu?.readbackTexture(s.textureId)
                    if (!frame || frame.width !== W) return false
                    const i = sampleAt(frame.data, frame.width, inkPt.x, inkPt.y)
                    if (i.red + i.green + i.blue < 40) return false   // wait for a real decoded frame
                    ink = i
                    bg = sampleAt(frame.data, frame.width, bgPt.x, bgPt.y)
                    return true
                }, { budgetMs: 8000 })
                if (!ink || !bg) return
                const inkPx: Px = ink, bgPx: Px = bg
                // Ink shows WHITE text (bright, high red); background shows BLUE
                // (low red, high blue). The two regions must clearly differ.
                expect(inkPx.red > 140).toBe(true)
                expect(bgPx.red < 110).toBe(true)
                expect(bgPx.blue > 140).toBe(true)
                expect(inkPx.red - bgPx.red > 60).toBe(true)
            } finally {
                magerie.video.destroySession(sid)
            }
        } finally {
            [colorPath, mattePath, bluePath].forEach(p => magerie.fs.delete(p))
        }
    })

    // #419 V2t: a REAL Text texture is content-sized (glyph layout + padding) and
    // frequently ODD; the Alpha-ON bake made even/>=48 writers and the native
    // split-append REJECTED the size mismatch -> 0 frames -> "Render failed" for
    // every Text -> Video Render bake. Feed the ORIGINAL Text texture straight to the
    // native split-append (no manual even-clamp, exactly like useVideoRender now) and
    // it must succeed (crop the excess). This is the end-to-end payoff of the crop fix.
    test("a real (odd-sized) Text texture bakes via the native split-append (#419 V2t)", async () => {
        if (!magerie.gpu?.renderTextToTexture || !magerie.video.isAvailable()) return skip(missing("gpu", "video"))
        const rendered = magerie.gpu.renderTextToTexture("Hello", {
            fontSize: 63, weight: 700, color: { r: 1, g: 1, b: 1, a: 1 }, padding: 7,
        })
        expect(rendered).not.toBe(null)
        if (!rendered) return
        const sw = rendered.width, sh = rendered.height          // real content dims
        const ww = Math.max(48, sw & ~1), wh = Math.max(48, sh & ~1)   // the bake's writer
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-v2t-text")
        magerie.fs.mkdir(dir, true)
        const stamp = Date.now()
        const cPath = magerie.fs.join(dir, `tc-${stamp}.mp4`), mPath = magerie.fs.join(dir, `tm-${stamp}.mp4`)
        try {
            const cId = magerie.video.createFrameExport(cPath, ww, wh, FPS)
            const mId = magerie.video.createFrameExport(mPath, ww, wh, FPS)
            expect(!!cId && !!mId).toBe(true)
            if (cId && mId) {
                for (let f = 0; f < FRAMES; f++) {
                    // The ORIGINAL (uncropped) Text texture id - odd or not, it bakes.
                    expect(magerie.video.appendFrameExportSplit(cId, mId, rendered.textureId)).toBe(true)
                }
                let done: string | undefined
                magerie.video.finishFrameExport(cId, (p) => { done = p })
                magerie.video.finishFrameExport(mId, () => {})
                await settle("the colour export", () => done !== undefined)
                expect(done).toBeTruthy()
            }
        } finally {
            magerie.gpu.releaseTexture(rendered.textureId)
            ;[cPath, mPath].forEach(p => magerie.fs.delete(p))
        }
    })
})
