// magerie.video.setPlaybackClockMs: a playback session driven by a host clock
// instead of real time (core/video/IVideoEngine.h, PlaybackClockOverrideMs).
//
// The demo recorder renders on a virtual clock at whatever pace the machine
// manages, and a Video Monitor playing in a take free-ran on real time: ahead
// of the shot by however slowly frames rendered, a different speed each take.
// Same class as the caret (#675) and animation clocks.
//
// Every claim is pinned on PIXELS as well as status.time: the clip's frame i
// is a white band at x = 8 * i on black, so the frame in the session texture
// names itself (a status that moved while the texture did not would pass a
// time-only check). The index is POSITIONAL because a colour level does not
// survive H.264's YUV round trip exactly (a red ramp read back 1-2 frames low
// at the top end); a band's position does.
//
// WHICH frame a time shows is the engine's call, not the clock's. Both
// engines show the frame at-or-before t and hold the last frame at the end
// (#687, pinned in video-frame-pick.test.tsx; before it Windows showed the
// frame after t and black at the end). So a landed frame is compared with an
// ORACLE, not a hardcoded index: the frame a PAUSED SEEK to the same time
// shows with the override OFF, the production scrub path on the same engine.
// "Playing on the clock at t shows what scrubbing to t shows" is the seam's
// contract everywhere; a wrong ComputeTime or end handling breaks it, an
// engine's own frame choice does not. The oracle scrubs through the SAME
// times the clock session composed, in order: Windows' decoder repositions
// on a jump of more than 1 s and reads forward otherwise, so there the
// history, not just t, can decide the frame.

import { describe, test, expect, skip, advanceFrames, wallSleep, settle, missing } from "./framework"
import type { VideoCompositionDesc } from "../src/video"

const FPS = 10
const FRAMES = 20                 // 2 s
const BAND = 8                    // frame i = a white band at x in [8i, 8i + 8); a clip is BAND * frames wide
const H = 48
// Session textures are BGRA on Mac and RGBA on Windows; the band is white, so
// any colour byte reads it. Green sits at 1 on both.
const G_OFF = 1

async function pollUntil(check: () => boolean, timeoutMs = 20000): Promise<boolean> {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        if (check()) return true
        await wallSleep(10)
    }
    return check()
}

/** A clip of `frames` frames at `fps` whose frame i is a white band at
 *  x = 8 * i (width 8 * frames). Written once per run per shape. */
const clipCache = new Map<string, Promise<string>>()
function bandClip(fps: number, frames: number): Promise<string> {
    const key = `${fps}x${frames}`
    const hit = clipCache.get(key)
    if (hit) return hit
    const run = (async () => {
        const w = BAND * frames
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-playback-clock")
        magerie.fs.mkdir(dir, true)
        const path = magerie.fs.join(dir, `frames-${key}-${Date.now()}.mp4`)
        const id = magerie.video.createFrameExport(path, w, H, fps)
        if (!id) throw new Error("playback clock: the frame exporter would not start")
        for (let i = 0; i < frames; i++) {
            const rgba = new Uint8Array(w * H * 4)
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < w; x++) {
                    const o = (y * w + x) * 4
                    const v = x >= BAND * i && x < BAND * (i + 1) ? 255 : 0
                    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255
                }
            }
            const tex = magerie.gpu!.createTextureFromRGBA(rgba, w, H)
            const ok = magerie.video.appendFrameExport(id, tex)
            magerie.gpu!.releaseTexture(tex)
            if (!ok) { magerie.video.cancelFrameExport(id); throw new Error(`playback clock: frame ${i} refused`) }
        }
        let done: string | undefined
        magerie.video.finishFrameExport(id, p => { done = p })
        await settle("the playback clock clip export", () => done !== undefined, { budgetMs: 30000 })
        if (!done) throw new Error("playback clock: the export wrote nothing")
        return done
    })()
    clipCache.set(key, run)
    return run
}
const frameClip = () => bandClip(FPS, FRAMES)

function descriptor(path: string, fps = FPS, frames = FRAMES): string {
    const desc: VideoCompositionDesc = {
        width: BAND * frames, height: H, fps, duration: frames / fps,
        tracks: [{ clips: [{ sourceRef: { path, guid: "g-clock" }, timelineStart: 0, duration: frames / fps, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

/** Wait for the frame for the current clock to land, then name it (frameIn). */
async function landedFrame(sid: string, frames = FRAMES, timeoutMs = 20000): Promise<number> {
    let frame: number | null = null
    await settle("the frame for the clock", () => {
        advanceFrames(2)   // pump App::Update -> the engine's Tick
        const s = magerie.video.getStatus(sid)
        if (!s || s.clockPending) return false
        frame = frameIn(sid, frames)
        return frame !== null
    }, { budgetMs: timeoutMs, diagnose: () => `clockPending=${magerie.video.getStatus(sid)?.clockPending}` })
    return frame!
}

/** Name the frame in a session texture by where its band is: the brightest
 *  BAND-wide column bin on the middle row. A frame with no band at all (the
 *  row is black) is BLACK (-1), never "frame 0": the two read the same by
 *  argmax, and on Windows' end frame that ambiguity cost a round trip. */
const BLACK = -1
function frameIn(sid: string, frames = FRAMES): number | null {
    const s = magerie.video.getStatus(sid)
    if (!s || !s.textureId) return null
    const rb = magerie.gpu?.readbackTexture(s.textureId)
    if (!rb || rb.width !== BAND * frames) return null
    let best = -1, bestSum = -1
    for (let bin = 0; bin < frames; bin++) {
        let sum = 0
        for (let x = bin * BAND + 2; x < (bin + 1) * BAND - 2; x++) sum += rb.data[(H / 2 * rb.width + x) * 4 + G_OFF]
        if (sum > bestSum) { bestSum = sum; best = bin }
    }
    // A band bin sums to ~4 x 255; anything under a quarter of that is black.
    return bestSum < 255 ? BLACK : best
}

/** The oracle: what PAUSED SEEKS through `path`, in order, show with the
 *  override OFF, on a fresh session: the frame at each step. Cached per path.
 *  Computed before a test sets the clock (withClockSession awaits it). */
const oracleCache = new Map<string, Promise<number[]>>()
function scrubPath(path: number[]): Promise<number[]> {
    const key = path.join(",")
    const hit = oracleCache.get(key)
    if (hit) return hit
    const run = (async () => {
        const clip = await frameClip()
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(descriptor(clip))
        if (!sid) throw new Error("playback clock: oracle session refused")
        const out: number[] = []
        try {
            for (const t of path) {
                const before = magerie.video.getStatus(sid)?.composeCount ?? -1
                magerie.video.seek(sid, t)
                let prev: number | null = null
                let got: number | null = null
                await settle(`the oracle at t=${t} on [${key}]`, () => {
                    advanceFrames(2)
                    const st = magerie.video.getStatus(sid)
                    if (!st || Math.abs(st.time - t) > 1e-3) return false
                    if ((st.composeCount ?? 0) <= before) return false
                    const f = frameIn(sid)
                    if (f !== null && f === prev) { got = f; return true }
                    prev = f
                    return false
                }, { budgetMs: 20000 })
                out.push(got!)
            }
        } finally {
            magerie.video.destroySession(sid)
        }
        return out
    })()
    oracleCache.set(key, run)
    return run
}

/** What a scrub through `path` shows at its LAST step. */
async function scrubShows(...path: number[]): Promise<number> {
    const frames = await scrubPath(path)
    return frames[frames.length - 1]
}

/** Every path the tests below compare against, computed with the override
 *  OFF before any of them sets the clock. */
const ORACLE_PATHS: number[][] = [
    [0], [0, 1.2], [0, 1.2, 1.6], [0, 0.4], [0, 0.4, 1.4], [0, FRAMES / FPS], [0, 0.5],
    [0, 0.4, 0.5, 1.2, 1.4, 1.6],
]
async function oracle(): Promise<void> {
    for (const path of ORACLE_PATHS) await scrubPath(path)
}

function timeOf(sid: string): number {
    return magerie.video.getStatus(sid)?.time ?? -1
}

/** Open a session on the clip with the clock at `startMs`; always cleaned up. */
async function withClockSession(startMs: number, body: (sid: string) => Promise<void>): Promise<void> {
    const path = await frameClip()
    await oracle()
    expect(magerie.video.setPlaybackClockMs(startMs)).toBe(true)
    const sid = magerie.video.createSession(descriptor(path))
    try {
        expect(sid.length > 0).toBe(true)
        await body(sid)
    } finally {
        magerie.video.destroySession(sid)
        magerie.video.setPlaybackClockMs(null)
    }
}

// #687 measurement, not a pin: what a PAUSED SEEK to the composition's end
// shows on this engine (the last frame on both since the #687 fix; Windows
// showed black before it). Logged, so a plain suite run records it on each
// platform; it asserts only that the read happened. The pin is in
// video-frame-pick.test.tsx.
describe("#687: the frame at t = duration", () => {
    test("a paused seek to the end, and to 1.6 s by two histories (logged per platform)", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        await oracle()
        const name = (f: number) => (f === BLACK ? "BLACK" : `frame ${f}`)
        const end = await scrubShows(0, FRAMES / FPS)
        const jumped = await scrubShows(0, 1.2, 1.6)
        const stepped = await scrubShows(0, 0.4, 0.5, 1.2, 1.4, 1.6)
        expect(stepped === BLACK).toBe(false)  // liveness: the reader sees bands
        console.log(`[#687] ${magerie.platform}: paused seek to t = duration (${FRAMES / FPS} s, frames 0..${FRAMES - 1}) shows ${name(end)}`)
        console.log(`[#687] ${magerie.platform}: t = 1.6 s shows ${name(jumped)} after 0 -> 1.2 -> 1.6 (a >1 s jump first), ${name(stepped)} stepping 0 -> 0.4 -> 0.5 -> 1.2 -> 1.4 -> 1.6`)
        expect(end === BLACK || (end >= 0 && end < FRAMES)).toBe(true)
    })
})

describe("video playback clock override", () => {
    test("a playing session on the clock does not move with the wall", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        await withClockSession(0, async sid => {
            magerie.video.play(sid)
            // Liveness: it IS playing, so a still time is the clock holding it.
            advanceFrames(2)
            expect(magerie.video.getStatus(sid)?.playing).toBe(true)
            await wallSleep(600)
            advanceFrames(4)
            expect(timeOf(sid)).toBe(0)
            expect(await landedFrame(sid)).toBe(await scrubShows(0))
        })
    })

    test("advancing the clock lands exactly that frame", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        await withClockSession(0, async sid => {
            magerie.video.play(sid)
            advanceFrames(2)
            // Liveness: the clip really moves between these times, so an
            // equal frame is the clock landing, not a stuck texture.
            expect(await scrubShows(0, 1.2)).not.toBe(await scrubShows(0))
            expect(await scrubShows(0, 1.2, 1.6)).not.toBe(await scrubShows(0, 1.2))
            magerie.video.setPlaybackClockMs(1200)
            expect(Math.abs(timeOf(sid) - 1.2) < 1e-6).toBe(true)
            expect(await landedFrame(sid)).toBe(await scrubShows(0, 1.2))
            magerie.video.setPlaybackClockMs(1600)
            // The engine-wide flag the recorder settles on sees it too: the
            // new frame cannot have landed before a Tick has run.
            expect(magerie.video.anyClockPending()).toBe(true)
            expect(await landedFrame(sid)).toBe(await scrubShows(0, 1.2, 1.6))
            expect(magerie.video.anyClockPending()).toBe(false)
        })
    })

    test("pause freezes the clock's position; seek re-anchors it", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        await withClockSession(1000, async sid => {
            magerie.video.play(sid)
            advanceFrames(2)
            magerie.video.setPlaybackClockMs(1400)          // +0.4 s
            expect(await landedFrame(sid)).toBe(await scrubShows(0, 0.4))
            magerie.video.pause(sid)
            magerie.video.setPlaybackClockMs(1900)
            advanceFrames(2)
            expect(Math.abs(timeOf(sid) - 0.4) < 1e-6).toBe(true)
            expect(await landedFrame(sid)).toBe(await scrubShows(0, 0.4))
            magerie.video.seek(sid, 1.1)
            magerie.video.play(sid)
            magerie.video.setPlaybackClockMs(2200)          // +0.3 s from the seek
            expect(Math.abs(timeOf(sid) - 1.4) < 1e-6).toBe(true)
            expect(await landedFrame(sid)).toBe(await scrubShows(0, 0.4, 1.4))
        })
    })

    test("a non-looping session stops at the end, on the last frame", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        await withClockSession(0, async sid => {
            magerie.video.play(sid)
            advanceFrames(2)
            magerie.video.setPlaybackClockMs(5000)
            advanceFrames(2)
            expect(Math.abs(timeOf(sid) - FRAMES / FPS) < 1e-6).toBe(true)
            // Windows flips `playing` in Tick and Mac as soon as the time is
            // read, so poll the engine through a few Ticks rather than
            // asserting one frame's state.
            await settle("playback to stop at the end", () => {
                advanceFrames(1)
                return magerie.video.getStatus(sid)?.playing === false
            }, { budgetMs: 5000 })
            expect(await landedFrame(sid)).toBe(await scrubShows(0, FRAMES / FPS))
        })
    })

    test("null hands the session back to real time without a jump", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        await withClockSession(0, async sid => {
            magerie.video.play(sid)
            advanceFrames(2)
            magerie.video.setPlaybackClockMs(500)
            expect(await landedFrame(sid)).toBe(await scrubShows(0, 0.5))
            magerie.video.setPlaybackClockMs(null)
            advanceFrames(2)
            // No jump: it resumes from 0.5, not from 0 or from the wall.
            const resumed = timeOf(sid)
            expect(resumed >= 0.5 && resumed < 0.8).toBe(true)
            // And real time moves it again.
            await wallSleep(500)
            advanceFrames(4)
            expect(timeOf(sid) > resumed + 0.2).toBe(true)
        })
    })

    test("a session already playing on real time is taken over without a jump", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = await frameClip()
        const sid = magerie.video.createSession(descriptor(path))
        // Each step names what it measured, so a red says which claim broke.
        const status = () => {
            const s = magerie.video.getStatus(sid)
            return s ? `time ${s.time.toFixed(3)} s, ${s.playing ? "playing" : "stopped"}` : "no status"
        }
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.play(sid)
            // Until real time moves it (#1112): a fresh session first opens
            // its item, under 20 ms alone and up to 1.3 s beside three fulls,
            // so a fixed 300 ms of real play read 0 s on a busy Mac. The
            // claim is the takeover's, not how soon real play starts.
            const sleptFrom = Date.now()
            let before = 0
            while (Date.now() - sleptFrom < 5000) {
                await wallSleep(25)
                advanceFrames(2)
                before = timeOf(sid)
                if (before > 0) break
            }
            const slept = Date.now() - sleptFrom
            const atBefore = `${status()} after ${slept} ms of real play`
            // Liveness: real time moved it.
            expect(before > 0 ? "moved" : `real time did not move it: ${atBefore}`).toBe("moved")
            magerie.video.setPlaybackClockMs(10_000)
            advanceFrames(2)
            const taken = timeOf(sid)
            expect(taken >= before && taken < before + 0.3 ? "no jump"
                : `the takeover jumped: ${before.toFixed(3)} s -> ${taken.toFixed(3)} s (${atBefore}; now ${status()})`).toBe("no jump")
            await wallSleep(500)
            advanceFrames(4)
            expect(timeOf(sid)).toBe(taken)            // held by the clock now
            magerie.video.setPlaybackClockMs(10_400)
            const advanced = timeOf(sid)
            expect(Math.abs(advanced - (taken + 0.4)) < 1e-6 ? "follows the clock"
                : `400 ms of clock moved it ${(advanced - taken).toFixed(3)} s, not 0.4 (${atBefore}; now ${status()})`).toBe("follows the clock")
        } finally {
            magerie.video.destroySession(sid)
            magerie.video.setPlaybackClockMs(null)
        }
    })
})

// A frame time is rarely an exact double: 13/30 s is 0.4333...3, a hair UNDER
// the true time. On Mac, CMTimeMakeWithSeconds truncated that to the tick
// before frame 13, so the seek and the buffer request both got frame 12 and
// clockPending never cleared (a take captured the previous frame at a
// scattered set of k). On Windows, floor(t * fps) called it frame 12, so
// stepping 12/30 -> 13/30 never recomposited. The 10 fps clip above never hit
// either; a 30 fps clip stepped through every k/30 hits both at k = 13 and 26.
// Frame BOUNDARIES are where the engines agree (#687), so the pin is exact.
describe("video playback clock: frame times that are not exact doubles", () => {
    const FPS30 = 30
    const FRAMES30 = 30

    test("every clock step k/30 on a 30 fps clip lands frame k", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = await bandClip(FPS30, FRAMES30)
        expect(magerie.video.setPlaybackClockMs(0)).toBe(true)
        const sid = magerie.video.createSession(descriptor(path, FPS30, FRAMES30))
        const wrong: string[] = []
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.play(sid)
            advanceFrames(2)
            for (let k = 0; k < FRAMES30; k++) {
                magerie.video.setPlaybackClockMs(k * 1000 / FPS30)
                // A frame that never lands is a failure, not a wait: 3 s.
                const f = await landedFrame(sid, FRAMES30, 3000)
                if (f !== k) wrong.push(`k=${k}: ${f === null ? "never landed" : `frame ${f}`}`)
            }
        } finally {
            magerie.video.destroySession(sid)
            magerie.video.setPlaybackClockMs(null)
        }
        expect(wrong.join("; ")).toBe("")
    })

    test("a paused seek to every k/30 shows frame k (the production scrub)", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = await bandClip(FPS30, FRAMES30)
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(descriptor(path, FPS30, FRAMES30))
        const wrong: string[] = []
        try {
            expect(sid.length > 0).toBe(true)
            for (let k = 0; k < FRAMES30; k++) {
                // Through milliseconds, as a UI or a clock computes it: k / 30
                // directly happens to round ABOVE the true time at k = 13
                // and 26, (k * 1000 / 30) / 1000 rounds below, the trap.
                const t = (k * 1000 / FPS30) / 1000
                const before = magerie.video.getStatus(sid)?.composeCount ?? -1
                magerie.video.seek(sid, t)
                let prev: number | null = null
                let got: number | null = null
                await pollUntil(() => {
                    advanceFrames(2)
                    const st = magerie.video.getStatus(sid)
                    if (!st || Math.abs(st.time - t) > 1e-3) return false
                    if ((st.composeCount ?? 0) <= before) return false
                    const f = frameIn(sid, FRAMES30)
                    if (f !== null && f === prev) { got = f; return true }
                    prev = f
                    return false
                }, 3000)
                if (got !== k) wrong.push(`k=${k}: ${got === null ? "never settled" : `frame ${got}`}`)
            }
        } finally {
            magerie.video.destroySession(sid)
        }
        expect(wrong.join("; ")).toBe("")
    })
})

// The poster frame: a session that is created and never played or seeked
// still shows its first frame. CreateSession queues a seek to 0 for exactly
// this ("so the poster frame lands without Play()"), and the Monitor relies on
// it between a Timeline edit and Play. Every test above plays or seeks first,
// so none of them covers it.
//
// Found by the `video` Handbook take (docs/video-demos/video.md): the Monitor
// sat BLACK for ~7 s from the first clip drop until Play, while
// anyClockPending() cleared every frame, i.e. the clock path counted a frame as
// landed whose pixels were black. Pinned with the override OFF (the real app)
// and ON (the recorder), on a plain one-track composition and on the take's
// shape (a second, empty track, then a trim edit through setDescriptor). t = 0
// is a frame boundary, so the expected frame is 0 on every engine (#687 is only
// about times between frames).
describe("video playback: a paused session shows its poster frame", () => {
    function twoTrackDescriptor(path: string, seconds: number): string {
        const desc: VideoCompositionDesc = {
            width: BAND * FRAMES, height: H, fps: FPS, duration: seconds,
            tracks: [
                { clips: [{ sourceRef: { path, guid: "g-clock" }, timelineStart: 0, duration: seconds, sourceIn: 0, speed: 1 }] },
                { clips: [] },
            ],
        }
        return JSON.stringify(desc)
    }

    /** Real time: pump until at least one frame has been composed and the
     *  texture reads the same frame twice running. Null when nothing is ever
     *  composed. */
    async function posterOffClock(sid: string, composedBefore = 0): Promise<number | null> {
        let prev: number | null = null
        let got: number | null = null
        await pollUntil(() => {
            advanceFrames(2)
            const st = magerie.video.getStatus(sid)
            if (!st || (st.composeCount ?? 0) <= composedBefore) return false
            const f = frameIn(sid)
            if (f !== null && f === prev) { got = f; return true }
            prev = f
            return false
        }, 10000)
        return got
    }

    /** On the clock: what the recorder's settle trusts. Waits for
     *  clockPending to clear, then reads the texture. */
    async function posterOnClock(sid: string, composedBefore = 0): Promise<number | null> {
        const f = await landedFrame(sid, FRAMES, 10000)
        const composed = magerie.video.getStatus(sid)?.composeCount ?? 0
        return composed > composedBefore ? f : null
    }

    const name = (f: number | null) => (f === null ? "nothing composed" : f === BLACK ? "BLACK" : `frame ${f}`)

    async function fresh(clock: boolean, desc: (path: string) => string): Promise<number | null> {
        const path = await frameClip()
        magerie.video.setPlaybackClockMs(clock ? 0 : null)
        const sid = magerie.video.createSession(desc(path))
        try {
            expect(sid.length > 0).toBe(true)
            expect(magerie.video.getStatus(sid)?.playing).toBe(false)
            return clock ? await posterOnClock(sid) : await posterOffClock(sid)
        } finally {
            magerie.video.destroySession(sid)
            magerie.video.setPlaybackClockMs(null)
        }
    }

    for (const clock of [false, true]) {
        const mode = clock ? "on the clock" : "on real time"

        test(`${mode}: a fresh paused session shows frame 0`, async () => {
            if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
            expect(name(await fresh(clock, p => descriptor(p)))).toBe("frame 0")
        })

        test(`${mode}: the take's shape (a second, empty track) shows frame 0`, async () => {
            if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
            expect(name(await fresh(clock, p => twoTrackDescriptor(p, FRAMES / FPS)))).toBe("frame 0")
        })

        test(`${mode}: a paused session still shows frame 0 after a trim edit`, async () => {
            if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
            const path = await frameClip()
            magerie.video.setPlaybackClockMs(clock ? 0 : null)
            const sid = magerie.video.createSession(twoTrackDescriptor(path, FRAMES / FPS))
            try {
                expect(sid.length > 0).toBe(true)
                const first = clock ? await posterOnClock(sid) : await posterOffClock(sid)
                const composed = magerie.video.getStatus(sid)?.composeCount ?? 0
                // The Timeline's trim reaches the Monitor as a new descriptor.
                expect(magerie.video.setDescriptor(sid, twoTrackDescriptor(path, FRAMES / FPS / 2))).toBe(true)
                expect(magerie.video.getStatus(sid)?.playing).toBe(false)
                const after = clock ? await posterOnClock(sid, composed) : await posterOffClock(sid, composed)
                expect(`${name(first)}, then ${name(after)}`).toBe("frame 0, then frame 0")
            } finally {
                magerie.video.destroySession(sid)
                magerie.video.setPlaybackClockMs(null)
            }
        })
    }
})
