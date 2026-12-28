// A resume's clock waits for the sound, then follows it: it never steps back
// (except at a loop wrap), and a resume just before the end of a loop wraps
// once, with the sound.
//
// Windows, before: a play anchored the clock on steady_clock at once, but the
// sound starts a mix-wait later (the decoder fills the first 40 ms, 20-150 ms)
// and from the time the clock had AT the anchor. When the DAC time took over,
// the clock stepped back by that wait, at every resume. And a resume within
// the wait of the end of a loop ran the clock past the end first: Tick wrapped
// it by a seek, which flushes and restarts the sound, a 25-75 ms gap in what
// you hear (found by the golden path's recorder harness, 2 of 58 resumes under
// load). The clock now waits at its anchor while the sound is starting
// (WinVideoSession::audioLive).
//
// The clock is read with the engine's Tick every 4 ms, the way the app's
// frame loop runs it. For the first 150 ms after the play it is read without
// yielding, so every step it takes there is seen: that is where the Windows
// engine handed the clock from steady_clock to the DAC, and its step back
// there was 3-5 ms, which a read every few ms (a timer on Windows can take
// 15) misses. After that the loop yields between reads: the Mac's AVPlayer
// path (since removed, #762) needed the main run loop to start and to swap a
// looper's items, and a loop that never yielded froze its clock.
// Each session plays once before it is measured: a session's first play
// starts the audio device (on the Mac, 350-370 ms before the clock moves; a
// resume, 100-117 ms), and what is checked here is a resume.

import { describe, test, expect, skip, advanceFrames, wallSleep, repoPath, missing } from "./framework"
import type { VideoCompositionDesc } from "../src/video"
import { decoderStalled, DECODER_STALL } from "./test-helpers"

const DUR = 2
// Room for the slowest start to play on: the whole sound wait (#1099), then
// one output latency on the Mac (#1000). A loaded box makes that start.
const WATCH_MS = 1200

function toneDescriptor(path: string): string {
    const desc: VideoCompositionDesc = {
        width: 64, height: 48, fps: 8, duration: DUR,
        tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid: "g-resume-clock" }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

/** Seek a paused session and wait until its clock reads the target. */
/** A resume's checks failed: is it a Media Foundation stall (#1094) that
 *  started there? The read bound names one 2 s into the stuck read, so wait
 *  that out; a stall is the #1094 skip, anything else stays red. The watches
 *  outlast the clock's 500 ms wait for the sound (#1099). */
async function stalledAtResume(sid: string): Promise<boolean> {
    const start = Date.now()
    while (Date.now() - start < 2500) {
        if (decoderStalled(sid)) return true
        advanceFrames(1)
        await wallSleep(20)
    }
    return decoderStalled(sid)
}

async function parkAt(sid: string, t: number): Promise<boolean> {
    magerie.video.seek(sid, t)
    const start = Date.now()
    while (Date.now() - start < 3000) {
        advanceFrames(1)
        const st = magerie.video.getStatus(sid)
        if (st && !st.playing && Math.abs(st.time - t) < 0.01) return true
        await wallSleep(4)
    }
    return false
}

interface Watch { backs: string[]; wraps: number; last: number; samples: number; atEndMs: number }

/** Play until the clock moves (3 s at most), then pause: the session's
 *  first play, which starts the audio device, is not the one measured. */
async function warmUp(sid: string): Promise<boolean> {
    const from = magerie.video.getStatus(sid)?.time ?? 0
    magerie.video.play(sid)
    const start = Date.now()
    let moved = false
    while (!moved && Date.now() - start < 3000) {
        advanceFrames(1)
        moved = Math.abs((magerie.video.getStatus(sid)?.time ?? from) - from) > 0.01
        await wallSleep(4)
    }
    magerie.video.pause(sid)
    return moved
}

/** Play, read the clock for `ms` (the first SPIN_MS without yielding),
 *  pause. A drop from the last quarter into the first is a wrap; any other
 *  drop over half a millisecond is a step back. `atEndMs` is the longest
 *  the clock read the clip's end: a clock that runs ahead of the sound runs
 *  into the end and waits there for a Tick to wrap it (that wrap is a seek,
 *  which restarts the sound); one that waits for the sound never reaches the
 *  end before its sound does, and the sound wraps on its own. */
const SPIN_MS = 150
async function playAndWatch(sid: string, ms: number): Promise<Watch> {
    const w: Watch = { backs: [], wraps: 0, last: -1, samples: 0, atEndMs: 0 }
    let endSince = -1
    magerie.video.play(sid)
    const start = Date.now()
    let lastTick = start
    let prev = -1
    while (Date.now() - start < ms) {
        const now = Date.now()
        if (now - lastTick >= 4) { advanceFrames(1); lastTick = now }
        const t = magerie.video.getStatus(sid)?.time
        if (t === undefined) continue
        w.samples++
        if (prev >= 0 && t < prev - 0.0005) {
            if (prev > DUR * 0.75 && t < DUR * 0.25) w.wraps++
            else if (w.backs.length < 6) w.backs.push(`${prev.toFixed(4)} -> ${t.toFixed(4)} at ${now - start} ms`)
        }
        prev = t
        if (t >= DUR - 0.0005) {
            if (endSince < 0) endSince = now
            w.atEndMs = Math.max(w.atEndMs, now - endSince)
        } else endSince = -1
        if (now - start >= SPIN_MS) await wallSleep(1)
    }
    magerie.video.pause(sid)
    w.last = prev
    return w
}

describe("a resume's clock waits for the sound", () => {
    test("mid-clip: the clock never steps back after a resume", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        const sid = magerie.video.createSession(toneDescriptor(path))
        try {
            const warmed = await warmUp(sid)
            if (decoderStalled(sid)) return skip(DECODER_STALL)
            expect(`warm-up played: ${warmed}`).toBe("warm-up played: true")
            for (const from of [0.4, 1.1, 0.7]) {
                expect(`parked at ${from}: ${await parkAt(sid, from)}`).toBe(`parked at ${from}: true`)
                const w = await playAndWatch(sid, WATCH_MS)
                // Liveness: it played on from the resume.
                const played = `from ${from}: played to ${w.last > from + 0.1 ? "past +0.1 s" : w.last.toFixed(3)}`
                const backs = `from ${from}: steps back ${JSON.stringify(w.backs)}`
                const ok = played === `from ${from}: played to past +0.1 s` && backs === `from ${from}: steps back []`
                if (decoderStalled(sid) || (!ok && await stalledAtResume(sid))) return skip(DECODER_STALL)
                expect(played).toBe(`from ${from}: played to past +0.1 s`)
                expect(backs).toBe(`from ${from}: steps back []`)
            }
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("just before the end of a loop: one wrap, with the sound, and no step back", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        const sid = magerie.video.createSession(toneDescriptor(path))
        try {
            magerie.video.setLooping(sid, true)
            const warmed = await warmUp(sid)
            if (decoderStalled(sid)) return skip(DECODER_STALL)
            expect(`warm-up played: ${warmed}`).toBe("warm-up played: true")
            for (const from of [DUR - 0.02, DUR - 0.04, DUR - 0.03]) {
                expect(`parked at ${from}: ${await parkAt(sid, from)}`).toBe(`parked at ${from}: true`)
                const w = await playAndWatch(sid, WATCH_MS)
                const verdict = `from ${from.toFixed(2)}: ${w.wraps} wrap(s), steps back ${JSON.stringify(w.backs)}, ${w.atEndMs < 20 ? "never sat at the end" : `sat at the end ${w.atEndMs} ms`}`
                // Liveness: it played on into the next pass, and no further
                // than a real-time clock gets in the watch. The bound follows
                // WATCH_MS: Windows has no output latency to wait out, so a
                // 1200 ms watch from 1.98 reads about 1.12 there (#1000).
                const most = WATCH_MS / 1000 - (DUR - from) + 0.05
                const next = `from ${from.toFixed(2)}: next pass at ${w.last > 0.1 && w.last < most ? "0.1 s to the watch" : w.last.toFixed(3)}`
                const ok = verdict === `from ${from.toFixed(2)}: 1 wrap(s), steps back [], never sat at the end` && next === `from ${from.toFixed(2)}: next pass at 0.1 s to the watch`
                if (decoderStalled(sid) || (!ok && await stalledAtResume(sid))) return skip(DECODER_STALL)
                expect(verdict).toBe(`from ${from.toFixed(2)}: 1 wrap(s), steps back [], never sat at the end`)
                expect(next).toBe(`from ${from.toFixed(2)}: next pass at 0.1 s to the watch`)
            }
        } finally {
            magerie.video.destroySession(sid)
        }
    })
})
