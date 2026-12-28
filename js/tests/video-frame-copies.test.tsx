// #1052: a composite copies only the frame it shows off the decoder. A forward
// seek under a second reads through every frame on the way; on a 4-lane
// board a slow composite read ~30 per stream, and each one was a full copy.

import { skip, describe, test, expect, settle, missing, platform, readTexture } from "./framework"
import { writeTestVideoFrames, solidFrame } from "./test-helpers"

const W = 64
const H = 48
const FPS = 8
const FIRST_RED = 7   // 0.875 s

const pixel = (sid: string) => readTexture(magerie.video.getStatus(sid)?.textureId).at(32, 24)
const isRed = (p: { r: number; b: number }) => p.r > 140 && p.b < 110
const isBlue = (p: { r: number; b: number }) => p.b > 140 && p.r < 110

describe("Windows video frame copies (#1052)", () => {
    test("a forward seek reads through the frames on the way and copies only the one it shows", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const gpu = magerie.gpu
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-frame-copies")
        magerie.fs.mkdir(dir, true)
        const blue = solidFrame(W, H, [0, 0, 255])
        const red = solidFrame(W, H, [255, 0, 0])
        const path = await writeTestVideoFrames(magerie.fs.join(dir, `blue-red-${Date.now()}.mp4`),
            { width: W, height: H, fps: FPS, frames: 2 * FPS },
            i => gpu.createTextureFromRGBA(i < FIRST_RED ? blue : red, W, H))
        const sid = magerie.video.createSession(JSON.stringify({
            width: W, height: H, fps: FPS, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path, guid: "br", hasAudio: false }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, audioEnabled: false }] }],
        }))
        try {
            if (!magerie.video._laneCostForTests(sid)) return skip(platform("windows", "counts the Windows compositor's lanes"))
            magerie.video.seek(sid, 0)
            await settle("blue at 0", () => isBlue(pixel(sid)), { budgetMs: 8000 })
            magerie.video._laneCostForTests(sid, true)
            magerie.video.seek(sid, 0.9)
            await settle("red at 0.9 s", () => isRed(pixel(sid)), { budgetMs: 8000 })
            const lane = magerie.video._laneCostForTests(sid)!.lanes[0]
            expect({ readThrough: lane.reads >= FIRST_RED - 1, copies: lane.copies }).toEqual({ readThrough: true, copies: 1 })
        } finally {
            magerie.video.destroySession(sid)
            magerie.fs.delete(path)
        }
    })
})
