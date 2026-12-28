// A fresh session's first frame is the frame it asked for (#723, #696).
//
// On the AVPlayer path (removed since: #762's owned playback replaced it) a
// new AVPlayerItem decoded its opening frame (t = 0) by itself. A first
// seek to t != 0 that went out after the item was ready but before that frame
// was delivered came back ANSWERED BY IT: the buffer the output vended for t
// held frame 0, its itemTimeForDisplay said t (the output echoes the time it
// is asked for), and no second buffer followed. On the playback clock the
// session then reported the frame for t as landed while its texture held
// frame 0 (#723, the demo recorder's settle); in real time a preview opened
// at t stayed on frame 0 until the next seek (#696, "t=1.8 plain blue: not
// plain blue (red=183)"). Measured with a vend-time pixel probe: 17 of 1800
// fresh clock sessions under four concurrent test processes, every one with
// the item already ready at its first seek; 0 of 1024 whose first seek went
// out before the item was ready.
//
// That path then landed a fresh item's opening frame before it seeked
// anywhere else; the owned path reads the frame it is asked for with its own
// reader, so nothing races it. These loops open many fresh sessions, each
// asked first for a frame other than 0, and read the pixels. On the AVPlayer
// path before the opening-frame fix the real-time loop failed every run,
// alone: the first composite of every fresh session was frame 0, a Tick
// before its target (and, in the rare stuck case, instead of it). The clock loop and the recorder case
// in video-recorder-clock need a busy machine to show the race and pass on
// an idle one; they pin the clock path, whose rate is on #723.
//
// The clip is test-helpers/bandClip: frame i is a white band at x = 8i, so a
// frame is named by where its band is, not by a timestamp the engine reports.
// The frame a time BETWEEN two frames shows is the engine's call (Mac
// at-or-before t, Windows at-or-after, #687), so each expectation is an ORACLE,
// bandScrubFrame: what a paused scrub to the same t shows on a WARM session of
// the same engine. "A fresh session shows what a scrub there shows" holds on
// both engines and whichever way #687 is settled.

import { describe, test, expect, skip, advanceFrames, wallSleep, repoPath, missing } from "./framework"
import type { VideoCompositionDesc } from "../src/video"
import { BAND_CLIP, BAND_BLACK, bandClip, bandDescriptor, bandFrameIn, bandScrubFrame } from "./test-helpers"

const { fps: FPS, width: W, height: H } = BAND_CLIP
/** Fresh sessions per loop: five per target. They pin the frame a fresh
 *  session shows, not a race's rate: the owned reader has no race to sample. */
const SESSIONS = 15
/** No engine bound applies to a session's first frame (clockPending holds
 *  until it lands, core/video/README.md). Alone a loop of 60 took about 7 s,
 *  and in a loaded full 26 s of the runner's default 30. So each loop has its
 *  own deadline, under an explicit timeout: a slow loop fails naming where
 *  it stopped, never "timed out" with nothing said. */
const LOOP_BUDGET_MS = 100000
const LOOP_TIMEOUT = { timeout: 120000 }
const outOfTime = (start: number, i: number) => Date.now() - start > LOOP_BUDGET_MS
    ? `out of time at session ${i} of ${SESSIONS}: ${Math.round((Date.now() - start) / Math.max(1, i))} ms a session`
    : null
/** First requests: a little past the starts of frames 5, 12 and 19. */
const TARGETS = [5, 12, 19]
const timeOf = (frame: number) => (frame + 0.2) / BAND_CLIP.fps

/** The oracle frame for each target time, computed with the clock off. */
async function scrubFrames(desc: string): Promise<Map<number, number>> {
    const out = new Map<number, number>()
    for (const f of TARGETS) out.set(f, await bandScrubFrame(desc, timeOf(f)))
    return out
}

/** Poll until `ready` or `ms` pass; the number of polls, or -1. `ticks` per
 *  poll: the real-time loop takes ONE, since a session that composites the
 *  opening frame and then its target on the next Tick must be caught showing
 *  the opening frame; the clock loop takes TWO, the pacing at which the old
 *  engine's clock race showed on a loaded machine. */
async function pollFor(ready: () => boolean, ms = 10000, ticks = 1): Promise<number> {
    const start = Date.now()
    for (let n = 0; Date.now() - start < ms; n++) {
        advanceFrames(ticks)
        if (ready()) return n
        await wallSleep(4)
    }
    return -1
}

const name = (f: number | null) => (f === null ? "no readable texture" : f === BAND_BLACK ? "BLACK" : `frame ${f}`)

describe("a fresh session's first frame is the one it asked for (#723, #696)", () => {
    test("on the playback clock: a first request past frame 0 lands what a scrub there shows, never the opening frame", LOOP_TIMEOUT, async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const desc = bandDescriptor(await bandClip())
        const scrub = await scrubFrames(desc)
        // Liveness: the oracle is not the opening frame, so a session stuck on it fails.
        expect([...scrub.values()].filter(f => f <= 0)).toEqual([])
        const wrong: string[] = []
        let landed = 0
        const start = Date.now()
        try {
            for (let i = 0; i < SESSIONS; i++) {
                const late = outOfTime(start, i)
                if (late) { wrong.push(late); break }
                const want = TARGETS[i % TARGETS.length]
                magerie.video.setPlaybackClockMs(0)
                const sid = magerie.video.createSession(desc)
                try {
                    magerie.video.play(sid)
                    // Before any Tick: the session's first request is `want`.
                    magerie.video.setPlaybackClockMs(timeOf(want) * 1000)
                    let got: number | null = null
                    const polls = await pollFor(() => {
                        const s = magerie.video.getStatus(sid)
                        if (!s || s.clockPending || !s.textureId) return false
                        got = bandFrameIn(s.textureId)
                        return true
                    }, 10000, 2)
                    if (polls < 0) { wrong.push(`session ${i}: t=${timeOf(want)} never landed (clockPending stayed set)`); continue }
                    landed++
                    const expected = scrub.get(want)!
                    if (got !== expected) wrong.push(`session ${i}: at t=${timeOf(want)} a scrub shows frame ${expected}, clockPending cleared on ${name(got)}`)
                } finally {
                    magerie.video.destroySession(sid)
                }
            }
        } finally {
            magerie.video.setPlaybackClockMs(null)
        }
        // Liveness: the sessions really landed, so an empty list is not a loop that never read.
        expect(landed).toBe(SESSIONS - wrong.filter(w => w.includes("never landed")).length)
        expect(wrong).toEqual([])
    })

    test("in real time: a fresh session seeked past frame 0 first shows what a scrub there shows", LOOP_TIMEOUT, async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const desc = bandDescriptor(await bandClip())
        const scrub = await scrubFrames(desc)
        expect([...scrub.values()].filter(f => f <= 0)).toEqual([])
        magerie.video.setPlaybackClockMs(null)
        const wrong: string[] = []
        let composed = 0
        const start = Date.now()
        for (let i = 0; i < SESSIONS; i++) {
            const late = outOfTime(start, i)
            if (late) { wrong.push(late); break }
            const want = TARGETS[i % TARGETS.length]
            const sid = magerie.video.createSession(desc)
            try {
                magerie.video.seek(sid, timeOf(want))
                let got: number | null = null
                const polls = await pollFor(() => {
                    const s = magerie.video.getStatus(sid)
                    if (!s || !s.textureId || (s.composeCount ?? 0) < 1) return false
                    got = bandFrameIn(s.textureId)
                    return true
                })
                if (polls < 0) { wrong.push(`session ${i}: nothing composed for t=${timeOf(want)}`); continue }
                composed++
                const expected = scrub.get(want)!
                if (got !== expected) wrong.push(`session ${i}: at t=${timeOf(want)} a scrub shows frame ${expected}, first composite was ${name(got)}`)
            } finally {
                magerie.video.destroySession(sid)
            }
        }
        expect(composed).toBe(SESSIONS - wrong.filter(w => w.includes("nothing composed")).length)
        expect(wrong).toEqual([])
    })

    test("composeCount counts frames IN the texture: the moment it says one landed, the texture shows it", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        // The contract (magerie-video.d.ts): frames landed in the session's
        // texture. Windows counted composites on its decode thread, before
        // the main thread's Tick uploaded them, so a read in that window
        // found the blank texture a session opens with: the BLACK the real-
        // time tests here saw once under load. This spins on the status
        // WITHOUT yielding, so no Tick runs while the decode thread works:
        // the window stays open until the count moves (or 300 ms pass, as
        // they do on an engine that only counts what it uploads).
        const desc = bandDescriptor(await bandClip())
        const scrub = await scrubFrames(desc)
        magerie.video.setPlaybackClockMs(null)
        const SPINS = 6
        const wrong: string[] = []
        let read = 0
        for (let i = 0; i < SPINS; i++) {
            const want = TARGETS[i % TARGETS.length]
            const sid = magerie.video.createSession(desc)
            try {
                magerie.video.seek(sid, timeOf(want))
                const start = Date.now()
                let got: number | null = null
                while (Date.now() - start < 300) {
                    const s = magerie.video.getStatus(sid)
                    if (s?.textureId && (s.composeCount ?? 0) >= 1) { got = bandFrameIn(s.textureId); break }
                }
                if (got === null) {
                    // The count stays put without a Tick on an engine that
                    // uploads there; let one Tick land it, then read.
                    const landed = await pollFor(() => (magerie.video.getStatus(sid)?.composeCount ?? 0) >= 1, 3000)
                    if (landed < 0) { wrong.push(`session ${i}: nothing landed for t=${timeOf(want)}`); continue }
                    got = bandFrameIn(magerie.video.getStatus(sid)!.textureId)
                }
                read++
                if (got === BAND_BLACK || got === null) wrong.push(`session ${i}: composeCount said a frame landed, the texture held ${name(got)}`)
                else if (got !== scrub.get(want)) wrong.push(`session ${i}: at t=${timeOf(want)} a scrub shows frame ${scrub.get(want)}, the texture held ${name(got)}`)
            } finally {
                magerie.video.destroySession(sid)
            }
        }
        expect(read).toBe(SPINS - wrong.filter(w => w.includes("nothing landed")).length)
        expect(wrong).toEqual([])
    })

    test("in real time: a first seek inside frame 0 shows what a scrub there shows AND moves the player there", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const desc = bandDescriptor(await bandClip())
        // Frame 0 spans [0, 0.1). On Mac the opening frame is the right
        // picture for 0.05, but the seek must still go out: status time and a
        // later play start from where the session was asked to be.
        const t = 0.05
        const expected = await bandScrubFrame(desc, t)
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(desc)
        try {
            magerie.video.seek(sid, t)
            let got: number | null = null
            let at = -1
            const polls = await pollFor(() => {
                const s = magerie.video.getStatus(sid)
                if (!s || !s.textureId || (s.composeCount ?? 0) < 1) return false
                at = s.time
                if (Math.abs(at - t) > 1e-3) return false
                got = bandFrameIn(s.textureId)
                return true
            }, 3000)
            expect(polls >= 0 ? `at ${t}: ${name(got)}` : `stuck at time ${at}, never reached ${t}`).toBe(`at ${t}: ${name(expected)}`)
        } finally {
            magerie.video.destroySession(sid)
        }
    })
})

describe("a fresh session with no video frame at 0 still lands (#723 guard)", () => {
    test("a composition with no video: the clock settles, and nothing waits on a frame", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const tone = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        const desc: VideoCompositionDesc = {
            width: W, height: H, fps: FPS, duration: 2,
            tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path: tone, guid: "g-fresh-tone" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        }
        expect(magerie.video.setPlaybackClockMs(0)).toBe(true)
        const sid = magerie.video.createSession(JSON.stringify(desc))
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.play(sid)
            magerie.video.setPlaybackClockMs(1200)
            // Liveness: the session exists and moved to the clock's time.
            expect(Math.abs((magerie.video.getStatus(sid)?.time ?? -1) - 1.2)).toBeLessThan(1e-6)
            const polls = await pollFor(() => !magerie.video.anyClockPending(), 3000)
            expect(`clock with no video: ${polls >= 0 ? "settled" : "STILL PENDING after 3 s"}`).toBe("clock with no video: settled")
        } finally {
            magerie.video.destroySession(sid)
            magerie.video.setPlaybackClockMs(null)
        }
    })

    test("video that starts at 1 s: a first request in the gap and one past it both land", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const desc = bandDescriptor(await bandClip(), 1)
        const past = 1 + 1.22
        const expectedPast = await bandScrubFrame(desc, past)
        const results: string[] = []
        try {
            for (const [label, t] of [["in the gap", 0.52], ["past it", past]] as const) {
                magerie.video.setPlaybackClockMs(0)
                const sid = magerie.video.createSession(desc)
                try {
                    magerie.video.play(sid)
                    magerie.video.setPlaybackClockMs(t * 1000)
                    let got: number | null = null
                    const polls = await pollFor(() => {
                        const s = magerie.video.getStatus(sid)
                        if (!s || s.clockPending) return false
                        got = s.textureId ? bandFrameIn(s.textureId) : null
                        return true
                    }, 3000)
                    results.push(`${label}: ${polls < 0 ? "STILL PENDING after 3 s" : name(got)}`)
                } finally {
                    magerie.video.destroySession(sid)
                }
            }
        } finally {
            magerie.video.setPlaybackClockMs(null)
        }
        expect(results.filter(r => r.includes("STILL PENDING"))).toEqual([])
        expect(results[1]).toBe(`past it: ${name(expectedPast)}`)
    })
})
