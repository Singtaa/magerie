// Which frame a looping session shows across each loop wrap (#764).
//
// The clip is frame-coded: ramp8-audio.mp4 is 8 fps for 2 s with a 440 Hz
// tone, and frame n is filled with R = 16n, so the session's texture names
// the frame it shows. Read at every display refresh (~16 ms, the engine's
// Tick then a readback), a frame lasts 125 ms, about eight reads.
//
// Mac, before: at every wrap the new pass never showed its frame 1. Frame 0
// stayed up until the clock was past frame 1, then frame 2 appeared (0.004 ->
// 0.243 s, 4 of 4 wraps). The first wrap after a resume also held frame 0
// about 205 ms: the clock sat at 0.000 for ~80 ms there.

import { describe, test, expect, skip, advanceFrames, wallSleep, repoPath, missing } from "./framework"
import { makeSingleClipDescriptor } from "../src/video"

const FPS = 8
const STEP = 16
/** Where the clip resumes, and how long the window waits for the clock to
 *  move after the play before it gives up. */
const RESUME_AT = 1.2
const START_DEADLINE_MS = 3000
/** How long the warm-up waits for the session's first frame. A session's
 *  decoder opens on its own thread, 1-1.5 s after the create under a build's
 *  load on Windows, and its clock runs meanwhile over a texture still black. */
const OPEN_DEADLINE_MS = 10_000
const INFO = { duration: 2, fps: FPS, width: 64, height: 48, rotation: 0, hasAudio: true, codec: "avc1" }

interface Read { at: number; t: number; idx: number; composed: number }

/** Frame index shown in the session's texture (centre pixel), or -1 when it
 *  shows no frame of the clip (the black a session starts with). */
function shownFrame(textureId: string | undefined): number {
    if (!textureId) return -1
    const rb = magerie.gpu!.readbackTexture(textureId)
    if (!rb || rb.width <= 0) return -1
    const o = ((rb.height >> 1) * rb.width + (rb.width >> 1)) * 4
    // BGRA or RGBA: the green channel is 255 - R, so take the channel whose
    // complement it is (B is the constant 128).
    const g = rb.data[o + 1]
    const rFirst = Math.abs(rb.data[o] + g - 255) <= 8
    const r = rFirst ? rb.data[o] : rb.data[o + 2]
    const b = rFirst ? rb.data[o + 2] : rb.data[o]
    if (Math.abs(r + g - 255) > 8 || Math.abs(b - 128) > 16) return -1
    return Math.round(r / STEP)
}

/** Loop the clip, resume it at RESUME_AT, and read the shown frame for `ms`
 *  from the clock's first move. */
async function watch(sid: string, ms: number): Promise<Read[]> {
    magerie.video.setLooping(sid, true)
    // Warm-up, until the clock moves and the session has drawn a frame: a
    // session's first play starts the audio device, and its decoder may
    // still be opening (#1019). This test is about the wraps, not the open.
    magerie.video.play(sid)
    let s = Date.now()
    while (Date.now() - s < OPEN_DEADLINE_MS) {
        advanceFrames(1)
        const st = magerie.video.getStatus(sid)
        if ((st?.time ?? 0) >= 0.05 && shownFrame(st?.textureId) >= 0) break
        await wallSleep(16)
    }
    magerie.video.pause(sid)
    magerie.video.seek(sid, RESUME_AT)
    // Paused at the resume point, with its frame drawn.
    const resumeFrame = Math.floor(RESUME_AT * FPS)
    s = Date.now()
    while (Date.now() - s < 3000) {
        advanceFrames(1)
        const st = magerie.video.getStatus(sid)
        if (st && !st.playing && Math.abs(st.time - RESUME_AT) < 0.01 && shownFrame(st.textureId) === resumeFrame) break
        await wallSleep(16)
    }
    magerie.video.play(sid)
    // The window runs from the clock's first move, not from the play: a
    // resume holds the clock until its sound is queued, about 100 ms idle and
    // up to 530 ms under a build's load on the Mac, and a window counted from
    // the play left the second wrap too few reads to be judged (#1019).
    const out: Read[] = []
    const start = Date.now()
    let movedAt = -1
    for (;;) {
        const at = Date.now() - start
        if (movedAt >= 0 ? at - movedAt >= ms : at >= START_DEADLINE_MS) break
        advanceFrames(1)
        const st = magerie.video.getStatus(sid)
        const t = st?.time ?? -1
        if (movedAt < 0 && t >= 0 && Math.abs(t - RESUME_AT) > 1e-3) movedAt = at
        out.push({ at, t, idx: shownFrame(st?.textureId), composed: st?.composeCount ?? -1 })
        await wallSleep(16)
    }
    magerie.video.pause(sid)
    return out
}

/** Per wrap (the shown frame drops from the last quarter to the first) with
 *  at least 500 ms of reads after it: the frames shown from the wrap until
 *  frame 3, in order, and how long frame 0 stayed up. */
function wraps(reads: Read[]): { frames: number[]; zeroMs: number; at: number }[] {
    const found: { frames: number[]; zeroMs: number; at: number }[] = []
    for (let i = 1; i < reads.length; i++) {
        const a = reads[i - 1].idx, b = reads[i].idx
        if (!(a >= FPS * 2 * 0.75 && b >= 0 && b < FPS * 2 * 0.25)) continue
        if (reads[reads.length - 1].at - reads[i].at < 500) break
        const frames: number[] = []
        let zeroFrom = -1, zeroTo = -1
        for (let j = i; j < reads.length && reads[j].idx < 3; j++) {
            const f = reads[j].idx
            if (frames[frames.length - 1] !== f) frames.push(f)
            if (f === 0) { if (zeroFrom < 0) zeroFrom = reads[j].at; zeroTo = reads[j].at }
        }
        found.push({ frames, zeroMs: zeroFrom < 0 ? 0 : zeroTo - zeroFrom, at: reads[i].at })
    }
    return found
}

/** The longest the clock stood still while playing, once it first moved
 *  after the resume (a resume takes ~100 ms to start the sound). */
function longestStill(reads: Read[]): { ms: number; at: number; t: number } {
    const moved = reads.findIndex((r, i) => i > 0 && r.t !== reads[0].t)
    let best = { ms: 0, at: -1, t: -1 }
    let from = moved
    for (let i = moved + 1; moved > 0 && i < reads.length; i++) {
        if (Math.abs(reads[i].t - reads[from].t) > 1e-4) { from = i; continue }
        const ms = reads[i].at - reads[from].at
        if (ms > best.ms) best = { ms, at: reads[from].at, t: reads[from].t }
    }
    return best
}

describe("Video loop wrap: frames (#764)", () => {
    test("every wrap shows the new pass's frames in order, frame 1 included", { timeout: 30000 }, async () => {
        if (!magerie.video.capabilities().playback || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = repoPath("js/tests/fixtures/video/ramp8-audio.mp4")
        const sid = magerie.video.createSession(JSON.stringify(makeSingleClipDescriptor({ path, guid: "wrap-frames-8" }, INFO)))
        let reads: Read[] = []
        try {
            // Wraps ~0.8 and ~2.8 s after the clock moves; each is judged on 500 ms after it.
            reads = await watch(sid, 3700)
        } finally {
            magerie.video.destroySession(sid)
        }
        const found = wraps(reads)
        // Liveness: the texture decodes to frame numbers, and it looped twice.
        const shown = reads.map(r => r.idx).filter((f, i, a) => i === 0 || f !== a[i - 1]).join(",")
        const moved = reads.find(r => r.t >= 0 && Math.abs(r.t - RESUME_AT) > 1e-3)
        // On a miss, every read where the clock, the shown frame or the
        // session's composite count changed (ms:clock s:frame:composites),
        // untruncated: the expect message is cut short.
        if (found.length < 2) {
            const trace = reads.filter((r, i) => i === 0 || r.t !== reads[i - 1].t || r.idx !== reads[i - 1].idx || r.composed !== reads[i - 1].composed)
            console.log(`[#1019] loop-wrap reads: ${trace.map(r => `${r.at}:${r.t.toFixed(3)}:${r.idx}:${r.composed}`).join(" ")}`)
        }
        expect(`${reads.filter(r => r.idx >= 0).length > reads.length / 2 ? "decoded" : "not decoded"}, ${found.length >= 2 ? "2+ wraps" : `${found.length} wraps (clock moved ${moved ? `at ${moved.at} ms` : `not in ${START_DEADLINE_MS} ms`}; frames shown: ${shown})`}`).toBe("decoded, 2+ wraps")
        // At each wrap frames 0, 1, 2 in turn, and frame 0 up for about its
        // own 125 ms (a read every ~16 ms: 160 ms is one read late either side).
        const verdicts = found.map((w, k) => {
            const ok = w.frames.join(",") === "0,1,2" && w.zeroMs <= 160
            return ok ? `wrap ${k + 1}: ok` : `wrap ${k + 1} (${w.at} ms): frames ${w.frames.join(",")}, frame 0 up ${w.zeroMs} ms`
        })
        expect(verdicts.join("; ")).toBe(found.map((_, k) => `wrap ${k + 1}: ok`).join("; "))
        // The clock runs through every wrap: a read every ~16 ms, so 50 ms
        // still is three reads in a row.
        const still = longestStill(reads)
        expect(still.ms <= 50 ? "the clock never stood still" : `the clock stood at ${still.t.toFixed(3)} for ${still.ms} ms (from ${still.at} ms)`).toBe("the clock never stood still")
    })
})
