// Live frame service spike (#419 V3a / #455): compositor render thread ->
// main-thread JS provider -> texture back -> composited frame, pinned by
// pixels through a REAL playback session. Three paths: served (source
// replaced by the provider's output), explicit-fail (""), and true timeout
// (provider never answers) - both failure paths degrade to the unfiltered
// source frame.

import { skip, describe, test, expect, wallSleep, settle, missing } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"
import { isWindowsPlatform } from "../src/utils"

const EW = 64
const EH = 48
const EFPS = 8

// A boolean check that names itself when it fails ("Expected <check> to be
// ok"): a bare toBe(true) red says only "Expected false to be true", and this
// file's reds come from gate runs that cannot be re-run on demand.
function ok(cond: boolean, check: string): void {
    expect(cond ? "ok" : check).toBe("ok")
}

const writeSolidRed = (path: string) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: 2 * EFPS })

// Channel 1 is GREEN in both BGRA (Mac sessions) and RGBA layouts, so the
// green/red discrimination needs no per-platform offset for G; red uses the
// session convention (BGRA on Mac).
const R_OFF = isWindowsPlatform() ? 0 : 2
interface Px { red: number; green: number }
// A preview composite gives the provider 66 ms of REAL time, then renders the
// clip unfiltered (the designed degrade), and a paused session never retries.
// The SERVED checks assert that the provider's output reaches the frame, not
// how fast this machine answers, so they run under a raised budget (the #680
// recipe). Measured: block the main thread 150 ms per served request and the
// old test took the unfiltered red frame as its answer, 3 of 3, red with
// "Expected false to be true" in under 0.5 s: the gate red of 10 Oct.
// The explicit-fail, timeout and cooldown paths keep the production budget:
// they need the miss.
async function sampleServed(descJson: string, t: number): Promise<Px | null> {
    magerie.video.setLivePreviewBudgetMs(5000)
    try {
        return await sampleAt(descJson, t)
    } finally {
        magerie.video.setLivePreviewBudgetMs(null)
    }
}

async function sampleAt(descJson: string, t: number): Promise<Px | null> {
    const sid = magerie.video.createSession(descJson)
    if (!sid) return null
    try {
        magerie.video.seek(sid, t)
        let out: Px | null = null
        await settle(`a warm frame at ${t} s`, () => {
            const s = magerie.video.getStatus(sid)
            if (!s || !s.textureId) return false
            const rb = magerie.gpu?.readbackTexture(s.textureId)
            if (!rb || rb.width !== EW) return false
            const i = (18 * rb.width + 20) * 4
            const px = { red: rb.data[i + R_OFF], green: rb.data[i + 1] }
            if (px.red + px.green < 60) return false   // decoder warmup frame
            out = px
            return true
        })
        return out
    } finally {
        magerie.video.destroySession(sid)
    }
}

function liveDesc(srcPath: string, ref: string): string {
    return JSON.stringify({
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: 2,
        tracks: [{ clips: [{
            sourceRef: { path: srcPath, guid: "gLive" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1,
            liveFilter: ref,
        }] }],
    })
}

describe("Live frame service (#455 spike): compositor -> main-thread JS -> composited pixels", () => {
    test("served, explicit-fail, and timeout paths through a real session", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-455")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`))
        ok(srcPath.length > 0, "srcPath.length > 0")

        // ONE reusable green output texture: the engine retains the underlying
        // object per served frame, so completing many requests with the same
        // registry id is legal (and exercises exactly that contract).
        const green = new Uint8Array(EW * EH * 4)
        for (let i = 0; i < EW * EH; i++) { green[i * 4 + 1] = 200; green[i * 4 + 3] = 255 }
        const greenId = magerie.gpu.createTextureFromRGBA(green, EW, EH)

        let served = 0
        let starved = 0
        const clipTimes: number[] = []
        const frameDims: Array<[string, number, number]> = []
        magerie.video.setLiveFrameProvider((requestId, ref, sourceTextureId, clipTime, w, h) => {
            frameDims.push([ref, w, h])
            // Contract: sourceTextureId is engine-owned - never released here.
            if (ref === "solid-green") {
                served++
                clipTimes.push(clipTime)
                magerie.video.completeLiveFrame(requestId, greenId)
            } else if (ref === "explicit-fail") {
                magerie.video.completeLiveFrame(requestId, "")
            } else {
                starved++   // "never": let the compositor's timeout fire
            }
        })

        try {
            // Served: the provider's green replaces the red source frame.
            const filtered = await sampleServed(liveDesc(srcPath, "solid-green"), 0.5)
            ok(filtered !== null, "filtered !== null")
            ok(filtered!.green > 140, `filtered green > 140 (r=${filtered!.red} g=${filtered!.green}, served=${served})`)
            ok(filtered!.red < 60, `filtered red < 60 (r=${filtered!.red} g=${filtered!.green})`)
            ok(served > 0, "served > 0")
            // Clip-relative time arrived with the request (playback offset).
            ok(clipTimes.every(t => t >= 0 && t <= 2.01), "clipTimes.every(t => t >= 0 && t <= 2.01)")
            const oddDims = frameDims.filter(([, w, h]) => w !== EW || h !== EH)
            ok(oddDims.length === 0, `every request at ${EW}x${EH} (odd: ${oddDims.slice(0, 4).map(([r, w, h]) => `${r} ${w}x${h}`).join(", ")})`)

            // Explicit fail: "" resolves immediately -> unfiltered red.
            const failed = await sampleAt(liveDesc(srcPath, "explicit-fail"), 0.5)
            ok(failed !== null, "failed !== null")
            ok(failed!.red > 140, `explicit-fail red > 140 (r=${failed!.red} g=${failed!.green})`)
            ok(failed!.green < 60, "failed!.green < 60")

            // True timeout: provider never answers -> degrade, no hang/crash.
            const timedOut = await sampleAt(liveDesc(srcPath, "never"), 0.5)
            ok(timedOut !== null, "timedOut !== null")
            ok(timedOut!.red > 140, `timeout red > 140 (r=${timedOut!.red} g=${timedOut!.green})`)
            ok(starved > 0, "starved > 0")

            // Degrade hysteresis (#455, user-reported flicker): after a miss
            // the compositor stops asking for ~0.5s of composition time, so a
            // seek WITHIN the window renders unfiltered WITHOUT a new request,
            // and a seek past it retries. One session throughout (the cooldown
            // is per-compositor-instance state).
            const sid = magerie.video.createSession(liveDesc(srcPath, "never"))
            ok(sid.length > 0, "sid.length > 0")
            try {
                const sampleSid = async (t: number) => {
                    magerie.video.seek(sid, t)
                    await settle(`a red frame at ${t} s`, () => {
                        const st = magerie.video.getStatus(sid)
                        if (!st?.textureId) return false
                        const rb = magerie.gpu?.readbackTexture(st.textureId)
                        return !!rb && rb.data[(18 * rb.width + 20) * 4 + R_OFF] > 140
                    })
                }
                const base = starved
                await sampleSid(0.1)                    // miss -> cooldown till ~0.6
                const afterFirst = starved
                ok(afterFirst > base, `first seek asked (starved ${base} -> ${afterFirst})`)
                await sampleSid(0.3)                    // inside the window: no ask
                expect(starved).toBe(afterFirst)
                await sampleSid(1.5)                    // past the window: retry
                await settle("seek past the window asked again", () => starved > afterFirst, { diagnose: () => `starved ${afterFirst} -> ${starved}` })
            } finally {
                magerie.video.destroySession(sid)
            }

            // Degrade surfacing (#455 indicator): the missed ref is visible in
            // the 2s window; the SERVED ref ("solid-green") is not.
            const degraded = magerie.video.getLiveDegradedRefs()
            ok(degraded.includes("never"), "degraded.includes(\"never\")")
            ok(!(degraded.includes("solid-green")), "not degraded.includes(\"solid-green\")")
            console.log(`live-frame-service spike: served=${served} starved=${starved}`)

            // Real schema (#419 V3a): `filters` array - enabled-only refs
            // reach the provider newline-joined, in order; disabled dropped.
            const refsSeen: string[] = []
            const seenTimes: number[] = []
            const schemaDesc = JSON.stringify({
                schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: 1,
                tracks: [{ clips: [{
                    sourceRef: { path: srcPath, guid: "gLive" },
                    // ClipClock: speed 2 + sourceIn 0.5 -> clipTime = t*2 + 0.5.
                    timelineStart: 0, duration: 1, sourceIn: 0.5, speed: 2,
                    filters: [
                        { ref: "solid-green" },
                        { ref: "disabled-one", enabled: false },
                        { ref: "second" },
                    ],
                }] }],
            })
            magerie.video.setLiveFrameProvider((requestId, ref, _src, clipTime) => {
                refsSeen.push(ref)
                seenTimes.push(clipTime)
                magerie.video.completeLiveFrame(requestId, greenId)
            })
            const viaSchema = await sampleServed(schemaDesc, 0.4)
            ok(viaSchema !== null, "viaSchema !== null")
            ok(viaSchema!.green > 140, "viaSchema!.green > 140")
            ok(refsSeen.length > 0, "refsSeen.length > 0")
            ok(refsSeen.every(r => r === "solid-green\nsecond"), "refsSeen.every(r => r === \"solid-green\\nsecond\")")
            // ClipClock: source time = t*2 + 0.5. The >= 0.49 LOWER bound is
            // the pin: without the sourceIn offset a clip-head render would
            // arrive at 0, and without the speed factor times cap at 1.0.
            ok(seenTimes.length > 0, "seenTimes.length > 0")
            ok(seenTimes.every(t => t >= 0.49 && t <= 2.52), "seenTimes.every(t => t >= 0.49 && t <= 2.52)")
        } finally {
            magerie.gpu.releaseTexture(greenId)
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
        }
    })
})

// The compositor samples a served frame on its own command queue (#946). The
// filter wrote that frame on the app queue, and some kernels commit without
// waiting, so nothing ordered the composite after them: it could sample the
// frame before it was written. Here the provider's answer is still on the GPU
// when it completes: a long chain of full-size blends, each committed without
// a wait, then a resize to the frame. The composite must show its green, not
// the unwritten texture behind it.
describe("A served frame still on the app queue composites as written (#946)", () => {
    test("the composite waits for the provider's GPU work", async () => {
        const gpu = magerie.gpu
        if (!magerie.video.isAvailable() || !gpu) return skip(missing("video", "gpu"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-946")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`))
        ok(srcPath.length > 0, "srcPath.length > 0")
        const green = new Uint8Array(EW * EH * 4)
        for (let i = 0; i < EW * EH; i++) { green[i * 4 + 1] = 200; green[i * 4 + 3] = 255 }
        const greenId = gpu.createTextureFromRGBA(green, EW, EH)
        const answers: string[] = []
        let served = 0
        magerie.video.setLivePreviewBudgetMs(5000)
        try {
            magerie.video.setLiveFrameProvider((requestId) => {
                // Neither blendTextures nor resizeTexture waits for its own
                // work: the queue is still busy when this answers.
                let cur = gpu.resizeTexture(greenId, 4096, 4096)
                for (let i = 0; i < 40; i++) {
                    const next = gpu.blendTextures(cur, cur, 0, 1)
                    gpu.releaseTexture(cur)
                    cur = next
                }
                const out = gpu.resizeTexture(cur, EW, EH)
                gpu.releaseTexture(cur)
                answers.push(out)
                served++
                magerie.video.completeLiveFrame(requestId, out)
            })
            const sid = magerie.video.createSession(liveDesc(srcPath, "slow-gpu-green"))
            ok(!!sid, "createSession")
            try {
                magerie.video.seek(sid!, 0.4)
                let last: Px | null = null
                await settle("the composite shows the provider's green", () => {
                    if (served === 0) return false
                    const s = magerie.video.getStatus(sid!)
                    if (!s || !s.textureId) return false
                    const rb = gpu.readbackTexture(s.textureId)
                    if (!rb || rb.width !== EW) return false
                    const i = (18 * rb.width + 20) * 4
                    last = { red: rb.data[i + R_OFF], green: rb.data[i + 1] }
                    return last.green > 140 && last.red < 60
                }, { budgetMs: 4000, diagnose: () => `served ${served}, last composite pixel ${JSON.stringify(last)}` })
            } finally {
                magerie.video.destroySession(sid!)
            }
        } finally {
            magerie.video.setLivePreviewBudgetMs(null)
            for (const id of answers) gpu.releaseTexture(id)
            gpu.releaseTexture(greenId)
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
        }
    })
})

// Paused live-filter retry (core/video/LiveRetryClock.h). A PAUSED session
// whose frame missed the live budget used to show the unfiltered source until
// the user nudged it: it recomposes only on a new frame or seek, and the 0.5 s
// composition-time cooldown never expires while the playhead stands still.
// These run at the PRODUCTION budget: the miss is the subject.
describe("Paused live-filter retry: a missed budget is asked again until the filtered frame lands", () => {
    const busyWait = (ms: number) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { /* stall */ } }
    const isGreenAt = (sid: string): boolean => {
        const st = magerie.video.getStatus(sid)
        if (!st?.textureId) return false
        const rb = magerie.gpu?.readbackTexture(st.textureId)
        if (!rb || rb.width !== EW) return false
        const i = (18 * rb.width + 20) * 4
        return rb.data[i + 1] > 140 && rb.data[i + R_OFF] < 60
    }

    test("a filter slower than the preview budget lands on the paused retry, in a bounded number of asks", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-retry")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`))
        ok(srcPath.length > 0, "srcPath.length > 0")
        const green = new Uint8Array(EW * EH * 4)
        for (let i = 0; i < EW * EH; i++) { green[i * 4 + 1] = 200; green[i * 4 + 3] = 255 }
        const greenId = magerie.gpu.createTextureFromRGBA(green, EW, EH)

        // A filter that ALWAYS takes 150 ms: every preview composite (66 ms)
        // misses it, so the opening frame and the seek both draw unfiltered,
        // and only a retry under the paused budget (1 s) can land it.
        let asked = 0
        magerie.video.setLiveFrameProvider((requestId, ref) => {
            if (ref !== "slow-green") { magerie.video.completeLiveFrame(requestId, ""); return }
            asked++
            busyWait(150)
            magerie.video.completeLiveFrame(requestId, greenId)
        })
        magerie.video.setLivePreviewBudgetMs(null)
        magerie.video.setLivePausedBudgetMs(null)
        const sid = magerie.video.createSession(liveDesc(srcPath, "slow-green"))
        try {
            ok(sid.length > 0, "sid.length > 0")
            magerie.video.seek(sid, 0.5)   // paused throughout: the test never plays it
            // Liveness: the seek's composite asked and could not have landed.
            await settle("asked > 0", () => asked > 0, { budgetMs: 8000 })
            await settle("the green frame", () => isGreenAt(sid), { budgetMs: 6000 })
            // Bounded: the asks stop while it stays paused. The Mac reader
            // also composes ahead (to the end of this 2 s clip), each ask
            // landing too.
            let stable = false
            for (let i = 0; i < 8 && !stable; i++) {
                const before = asked
                await wallSleep(500)
                stable = asked === before
            }
            ok(stable, "stable")
            ok(asked <= 24, "asked <= 24")
            ok(!(magerie.video.getStatus(sid)?.playing), "not magerie.video.getStatus(sid)?.playing")
        } finally {
            magerie.video.destroySession(sid)
            magerie.gpu.releaseTexture(greenId)
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
        }
    })

    // 1800 ms pins the wait: the second retry then asks past 3 s, as under
    // load, and a fixed 3 s window read "Expected 4 to be 3".
    for (const budgetMs of [200, 1800]) {
        test(`a filter that misses even the paused budget gives up and stays degraded (paused budget ${budgetMs} ms)`, { timeout: 30000 }, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-retry")
            magerie.fs.mkdir(dir, true)
            const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`))
            ok(srcPath.length > 0, "srcPath.length > 0")
            const green = new Uint8Array(EW * EH * 4)
            for (let i = 0; i < EW * EH; i++) { green[i * 4 + 1] = 200; green[i * 4 + 3] = 255 }
            const greenId = magerie.gpu.createTextureFromRGBA(green, EW, EH)
            // Never answers: every composite times out. A 200 ms paused budget
            // reaches the give-up in about 2 s (0.5 s, 0.2 s, 1 s, 0.2 s);
            // 1800 ms in about 5 s.
            let asked = 0
            magerie.video.setLiveFrameProvider(() => { asked++ })
            magerie.video.setLivePreviewBudgetMs(null)
            magerie.video.setLivePausedBudgetMs(budgetMs)
            // A composite's request counts whether the provider saw it or #768
            // dropped it: the first one has only the 66 ms preview budget, and a
            // main thread that reaches it later than that finds it abandoned and
            // drops it (on Windows in 3 file runs of 7), so the first ask the
            // provider sees would be the first retry.
            const dropped0 = magerie.video._liveRequestsDroppedForTests()
            const requests = () => asked + (magerie.video._liveRequestsDroppedForTests() - dropped0)
            const sid = magerie.video.createSession(liveDesc(srcPath, "never-lands"))
            try {
                magerie.video.seek(sid, 0.5)
                await settle("requests() > 0", () => requests() > 0, { budgetMs: 8000 })
                const firstRequests = requests()
                // The retries are stepped from Tick with no time bound on the
                // give-up (core/video/LiveRetryClock.h): wait for the give-up
                // itself, not a fixed 3 s.
                const gaveUp = () => magerie.video._liveFailedRefsForTests().includes("never-lands")
                await settle("the paused retries gave up", gaveUp,
                    { budgetMs: 10000, diagnose: () => `requests ${requests()} (first ${firstRequests})` })
                // Liveness: it did retry (at least two more requests after the first).
                ok(requests() >= firstRequests + 2, "requests() >= firstRequests + 2")
                const requestsAtGiveUp = requests()
                // Past the 2 s miss window, it neither asks again nor drops the
                // degrade: the failed ref keeps "Can't keep up" up for the clip.
                await wallSleep(2500)
                expect(requests()).toBe(requestsAtGiveUp)
                ok(magerie.video.getLiveDegradedRefs().includes("never-lands"), "magerie.video.getLiveDegradedRefs().includes(\"never-lands\")")
                // A user seek starts over: the failure is cleared (the filter
                // answers now, so no fresh miss lists it again).
                magerie.video.setLiveFrameProvider((requestId) => magerie.video.completeLiveFrame(requestId, greenId))
                magerie.video.seek(sid, 0.25)
                ok(!(magerie.video.getLiveDegradedRefs().includes("never-lands")), "not magerie.video.getLiveDegradedRefs().includes(\"never-lands\")")
                ok(!gaveUp(), "the seek cleared the give-up")
            } finally {
                magerie.video.setLivePausedBudgetMs(null)
                magerie.gpu.releaseTexture(greenId)
                magerie.video.destroySession(sid)
                try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
            }
        })
    }

    test("an explicit failure is an answer: a paused session does not ask again", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-retry")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`))
        ok(srcPath.length > 0, "srcPath.length > 0")
        let asked = 0
        magerie.video.setLiveFrameProvider((requestId) => {
            asked++
            magerie.video.completeLiveFrame(requestId, "")
        })
        magerie.video.setLivePreviewBudgetMs(null)
        const sid = magerie.video.createSession(liveDesc(srcPath, "fails"))
        try {
            magerie.video.seek(sid, 0.5)
            // Liveness: the frame was asked for and answered "".
            await settle("asked > 0", () => asked > 0, { budgetMs: 8000 })
            await settle("a composed frame", () => {
                const st = magerie.video.getStatus(sid)
                return (st?.composeCount ?? 0) > 0
            })
            // The seek's own asks (and the Mac reader's compose-ahead) land
            // with no time bound: wait until none is queued and none came for
            // 300 ms, under the first retry's 0.5 s (kFirstSec,
            // core/video/LiveRetryClock.h), so a retry still shows below.
            let last = asked, since = Date.now()
            await settle("the seek's asks answered, then quiet for 300 ms", () => {
                if (asked !== last) { last = asked; since = Date.now() }
                return magerie.video._liveRequestsQueuedForTests("fails") === 0 && Date.now() - since >= 300
            }, { budgetMs: 8000, diagnose: () => `asked ${asked}, queued ${magerie.video._liveRequestsQueuedForTests("fails")}` })
            const settled = asked
            await wallSleep(1500)  // three retry windows' worth
            expect(asked).toBe(settled)
        } finally {
            magerie.video.destroySession(sid)
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
        }
    })
})

describe("A live request nobody waits for never reaches the provider (#768)", () => {
    const busyWait = (ms: number) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { /* stall */ } }

    test("a gone owner's request and a budget-abandoned request are dropped; a live one is served", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // Refs unique to this run, so a late request from another file's
        // session can never be mistaken for one of these.
        const tag = Date.now().toString(36)
        const ALIVE = `alive-${tag}`, GONE = `gone-${tag}`, LATE = `late-${tag}`
        const seen: string[] = []
        magerie.video.setLiveFrameProvider((requestId, ref) => {
            if (ref.endsWith(tag)) seen.push(ref)
            magerie.video.completeLiveFrame(requestId, "")
        })
        const dropped0 = magerie.video._liveRequestsDroppedForTests()

        // Positive control: a live owner within its budget reaches the provider.
        ok(magerie.video._postLiveRequestForTests(ALIVE, 2000, true), "the alive request posted")
        await settle(`the alive request reached the provider (${seen.join(" ")})`, () => seen.includes(ALIVE), { budgetMs: 3000 })

        // A destroyed session's request: its owner is gone before main gets to it.
        ok(magerie.video._postLiveRequestForTests(GONE, 2000, false), "the gone-owner request posted")
        // A request whose 5 ms budget runs out while the main thread is busy:
        // the compositor has moved on before main reaches it.
        ok(magerie.video._postLiveRequestForTests(LATE, 5, true), "the late request posted")
        busyWait(150)
        await settle(`both unwanted requests were dropped (${magerie.video._liveRequestsDroppedForTests() - dropped0})`, () => magerie.video._liveRequestsDroppedForTests() - dropped0 >= 2, { budgetMs: 3000 })
        await wallSleep(200)
        ok(!seen.includes(GONE), `the gone owner's request never reached the provider (${seen.join(" ")})`)
        ok(!seen.includes(LATE), `the abandoned request never reached the provider (${seen.join(" ")})`)
    })

    // The batch-14 red (#768): the live-frame test destroys a session and
    // installs the next provider in one JS turn. A request the session posted
    // to main during a stall was still queued, and it ran into the NEXT
    // provider with the old ref. Real sessions, both ways a request goes
    // unwanted: its budget runs out during the stall, or (with a long budget)
    // its owner is destroyed while it waits.
    for (const longBudget of [false, true]) {
        test(`a destroyed session's queued request never reaches the next provider (${longBudget ? "owner gone" : "budget abandoned"})`, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-768")
            magerie.fs.mkdir(dir, true)
            const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`))
            ok(srcPath.length > 0, "the source clip was written")
            const tag = Date.now().toString(36)
            const TRIALS = 6
            let late = 0
            let degradedGone = 0
            // Owner-gone trials serve the opening ask for real, so the ref is
            // clear before the stall: a dropped request must not mark it
            // degraded again (batch 17's red, a served ref reported degraded).
            const green = new Uint8Array(EW * EH * 4)
            for (let i = 0; i < EW * EH; i++) { green[i * 4 + 1] = 200; green[i * 4 + 3] = 255 }
            const greenId = magerie.gpu.createTextureFromRGBA(green, EW, EH)
            const dropped0 = magerie.video._liveRequestsDroppedForTests()
            if (longBudget) magerie.video.setLivePreviewBudgetMs(5000)
            try {
                for (let i = 0; i < TRIALS; i++) {
                    const OLD = `old-${tag}-${i}`
                    let asks = 0
                    // Answers at once: the opening frame resolves and the
                    // session sits idle at its seek.
                    magerie.video.setLiveFrameProvider((requestId, ref) => {
                        if (ref === OLD) asks++
                        magerie.video.completeLiveFrame(requestId, longBudget && ref === OLD ? greenId : "")
                    })
                    const sid = magerie.video.createSession(liveDesc(srcPath, OLD))
                    ok(sid.length > 0, `trial ${i}: the session opened`)
                    magerie.video.seek(sid, 0.1)
                    await settle(`trial ${i}: the session asked`, () => asks > 0, { budgetMs: 6000 })
                    await wallSleep(100)
                    // Past the cooldown, so the seek asks again. Main stays
                    // stalled until that ask is QUEUED behind it (a fixed
                    // stall only sometimes caught one under load), then the
                    // session goes and the next provider is installed in the
                    // same turn.
                    magerie.video.seek(sid, 1.25)
                    const stallStart = Date.now()
                    while (magerie.video._liveRequestsQueuedForTests(OLD) === 0 && Date.now() - stallStart < 5000) { /* main stalled */ }
                    ok(magerie.video._liveRequestsQueuedForTests(OLD) > 0, `trial ${i}: an ask was queued behind the stalled main thread within 5 s`)
                    magerie.video.destroySession(sid)
                    const seen: string[] = []
                    magerie.video.setLiveFrameProvider((requestId, ref) => {
                        seen.push(ref)
                        magerie.video.completeLiveFrame(requestId, "")
                    })
                    // Main takes the queued ask (drops it, or a bug delivers
                    // it) when it next runs: wait for that, not a fixed 150 ms.
                    await settle(`trial ${i}: the queued ask was taken`, () => magerie.video._liveRequestsQueuedForTests(OLD) === 0, { budgetMs: 6000 })
                    late += seen.filter((r) => r === OLD).length
                    if (longBudget && magerie.video.getLiveDegradedRefs().includes(OLD)) degradedGone++
                }
            } finally {
                if (longBudget) magerie.video.setLivePreviewBudgetMs(null)
                magerie.gpu.releaseTexture(greenId)
                try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
            }
            const dropped = magerie.video._liveRequestsDroppedForTests() - dropped0
            ok(dropped + late >= TRIALS, `each trial's queued request was dropped or delivered (dropped ${dropped}, late ${late})`)
            ok(late === 0, `no destroyed session's request reached the next provider (${late} over ${TRIALS} trials)`)
            ok(degradedGone === 0, `no destroyed session's dropped request marked its ref degraded (${degradedGone} over ${TRIALS} trials)`)
        })
    }
})
