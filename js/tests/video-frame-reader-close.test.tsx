// Frame reader lifetime (#827): a close while a read is in flight, and reads in
// flight together on one reader.
//   - Mac: CloseFrameReader used to nil the reader's AVFoundation objects on
//     main while a worker could be messaging them. Now a close only marks the
//     reader closed, and the last owner releases them.
//   - Both: two reads on one reader ran on two TaskQueue workers at once. On
//     the Mac they raced on the frame state; on Windows the second overwrote
//     the first's request in the one-slot mailbox. Now each engine keeps one
//     read in flight per reader and starts the next, in order, from the
//     completion.
//
// The close race cannot be forced from JS (verified by construction); the
// overlapping reads can, and are the red pin. Also pinned: every read
// answers, and a burst of open / read / close cycles leaves the engine serving.

import { describe, test, expect, skip, repoPath, missing } from "./framework"

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/tiny.mp4")
}

type ReadResult = { textureId: string; width: number; height: number } | null

/** One read, as a promise that also fails loudly when the callback never comes. */
function read(reader: string, t: number, timeoutMs = 10000): Promise<ReadResult | "timeout"> {
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve("timeout"), timeoutMs)
        magerie.video.readFrameUpTo(reader, t, (r) => { clearTimeout(timer); resolve(r) })
    })
}

function release(r: ReadResult | "timeout") {
    if (r && r !== "timeout") magerie.gpu?.releaseTexture(r.textureId)
}

describe("frame reader: a close and a second read never race a read in flight (#827)", () => {
    test("a read in flight when its reader closes still answers", async () => {
        const path = fixturePath()
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const reader = magerie.video.createFrameReader(path, 0)
        if (!reader) return skip(missing("frame-reader"))
        const pending = read(reader, 0.6)
        magerie.video.closeFrameReader(reader)   // same tick: the read is queued or decoding
        const r = await pending
        expect(r === "timeout" ? "no answer" : "answered").toBe("answered")
        release(r)
        // A read after the close answers at once with no frame.
        const after = await read(reader, 0.7)
        expect(after === null ? "null" : String(after)).toBe("null")
    })

    test("reads in flight together on one reader each get the frame for their own time, in order", async () => {
        const path = fixturePath()
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const times = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75]
        // Reference: the same times, each read on its own after the last.
        const ref = magerie.video.createFrameReader(path, 0)
        if (!ref) return skip(missing("frame-reader"))
        const refs: Array<ReadResult | "timeout"> = []
        for (const t of times) refs.push(await read(ref, t))
        magerie.video.closeFrameReader(ref)
        const reader = magerie.video.createFrameReader(path, 0)
        const order: number[] = []
        const all = await Promise.all(times.map((t, i) => read(reader, t).then(r => { order.push(i); return r })))
        magerie.video.closeFrameReader(reader)
        const px = (r: ReadResult | "timeout") => {
            if (!r || r === "timeout") return String(r)
            const back = magerie.gpu?.readbackTexture(r.textureId)
            if (!back) return `${r.width}x${r.height}`
            let sum = 0
            for (let i = 0; i < back.data.length; i++) sum = (sum * 31 + back.data[i]) >>> 0
            return `${r.width}x${r.height}:${sum}`
        }
        expect(order.join(",")).toBe(times.map((_, i) => i).join(","))
        expect(all.map(px).join(" | ")).toBe(refs.map(px).join(" | "))
        // Liveness: the reference reads were real frames, not all null alike.
        expect(refs.every(r => r !== null && r !== "timeout")).toBe(true)
        for (const r of [...refs, ...all]) release(r)
    })

    test("a burst of open / read / close cycles leaves the engine serving reads", async () => {
        const path = fixturePath()
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const pending: Array<Promise<ReadResult | "timeout">> = []
        for (let i = 0; i < 20; i++) {
            const reader = magerie.video.createFrameReader(path, 64)
            if (!reader) return skip(missing("frame-reader"))
            pending.push(read(reader, 0.1 + (i % 5) * 0.1))
            magerie.video.closeFrameReader(reader)
        }
        const results = await Promise.all(pending)
        expect(results.filter(r => r === "timeout").length).toBe(0)
        results.forEach(release)
        const reader = magerie.video.createFrameReader(path, 64)
        const last = await read(reader, 0.3)
        magerie.video.closeFrameReader(reader)
        expect(last !== null && last !== "timeout" && last.width > 0).toBe(true)
        release(last)
    })
})
