// A failed audio read is never "no audio" (#901), envelopes and peaks alike.
// Native answers null and caches only answers; video/audioReads.ts reads a
// failure as "not yet" and asks again after a wait. Once a failure read as []
// for the session: the clip it came from stayed silent, its waveform blank.
// The waveform's half of the cache policy is in video-waveform.test.tsx.

import { describe, describeIf, test, expect, beforeEach, afterEach, settle, stubNative, installMockTimers, uninstallMockTimers, repoPath } from "./framework"
import type { MockTimerHandle } from "./framework"
import { nativeEnvelope, nativePeaks } from "./test-helpers"
import { getAudioEnvelope, subscribeAudioEnvelopes, hasPendingAudioEnvelopes } from "../src/video"
import { _resetAudioEnvelopeCacheForTests } from "../src/video/testing"

describe("audio envelope cache: a failed decode is asked again, never kept as no audio (#901)", () => {
    let timers: MockTimerHandle
    let asks: Array<(samples: number[] | null) => void>
    let reruns: number
    let unsubscribe: () => void
    beforeEach(() => {
        _resetAudioEnvelopeCacheForTests()
        timers = installMockTimers()
        asks = []
        reruns = 0
        unsubscribe = subscribeAudioEnvelopes(() => { reruns++ })
        stubNative(magerie.video, "audioEnvelope", ((_p, _s, _d, _hz, _m, cb) => { asks.push(cb) }) as typeof magerie.video.audioEnvelope)
    })
    afterEach(() => {
        unsubscribe()
        // Before the real timers come back: the retry timers are mock ids.
        _resetAudioEnvelopeCacheForTests()
        uninstallMockTimers()
    })
    const look = () => getAudioEnvelope("/narration.wav", 0, 4, 30, "rms")

    test("a failure reads not-yet, and its wait's end re-runs the consumers, which ask again", () => {
        expect(look()).toBe(null)
        expect(asks.length).toBe(1)
        asks[0](null)
        // Liveness: the failure landed and armed its wait.
        expect(timers.list().map(t => t.delay)).toEqual([250])
        expect(look()).toBe(null)
        expect(asks.length, "no ask during the wait").toBe(1)
        expect(hasPendingAudioEnvelopes()).toBe(true)
        timers.fireNext()
        expect(reruns).toBe(1)
        expect(look()).toBe(null)
        expect(asks.length).toBe(2)
        asks[1]([0.5, 0.25])
        expect(look()).toEqual([0.5, 0.25])
        expect(reruns).toBe(2)
        expect(hasPendingAudioEnvelopes()).toBe(false)
    })

    test("no audio track is an answer, and stays one", () => {
        look()
        asks[0]([])
        expect(look()).toEqual([])
        expect(asks.length).toBe(1)
        expect(timers.pending).toBe(0)
        expect(hasPendingAudioEnvelopes()).toBe(false)
    })

    test("the waits grow to 4 s; past the third, the next lookup asks without a re-run", () => {
        const seen: Array<number[] | null> = []
        look()
        for (const [wait, rerun] of [[250, true], [1000, true], [4000, true], [4000, false]] as const) {
            asks[asks.length - 1](null)
            expect(timers.list().map(t => t.delay)).toEqual([wait])
            expect(hasPendingAudioEnvelopes(), `pending while a ${wait} ms wait that re-runs runs`).toBe(rerun)
            seen.push(look())
            const before = reruns
            timers.fireNext()
            expect(reruns - before).toBe(rerun ? 1 : 0)
            seen.push(look())
        }
        expect(asks.length).toBe(5)
        expect(seen, "a failure never reads as an answer").toEqual(new Array(8).fill(null))
    })

    test("no binding to decode with is a failure, not no audio", () => {
        stubNative(magerie.video, "audioEnvelope", undefined as unknown as typeof magerie.video.audioEnvelope)
        expect(look()).toBe(null)
        expect(timers.list().map(t => t.delay)).toEqual([250])
    })
})

let scratches = 0
const scratch = () => magerie.fs.join(magerie.fs.tempDir, `audio-read-${Date.now()}-${++scratches}.wav`)
const fixture = (name: string) => repoPath(`js/tests/fixtures/video/${name}`)
const envelopeOf = (path: string) => nativeEnvelope(path, 0, 1, 30, "rms")
const BINS = 512
const peaksOf = (path: string) => nativePeaks(path, BINS)

describeIf(magerie.video?.isAvailable?.() === true, "the native audio reads: three answers that never blur (#901)", () => {
    test("a decodable file answers its samples", async () => {
        expect((await envelopeOf(fixture("sweep-44k.wav")))?.length).toBe(30)
        expect((await peaksOf(fixture("sweep-44k.wav")))?.length).toBe(BINS)
    })

    test("a file with no audio track answers []", async () => {
        expect(await envelopeOf(fixture("tiny.mp4"))).toEqual([])
        expect(await peaksOf(fixture("tiny.mp4"))).toEqual([])
    })

    test("a file that will not decode answers null, not no audio", async () => {
        const path = scratch()
        expect(magerie.fs.writeFileBuffer(path, new ArrayBuffer(4096)).ok).toBe(true)
        try {
            expect(await envelopeOf(path)).toBe(null)
            expect(await peaksOf(path)).toBe(null)
        } finally { magerie.fs.delete(path) }
    })
})

// chmod 0 keeps the file's size and mtime, so the native cache key stays the
// same: only an uncached failure can answer once it reads again. Windows'
// chmod toggles read-only only.
describeIf(magerie.video?.isAvailable?.() === true && magerie.platform === "macos",
    "the native audio reads: an unreadable file's failure is not cached (#901)", () => {
    test("unreadable they answer null; readable again, the same keys answer their samples", async () => {
        const path = scratch()
        expect(magerie.fs.copy(fixture("sweep-44k.wav"), path).ok).toBe(true)
        try {
            expect(magerie.fs.chmod(path, 0o000).ok).toBe(true)
            expect(await envelopeOf(path)).toBe(null)
            expect(await peaksOf(path)).toBe(null)
            expect(magerie.fs.chmod(path, 0o644).ok).toBe(true)
            expect((await envelopeOf(path))?.length).toBe(30)
            expect((await peaksOf(path))?.length).toBe(BINS)
        } finally {
            magerie.fs.chmod(path, 0o644)
            magerie.fs.delete(path)
        }
    })
}, { platformGated: magerie.platform !== "macos" })

// The Windows twin: a share-mode-0 hold fails every other open, size and mtime
// unchanged.
describeIf(magerie.video?.isAvailable?.() === true && magerie.platform === "windows",
    "the native audio reads: a locked file's failure is not cached (#901)", () => {
    test("locked they answer null; unlocked, the same keys answer their samples", async () => {
        const path = scratch()
        expect(magerie.fs.copy(fixture("sweep-44k.wav"), path).ok).toBe(true)
        try {
            expect(magerie._lockFileForTests!(path)).toBe(true)
            expect(await envelopeOf(path)).toBe(null)
            expect(await peaksOf(path)).toBe(null)
            expect(magerie._unlockFileForTests!(path)).toBe(true)
            expect((await envelopeOf(path))?.length).toBe(30)
            expect((await peaksOf(path))?.length).toBe(BINS)
        } finally {
            magerie._unlockFileForTests?.(path)
            magerie.fs.delete(path)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

type ProbeInfo = Parameters<Parameters<typeof magerie.video.probe>[1]>[0]

async function probeOf(path: string): Promise<ProbeInfo> {
    let info: ProbeInfo | undefined
    let settled = false
    magerie.video.probe(path, i => { info = i; settled = true })
    await settle(`the probe of ${path}`, () => settled)
    return info!
}

// tiny-frag.mp4 reports duration 0, so its duration comes from the container
// scan (Windows), cached by (path, size, mtime). A fresh copy: a fresh key.
describeIf(magerie.video?._failDurationScansForTests?.(0) === true,
    "the duration scan: a failed scan is not cached (#901)", () => {
    test("a failed scan reads 0 once; the same file's next probe reads its duration", async () => {
        const path = magerie.fs.join(magerie.fs.tempDir, `scan-${Date.now()}.mp4`)
        expect(magerie.fs.copy(fixture("tiny-frag.mp4"), path).ok).toBe(true)
        try {
            expect(magerie.video._failDurationScansForTests!(1)).toBe(true)
            // Liveness: the armed failure was the scan's.
            expect((await probeOf(path))?.duration).toBe(0)
            const again = await probeOf(path)
            expect(again?.duration, "the scan ran again, not the cached 0").toBeCloseTo(2, 1)
        } finally {
            magerie.video._failDurationScansForTests!(0)
            magerie.fs.delete(path)
        }
    })
}, { platformGated: magerie.platform !== "windows" })
