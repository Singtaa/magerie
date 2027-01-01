// Two-stream alpha PLAYBACK + EXPORT e2e - the format proof as pixels (#419 V2b
// leg 2). The bake (merged b5eb7e3c) splits premul RGBA into a straight-RGB
// COLOR stream + an alpha-as-grayscale LUMA-MATTE stream, both plain opaque
// H.264; OUR compositor reconstructs alpha from the matte's luma. This test
// CONSTRUCTS such a pair with the frame-export API (no UI bake available in a
// native test), composites the matted clip OVER a full-frame blue clip, and
// asserts the two-stream contract end to end:
//   - matte WHITE (left) -> overlay wins -> RED
//   - matte BLACK (right) -> underlying shows through -> BLUE (and NOT the
//     color stream's green right half, which an opaque composite would show)
//   - same descriptor WITHOUT mattePath -> opaque composite -> green right
//     half (pins "absent matte = unchanged path")
//   - the exported comp's thumbnail shows the same left/right split
//     (preview == export contract).
// Channel-adaptive (R_OFF/B_OFF) so it runs on BOTH platforms: Windows' manual
// compositor and Mac's custom AVVideoCompositing compositor (#419 V2b leg 3).

import React from "react"
import { skip, describe, test, expect, mountTestHarness, getElement, settle, wallSleep, missing, platform } from "./framework"
import { writeTestVideo } from "./test-helpers"
import { View, Image } from "../src/components"
import { isWindowsPlatform } from "../src/utils"

const W = 320
const H = 180
const FPS = 8
const FRAMES = 8   // 1.0s

// Readback channel order is a platform seam (#206): Windows swaps to RGBA,
// Mac returns raw BGRA. Adaptive offsets so un-gating for Mac later just works.
const R_OFF = isWindowsPlatform() ? 0 : 2
const B_OFF = isWindowsPlatform() ? 2 : 0

interface Px { red: number; green: number; blue: number }
function sampleAt(data: Uint8Array, width: number, x: number, y: number): Px {
    const i = (y * width + x) * 4
    return { red: data[i + R_OFF], green: data[i + 1], blue: data[i + B_OFF] }
}

// Thumbnail textures are RGBA8 on BOTH platforms (ThumbnailSync uploads via the
// renderer's CreateTextureFromRGBABytes -> MTLPixelFormatRGBA8Unorm on Mac; the
// Windows readback likewise yields RGBA). Session textures, by contrast, are
// BGRA8 on Mac (readbackTexture returns raw stored bytes), which is why the
// session samples above adapt R_OFF/B_OFF per platform. So read thumbnails with
// fixed RGBA offsets, not the session-calibrated ones.
function sampleThumb(data: Uint8Array, width: number, x: number, y: number): Px {
    const i = (y * width + x) * 4
    return { red: data[i], green: data[i + 1], blue: data[i + 2] }
}

/** Encode FRAMES identical frames of `rgba` to an H.264 file via the
 *  frame-export API. Returns the written path ("" = failure). */
const writeSolidVideo = (path: string, rgba: Uint8Array) =>
    writeTestVideo(path, rgba, { width: W, height: H, fps: FPS, frames: FRAMES })

/** Opaque RGBA frame: left half `left`, right half `right` ([r,g,b] each). */
function halfSplitFrame(left: [number, number, number], right: [number, number, number]): Uint8Array {
    const out = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const c = x < W / 2 ? left : right
            const i = (y * W + x) * 4
            out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = 255
        }
    }
    return out
}

interface MattePair { colorPath: string; mattePath: string; bluePath: string; dir: string }

async function buildPair(tag: string): Promise<MattePair | null> {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-matte-e2e")
    magerie.fs.mkdir(dir, true)
    const stamp = `${tag}-${Date.now()}`
    // Color: red left, GREEN right - the green half must be KILLED by the matte
    // (if it leaks through, the composite shows green where blue belongs).
    const colorPath = await writeSolidVideo(
        magerie.fs.join(dir, `color-${stamp}.mp4`), halfSplitFrame([255, 0, 0], [0, 255, 0]))
    // Matte: white left (opaque), black right (transparent).
    const mattePath = await writeSolidVideo(
        magerie.fs.join(dir, `matte-${stamp}.mp4`), halfSplitFrame([255, 255, 255], [0, 0, 0]))
    // Underlying full-frame blue clip.
    const blue = new Uint8Array(W * H * 4)
    for (let i = 0; i < blue.length; i += 4) { blue[i + 2] = 255; blue[i + 3] = 255 }
    const bluePath = await writeSolidVideo(magerie.fs.join(dir, `blue-${stamp}.mp4`), blue)
    if (!colorPath || !mattePath || !bluePath) return null
    return { colorPath, mattePath, bluePath, dir }
}

function compDescriptor(pair: MattePair, withMatte: boolean): string {
    const blueClip = {
        sourceRef: { path: pair.bluePath, guid: "blue", hasAudio: false },
        timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false,
    }
    const overlayClip = {
        sourceRef: withMatte
            ? { path: pair.colorPath, guid: "overlay", mattePath: pair.mattePath, hasAudio: false }
            : { path: pair.colorPath, guid: "overlay", hasAudio: false },
        timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false,
    }
    // tracks[0] = bottom, tracks[1] = top (top wins where opaque).
    return JSON.stringify({
        width: W, height: H, fps: FPS, duration: 1,
        tracks: [{ clips: [blueClip] }, { clips: [overlayClip] }],
    })
}

// Equivalence descriptor (#419 V2b leg 3, pin b): an OPAQUE (matte-free) two-track
// comp - full-frame blue under a red-left/green-right overlay - with an optional
// per-clip transform. `forceCustom` routes it through the custom compositor via the
// test-only __forceCustomCompositor flag; without it the stock AVFoundation path
// runs. Comparing the two pins semantic equivalence of the custom path.
function opaqueEquivDescriptor(
    pair: MattePair,
    opts: { forceCustom: boolean; opacity?: number; scale?: number },
): string {
    const blueClip = {
        sourceRef: { path: pair.bluePath, guid: "blue", hasAudio: false },
        timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false,
    }
    const transform: { opacity?: number; scale?: number } = {}
    if (opts.opacity !== undefined) transform.opacity = opts.opacity
    if (opts.scale !== undefined) transform.scale = opts.scale
    const overlayClip: Record<string, unknown> = {
        sourceRef: { path: pair.colorPath, guid: "overlay", hasAudio: false },   // NO matte
        timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false,
    }
    if (Object.keys(transform).length) overlayClip.transform = transform
    const desc: Record<string, unknown> = {
        width: W, height: H, fps: FPS, duration: 1,
        tracks: [{ clips: [blueClip] }, { clips: [overlayClip] }],
    }
    if (opts.forceCustom) desc.__forceCustomCompositor = true
    return JSON.stringify(desc)
}

// Sample left/right quarter points (far from the center seam - 4:2:0 chroma
// bleed spans ~1-2px) of a session frame at t=0.5.
async function sampleSession(descJson: string): Promise<{ left: Px; right: Px }> {
    const sid = magerie.video.createSession(descJson)
    if (!sid) throw new Error("createSession refused the descriptor")
    try {
        magerie.video.seek(sid, 0.5)
        let out: { left: Px; right: Px } | null = null
        await settle("a decoded frame at 0.5 s", () => {
            const s = magerie.video.getStatus(sid)
            if (!s || !s.textureId) return false
            const rb = magerie.gpu?.readbackTexture(s.textureId)
            if (!rb || rb.width !== W) return false
            const left = sampleAt(rb.data, rb.width, W / 4, H / 2)
            const right = sampleAt(rb.data, rb.width, 3 * W / 4, H / 2)
            // Wait for a real decoded frame: the left quarter must show content
            // (red overlay or at least the blue underneath), not the black init.
            if (left.red + left.green + left.blue < 40) return false
            out = { left, right }
            return true
        }, { budgetMs: 8000 })
        return out!
    } finally {
        magerie.video.destroySession(sid)
    }
}

describe("Two-stream alpha composite e2e (#419 V2b leg 2)", () => {
    test("matted clip over blue: matte white shows the overlay, matte black shows through; no matte = opaque (playback)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))

        const pair = await buildPair("play")
        expect(pair).not.toBe(null)
        if (!pair) return
        try {
            // WITH matte: left = RED (overlay wins), right = BLUE (blue clip
            // shows through), and NOT green (the color stream's right half was
            // killed by the matte's black).
            const matted = await sampleSession(compDescriptor(pair, true))
            expect(matted.left.red > 140).toBe(true)
            expect(matted.left.blue < 110).toBe(true)
            expect(matted.right.blue > 140).toBe(true)
            expect(matted.right.green < 110).toBe(true)

            // WITHOUT matte: the same color clip composites opaque - green right
            // half covers the blue (pins "absent mattePath = unchanged path").
            const opaque = await sampleSession(compDescriptor(pair, false))
            expect(opaque.right.green > 140).toBe(true)
            expect(opaque.right.blue < 110).toBe(true)
        } finally {
            [pair.colorPath, pair.mattePath, pair.bluePath].forEach(p => magerie.fs.delete(p))
        }
    })

    test("exported comp carries the same split: thumbnail shows red left / blue right (preview == export)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))

        const pair = await buildPair("export")
        expect(pair).not.toBe(null)
        if (!pair) return
        const outPath = magerie.fs.join(pair.dir, `comp-${Date.now()}.mp4`)
        try {
            let exported: string | undefined
            const job = magerie.video.exportComposition(
                compDescriptor(pair, true),
                JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }),
                outPath,
                () => {},
                (p) => { exported = p })
            expect(job !== 0).toBe(true)
            await settle("exported !== undefined", () => exported !== undefined, { budgetMs: 20000 })
            expect(exported && exported.length > 0).toBe(true)
            if (!exported) return

            let thumb: { textureId: string; width: number; height: number } | null | undefined
            magerie.video.thumbnail(exported, 0.5, W, (r) => { thumb = r })
            await settle("thumb !== undefined", () => thumb !== undefined, { budgetMs: 8000 })
            expect(thumb).not.toBe(null)
            if (!thumb) return
            try {
                const rb = magerie.gpu.readbackTexture(thumb.textureId)
                expect(rb).not.toBe(undefined)
                if (!rb) return
                expect(rb.width).toBe(W)
                const left = sampleThumb(rb.data, rb.width, W / 4, H / 2)
                const right = sampleThumb(rb.data, rb.width, 3 * W / 4, H / 2)
                expect(left.red > 140).toBe(true)
                expect(left.blue < 110).toBe(true)
                expect(right.blue > 140).toBe(true)
                expect(right.green < 110).toBe(true)
            } finally {
                magerie.gpu.releaseTexture(thumb.textureId)
            }
        } finally {
            [pair.colorPath, pair.mattePath, pair.bluePath, outPath].forEach(p => magerie.fs.delete(p))
        }
    })

    // #419 V2b leg 3, acceptance pin (b): the custom compositor must be a
    // semantic drop-in for the stock layer-instruction path on OPAQUE comps.
    // Force the custom path (__forceCustomCompositor) on matte-free comps and
    // assert the composited pixels match the stock path within tolerance across
    // top-wins, fit, opacity, and a user-scale transform. Both paths decode the
    // SAME source frames, so any difference is purely the compositor.
    test("forced custom path matches stock on an opaque multi-track comp (top-wins + fit + opacity + transform)", async () => {
        if (isWindowsPlatform()) return skip(platform("macos", "Windows has one compositor, no stock path to match"))
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))

        const pair = await buildPair("equiv")
        expect(pair).not.toBe(null)
        if (!pair) return
        const near = (a: number, b: number, tol = 18) => Math.abs(a - b) <= tol
        const bothSides = (
            stock: { left: Px; right: Px },
            custom: { left: Px; right: Px },
        ) => {
            for (const k of ["red", "green", "blue"] as const) {
                expect(near(stock.left[k], custom.left[k])).toBe(true)
                expect(near(stock.right[k], custom.right[k])).toBe(true)
            }
        }
        try {
            // (1) opaque top-wins (full-frame fit): left red / right green.
            const s1 = await sampleSession(opaqueEquivDescriptor(pair, { forceCustom: false }))
            const c1 = await sampleSession(opaqueEquivDescriptor(pair, { forceCustom: true }))
            bothSides(s1, c1)
            expect(c1.right.green > 140).toBe(true)   // sanity: it really composited top-wins
            expect(c1.left.red > 140).toBe(true)

            // (2) opacity 0.5: overlay half-blends with the blue underneath.
            const s2 = await sampleSession(opaqueEquivDescriptor(pair, { forceCustom: false, opacity: 0.5 }))
            const c2 = await sampleSession(opaqueEquivDescriptor(pair, { forceCustom: true, opacity: 0.5 }))
            bothSides(s2, c2)
            expect(c2.left.blue > 60).toBe(true)      // sanity: blue bleeds through the 50% overlay

            // (3) user scale 2x about the render center: quarter points sample the
            // solid red/green interior (far from the seam), still top-wins.
            const s3 = await sampleSession(opaqueEquivDescriptor(pair, { forceCustom: false, scale: 2 }))
            const c3 = await sampleSession(opaqueEquivDescriptor(pair, { forceCustom: true, scale: 2 }))
            bothSides(s3, c3)
        } finally {
            [pair.colorPath, pair.mattePath, pair.bluePath].forEach(p => magerie.fs.delete(p))
        }
    })

    // #419 V2n: the in-node Video Render PREVIEW flags its session with
    // __previewTransparent so the custom compositor clears TRANSPARENT (alpha
    // survives to the checkerboard behind the preview Image). Timeline monitors +
    // export omit the flag and keep opaque black. Pin: where the matte is BLACK
    // (transparent), the preview session's alpha is ~0; without the flag it is
    // opaque black (alpha ~255).
    test("__previewTransparent clears the composite transparent where the matte is dark; without it, opaque black", async () => {
        // Runs on BOTH platforms: Mac's custom AVVideoCompositing clear + the
        // Windows manual compositor's clear both honor the flag (#419 V2n).
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))

        const pair = await buildPair("preview")
        expect(pair).not.toBe(null)
        if (!pair) return

        // Single matted clip (the baked video), no bottom track - exactly what the
        // Video Render preview plays.
        const desc = (transparent: boolean): string => {
            const clip = { sourceRef: { path: pair.colorPath, guid: "ov", mattePath: pair.mattePath, hasAudio: false }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false }
            const d: Record<string, unknown> = { width: W, height: H, fps: FPS, duration: 1, tracks: [{ clips: [clip] }] }
            if (transparent) d.__previewTransparent = true
            return JSON.stringify(d)
        }
        // Read the RIGHT quarter (matte BLACK) alpha (byte 3) once a real frame
        // decoded (the LEFT quarter carries the red overlay).
        const rightAlpha = async (descJson: string): Promise<number> => {
            const sid = magerie.video.createSession(descJson)
            if (!sid) throw new Error("createSession refused the descriptor")
            try {
                magerie.video.seek(sid, 0.5)
                let alpha = -1
                await settle("the decoded overlay", () => {
                    const s = magerie.video.getStatus(sid)
                    if (!s || !s.textureId) return false
                    const rb = magerie.gpu?.readbackTexture(s.textureId)
                    if (!rb || rb.width !== W) return false
                    const left = sampleAt(rb.data, rb.width, W / 4, H / 2)
                    if (left.red < 140) return false   // wait for the decoded overlay (red left)
                    alpha = rb.data[(H / 2 * rb.width + 3 * W / 4) * 4 + 3]   // right quarter alpha
                    return true
                }, { budgetMs: 8000 })
                return alpha
            } finally {
                magerie.video.destroySession(sid)
            }
        }
        try {
            const transparentAlpha = await rightAlpha(desc(true))
            const opaqueAlpha = await rightAlpha(desc(false))
            expect(transparentAlpha < 40).toBe(true)     // preview: matte-dark region is TRANSPARENT (checker shows)
            expect(opaqueAlpha > 210).toBe(true)         // monitor/export default: opaque black (honest)
        } finally {
            [pair.colorPath, pair.mattePath, pair.bluePath].forEach(p => magerie.fs.delete(p))
        }
    })

    // #419 V2r: the v2n pin proves the SESSION texture carries alpha; this one covers
    // the next link - session texture -> SCREEN. Render the preview session over a
    // checkerboard (exactly VideoRenderNode's preview: contain, checker behind) and
    // read the on-screen pixel where the matte is DARK: the checker must read through,
    // not black / the color stream / a washed opaque. This is the regression guard
    // that the Mac session->screen chain is NOT where alpha dies (the real user report
    // was perception - a raster-relative checker cell collapsing to ~6 screen px under
    // fine noise-alpha, fixed by sizing cells in PREVIEW pixels).
    test("preview session alpha reaches the SCREEN as checkerboard where the matte is dark (#419 V2r)", async () => {
        if (isWindowsPlatform()) return skip(platform("macos", "pins the Mac session-to-screen alpha chain"))
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))

        const pair = await buildPair("screen")
        expect(pair).not.toBe(null)
        if (!pair) return

        const clip = { sourceRef: { path: pair.colorPath, guid: "ov", mattePath: pair.mattePath, hasAudio: false }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false }
        const descJson = JSON.stringify({ width: W, height: H, fps: FPS, duration: 1, __previewTransparent: true, tracks: [{ clips: [clip] }] })
        const sid = magerie.video.createSession(descJson)
        expect(sid).toBeTruthy()
        if (!sid) return
        try {
            magerie.video.seek(sid, 0.5)
            let texId = ""
            await settle("the decoded overlay", () => {
                const s = magerie.video.getStatus(sid)
                if (!s || !s.textureId) return false
                const rb = magerie.gpu?.readbackTexture(s.textureId)
                if (!rb || rb.width !== W) return false
                if (sampleAt(rb.data, rb.width, W / 4, H / 2).red < 140) return false   // decoded (red left)
                texId = s.textureId
                return true
            }, { budgetMs: 8000 })

            // Mirror VideoRenderNode's preview: a SQUARE preview, the session
            // texture over the checker its Image draws, resizeMode="contain".
            const csz = magerie.gpu.getTextureSize(texId)
            expect(csz).toBeTruthy()
            if (!csz) return
            const cell = Math.max(2, Math.round(Math.max(csz.width, csz.height) / 8))
            // (No setWindowSize - the default fits the 100x100 wrap, and shrinking it
            // would leak to later drag tests whose hit-test coords assume the default.)
            mountTestHarness(
                <View testID="v2r-wrap" style={{ position: "absolute", left: 20, top: 40, width: 100, height: 100 }}>
                    <Image testID="v2r-sess" textureId={texId} transparencyChecker={{ cellSize: cell }} resizeMode="contain" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
                </View>
            )
            magerie.forceRender()
            const rect = getElement("v2r-sess").getScreenRect()
            // 16:9 video contained in a 100x100 square -> full width, vertically
            // centered. y=0.5 lands in the video band; x=0.25 / 0.75 = left / right.
            const lp = magerie.readPixel(Math.round(rect.x + rect.width * 0.25), Math.round(rect.y + rect.height * 0.5))   // matte-WHITE: overlay red
            const rp = magerie.readPixel(Math.round(rect.x + rect.width * 0.75), Math.round(rect.y + rect.height * 0.5))   // matte-DARK: checker through
            expect(!!lp && !!rp).toBe(true)
            if (!lp || !rp) return
            expect(lp.r > 150 && lp.g < 100).toBe(true)   // left = opaque red overlay (hard-alpha smoke: crisp)
            // Right (transparent) reads the checker gray: near-neutral, NOT the color
            // stream's green, NOT pure black (which would mean the alpha was dropped).
            expect(Math.abs(rp.r - rp.g) < 40 && Math.abs(rp.g - rp.b) < 40).toBe(true)
            expect(rp.g > rp.r + 40).toBe(false)          // no green leak from the color stream
            expect(rp.r + rp.g + rp.b > 60).toBe(true)    // not opaque black
        } finally {
            magerie.video.destroySession(sid)
            ;[pair.colorPath, pair.mattePath, pair.bluePath].forEach(p => magerie.fs.delete(p))
        }
    })

    // #419 V2t: a Text node's texture is content-sized (glyph layout + padding) and
    // frequently ODD, but the bake creates even/>=48 writers. The native append used
    // to REJECT any size mismatch (tw != fx.w -> false) -> 0 frames -> "Render failed"
    // for every Text -> Video Render bake. The append is now size-tolerant: it crops
    // the excess row/col and zero-pads a deficit. Both the split (alpha) and opaque
    // appends must succeed for an odd source, and the output probes at the even writer.
    test("rotated clip edges are ANTI-ALIASED through the custom compositor (#419 V3a)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // A rotated opaque clip over black: the quad's diagonal boundary must show
        // INTERMEDIATE coverage pixels. The pre-V3a shader's binary in/out cutoff
        // produced a hard 0->full step (the user-reported jaggedness); coverage AA
        // ramps alpha across ~1 output pixel, so a scanline crossing the edge now
        // contains mid-range values.
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-matte-e2e")
        magerie.fs.mkdir(dir, true)
        const color = await writeSolidVideo(magerie.fs.join(dir, "aa-rot.mp4"),
            halfSplitFrame([200, 40, 40], [200, 40, 40]))   // uniform bright red
        const desc = {
            schemaVersion: 2, width: W, height: H, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path: color }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1,
                fit: "source", transform: { scale: 0.6, rotation: 25 } }] }],
        } as Record<string, unknown>
        const sid = magerie.video.createSession(JSON.stringify(desc))
        expect(sid.length > 0).toBe(true)
        try {
            magerie.video.seek(sid, 0.5)
            let midCount = -1
            await settle("a composited frame", () => {
                const st = magerie.video.getStatus(sid)
                if (!st || !st.textureId) return false
                const rb = magerie.gpu.readbackTexture(st.textureId)
                if (!rb || rb.width !== W) return false
                // Coverage AA ramps over ~1 output pixel per edge crossing, so a
                // single scanline may catch 0-1 mid pixels (an 85%-coverage pixel
                // reads as interior). Walk FIVE scanlines: collectively the rotated
                // edge yields several mid-range pixels; the old binary cutoff
                // yields ZERO on every line by construction.
                let interior = 0, mids = 0
                for (const fy of [0.3, 0.4, 0.5, 0.6, 0.7]) {
                    const y = Math.floor(rb.height * fy)
                    for (let x = 0; x < rb.width; x++) {
                        const r = rb.data[(y * rb.width + x) * 4 + R_OFF]   // channel-adaptive: RGBA on Windows, raw BGRA on Mac
                        if (r > 175) interior++
                        else if (r > 25 && r <= 175) mids++
                    }
                }
                if (interior < 10) return false   // frame not decoded/composited yet
                midCount = mids
                return true
            }, { budgetMs: 8000 })
            // 5 scanlines x 2 crossings each: coverage AA yields several mids in
            // aggregate; the old hard cutoff yields exactly 0.
            expect(midCount >= 3).toBe(true)
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("odd-sized source bakes: split + opaque appends succeed (crop/pad), output probes at the even writer dims (#419 V2t)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const SW = 101, SH = 63                                     // ODD content-sized source (Text-shaped)
        const WW = Math.max(48, SW & ~1), WH = Math.max(48, SH & ~1)   // even/>=48 writer = 100x62
        const d = new Uint8Array(SW * SH * 4)
        for (let i = 0; i < SW * SH; i++) { d[i * 4] = 200; d[i * 4 + 1] = 120; d[i * 4 + 2] = 60; d[i * 4 + 3] = 170 }
        const srcTex = magerie.gpu.createTextureFromRGBA(d, SW, SH)
        expect(srcTex).toBeTruthy()
        if (!srcTex) return
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-v2t")
        magerie.fs.mkdir(dir, true)
        const stamp = Date.now()
        const cPath = magerie.fs.join(dir, `c-${stamp}.mp4`), mPath = magerie.fs.join(dir, `m-${stamp}.mp4`), oPath = magerie.fs.join(dir, `o-${stamp}.mp4`)
        const probe = (p: string) => new Promise<{ width: number; height: number } | null>((res) => magerie.video.probe(p, (i) => res(i as never)))
        try {
            // SPLIT (alpha) path - was FALSE every frame before V2t.
            const cId = magerie.video.createFrameExport(cPath, WW, WH, FPS)
            const mId = magerie.video.createFrameExport(mPath, WW, WH, FPS)
            expect(!!cId && !!mId).toBe(true)
            if (cId && mId) {
                for (let f = 0; f < FRAMES; f++) expect(magerie.video.appendFrameExportSplit(cId, mId, srcTex)).toBe(true)
                let cDone: string | undefined
                magerie.video.finishFrameExport(cId, (p) => { cDone = p })
                magerie.video.finishFrameExport(mId, () => {})
                await settle("the colour export", () => cDone !== undefined, { budgetMs: 8000 })
                expect(cDone).toBeTruthy()
                const info = cDone ? await probe(cDone) : null
                expect(info?.width).toBe(WW)
                expect(info?.height).toBe(WH)
            }
            // OPAQUE path - same odd-source tolerance.
            const oId = magerie.video.createFrameExport(oPath, WW, WH, FPS)
            expect(!!oId).toBe(true)
            if (oId) {
                for (let f = 0; f < FRAMES; f++) expect(magerie.video.appendFrameExport(oId, srcTex)).toBe(true)
                let oDone: string | undefined
                magerie.video.finishFrameExport(oId, (p) => { oDone = p })
                await settle("the opaque export", () => oDone !== undefined, { budgetMs: 8000 })
                const info = oDone ? await probe(oDone) : null
                expect(info?.width).toBe(WW)
                expect(info?.height).toBe(WH)
            }
        } finally {
            magerie.gpu.releaseTexture(srcTex)
            ;[cPath, mPath, oPath].forEach(p => magerie.fs.delete(p))
        }
    })
})
