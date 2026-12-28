// A frame read answers within its bound (#1091).
//
// A sequential frame read (magerie.video.readFrameUpTo) decodes on a TaskQueue
// worker and blocks there: AVAssetReader's copyNextSampleBuffer on the Mac,
// the decode thread's mailbox on Windows. In m85's full one such read never
// returned, so it held its worker, the reader and every read queued behind
// it, and the pipeline waiting on it timed out 30 s later. Now a read past
// the bound answers with no frame (a [video] line on stderr says why), the
// reads queued behind it answer too, and the reader fails every later read
// at once instead of starting one beside the decode still stuck in it. The
// reader keeps the reason (frameReaderFailure), which a render that stops on
// it names in its failure.
//
// A real stall will not reproduce on demand (#1091: none in 16 runs under 14
// CPU hogs), so a fake stands in: `_stallFrameReadsForTests(-1)` holds every
// read inside its decode until released, as a decoder that never answers
// does. The bound is shortened so the test runs quickly.

import { describe, test, expect, skip, repoPath, missing, settle, wallSleep } from "./framework"

const LIMIT_MS = 400

type ReadResult = { textureId: string; width: number; height: number } | null

/** One read, as a promise that also resolves when the callback never comes. */
function read(reader: string, t: number, timeoutMs = 5000): Promise<ReadResult | "timeout"> {
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve("timeout"), timeoutMs)
        magerie.video.readFrameUpTo(reader, t, (r) => { clearTimeout(timer); resolve(r) })
    })
}

const shown = (r: ReadResult | "timeout") => r === "timeout" ? "no answer in 5 s" : r === null ? "no frame" : "a frame"

describe("frame reader: a decode that never returns answers at the bound (#1091)", () => {
    test("a stuck read and the one queued behind it answer with no frame; the reader then fails fast", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const reader = magerie.video.createFrameReader(repoPath("js/tests/fixtures/video/tiny.mp4"), 0)
        if (!reader) return skip(missing("frame-reader"))
        const timedOutBefore = magerie.video._frameReadsTimedOutForTests()
        try {
            // Liveness: the reader serves a read that nothing holds up.
            const first = await read(reader, 0.05)
            expect(shown(first)).toBe("a frame")
            if (first && first !== "timeout") magerie.gpu?.releaseTexture(first.textureId)
            expect(magerie.video.frameReaderFailure(reader)).toBe("")

            magerie.video._setFrameReadLimitForTests(LIMIT_MS)
            expect(magerie.video._stallFrameReadsForTests(-1)).toBe(true)
            const [stuck, queued] = await Promise.all([read(reader, 0.5), read(reader, 0.6)])
            expect(`stuck read: ${shown(stuck)}`).toBe("stuck read: no frame")
            expect(`read queued behind it: ${shown(queued)}`).toBe("read queued behind it: no frame")
            expect(magerie.video._frameReadsTimedOutForTests() - timedOutBefore).toBe(1)
            expect(magerie.video.frameReaderFailure(reader)).toBe("the video decoder did not answer within 1 second")

            // The reader has failed: a later read answers at once, it does not
            // start beside the stuck decode or wait out another bound.
            const later = await read(reader, 0.7)
            expect(`later read: ${shown(later)}`).toBe("later read: no frame")
            expect(magerie.video._frameReadsTimedOutForTests() - timedOutBefore).toBe(1)
        } finally {
            magerie.video._stallFrameReadsForTests(0)
            magerie.video._setFrameReadLimitForTests(0)
            magerie.video.closeFrameReader(reader)
        }
    })

    // The bound gives the stuck decode up, so when it does come back it must
    // stop there, not decode on for a read nobody waits for: the Mac checks
    // `closed` after the wait, and Windows has to check `cancelled` the same
    // way. A Windows decode that ran on shared the process's video device
    // manager with playback after its test had ended.
    test("a read given up at the bound decodes no further frame when its decode wakes", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const reader = magerie.video.createFrameReader(repoPath("js/tests/fixtures/video/tiny.mp4"), 0)
        if (!reader) return skip(missing("frame-reader"))
        const counts = () => magerie.video._frameReaderDecodeCountsForTests()
        try {
            const first = await read(reader, 0.05)
            expect(shown(first)).toBe("a frame")
            if (first && first !== "timeout") magerie.gpu?.releaseTexture(first.textureId)

            magerie.video._setFrameReadLimitForTests(LIMIT_MS)
            expect(magerie.video._stallFrameReadsForTests(-1)).toBe(true)
            const before = counts()
            const stuck = await read(reader, 0.9)
            expect(`stuck read: ${shown(stuck)}`).toBe("stuck read: no frame")
            // Liveness: the stuck decode woke (giving it up ends its stall).
            await settle("the stuck decode woke", () => counts().stallsEnded > before.stallsEnded,
                { budgetMs: 3000, diagnose: () => JSON.stringify(counts()) })
            // A decode that went on would read tiny.mp4 up to 0.9 s, a few ms.
            await wallSleep(300)   // wall time: a setTimeout sleep can end early (#671)
            expect(`frames decoded after the bound: ${counts().framesDecoded - before.framesDecoded}`)
                .toBe("frames decoded after the bound: 0")
        } finally {
            magerie.video._stallFrameReadsForTests(0)
            magerie.video._setFrameReadLimitForTests(0)
            magerie.video.closeFrameReader(reader)
        }
    })
})
