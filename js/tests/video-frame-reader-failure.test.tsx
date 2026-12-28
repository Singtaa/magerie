// A frame reader the system fails is not the end of the file (#1494).
//
// A sequential frame read (magerie.video.readFrameUpTo) holds the last frame
// once the file ends. A Mac AVAssetReader that fails partway answers as one at
// the end does, with no sample, and was taken for it: a bake repeated its last
// frame to the end and finished as if nothing had happened. Now such a read
// answers with no frame, and the reader keeps the reason (frameReaderFailure).
// The Render that stops on it: filters-on-video-render.test.tsx.

import { describe, test, expect, skip, repoPath, missing } from "./framework"

type ReadResult = { textureId: string; width: number; height: number } | null

async function read(reader: string, t: number): Promise<"a frame" | "no frame"> {
    const got = await new Promise<ReadResult>(resolve => magerie.video.readFrameUpTo(reader, t, resolve))
    if (!got) return "no frame"
    magerie.gpu?.releaseTexture(got.textureId)
    return "a frame"
}

const open = () => magerie.video.createFrameReader(repoPath("js/tests/fixtures/video/tiny.mp4"), 0)

describe("frame reader: a reader the system fails (#1494)", () => {
    test("a read that fails partway, and the ones behind it, answer with no frame and a reason", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!magerie.video._failFrameReadsForTests(-1)) return skip(missing("read-failure"))
        const reader = open()
        if (!reader) return skip(missing("frame-reader"))
        try {
            // Liveness: the reader serves until it fails.
            expect(await read(reader, 0.05)).toBe("a frame")
            expect(magerie.video.frameReaderFailure(reader)).toBe("")

            magerie.video._failFrameReadsForTests(1)
            expect(await Promise.all([read(reader, 0.6), read(reader, 0.7)])).toEqual(["no frame", "no frame"])
            expect(magerie.video.frameReaderFailure(reader)).toBe("the source video could not be read at 0.60 s: failed by a test")

            // Failed for good, also once reads would work again.
            magerie.video._failFrameReadsForTests(-1)
            expect(await read(reader, 0.8)).toBe("no frame")
        } finally {
            magerie.video._failFrameReadsForTests(-1)
            magerie.video.closeFrameReader(reader)
        }
    })

    test("a file that ends still holds its last frame, with no failure", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const reader = open()
        if (!reader) return skip(missing("frame-reader"))
        try {
            expect(await read(reader, 60)).toBe("a frame")
            expect(await read(reader, 61)).toBe("a frame")
            expect(magerie.video.frameReaderFailure(reader)).toBe("")
        } finally {
            magerie.video.closeFrameReader(reader)
        }
    })
})
