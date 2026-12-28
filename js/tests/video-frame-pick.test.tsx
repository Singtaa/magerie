// Which source frame a time shows, on every platform (#687).
//
// A frame is on screen from its own timestamp until the next frame's: at a time
// t between two source frames the engine shows the EARLIER one (at-or-before t).
// That is the container's timing, the Mac's preview and scrubbing rule
// (AVPlayer's display rule, kept by the reader that replaced it),
// AVVideoComposition's source-frame rule (Mac export), and the usual NLE
// convention. Windows used to show the frame AFTER t (its decoder kept
// the first frame with pts >= t), so a paused preview, a scrub, a Monitor still
// and an export could be one frame apart between the platforms at the same
// playhead: one frame of motion, or the wrong side of a cut. And at the
// composition's end Windows composed past the clip and showed black where the
// Mac holds the last frame.
//
// The clip's frame i is a white band at x = 8 * i on black, so a frame names
// itself by position (a band's position survives H.264, a colour level does
// not exactly). 10 fps, 20 frames: frame i covers [i/10, (i+1)/10).

import { describe, test, expect, skip, advanceFrames, settle, wallSleep, missing } from "./framework"
import type { VideoCompositionDesc } from "../src/video"

const FPS = 10
const FRAMES = 20                 // 2 s
const BAND = 8
const W = BAND * FRAMES
const H = 48
const G_OFF = 1                   // the band is white: any colour byte reads it (BGRA on Mac, RGBA on Windows)
const BLACK = -1

let clipPromise: Promise<string> | null = null
function bandClip(): Promise<string> {
    if (clipPromise) return clipPromise
    clipPromise = (async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-frame-pick")
        magerie.fs.mkdir(dir, true)
        const path = magerie.fs.join(dir, `bands-${Date.now()}.mp4`)
        const id = magerie.video.createFrameExport(path, W, H, FPS)
        if (!id) throw new Error("frame pick: the frame exporter would not start")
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
            if (!ok) { magerie.video.cancelFrameExport(id); throw new Error(`frame pick: frame ${i} refused`) }
        }
        let done: string | undefined
        magerie.video.finishFrameExport(id, p => { done = p })
        await settle("the frame-pick clip export", () => done !== undefined, { budgetMs: 30000 })
        if (!done) throw new Error("frame pick: the export wrote nothing")
        return done
    })()
    return clipPromise
}

function descriptor(path: string, fps = FPS): string {
    const desc: VideoCompositionDesc = {
        width: W, height: H, fps, duration: FRAMES / FPS,
        tracks: [{ clips: [{ sourceRef: { path, guid: "g-frame-pick" }, timelineStart: 0, duration: FRAMES / FPS, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

/** The frame a texture shows: the brightest band-wide bin on the middle row,
 *  or BLACK when no bin is lit. */
function frameInTexture(textureId: string): number | null {
    const rb = magerie.gpu?.readbackTexture(textureId)
    if (!rb || rb.width !== W) return null
    let best = -1, bestSum = -1
    for (let bin = 0; bin < FRAMES; bin++) {
        let sum = 0
        for (let x = bin * BAND + 2; x < (bin + 1) * BAND - 2; x++) sum += rb.data[(H / 2 * rb.width + x) * 4 + G_OFF]
        if (sum > bestSum) { bestSum = sum; best = bin }
    }
    return bestSum < 255 ? BLACK : best
}

/** Paused seeks through `path` on one fresh session, in order: the frame
 *  each one shows once it has composed and holds still. */
async function seeksShow(path: number[]): Promise<number[]> {
    const clip = await bandClip()
    const sid = magerie.video.createSession(descriptor(clip))
    if (!sid) throw new Error("frame pick: session refused")
    const out: number[] = []
    try {
        for (const t of path) {
            const before = magerie.video.getStatus(sid)?.composeCount ?? -1
            magerie.video.seek(sid, t)
            let prev: number | null = null
            let got: number | null = null
            await settle(`a settled frame at t=${t}`, () => {
                advanceFrames(2)
                const st = magerie.video.getStatus(sid)
                if (!st || !st.textureId || Math.abs(st.time - t) > 1e-3) return false
                if ((st.composeCount ?? 0) <= before) return false
                const f = frameInTexture(st.textureId)
                if (f !== null && f === prev) { got = f; return true }
                prev = f
                return false
            })
            if (got === null) throw new Error(`frame pick: no settled frame at t=${t}`)
            out.push(got)
        }
    } finally {
        magerie.video.destroySession(sid)
    }
    return out
}

function playable(): boolean {
    return magerie.video.capabilities().playback && !!magerie.gpu
}

describe("#687: a time between two source frames shows the earlier one, on every platform", () => {
    test("paused seeks stepping forward through mid-frame times", async () => {
        if (!playable()) return skip(missing("video-playback"))
        // 0.05 sits in frame 0's interval, 0.45 in frame 4's, 1.25 in 12's, ...
        expect(await seeksShow([0, 0.05, 0.45, 1.25, 1.35, 1.95])).toEqual([0, 0, 4, 12, 13, 19])
    })

    test("a long jump, and a seek backwards, land the same frames", async () => {
        if (!playable()) return skip(missing("video-playback"))
        // 0 -> 1.25 is a > 1 s jump (the decoder repositions); 1.35 -> 0.45 goes back.
        expect(await seeksShow([0, 1.25, 1.35, 0.45])).toEqual([0, 12, 13, 4])
    })

    test("a frame boundary shows the frame that starts there", async () => {
        if (!playable()) return skip(missing("video-playback"))
        expect(await seeksShow([0, 0.4, 1.2, 1.3])).toEqual([0, 4, 12, 13])
    })

    test("the composition's end shows the last frame, not black", async () => {
        if (!playable()) return skip(missing("video-playback"))
        expect(await seeksShow([0, FRAMES / FPS])).toEqual([0, FRAMES - 1])
    })

    test("an 8 fps export of the 10 fps clip takes, for output frame k, the source frame at or before k/8", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("video-export"))
        const clip = await bandClip()
        const OUT_FPS = 8
        const outPath = magerie.fs.join(magerie.fs.tempDir, "magerie-frame-pick", `export-${Date.now()}.mp4`)
        let written: string | undefined
        const job = magerie.video.exportComposition(descriptor(clip, OUT_FPS),
            JSON.stringify({ container: "mp4", codec: "h264", quality: "high" }), outPath, () => {}, (p) => { written = p })
        expect(job > 0).toBe(true)
        await settle("written !== undefined", () => written !== undefined, { budgetMs: 60000 })
        expect(written).toBe(outPath)

        const reader = magerie.video.createFrameReader(outPath, 0)
        expect(reader !== "").toBe(true)
        const got: number[] = []
        try {
            const outFrames = (FRAMES / FPS) * OUT_FPS
            for (let k = 0; k < outFrames; k++) {
                // The reader returns the frame showing at its time (#766 P2-2);
                // asking just inside output frame k's slot returns frame k.
                const res = await new Promise<{ textureId: string } | null>(r => magerie.video.readFrameUpTo(reader, k / OUT_FPS + 0.01, r))
                if (!res) throw new Error(`frame pick: export frame ${k} unreadable`)
                got.push(frameInTexture(res.textureId) ?? BLACK)
                magerie.gpu.releaseTexture(res.textureId)
            }
        } finally {
            magerie.video.closeFrameReader(reader)
        }
        // Output frame k is at t = k/8 = 1.25k source frames: floor, not ceil.
        // 0, 1, 2, 3, 5, 6, ... (at-or-after would read 0, 2, 3, 4, 5, 7, ...).
        expect(got).toEqual(got.map((_, k) => Math.floor(k * FPS / OUT_FPS + 1e-9)))
    })
})
