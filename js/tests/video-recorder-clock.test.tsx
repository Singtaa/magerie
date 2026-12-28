// The recorder's playback-clock settle (js/tests/video/settle.ts).
//
// A take drives every video session from its virtual clock
// (`magerie.video.setPlaybackClockMs`), which fixes WHICH frame a session
// shows. The frame still decodes on the engine's own thread and lands on a
// later `App::Update`, so a take that captured straight after pushing the
// clock recorded the PREVIOUS frame whenever the decode was slower than the
// capture - machine-dependent, the #669 species. `settleVideoClock` waits on
// `anyClockPending()` before the capture. Each pending session
// (`clockPendingSessions()`) gets a wall-time budget for an open, and after it
// the settle waits while that session's own decode moves, reporting a stall
// only once it stops, with a ceiling behind both (#975).
//
// The recorder itself only registers under MAGERIE_RECORD, so this runs the
// same settle against the real engine in the normal suite.

import { describe, test, expect, skip, flushAll, wallSleep, repoPath, missing } from "./framework"
import { settleVideoClock, clockSettleTrace, engineVideoClock } from "./video"
import { BAND_CLIP, bandClip, bandDescriptor, bandFrameIn, bandScrubFrame } from "./test-helpers"

/** Whether the engine lists `sid` as pending and opening a reader. */
const openingOf = (sid: string) => magerie.video.clockPendingSessions().find(p => p.id === sid)?.opening

/** One session of a scripted engine: its frame lands after `landsAfter`
 *  passes (never when it is Infinity), it reads as opening for its first
 *  `openingFor` passes, and its decode produces a frame every `progressEvery`
 *  passes (never by default) until pass `progressUntil`. */
interface ScriptedSession { id?: string; landsAfter: number; openingFor?: number; progressEvery?: number; progressUntil?: number }

/** A scripted engine for the settle's contract: the session `s` (the fields
 *  given) and any `others`; each pass costs `passMs` of wall time, and each
 *  read of the clock `msPerRead` more (a millisecond ticking between two
 *  reads, which load makes likelier). */
function scripted(o: ScriptedSession & { passMs: number; msPerRead?: number; others?: ScriptedSession[] }) {
    let pass = 0
    let ms = 0
    const sessions = [{ ...o, id: o.id ?? "s" }, ...(o.others ?? [])]
    return {
        clock: {
            pendingSessions: () => sessions.filter(s => pass < s.landsAfter).map(s => ({
                id: s.id ?? "?",
                opening: pass < (s.openingFor ?? 0),
                decoded: Math.floor(Math.min(pass, s.progressUntil ?? Infinity) / (s.progressEvery ?? Infinity)),
            })),
        },
        pump: () => { pass++; ms += o.passMs },
        now: () => { const t = ms; ms += o.msPerRead ?? 0; return t },
        pumps: () => pass,
    }
}
const BUDGET = { openMs: 1000, stillMs: 50, ceilingMs: 2000 }

describe("recorder playback-clock settle: the progress contract", () => {
    test("settles as soon as nothing is pending, pumping once per pass", async () => {
        const e = scripted({ landsAfter: 3, passMs: 5 })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect(r).toEqual({ iterations: 3, settled: true, openingMs: 0, frameMs: 15, longestStillMs: 10, stall: null })
        expect(e.pumps()).toBe(3)
    })

    test("a board with no sessions costs nothing, however its clock ticks", async () => {
        const e = scripted({ landsAfter: 0, passMs: 5, msPerRead: 1 })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect(r).toEqual({ iterations: 0, settled: true, openingMs: 0, frameMs: 0, longestStillMs: 0, stall: null })
        expect(e.pumps()).toBe(0)
    })

    test("a session decoding its way up to the clock keeps the settle waiting while it moves", async () => {
        // #975 on the Mac: a clock jump is a frame-by-frame catch-up. Here a
        // frame every 40 ms, 1.2 s in all: 24 times the still span, settled.
        const e = scripted({ landsAfter: 120, progressEvery: 4, passMs: 10 })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect(r).toEqual({ iterations: 120, settled: true, openingMs: 0, frameMs: 1200, longestStillMs: 30, stall: null })
    })

    test("a decode that stops moving is reported after the still span", async () => {
        // Moving until 480 ms, then nothing: a stall at 480 + 50 ms.
        const e = scripted({ landsAfter: Infinity, progressEvery: 4, progressUntil: 48, passMs: 10 })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect(r).toEqual({ iterations: 53, settled: false, openingMs: 0, frameMs: 530, longestStillMs: 50, stall: { why: "still", id: "s" } })
    })

    test("a stalled session beside one that keeps decoding is reported at its own still span", async () => {
        // Another session's frames must not keep this one's stall waiting.
        // With one count for every session's decodes the settle never ended
        // here.
        const e = scripted({ landsAfter: Infinity, passMs: 10, others: [{ id: "b", landsAfter: Infinity, progressEvery: 2 }] })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect(r).toEqual({ iterations: 5, settled: false, openingMs: 0, frameMs: 50, longestStillMs: 50, stall: { why: "still", id: "s" } })
    })

    test("a decode that keeps moving and never reaches the clock's frame is reported at the ceiling", async () => {
        const e = scripted({ landsAfter: Infinity, progressEvery: 2, passMs: 10 })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect(r).toEqual({ iterations: 200, settled: false, openingMs: 0, frameMs: 2000, longestStillMs: 10, stall: { why: "ceiling", id: "s" } })
    })

    test("a frame with no decode moving at all is reported at the still span, counted in ms, not passes", async () => {
        // The same 50 ms is 5 passes of 10 ms and 50 of 1 ms (#975: a pass ran
        // 5 ms idle and 17 ms under load on the same machine).
        for (const [passMs, passes] of [[10, 5], [1, 50]]) {
            const e = scripted({ landsAfter: Infinity, passMs })
            const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
            expect(r).toEqual({ iterations: passes, settled: false, openingMs: 0, frameMs: 50, longestStillMs: 50, stall: { why: "still", id: "s" } })
        }
    })

    test("an opening session gets the open budget; the still span runs from when it showed a frame", async () => {
        // Opening for 300 ms, six times the still span, then 30 ms to the
        // clock's frame: settled, with each tier's time named.
        const e = scripted({ landsAfter: 33, openingFor: 30, passMs: 10 })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect(r).toEqual({ iterations: 33, settled: true, openingMs: 300, frameMs: 30, longestStillMs: 20, stall: null })
    })

    test("a settle that never reads a session opening reports no opening time, however its clock ticks", async () => {
        // Seen under load: 1 ms of opening, from a tick between the
        // settle's start and its first pass's read of the clock.
        const e = scripted({ landsAfter: 3, passMs: 5, msPerRead: 1 })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect([r.settled, r.openingMs]).toEqual([true, 0])
    })

    test("an open that never finishes is reported at the open budget", async () => {
        const e = scripted({ landsAfter: Infinity, openingFor: Infinity, passMs: 10 })
        const r = await settleVideoClock(e.clock, e.pump, async () => {}, BUDGET, e.now)
        expect(r).toEqual({ iterations: 100, settled: false, openingMs: 1000, frameMs: 0, longestStillMs: 0, stall: { why: "open", id: "s" } })
    })
})

describe("recorder playback-clock settle: the real engine", () => {
    test("a fresh session reads as opening until it shows a frame; a clock push after that is a frame, not an open", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = repoPath("js/tests/fixtures/video/tiny.mp4")
        const desc = {
            width: 64, height: 36, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path, guid: "g-rec-clock", hasAudio: false }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        }
        const pump = () => { flushAll(); magerie.forceRender() }
        expect(magerie.video.setPlaybackClockMs(0)).toBe(true)
        const sid = magerie.video.createSession(JSON.stringify(desc))
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.play(sid)
            // Nothing uploads before the next App::Update, so the session has
            // shown nothing: its frame is pending, and it is opening.
            expect([magerie.video.anyClockPending(), openingOf(sid)]).toEqual([true, true])
            const opened = await settleVideoClock(engineVideoClock, pump, () => wallSleep(5))
            expect(opened.settled ? "opened" : `open not landed: ${JSON.stringify(opened)}`).toBe("opened")
            expect(opened.openingMs > 0).toBe(true)
            const before = magerie.video.getStatus(sid)?.composeCount ?? 0
            expect(before > 0).toBe(true)

            // What a take does at the top of every frame.
            magerie.video.setPlaybackClockMs(1000)
            // Liveness: the push really left a frame outstanding, and it is a
            // frame of a session already showing one, not an open.
            expect([magerie.video.anyClockPending(), openingOf(sid)]).toEqual([true, false])

            const r = await settleVideoClock(engineVideoClock, pump, () => wallSleep(5))
            // The contract: the frame for the pushed clock lands within the
            // settle, while the decode moves. A red names the passes and each tier's time.
            expect(r.settled ? "settled" : `clock frame not landed: ${JSON.stringify(r)}`).toBe("settled")
            expect([r.iterations > 0, r.openingMs]).toEqual([true, 0])
            expect(magerie.video.anyClockPending()).toBe(false)
            // And the landed frame is a NEW composite, at the clock's time.
            expect((magerie.video.getStatus(sid)?.composeCount ?? 0) > before).toBe(true)
            expect(Math.abs((magerie.video.getStatus(sid)?.time ?? -1) - 1)).toBeLessThan(1e-6)
        } finally {
            magerie.video.destroySession(sid)
            magerie.video.setPlaybackClockMs(null)
        }
    })

    // #723: a take that opens a session mid-shot pushes a clock past frame 0
    // before the session has shown anything. The settle cleared on the item's
    // OPENING frame (t = 0) whenever that frame was still in flight at the
    // first seek, and the take captured frame 0 for t. The race needs a busy
    // machine (several test processes at once); twenty fresh sessions give
    // it room there, and every capture is named by its pixels.
    // #1112: under two fulls and a shader full, one session's open and settle
    // took 0.1 to 2 s (alone 40 to 60 ms), so twenty ran past the 20 s budget
    // with every capture right. The budget stops the loop; a stop fails only
    // when it leaves fewer than MIN_SESSIONS, and a busy machine is where
    // each session's race is likeliest anyway.
    test("a session opened mid-take: the settle waits for the frame at the clock, not the opening one", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        // Where the time goes, per phase and per session: the loop stops at
        // a deadline under the runner's timeout, so a slow run (batch 14
        // timed out at 30 s under load, and never alone) fails with these
        // numbers instead of a bare timeout.
        const t0 = Date.now()
        const timing: string[] = []
        const desc = bandDescriptor(await bandClip())
        timing.push(`clip ready at ${Date.now() - t0} ms`)
        const pump = () => { flushAll(); magerie.forceRender() }
        // What a scrub to the take's time shows on this engine (#687: Mac
        // frame 12, Windows 13); the opening frame would be 0 on both.
        const t = (12 + 0.2) / BAND_CLIP.fps
        const want = await bandScrubFrame(desc, t)
        timing.push(`scrub frame ${want} at ${Date.now() - t0} ms`)
        expect(want > 0).toBe(true)
        const captured: string[] = []
        const MIN_SESSIONS = 5
        let ran = 0
        let overDeadline = false
        try {
            for (let i = 0; i < 20; i++) {
                if (Date.now() - t0 > 20000) { overDeadline = ran < MIN_SESSIONS; timing.push(`stopped before session ${i}: past 20 s`); break }
                expect(magerie.video.setPlaybackClockMs(0)).toBe(true)
                const made = Date.now()
                const sid = magerie.video.createSession(desc)
                const createMs = Date.now() - made
                let settle = "not reached"
                try {
                    magerie.video.play(sid)
                    // The take's clock is already at t when the session opens.
                    magerie.video.setPlaybackClockMs(t * 1000)
                    // Liveness: the frame is really outstanding before the
                    // settle, and the session is still opening (#975).
                    expect([magerie.video.anyClockPending(), openingOf(sid)]).toEqual([true, true])
                    const settleStart = Date.now()
                    // #975: what a stalled session waited on, printed only for a miss.
                    const trace = clockSettleTrace(sid, engineVideoClock)
                    const r = await settleVideoClock(trace.reads, pump, () => wallSleep(5))
                    settle = `${r.iterations} passes ${Date.now() - settleStart} ms (opening ${r.openingMs} ms, then ${r.frameMs} ms, longest still ${r.longestStillMs} ms)`
                    const tex = magerie.video.getStatus(sid)?.textureId ?? ""
                    const got = r.settled && tex ? bandFrameIn(tex) : null
                    if (got !== want) {
                        captured.push(`session ${i}: ${r.settled ? `captured frame ${got}` : `VIDEO-CLOCK-STALL (${r.stall?.why ?? "?"})`}`)
                        captured.push(`session ${i} waited on: ${trace.report()}; after: ${JSON.stringify(magerie.video._clockDiagForTests(sid))}`)
                    }
                } finally {
                    const gone = Date.now()
                    magerie.video.destroySession(sid)
                    timing.push(`session ${i}: create ${createMs} ms, settle ${settle}, destroy ${Date.now() - gone} ms`)
                    ran++
                }
            }
        } finally {
            magerie.video.setPlaybackClockMs(null)
        }
        // The expect's message is cut at ~250 characters; the log is not.
        if (captured.length > 0 || overDeadline || ran < 20) console.log(`[#975] mid-take settle:\n  ${[...captured, ...timing].join("\n  ")}`)
        expect(captured.length === 0 && !overDeadline ? [] : [...captured, ...timing]).toEqual([])
    })
})
