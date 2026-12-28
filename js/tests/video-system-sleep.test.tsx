// System sleep pauses every playing video session where it stands, and wake
// leaves it paused (#762, app policy on both platforms): sound must not come
// out of a laptop the moment its lid opens, and the clock never sees the gap.
// A play after the wake plays: the output device is read afresh then.
//
// magerie.video._postSystemSleepForTests delivers the OS's REAL notification
// to the app (NSWorkspace willSleep / didWake on macOS, WM_POWERBROADCAST on
// Windows), so the path under test is the shipped one: the window's observer,
// App::OnSystemSleep, the engine. Both platforms deliver it; a false here
// is a window that lost its hook, and fails.

import { describe, test, expect, skip, advanceFrames, wallSleep, repoPath, missing } from "./framework"
import type { VideoCompositionDesc } from "../src/video"

const DUR = 2

function toneDescriptor(path: string, guid: string): string {
    const desc: VideoCompositionDesc = {
        width: 64, height: 48, fps: 8, duration: DUR,
        tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

/** Tick the engine the way the app's frame loop does, for `ms`. */
async function run(ms: number): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < ms) { advanceFrames(1); await wallSleep(4) }
}

const status = (sid: string) => magerie.video.getStatus(sid)

/** Within 5 ms of where it stood: a reported time may still settle by a
 *  fraction of a millisecond after a pause; a clock that ran on would move by
 *  the whole wait (300 ms). */
function stoodStill(sid: string, at: number): boolean {
    return Math.abs(status(sid)!.time - at) < 0.005
}

describe("video: system sleep and wake", () => {
    test("sleep pauses every playing session where it stands; wake leaves them paused; a play after it plays", async () => {
        const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const a = magerie.video.createSession(toneDescriptor(path, "g-sleep-a"))
        const b = magerie.video.createSession(toneDescriptor(path, "g-sleep-b"))
        const parked = magerie.video.createSession(toneDescriptor(path, "g-sleep-parked"))
        try {
            for (const sid of [a, b]) magerie.video.setLooping(sid, true)
            magerie.video.seek(parked, 0.5)
            magerie.video.play(a)
            magerie.video.play(b)
            // Liveness: both clocks move before the sleep.
            const from = { a: status(a)!.time, b: status(b)!.time }
            let moved = false
            const start = Date.now()
            while (!moved && Date.now() - start < 3000) {
                await run(20)
                moved = Math.abs(status(a)!.time - from.a) > 0.05 && Math.abs(status(b)!.time - from.b) > 0.05
            }
            expect(moved).toBe(true)
            expect([status(a)!.playing, status(b)!.playing, status(parked)!.playing]).toEqual([true, true, false])

            const posted = magerie.video._postSystemSleepForTests(true)
            expect(posted).toBe(true)
            // Paused at once, where they stood.
            const slept = { a: status(a)!, b: status(b)!, parked: status(parked)! }
            expect([slept.a.playing, slept.b.playing, slept.parked.playing]).toEqual([false, false, false])
            await run(300)
            expect([stoodStill(a, slept.a.time), stoodStill(b, slept.b.time), stoodStill(parked, 0.5)]).toEqual([true, true, true])

            // Wake: still paused, still in place.
            expect(magerie.video._postSystemSleepForTests(false)).toBe(true)
            await run(300)
            expect([status(a)!.playing, status(b)!.playing, status(parked)!.playing]).toEqual([false, false, false])
            expect([stoodStill(a, slept.a.time), stoodStill(b, slept.b.time)]).toEqual([true, true])

            // A play after the wake plays, from where it stood.
            magerie.video.play(a)
            let resumed = false
            const again = Date.now()
            while (!resumed && Date.now() - again < 3000) {
                await run(20)
                resumed = status(a)!.playing && Math.abs(status(a)!.time - slept.a.time) > 0.05
            }
            expect(resumed).toBe(true)
        } finally {
            for (const sid of [a, b, parked]) magerie.video.destroySession(sid)
        }
    })
})
