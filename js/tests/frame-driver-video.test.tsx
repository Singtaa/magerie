// Frames only for drawing (src/core/runtime/MainLoop.h): a video session.
//
// AppleVideoEngine::WantsTick used to be "any session exists", so an open,
// PAUSED video kept the display link running at the screen's rate with
// nothing to draw (golden path FRAME-DIAG: wants=video, ~120 updates a second
// for ~1 present). Now an owned session wants ticks only while it plays, has
// frame work Tick can do (a decoded frame due, or a reader still producing
// after a seek, an open or an edit), has a clock override flip to sync, or
// has a live-filter budget miss to answer; its decode queue and its
// compositor wake the loop. A frame that can never land is not work, nor is
// a paused looping session at its end (only a playing one wraps).
//
// No advanceFrames here once the clip exists: each case waits on real time
// alone, so only the frame driver (wakes, WantsFrame, the display link) can
// deliver what it asserts. Liveness: each case first proves the session shows
// a frame, so "quiet" cannot pass on a session that never opened.

import { View } from "magerie-react"
import { describeIf, test, expect, skip, advanceFrames, beforeEach, mountTestHarness, wallSleep, missing, pending } from "./framework"
import { BAND_CLIP, bandClip, bandDescriptor, bandFrameIn, bandScrubFrame, writeTestVideo, solidFrame } from "./test-helpers"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._frameLoopCountsForTests === "function" &&
    typeof magerie._frameWantsReasonForTests === "function"

const EW = 64
const EH = 48
const EFPS = 8
const DUR = 10

/** Fixture only (the clip file): finishing the export needs ticks. */
async function tickUntil(check: () => boolean, timeoutMs = 8000): Promise<boolean> {
    const start = Date.now()
    while (!check()) {
        if (Date.now() - start > timeoutMs) return false
        advanceFrames(1)
        await wallSleep(8)
    }
    return true
}

const writeSolidRed = (path: string) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: DUR * EFPS })

function desc(srcPath: string, liveFilter?: string): string {
    return JSON.stringify({
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: DUR,
        tracks: [{ clips: [{
            sourceRef: { path: srcPath, guid: "gFrameDriverVideo" }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1,
            ...(liveFilter ? { liveFilter } : {}),
        }] }],
    })
}

function composeCount(sid: string): number {
    return magerie.video.getStatus(sid)?.composeCount ?? 0
}

function showsGreen(sid: string): boolean {
    const st = magerie.video.getStatus(sid)
    if (!st?.textureId) return false
    const rb = magerie.gpu?.readbackTexture(st.textureId)
    if (!rb || rb.width !== EW) return false
    const i = (18 * rb.width + 20) * 4
    return rb.data[i + 1] > 140 && rb.data[i + 2] < 60
}

/** Poll on timers (deadlines: Service passes, never a frame) until `check`. */
async function waitFor(check: () => boolean, timeoutMs: number, everyMs = 50): Promise<boolean> {
    const start = Date.now()
    while (!check()) {
        if (Date.now() - start > timeoutMs) return false
        await wallSleep(everyMs)
    }
    return true
}

/** Video lets go of the frames within `settleMs`, then one second idle is
 *  quiet: under 10 updates, and video is not the term holding frames. The
 *  settle waits on that event, never a fixed sleep: under load a reader still
 *  producing (the paused reader's few frames ahead, a junk seek's failing
 *  open) legitimately holds frames longer than any fixed settle would allow
 *  (#772's lesson). Other WantsFrame terms (a pipeline slice, a caret) can
 *  hold on a test board for reasons of their own, so the count is the
 *  assertion, and a failure names whichever term holds. */
async function expectQuiet(label: string, settleMs = 3000): Promise<void> {
    const t0 = Date.now()
    const settled = await waitFor(() => magerie._frameWantsReasonForTests() !== "video", settleMs, 10)
    // The settle is a number in every run's log, so a slide from 0.3 s
    // towards the cap shows long before it fails. The "  ⚡" prefix is one
    // test.sh keeps in its filtered output.
    console.log(`  ⚡ [fdv-settle] ${label}: ${Date.now() - t0} ms`)
    expect(`${label}: ${settled ? "video let go" : `wants=video after ${settleMs} ms`}`).toBe(`${label}: video let go`)
    const c0 = magerie._frameLoopCountsForTests()
    await wallSleep(1000)
    const c1 = magerie._frameLoopCountsForTests()
    const why = magerie._frameWantsReasonForTests() ?? "none"
    const n = c1.updates - c0.updates
    expect(`${label}: wants=${why}`).not.toBe(`${label}: wants=video`)
    // Before: the link ran at the screen's rate (~120 updates here).
    expect(`${label}: ${n < 10 ? "quiet" : `${n} updates in 1 s`} (wants=${why})`).toBe(`${label}: quiet (wants=${why})`)
}

/** The band clip's frame in the session texture once it equals `want`, within
 *  `ms` (timer polls only); otherwise what it held last. */
async function bandFrameLands(sid: string, want: number, ms: number): Promise<string> {
    let got: number | null = null
    const ok = await waitFor(() => {
        const st = magerie.video.getStatus(sid)
        got = st?.textureId ? bandFrameIn(st.textureId) : null
        return got === want
    }, ms)
    return ok ? `frame ${want}` : `held ${got === null ? "no readable texture" : `frame ${got}`}`
}

let clipPath = ""
async function clip(): Promise<string> {
    if (!clipPath) clipPath = await writeSolidRed(`${magerie.fs.tempDir}/frame-driver-video-${Date.now()}.mov`)
    return clipPath
}

describeIf(hooksPresent, "frame driver: a video session asks for frames only while it has work", () => {
    // An empty board: an earlier file's tree stays mounted until the next
    // mount, and a focused TextInput left there (frame-driver-caret's) drives
    // ~40 updates a second through every quiet window, with wants=none.
    beforeEach(() => { mountTestHarness(<View testID="fdv-empty" />) })

    test("a seek while paused and idle lands its frame with no input", async () => {
        if (!magerie.video?.isAvailable?.() || !magerie.gpu) return skip(missing("video", "gpu"))
        const src = await clip()
        expect(src.length > 0).toBe(true)
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(desc(src))
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.seek(sid, 1)
            expect(await waitFor(() => composeCount(sid) > 0, 3000)).toBe(true)
            await wallSleep(500)   // idle: the link has stopped
            const before = composeCount(sid)
            magerie.video.seek(sid, 7)
            await wallSleep(1500)  // one long wait, no polling, no input
            const st = magerie.video.getStatus(sid)
            expect(st ? Math.abs(st.time - 7) < 0.01 : false).toBe(true)
            expect(composeCount(sid)).toBeGreaterThan(before)
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("a seek whose frame can never land (the media became unreadable) still goes quiet", async () => {
        if (!magerie.video?.isAvailable?.() || !magerie.gpu) return skip(missing("video", "gpu"))
        // Its own copy of the clip: this case ruins the file.
        const src = await writeSolidRed(`${magerie.fs.tempDir}/frame-driver-video-junk-${Date.now()}.mov`)
        expect(src.length > 0).toBe(true)
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(desc(src))
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.seek(sid, 1)
            // Liveness: the session showed a frame from the good file.
            expect(await waitFor(() => composeCount(sid) > 0, 3000)).toBe(true)
            // The media turns unreadable; the next seek's reader cannot open
            // or read it, so its frame never lands (that stale generation
            // held the link at the screen rate for good).
            const ruined = magerie.fs.writeFile(src, "not a movie")
            // Windows refuses to overwrite a file the session holds open (error
            // 32, a sharing violation), so this precondition cannot be made
            // there; nor can the hold: WindowsVideoEngine::WantsTick has no
            // pending-seek term for a frame that never lands to keep alive.
            // #775 opens readers with write sharing, and this case runs there.
            if (!ruined.ok && magerie.platform === "windows") return skip(pending(775, "Windows: open media cannot be overwritten"))
            expect(ruined.ok).toBe(true)
            magerie.video.seek(sid, 5)
            await expectQuiet("a seek into unreadable media")
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("a scrub while paused (five seeks 50 ms apart) lands the last seek's frame, then goes quiet", async () => {
        if (!magerie.video?.isAvailable?.() || !magerie.gpu) return skip(missing("video", "gpu"))
        // A stale generation's frame can land after a newer Restart: Fill
        // drops it, and the newest generation's frame must still wake the loop.
        const bdesc = bandDescriptor(await bandClip())
        const times = [3, 9, 14, 6, 11].map(f => (f + 0.2) / BAND_CLIP.fps)
        const last = times[times.length - 1]
        const want = await bandScrubFrame(bdesc, last)   // fixture (ticks), before the session
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(bdesc)
        try {
            expect(sid.length > 0).toBe(true)
            // Liveness: the opening frame shows, and the scrub's target is another frame.
            expect(await waitFor(() => composeCount(sid) > 0, 3000)).toBe(true)
            expect(want).toBeGreaterThan(0)
            await wallSleep(500)   // idle: the link has stopped
            for (const t of times) {
                magerie.video.seek(sid, t)
                await wallSleep(50)
            }
            expect(await bandFrameLands(sid, want, 1500)).toBe(`frame ${want}`)
            expect(Math.abs((magerie.video.getStatus(sid)?.time ?? -1) - last) < 0.01).toBe(true)
            await expectQuiet("after the scrub")
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("a paused looping session at its very end (a Monitor after a global Pause) goes quiet", async () => {
        if (!magerie.video?.isAvailable?.() || !magerie.gpu) return skip(missing("video", "gpu"))
        // Only a playing session wraps; a paused one at the end stays there.
        // Windows WantsTick held loop-at-end as work Tick never did: ~60
        // updates a second, no presents.
        const src = await clip()
        expect(src.length > 0).toBe(true)
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(desc(src))
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.setLooping(sid, true)
            magerie.video.seek(sid, DUR)
            // Liveness: paused at the end, frame shown. The Mac's looping
            // clock reads the end as the next pass's start (0); Windows holds
            // DUR, the state its WantsTick term fired on.
            const atEnd = (t: number) => Math.abs(t - DUR) < 0.01 || (magerie.platform !== "windows" && t < 0.01)
            let last = "no status"
            const landed = await waitFor(() => {
                const st = magerie.video.getStatus(sid)
                last = st ? `playing ${st.playing}, time ${st.time.toFixed(3)}, composed ${composeCount(sid)}` : "no status"
                return !!st && !st.playing && atEnd(st.time) && composeCount(sid) > 0
            }, 3000)
            expect(landed ? "paused at the end" : last).toBe("paused at the end")
            await expectQuiet("looping, paused at the end")
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("a paused looping clip near its end shows its frame, then goes quiet", async () => {
        if (!magerie.video?.isAvailable?.() || !magerie.gpu) return skip(missing("video", "gpu"))
        // A held, bounded reader with loop on wraps in EndOfPassLocked and
        // reads into the next pass until the ring fills; the ring's front
        // then lies in the future, which is not frame work.
        const bdesc = bandDescriptor(await bandClip())
        const { fps, frames } = BAND_CLIP
        const t = (frames - 2 + 0.2) / fps   // two frames before the end
        const want = await bandScrubFrame(bdesc, t)   // fixture (ticks), before the session
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(bdesc)
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.setLooping(sid, true)
            expect(await waitFor(() => composeCount(sid) > 0, 3000)).toBe(true)
            magerie.video.seek(sid, t)
            expect(await bandFrameLands(sid, want, 1500)).toBe(`frame ${want}`)
            expect(magerie.video.getStatus(sid)?.playing).toBe(false)
            await expectQuiet("looping, paused near the end")
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("a slow live filter on a paused session: the paused retry still lands", async () => {
        if (!magerie.video?.isAvailable?.() || !magerie.gpu) return skip(missing("video", "gpu"))
        const src = await clip()
        expect(src.length > 0).toBe(true)
        const green = new Uint8Array(EW * EH * 4)
        for (let i = 0; i < EW * EH; i++) { green[i * 4 + 1] = 200; green[i * 4 + 3] = 255 }
        const greenId = magerie.gpu.createTextureFromRGBA(green, EW, EH)
        let requests = 0
        let slow = true
        // Until the first frame shows, the filter is slower than the 66 ms
        // preview budget, well inside the 1 s paused budget: the first compose
        // misses (unfiltered). From then on it answers at once, so the reader
        // fills its ring and holds well before the retry is due (0.5 s after
        // the miss is seen): only the retry term can wake the loop for it. A
        // filter slow on every frame kept the reader producing past the
        // deadline, and its frames' wakes ran the retry with that term removed
        // (the red check stayed green).
        magerie.video.setLiveFrameProvider((requestId, ref) => {
            if (ref !== "slow-green") { magerie.video.completeLiveFrame(requestId, ""); return }
            requests++
            if (slow) setTimeout(() => magerie.video.completeLiveFrame(requestId, greenId), 200)
            else magerie.video.completeLiveFrame(requestId, greenId)
        })
        magerie.video.setLivePreviewBudgetMs(null)
        magerie.video.setLivePausedBudgetMs(null)
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(desc(src, "slow-green"))
        try {
            expect(sid.length > 0).toBe(true)
            magerie.video.seek(sid, 3)
            // Liveness: the filter was asked, and the first frame shows unfiltered.
            expect(await waitFor(() => requests > 0 && composeCount(sid) > 0, 3000)).toBe(true)
            slow = false
            // The retry (0.5 s after the miss is seen, then 1 s) lands green.
            // One long wait, no polling: a getStatus or readback poll every
            // 100 ms gave Tick a pass at the deadline anyway, so the pin held
            // green with the retry term removed (red check, 996c31cc).
            await wallSleep(2500)
            expect(showsGreen(sid)).toBe(true)
        } finally {
            magerie.video.destroySession(sid)
            // Answer any late request with no output (the session is gone).
            magerie.video.setLiveFrameProvider((requestId) => magerie.video.completeLiveFrame(requestId, ""))
            magerie.gpu.releaseTexture(greenId)
        }
    })
})
