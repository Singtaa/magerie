// Signal-driven parameters, end to end (docs/signal-design.md).
//
// THE DRIVING CASE: a screencast editor wants a graphic to appear whenever the
// narrator is speaking. Here that is a real audio file on disk, decoded by the
// real native envelope, through the real Audio Level and Gate executors, bound
// to a real clip's opacity by the real Video Timeline executor, and read back
// as PIXELS - from a playback session at several times (including a scrub to an
// arbitrary one) and from an EXPORTED file.
//
// The break-it-on-purpose test feeds a silent file through the identical chain
// and asserts the graphic never appears. Without it, "red at 3.4s" would pass
// for a chain that ignored the audio and left the clip opaque.

import { test, expect, skip, describe, advanceFrames, settle, wallSleep, missing } from "./framework"
import { createMockContext, envelopeSamples } from "./test-helpers"
import { getNodeRegistry } from "../src/nodes"
import { isWindowsPlatform } from "../src/utils"
import { sampleChannel, isUsableChannel } from "../src/signal"
import type { SignalChannel } from "../src/signal"
import type { NodeOutput, PortOutput } from "../src/pipeline"
import type { VideoCompositionDesc } from "../src/video"

const EW = 64
const EH = 48
const EFPS = 8
// Video-SESSION textures are BGRA on Mac (red at byte 2) and RGBA on Windows;
// thumbnail textures are uploaded from CPU RGBA on BOTH. Same trap the #448
// transform-keys e2e documents.
const R_OFF_SESSION = isWindowsPlatform() ? 0 : 2

/** A precondition that is about the MACHINE, not about the claim: an encoder
 *  that would not start, a session the OS refused. `expect(x).toBe(true)` on one
 *  of those reports "Expected false to be true" and leaves nothing to chase
 *  under a full-suite run, where these are exactly the things that flake. */
function ok(cond: boolean, why: string): void {
    if (!cond) throw new Error(why)
    expect(cond).toBe(true)
}

async function pollUntil(check: () => boolean | Promise<boolean>, timeoutMs = 20000): Promise<boolean> {
    const start = Date.now()
    while (!(await check())) {
        if (Date.now() - start > timeoutMs) return false
        await wallSleep(10)
    }
    return true
}

// Fixtures

/** Write a 44.1 kHz mono PCM16 WAV. `amplitudeAt(t)` returns 0..1 per second,
 *  so a "narration" is silence with bursts in it and a silent file is a
 *  constant 0 through the same code path. */
function writeWav(path: string, seconds: number, amplitudeAt: (t: number) => number): boolean {
    const rate = 44100
    const n = Math.round(seconds * rate)
    const bytes = new Uint8Array(44 + n * 2)
    const view = new DataView(bytes.buffer)
    const ascii = (off: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i) }
    ascii(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); ascii(8, "WAVE")
    ascii(12, "fmt "); view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)                 // PCM
    view.setUint16(22, 1, true)                 // mono
    view.setUint32(24, rate, true)
    view.setUint32(28, rate * 2, true)          // byte rate
    view.setUint16(32, 2, true)                 // block align
    view.setUint16(34, 16, true)                // bits
    ascii(36, "data"); view.setUint32(40, n * 2, true)
    // 300 Hz carrier: a real waveform, so peak and RMS both see energy. The
    // cycle is precomputed and indexed rather than calling Math.sin per sample:
    // at 44.1 kHz a 4-second file is 176k samples, and in QuickJS that loop cost
    // seconds - enough to make the whole e2e time out on a loaded machine.
    const cycle = Math.round(rate / 300)
    const wave = new Int16Array(cycle)
    for (let i = 0; i < cycle; i++) wave[i] = Math.round(Math.sin((2 * Math.PI * i) / cycle) * 32000)
    for (let i = 0; i < n; i++) {
        const a = amplitudeAt(i / rate)
        view.setInt16(44 + i * 2, a === 0 ? 0 : Math.round(wave[i % cycle] * a), true)
    }
    const res = magerie.fs.writeFileBuffer(path, bytes.buffer as ArrayBuffer)
    return res.ok === true
}

/** A 4-second narration: quiet, then talking from t=2 on. */
const NARRATION = (t: number) => (t < 2 ? 0 : 0.8)
/** The same file with nothing in it. */
const SILENCE = () => 0

/** Encode a solid red clip of `seconds` at EW x EH.
 *
 *  Retries once: the OS encoder is a shared resource and `createFrameExport`
 *  can come back empty when the full suite has several video tests in flight,
 *  which failed this e2e in ~400 ms with nothing to look at. One retry after a
 *  beat, and an explicit reason on the second failure. */
async function writeSolidRed(path: string, seconds: number): Promise<string> {
    const rgba = new Uint8Array(EW * EH * 4)
    for (let i = 0; i < EW * EH; i++) { rgba[i * 4] = 220; rgba[i * 4 + 3] = 255 }
    const texId = magerie.gpu!.createTextureFromRGBA(rgba, EW, EH)
    const attempt = async (): Promise<string> => {
        const exportId = magerie.video.createFrameExport(path, EW, EH, EFPS)
        if (!exportId) return ""
        for (let i = 0; i < seconds * EFPS; i++) {
            if (!magerie.video.appendFrameExport(exportId, texId)) {
                magerie.video.cancelFrameExport(exportId)
                return ""
            }
        }
        let done: string | undefined
        magerie.video.finishFrameExport(exportId, (p) => { done = p })
        if (!(await pollUntil(() => done !== undefined, 30000))) return ""
        return done ?? ""
    }
    try {
        const first = await attempt()
        if (first) return first
        await wallSleep(500)
        const second = await attempt()
        if (!second) throw new Error(`writeSolidRed: the frame exporter refused ${path} twice`)
        return second
    } finally {
        magerie.gpu!.releaseTexture(texId)
    }
}

// The chain (real executors)

async function runNode(type: string, params: Record<string, unknown>, inputs: Record<string, NodeOutput>) {
    const def = getNodeRegistry().get(type)!
    const ctx = createMockContext({ getInput: (p: string) => inputs[p] ?? null })
    const merged = { ...(def.getDefaultParams() as unknown as Record<string, unknown>), ...params }
    const outs = await def.execute(merged as never, ctx) as PortOutput[]
    return new Map(outs.map(o => [o.portId, o.output]))
}

/** The descriptor an Audio Source node emits for a dropped file. */
function audioComposition(path: string, duration: number): VideoCompositionDesc {
    return {
        schemaVersion: 2, width: 2, height: 2, fps: 0, duration,
        tracks: [{ clips: [{
            sourceRef: { path, guid: "narration", hasAudio: true },
            timelineStart: 0, duration, sourceIn: 0, speed: 1, kind: "audio",
        }] }],
    }
}

/** Audio file -> Audio Level -> Gate, exactly as the board would wire it.
 *
 *  Audio Level does not await its decode (docs/signal-design.md): a miss reads
 *  as "not yet" and the landing notifies. In the app the notification
 *  re-dirties the consumer; here we re-run the executor until the cache is
 *  warm, which is the same thing said by hand. */
async function gatedLevelFor(wavPath: string, duration: number): Promise<SignalChannel> {
    let lvl: NodeOutput | undefined
    await settle("the Audio Level signal", async () => {
        const level = await runNode("audioLevel", { hz: 30, mode: "peak" }, {
            "in-video": { type: "video", descriptor: audioComposition(wavPath, duration) },
        })
        lvl = level.get("out-signal")
        return !!lvl && lvl.type === "signal" && lvl.channel.values.length > 0
    }, { budgetMs: 30000 })
    if (!lvl || lvl.type !== "signal") throw new Error("Audio Level produced no signal")
    return lvl.channel
}

async function gatedSignalFor(wavPath: string, duration: number): Promise<SignalChannel> {
    const lvl: NodeOutput = { type: "signal", channel: await gatedLevelFor(wavPath, duration) }
    const gated = await runNode("gate", { threshold: 0.15, hysteresis: 0.05, attackMs: 30, releaseMs: 250, holdMs: 200 }, {
        "in-signal": lvl,
    })
    const g = gated.get("out-signal")
    if (!g || g.type !== "signal") throw new Error("Gate produced no signal")
    return g.channel
}

/** The Video Timeline executor with the graphic clip's opacity bound. */
async function timelineDescriptor(redPath: string, signal: SignalChannel, duration: number): Promise<VideoCompositionDesc> {
    const def = getNodeRegistry().get("videoTimeline")!
    const inputs: Record<string, NodeOutput> = {
        "in-video-1": { type: "video", descriptor: {
            schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration,
            tracks: [{ clips: [{ sourceRef: { path: redPath, guid: "graphic" }, timelineStart: 0, duration, sourceIn: 0, speed: 1 }] }],
        } },
        "in-signal-1": { type: "signal", channel: signal },
    }
    const ctx = createMockContext({ getInput: (p: string) => inputs[p] ?? null })
    const params = {
        ...(def.getDefaultParams() as unknown as Record<string, unknown>),
        width: EW, height: EH, fps: EFPS,
        tracks: [{ clips: [{
            id: "graphic", sourceGuid: "graphic",
            timelineStart: 0, duration, sourceIn: 0, speed: 1,
            signalBindings: [{ param: "opacity", channel: "Signal 1" }],
        }] }],
    }
    const outs = await def.execute(params as never, ctx) as PortOutput[]
    const out = outs.find(o => o.portId === "out-video")!.output
    if (out.type !== "video") throw new Error(`timeline produced ${out.type}`)
    return out.descriptor
}

// Pixel readers

/** Mean red across the middle row of a SETTLED preview frame at time t.
 *
 *  The settle needs a LIVENESS GATE, and this assertion passes silently
 *  without one. Windows preview is two async stages (the decode thread
 *  composites a CPU frame; App::Update's video Tick uploads it) while `seek`
 *  moves the paused clock INSTANTLY, so a readback right after the seek still
 *  holds the pre-seek frame. Consecutive readbacks cannot tell "settled" from
 *  "not started": the pre-seek frame is black, black equals black, and the
 *  settle latched at ~2 pumps while the real frame landed at ~9. Every "the
 *  graphic is hidden" assertion then passed for free (a clip with NO binding
 *  read 0 through the weak settle and 221 once pumped).
 *
 *  `composeCount` (#475) counts the frames LANDED in the session's texture,
 *  and a seek forces exactly one while paused, so waiting for it to pass the
 *  pre-seek value proves the sampled frame is the one composed FOR t, with no
 *  magic pump count. Both engines report it: Mac kept the plain settle until
 *  a loaded full-suite run made the decode late enough to latch the opening
 *  blank and report a confident black. */
async function previewRedAt(sid: string, t: number): Promise<number | null> {
    const composedBefore = magerie.video.getStatus(sid)?.composeCount
    magerie.video.seek(sid, t)
    let out: number | null = null
    let prev = -1, stable = 0
    await settle(`a steady preview frame at ${t} s`, () => {
        advanceFrames(2)   // pump App::Update -> video Tick (Windows uploads async)
        const s = magerie.video.getStatus(sid)
        if (!s || !s.textureId || Math.abs((s.time ?? -1) - t) > 0.05) return false
        // Refuse to sample until a frame has LANDED since the seek. Without
        // this the poll can latch the blank a session opens with, twice in a
        // row, and report a confident black - which is a pass for the quiet
        // half of every test here and a flake for the speaking half. Mac used
        // to omit composeCount and skipped this gate; under a loaded full-suite
        // run the decode came in late and the black was read as the answer.
        if (composedBefore !== undefined && s.composeCount !== undefined
            && s.composeCount <= composedBefore) return false
        const rb = magerie.gpu?.readbackTexture(s.textureId)
        if (!rb || rb.width !== EW) return false
        let sum = 0
        for (let x = 4; x < EW - 4; x += 4) sum += rb.data[(24 * rb.width + x) * 4 + R_OFF_SESSION]
        const mean = sum / Math.floor((EW - 8) / 4)
        if (Math.abs(mean - prev) <= 4) stable++
        else stable = 0
        prev = mean
        if (stable >= 2) { out = mean; return true }
        return false
    }, { budgetMs: 30000, diagnose: () => `last mean ${prev}, stable ${stable}` })
    return out
}

/** Play the EXPORTED FILE back through a session and read its pixels at `t`.
 *  NOT magerie.video.thumbnail: its image generator runs with
 *  requestedTimeToleranceAfter = infinity and may return the next SYNC
 *  SAMPLE instead of the frame at t, which on a gate's abrupt content reads a
 *  later keyframe (it said the graphic was visible at 0.2s in a file whose
 *  first 15 frames are black). A session seeks precisely. */
async function exportedRedAt(path: string, t: number): Promise<number | null> {
    const desc: VideoCompositionDesc = {
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: DUR,
        tracks: [{ clips: [{ sourceRef: { path, guid: "exported" }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1 }] }],
    }
    const sid = magerie.video.createSession(JSON.stringify(desc))
    if (!sid) return null
    try {
        return await previewRedAt(sid, t)
    } finally {
        magerie.video.destroySession(sid)
    }
}

/** Names what a red sample saw (#700): the graphic should be dark while quiet
 *  (red < 60) and lit while speaking (red > 120). */
function redVerdict(label: string, red: number | null, lit: boolean): string {
    if (red === null) return `${label}: NO FRAME (the poll expired)`
    const okay = lit ? red > 120 : red < 60
    return okay ? `${label}: ok` : `${label}: ${lit ? "DARK" : "LIT"} (red=${red})`
}

// Tests

const DUR = 4
const SPEAKING = 3.37      // deliberately not a frame boundary
const QUIET = 0.62

// The WINDOW SEEK, which the chain tests never exercise (Audio Level asks for
// whole clips, so every call starts at 0). The engines place samples
// DIFFERENTLY and agree only if the seek lands where it claims: Apple clips
// the read with AVAssetReader.timeRange and bins by a running counter from
// the first returned sample; Windows seeks with SetCurrentPosition and bins
// each sample by its Media Foundation buffer TIMESTAMP. A seek landing early
// or late still returns a full, plausible, wrong array.
//
// So: decode the whole file, decode a window out of the middle, and assert
// the window equals that slice. Four bands of known amplitude make a
// misplaced window read as the neighbouring band rather than as noise.
describe("native audio envelope: a window starts where it says it does", () => {
    const BANDS = [0.2, 0.0, 0.9, 0.45]          // one per second
    const banded = (t: number) => BANDS[Math.min(BANDS.length - 1, Math.floor(t))]
    const HZ = 10

    const withBandedWav = async (fn: (p: string) => Promise<void>) => {
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const wav = magerie.fs.join(dir, `bands-${Date.now()}.wav`)
        ok(writeWav(wav, DUR, banded), `writeWav refused ${wav}`)
        try { await fn(wav) } finally { try { magerie.fs.delete(wav) } catch { /* temp sweep */ } }
    }

    test("a window out of the middle equals that slice of the whole file (peak)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        await withBandedWav(async wav => {
            const whole = await envelopeSamples(wav,0, DUR, HZ, "peak")
            expect(whole.length).toBe(DUR * HZ)
            // Liveness: the bands must actually be distinguishable, or "the
            // window matches" would hold for an all-zero decode.
            expect(whole[5] > 0.1 && whole[5] < 0.4).toBe(true)     // band 0 (0.2)
            expect(whole[15] < 0.05).toBe(true)                     // band 1 (silence)
            expect(whole[25] > 0.7).toBe(true)                      // band 2 (0.9)

            const win = await envelopeSamples(wav,2, 2, HZ, "peak")       // NON-ZERO start
            expect(win.length).toBe(2 * HZ)
            for (let i = 0; i < win.length; i++) {
                expect(Math.abs(win[i] - whole[20 + i]) < 0.05).toBe(true)
            }
            // And it is the LOUD band, not the silence one second earlier: the
            // assertion that fails if the seek landed a band early.
            expect(win[5] > 0.7).toBe(true)
        })
    })

    test("the same window in rms mode also lines up, and is quieter than peak", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        await withBandedWav(async wav => {
            const whole = await envelopeSamples(wav,0, DUR, HZ, "rms")
            const win = await envelopeSamples(wav,2, 2, HZ, "rms")
            expect(whole.length).toBe(DUR * HZ)
            expect(win.length).toBe(2 * HZ)
            for (let i = 0; i < win.length; i++) {
                expect(Math.abs(win[i] - whole[20 + i]) < 0.05).toBe(true)
            }
            const peak = await envelopeSamples(wav,2, 2, HZ, "peak")
            // A sine's RMS is its peak / sqrt(2): proves rms is averaging
            // energy rather than returning the peak array under another name.
            expect(win[5] < peak[5] * 0.85).toBe(true)
            expect(win[5] > peak[5] * 0.5).toBe(true)
        })
    })

    test("a window starting past the end of the file decodes to silence, not to the start", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        await withBandedWav(async wav => {
            const past = await envelopeSamples(wav,DUR + 2, 1, HZ, "peak")
            // Length is the contract (ceil(duration * hz)); the content must be
            // silent. A seek that failed and fell back to reading from 0 would
            // return the file's opening band here.
            expect(past.length).toBe(HZ)
            expect(past.every(v => v < 0.05)).toBe(true)
        })
    })
})

describe("signal e2e: a real audio file drives a clip's opacity", () => {
    test("Audio Level decodes a real file: quiet before the speech, loud after", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const wav = magerie.fs.join(dir, `narration-${Date.now()}.wav`)
        ok(writeWav(wav, DUR, NARRATION), `writeWav refused ${wav}`)
        try {
            // The first pass reads "not yet" by design; the decode lands and
            // the next pass answers (docs/signal-design.md). Assert BOTH: the
            // first read is inert rather than a fabricated zero, and the
            // settled read is the real envelope.
            const first = (await runNode("audioLevel", { hz: 30, mode: "peak" }, {
                "in-video": { type: "video", descriptor: audioComposition(wav, DUR) },
            })).get("out-signal")
            expect(first?.type === "signal" && isUsableChannel(first.channel)).toBe(false)

            const channel = await gatedLevelFor(wav, DUR)
            expect(isUsableChannel(channel)).toBe(true)
            expect(sampleChannel(channel, QUIET) < 0.1).toBe(true)
            expect(sampleChannel(channel, SPEAKING) > 0.4).toBe(true)
        } finally {
            try { magerie.fs.delete(wav) } catch { /* temp sweep */ }
        }
    })

    test("the graphic is invisible while quiet and visible while speaking: preview, arbitrary scrub, and EXPORT", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const stamp = Date.now()
        const wav = magerie.fs.join(dir, `narration-${stamp}.wav`)
        ok(writeWav(wav, DUR, NARRATION), `writeWav refused ${wav}`)
        const red = await writeSolidRed(magerie.fs.join(dir, `graphic-${stamp}.mp4`), DUR)
        ok(red.length > 0, "the frame exporter produced no red clip")
        const outPath = magerie.fs.join(dir, `bound-export-${stamp}.mp4`)
        magerie.fs.delete(outPath)

        const signal = await gatedSignalFor(wav, DUR)
        // The gate itself, before any pixels: shut while quiet, open while talking.
        expect(sampleChannel(signal, QUIET) < 0.05).toBe(true)
        expect(sampleChannel(signal, SPEAKING) > 0.95).toBe(true)

        const desc = await timelineDescriptor(red, signal, DUR)
        const keys = desc.tracks[0].clips[0].transformKeys
        expect((keys?.length ?? 0) >= 2).toBe(true)

        const sid = magerie.video.createSession(JSON.stringify(desc))
        ok(sid.length > 0, "magerie.video.createSession refused the descriptor")
        try {
            // PREVIEW, scrubbed to arbitrary (non-frame-boundary) times.
            const quiet = await previewRedAt(sid, QUIET)
            expect(redVerdict("preview quiet", quiet, false)).toBe("preview quiet: ok")
            const speaking = await previewRedAt(sid, SPEAKING)
            expect(redVerdict("preview speaking", speaking, true)).toBe("preview speaking: ok")
            // Scrub BACKWARDS to prove the channel is a function of time and
            // not an integrator that only works played forwards.
            const quietAgain = await previewRedAt(sid, QUIET)
            expect(quietAgain !== null && quietAgain < 60).toBe(true)
        } finally {
            magerie.video.destroySession(sid)
        }

        try {
            // EXPORT: the same descriptor through the encode path.
            let done = false
            let result = ""
            magerie.video.exportComposition(JSON.stringify(desc),
                JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), outPath,
                () => {}, (p) => { result = p; done = true })
            await settle("exportComposition never called back within 60s", () => done, { budgetMs: 60000 })
            expect(result).toBe(outPath)

            const exportedQuiet = await exportedRedAt(outPath, QUIET)
            const exportedSpeaking = await exportedRedAt(outPath, SPEAKING)
            expect(exportedQuiet !== null && exportedQuiet < 60).toBe(true)
            expect(exportedSpeaking !== null && exportedSpeaking > 120).toBe(true)
        } finally {
            try { magerie.fs.delete(wav) } catch { /* temp sweep */ }
            try { magerie.fs.delete(red) } catch { /* temp sweep */ }
            try { magerie.fs.delete(outPath) } catch { /* temp sweep */ }
        }
    })

    // Break it on purpose, then put it back - IN ONE TEST, so the negative half
    // cannot pass vacuously. A chain that silently decoded nothing at all would
    // satisfy "silent file shows no graphic" for the wrong reason; it cannot
    // also satisfy "and the narration file does", through the same helpers, the
    // same executors and the same session code, one line later.
    test("a SILENT file never shows the graphic, and swapping the narration back in restores it", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const stamp = Date.now()
        const silent = magerie.fs.join(dir, `silence-${stamp}.wav`)
        const spoken = magerie.fs.join(dir, `narration-swap-${stamp}.wav`)
        ok(writeWav(silent, DUR, SILENCE), `writeWav refused ${silent}`)
        ok(writeWav(spoken, DUR, NARRATION), `writeWav refused ${spoken}`)
        const red = await writeSolidRed(magerie.fs.join(dir, `graphic-silent-${stamp}.mp4`), DUR)
        ok(red.length > 0, "the frame exporter produced no red clip")

        /** Peak red at `t` for whichever audio file drives the clip. */
        const redAtWith = async (wav: string, t: number): Promise<number | null> => {
            const signal = await gatedSignalFor(wav, DUR)
            const desc = await timelineDescriptor(red, signal, DUR)
            const sid = magerie.video.createSession(JSON.stringify(desc))
            if (!sid) return null
            try { return await previewRedAt(sid, t) } finally { magerie.video.destroySession(sid) }
        }

        try {
            // The silent channel exists and is flat - silent, not missing.
            const silentSignal = await gatedSignalFor(silent, DUR)
            expect(isUsableChannel(silentSignal)).toBe(true)
            expect(silentSignal.values.every(v => v === 0)).toBe(true)

            // BROKEN: nothing appears, at any time.
            for (const t of [QUIET, SPEAKING]) {
                const v = await redAtWith(silent, t)
                expect(v !== null && v < 60).toBe(true)
            }
            // PUT BACK: the same clip, the same binding, a file with speech in
            // it - and the graphic is there while the narrator is talking.
            const restoredQuiet = await redAtWith(spoken, QUIET)
            expect(restoredQuiet !== null && restoredQuiet < 60).toBe(true)
            const restoredSpeaking = await redAtWith(spoken, SPEAKING)
            expect(restoredSpeaking !== null && restoredSpeaking > 120).toBe(true)
        } finally {
            try { magerie.fs.delete(silent) } catch { /* temp sweep */ }
            try { magerie.fs.delete(spoken) } catch { /* temp sweep */ }
            try { magerie.fs.delete(red) } catch { /* temp sweep */ }
        }
    })
})

// The CLIP path, through the REAL native seam
//
// Everything above drives the WIRED path: Audio Level on the board, its channel
// arriving on a signal port. That leaves the thing v2 actually exists for
// untested end to end - a clip CARRYING a subgraph, evaluated through the real
// `runSignalChildGraph` against a real mirrored child graph.
//
// So this builds the real Speech Gate, mirrors it, hands the timeline a clip
// that carries it, and reads PIXELS out the other side. No stub anywhere
// between the WAV on disk and the frame.

import {
    installChildGraphSyncProvider,
    getChildGraphId,
} from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import { _resetAudioEnvelopeCacheForTests } from "../src/video/testing"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { resolveSignalGraphs } from "../src/app"
import { SIGNAL_GRAPHS_STATE_KEY, getAudioEnvelope } from "../src/video"
import { NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import type { Connection } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"

function execNodeOf(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as unknown as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

/** Why the last runRealClipPath returned null, so a failure names its step (#700). */
let clipPathMiss = ""

/** Build the board, mirror the Speech Gate, and run the timeline through a real
 *  engine until its descriptor carries driven keys. Returns the descriptor. */
async function runRealClipPath(wav: string, clips: Array<{ id: string; start: number; dur: number; sourceIn?: number }>,
                               graphicStart: number, graphicDur: number,
                               opts?: { breakSeam?: boolean }): Promise<VideoCompositionDesc | null> {
    installChildGraphSyncProvider()
    _resetChildGraphsForTests()
    _resetRootGraphHandleForTests()
    _resetAudioEnvelopeCacheForTests()
    clipPathMiss = ""

    const preset = buildSpeechGateSubgraph(0, 400)
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    try {
        // A Video Proxy carrying the WAV by path is the cheapest real audio
        // source for a test (an Audio Source embeds its bytes in the document).
        const src = execNodeOf("vp1", "videoProxy", {
            sourcePath: wav, sourceGuid: "gA", duration: DUR, fps: 0,
            width: 0, height: 0, rotation: 0, hasAudio: true, codec: "lpcm",
        })
        const timeline = execNodeOf("vt1", "videoTimeline", {
            width: EW, height: EH, fps: EFPS,
            tracks: [
                { clips: clips.map(c => ({
                    id: c.id, sourceGuid: "gA", timelineStart: c.start, duration: c.dur,
                    sourceIn: c.sourceIn ?? 0, speed: 1, kind: "audio",
                    signalGraph: { ref: preset.id },
                })) },
                { clips: [{
                    id: "graphic", sourceGuid: "gA", timelineStart: graphicStart, duration: graphicDur,
                    sourceIn: 0, speed: 1,
                    signalBindings: [{ param: "opacity", channel: "Narration" }],
                }] },
            ],
        })
        // The preset must be IN the graph, not just mirrored beside it: the
        // engine's own shadow push is authoritative, so a subgraph node missing
        // from it has its child GraphCore released and the ref dangles. That is
        // exactly what an out-of-band syncGraphToNativeShadow looked like it
        // was doing and was not.
        const conns = [
            { id: "c1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" } as Connection,
        ]
        engine.setGraph([preset as unknown as ExecutableNode, src, timeline], conns)
        // Mirror the SAME node set, so the child GraphCore the ref names is the
        // one the engine will find.
        if (!syncGraphToNativeShadow({ nodes: [preset as unknown as GraphNode, src as unknown as GraphNode, timeline as unknown as GraphNode], connections: conns } as never)) { clipPathMiss = "the graph shadow refused the board"; return null }
        const cgid = getChildGraphId(preset.id)
        if (!cgid) { clipPathMiss = "the Speech Gate has no child graph"; return null }
        // What useGraphPipelineSync pushes in production.
        const resolved = opts?.breakSeam
            ? {}
            : resolveSignalGraphs(
                { id: "vt1", type: "videoTimeline", params: (timeline as unknown as { params: unknown }).params },
                id => (id === preset.id ? (preset as unknown as { id: string; type: string; params?: unknown }) : undefined),
                () => cgid)
        engine.setNodeInstanceState("vt1", SIGNAL_GRAPHS_STATE_KEY, resolved)

        // The decode does not block (docs/signal-design.md): the first pass
        // reads "not yet", the landing re-dirties, the next pass answers. That
        // is the production loop, driven by hand here.
        //
        // Waits on THIS window's cache entry, not on the notification: the
        // notification fires for any landing, and an earlier test's in-flight
        // decode can satisfy it while this one is still pending - which read as
        // "the seam is broken" for a while and was not.
        await engine.execute()
        const ready = await pollUntil(
            () => clips.every(c => getAudioEnvelope(wav, c.sourceIn ?? 0, c.dur, 30, "rms") !== null),
            30000)
        if (!ready) { clipPathMiss = "the envelope never landed within 30 s"; return null }
        engine.invalidateNodeOutput("vt1")
        await engine.execute()

        const out = engine.getNodeOutput("vt1", "out-video")
        if (!out || out.type !== "video") clipPathMiss = `the timeline output is ${out ? out.type : "missing"}`
        return out && out.type === "video" ? out.descriptor : null
    } finally {
        engine.dispose?.()
    }
}

describe("signal e2e: the CLIP path through the real native seam", () => {
    test("a clip carrying a real Speech Gate drives the graphic, to PIXELS, in preview and EXPORT", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        if (!magerie.graph) throw new Error("no native graph binding")
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const stamp = Date.now()
        const wav = magerie.fs.join(dir, `clippath-${stamp}.wav`)
        ok(writeWav(wav, DUR, NARRATION), `writeWav refused ${wav}`)
        const red = await writeSolidRed(magerie.fs.join(dir, `clippath-red-${stamp}.mp4`), DUR)
        ok(red.length > 0, "the frame exporter produced no red clip")
        const outPath = magerie.fs.join(dir, `clippath-export-${stamp}.mp4`)
        magerie.fs.delete(outPath)

        const desc = await runRealClipPath(wav, [{ id: "narration", start: 0, dur: DUR }], 0, DUR)
        expect(`descriptor: ${desc ? "built" : `NONE (${clipPathMiss})`}`).toBe("descriptor: built")
        if (!desc) return
        // The graphic lane's clip carries keys the CLIP's own subgraph produced.
        const nKeys = desc.tracks[1].clips[0].transformKeys?.length ?? 0
        expect(`graphic keys: ${nKeys >= 2 ? "driven" : `ONLY ${nKeys}`}`).toBe("graphic keys: driven")

        // Point the descriptor's graphic at the red file and read pixels.
        const pixelDesc: VideoCompositionDesc = {
            ...desc,
            tracks: [{ clips: [{ ...desc.tracks[1].clips[0], sourceRef: { path: red, guid: "gRed" } }] }],
        }
        const sid = magerie.video.createSession(JSON.stringify(pixelDesc))
        ok(sid.length > 0, "magerie.video.createSession refused the descriptor")
        try {
            const quiet = await previewRedAt(sid, QUIET)
            expect(redVerdict("preview quiet", quiet, false)).toBe("preview quiet: ok")
            const speaking = await previewRedAt(sid, SPEAKING)
            expect(redVerdict("preview speaking", speaking, true)).toBe("preview speaking: ok")
        } finally { magerie.video.destroySession(sid) }

        try {
            let done = false
            let result = ""
            magerie.video.exportComposition(JSON.stringify(pixelDesc),
                JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), outPath,
                () => {}, (p) => { result = p; done = true })
            await settle("exportComposition never called back within 60s", () => done, { budgetMs: 60000 })
            expect(result).toBe(outPath)
            const eQuiet = await exportedRedAt(outPath, QUIET)
            const eSpeaking = await exportedRedAt(outPath, SPEAKING)
            expect(redVerdict("export quiet", eQuiet, false)).toBe("export quiet: ok")
            expect(redVerdict("export speaking", eSpeaking, true)).toBe("export speaking: ok")
        } finally {
            try { magerie.fs.delete(wav) } catch { /* temp sweep */ }
            try { magerie.fs.delete(red) } catch { /* temp sweep */ }
            try { magerie.fs.delete(outPath) } catch { /* temp sweep */ }
        }
    })

    test("SPLIT and move, through the same real path: the graphic follows the words", async () => {
        // The case v2 exists for, with no stub between the WAV and the keys.
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!magerie.graph) throw new Error("no native graph binding")
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const wav = magerie.fs.join(dir, `split-${Date.now()}.wav`)
        // Speech in the SECOND half of the file (from t=2).
        ok(writeWav(wav, DUR, NARRATION), `writeWav refused ${wav}`)
        try {
            // Split at 2 and move the talking half out to 10..12. Its window is
            // sourceIn 2, so the subgraph decodes exactly the speech.
            const desc = await runRealClipPath(wav, [
                { id: "quiet", start: 0, dur: 2, sourceIn: 0 },
                { id: "talk", start: 10, dur: 2, sourceIn: 2 },
            ], 0, 14)
            expect(`descriptor: ${desc ? "built" : `NONE (${clipPathMiss})`}`).toBe("descriptor: built")
            if (!desc) return
            const clip = desc.tracks[1].clips[0]
            const keys = clip.transformKeys ?? []
            expect(keys.length >= 2).toBe(true)
            const opacityAt = (tAbs: number) => {
                const tRel = tAbs - clip.timelineStart
                if (tRel <= keys[0].t) return keys[0].opacity
                const last = keys[keys.length - 1]
                if (tRel >= last.t) return last.opacity
                for (let i = 0; i + 1 < keys.length; i++) {
                    const a = keys[i], b = keys[i + 1]
                    if (tRel >= a.t && tRel <= b.t) {
                        const f = (b.t - a.t) <= 0 ? 1 : (tRel - a.t) / (b.t - a.t)
                        return a.opacity + (b.opacity - a.opacity) * f
                    }
                }
                return last.opacity
            }
            // Silent where the quiet half sits, and where nothing sits at all.
            expect(opacityAt(1) < 0.2).toBe(true)
            expect(opacityAt(6) < 0.2).toBe(true)
            // Speaking where the talking half was MOVED to - which is the whole
            // claim: the channel went with the clip, not with the file.
            expect(opacityAt(11.5) > 0.8).toBe(true)
        } finally {
            try { magerie.fs.delete(wav) } catch { /* temp sweep */ }
        }
    })

    test("break the seam: with no resolved graph the clip contributes nothing", async () => {
        // Liveness for the two above. Same WAV, same clip, same binding - only
        // the resolved-graph map is empty, so runSignalChildGraph is never
        // reached and the channel does not exist. The field falls back to its
        // static value: no keys at all, not keys full of zeros.
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!magerie.graph) throw new Error("no native graph binding")
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const wav = magerie.fs.join(dir, `broken-${Date.now()}.wav`)
        ok(writeWav(wav, DUR, NARRATION), `writeWav refused ${wav}`)
        try {
            const desc = await runRealClipPath(wav, [{ id: "narration", start: 0, dur: DUR }], 0, DUR,
                { breakSeam: true })
            expect(`descriptor: ${desc ? "built" : `NONE (${clipPathMiss})`}`).toBe("descriptor: built")
            if (!desc) return
            expect(desc.tracks[1].clips[0].transformKeys).toBe(undefined)
        } finally {
            try { magerie.fs.delete(wav) } catch { /* temp sweep */ }
        }
    })
})
