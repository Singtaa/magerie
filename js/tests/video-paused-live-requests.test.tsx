// A paused session composes the frame it shows and a few after it, then
// nothing: no live filter request past them (#762).
//
// Before: the playback session pulled at most a few frames ahead of the
// clock, but the AVAssetReader under it was opened to the end of the clip,
// and AVAssetReaderVideoCompositionOutput composes ahead through its whole
// time range on its own. A session paused at 0.5 s of a 2 s clip composed
// 0 to 1.75 s, every frame a request to the live filter graph.
// Here a 10 s clip makes that unmissable: the reader of a paused
// seek to 6 s ran on to the clip's end, and a pause after a play kept the
// playing reader composing on.
//
// Every request's clip time is recorded (speed 1, sourceIn 0: clip time is
// timeline time). The provider answers at once, and the preview budget is
// raised, so no miss starts a cooldown that would hide requests.

import { skip, describe, test, expect, advanceFrames, wallSleep, missing } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"
import { isWindowsPlatform } from "../src/utils"

const EW = 64
const EH = 48
const EFPS = 8
const DUR = 10
// The frame shown and the few after it a paused session may compose
// (kFramesAhead = 4), with a frame of slack for the one at the bound.
const AHEAD = 6 / EFPS
// A pause stops a playing reader with no time bound: its close runs on the
// session's queue after any fill still running, and the composition output
// composes ahead on its own (measured: up to 0.82 s past the pause in a
// loaded full). No number is written for it, so the bound is in clip time,
// with slack: #762 composed on to the clip's end, 3.7 s past here.
const PLAY_AHEAD = 1.5

/** Tick the engine the way the app's frame loop does until `check` holds. */
async function tickUntil(check: () => boolean, timeoutMs = 8000): Promise<boolean> {
    const start = Date.now()
    while (!check()) {
        if (Date.now() - start > timeoutMs) return false
        advanceFrames(1)
        await wallSleep(8)
    }
    return true
}

async function tickFor(ms: number): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < ms) { advanceFrames(1); await wallSleep(8) }
}

const writeSolidRed = (path: string) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: DUR * EFPS })

function liveDesc(srcPath: string): string {
    return JSON.stringify({
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: DUR,
        tracks: [{ clips: [{
            sourceRef: { path: srcPath, guid: "gPausedLive" }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1,
            liveFilter: "paused-green",
        }] }],
    })
}

// Green in channel 1 in both layouts (the provider's output landed).
function showsGreen(sid: string): boolean {
    const st = magerie.video.getStatus(sid)
    if (!st?.textureId) return false
    const rb = magerie.gpu?.readbackTexture(st.textureId)
    if (!rb || rb.width !== EW) return false
    const i = (18 * rb.width + 20) * 4
    const red = rb.data[i + (isWindowsPlatform() ? 0 : 2)]
    return rb.data[i + 1] > 140 && red < 60
}

interface Req { clipTime: number; at: number }

describe("video: a paused session composes what it shows, then stops (#762)", () => {
    test("a paused seek and a pause after a play ask the live filter for a few frames, never the rest of the clip", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-paused-live")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red10-${Date.now()}.mp4`))
        expect(srcPath.length > 0).toBe(true)

        const green = new Uint8Array(EW * EH * 4)
        for (let i = 0; i < EW * EH; i++) { green[i * 4 + 1] = 200; green[i * 4 + 3] = 255 }
        const greenId = magerie.gpu.createTextureFromRGBA(green, EW, EH)
        const reqs: Req[] = []
        magerie.video.setLiveFrameProvider((requestId, ref, _src, clipTime) => {
            if (ref === "paused-green") reqs.push({ clipTime, at: Date.now() })
            magerie.video.completeLiveFrame(requestId, ref === "paused-green" ? greenId : "")
        })
        magerie.video.setLivePreviewBudgetMs(5000)
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(liveDesc(srcPath))
        try {
            expect(sid.length > 0).toBe(true)

            // 1. A paused seek to 6 s: the filtered frame lands (liveness),
            //    then the requests settle.
            magerie.video.seek(sid, 6)
            const landed = await tickUntil(() => {
                const st = magerie.video.getStatus(sid)
                return !!st && Math.abs(st.time - 6) < 0.01 && showsGreen(sid)
            })
            expect(landed).toBe(true)
            await tickFor(1000)
            // Only the opening frame's few (from 0) and the seek's few (from 6).
            const stray = reqs.filter(r => !(r.clipTime <= AHEAD + 1e-3 || (r.clipTime >= 6 - 1e-3 && r.clipTime <= 6 + AHEAD + 1e-3)))
            expect(stray.map(r => r.clipTime.toFixed(3)).slice(0, 8)).toEqual([])
            const settled = reqs.length
            await tickFor(500)
            expect(reqs.length).toBe(settled)

            // 2. Play a moment, pause: once the pause has taken, nothing more
            //    is composed (the playing reader stops with it).
            magerie.video.play(sid)
            const moved = await tickUntil(() => (magerie.video.getStatus(sid)?.time ?? 6) > 6.3, 4000)
            expect(moved).toBe(true)
            magerie.video.pause(sid)
            const p = magerie.video.getStatus(sid)!.time
            const atPause = reqs.length
            // The reader's last requests land when they land: wait until none
            // is queued and none came for 300 ms.
            let last = reqs.length, since = Date.now()
            const quiet = await tickUntil(() => {
                if (reqs.length !== last) { last = reqs.length; since = Date.now() }
                return magerie.video._liveRequestsQueuedForTests("paused-green") === 0 && Date.now() - since >= 300
            })
            expect(quiet).toBe(true)
            expect(magerie.video.getStatus(sid)!.playing).toBe(false)
            const far = reqs.slice(atPause).filter(r => r.clipTime > p + PLAY_AHEAD)
            expect(far.map(r => `${r.clipTime.toFixed(3)} (paused at ${p.toFixed(3)})`).slice(0, 8)).toEqual([])
            // Then nothing: the reader has stopped.
            const stopped = reqs.length
            await tickFor(1000)
            expect(reqs.slice(stopped).map(r => `${r.clipTime.toFixed(3)} (paused at ${p.toFixed(3)})`).slice(0, 8)).toEqual([])

            // 3. The bound is for a paused session only. Under the playback
            //    clock override (the demo recorder) the synchronizer never
            //    runs, so a seek while that clock plays must still read on:
            //    a new frame lands at every step of the clock, past the few
            //    a paused session would stop at.
            magerie.video.setPlaybackClockMs(0)
            magerie.video.play(sid)
            magerie.video.seek(sid, 3)
            const steps: number[] = []
            for (let ms = 125; ms <= 1000; ms += 125) {
                const before = magerie.video.getStatus(sid)?.composeCount ?? 0
                magerie.video.setPlaybackClockMs(ms)
                const ok = await tickUntil(() => {
                    const st = magerie.video.getStatus(sid)
                    return !!st && !st.clockPending && (st.composeCount ?? 0) > before
                }, 4000)
                if (!ok) steps.push(ms)
            }
            expect(steps).toEqual([])
            expect(Math.abs(magerie.video.getStatus(sid)!.time - 4) < 1e-6).toBe(true)
        } finally {
            magerie.video.setPlaybackClockMs(null)
            magerie.video.destroySession(sid)
            magerie.video.setLivePreviewBudgetMs(null)
            magerie.gpu.releaseTexture(greenId)
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
        }
    })
})
