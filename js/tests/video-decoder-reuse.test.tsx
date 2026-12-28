// #1053: a Windows session keeps its clip decoders. A Monitor gizmo drag sends
// a placement-only setDescriptor per move; a looped clip arrives as segments.
// Windows only: the reader count is a Windows hook (session texels read RGBA).

import { skip, describe, test, expect, settle, missing, platform, readTexture } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"

const W = 64
const H = 48
const FPS = 8

interface Sources { red: string; blue: string; matte: string; all: string[] }

async function sources(tag: string): Promise<Sources> {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-decoder-reuse")
    magerie.fs.mkdir(dir, true)
    const at = (name: string) => magerie.fs.join(dir, `${name}-${tag}-${Date.now()}.mp4`)
    const o = { width: W, height: H, fps: FPS, frames: FPS }
    const red = await writeTestVideo(at("red"), solidFrame(W, H, [255, 0, 0]), o)
    const blue = await writeTestVideo(at("blue"), solidFrame(W, H, [0, 0, 255]), o)
    const matte = await writeTestVideo(at("matte"), solidFrame(W, H, [255, 255, 255]), o)
    return { red, blue, matte, all: [red, blue, matte] }
}

function clip(path: string, guid: string, start: number, extra: Record<string, unknown> = {}, mattePath?: string) {
    return {
        sourceRef: mattePath ? { path, guid, mattePath, hasAudio: false } : { path, guid, hasAudio: false },
        timelineStart: start, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false, ...extra,
    }
}

function descriptor(duration: number, tracks: unknown[][]): string {
    return JSON.stringify({ width: W, height: H, fps: FPS, duration, tracks: tracks.map(clips => ({ clips })) })
}

function counts() {
    return { opens: magerie.video._clipReaderOpensForTests(), seeks: magerie.video._clipDecodeSeeksForTests() }
}

const pixel = (sid: string, x: number, y: number) => readTexture(magerie.video.getStatus(sid)?.textureId).at(x, y)
const isRed = (p: { r: number; b: number }) => p.r > 140 && p.b < 110
const isBlue = (p: { r: number; b: number }) => p.b > 140 && p.r < 110

async function showsAt(sid: string, what: string, t: number, check: () => boolean): Promise<void> {
    magerie.video.seek(sid, t)
    await settle(what, check, { budgetMs: 8000 })
}

describe("Windows video session keeps its decoders (#1053)", () => {
    test("a placement-only setDescriptor opens no reader and seeks nothing; the moved clip shows", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (magerie.video._clipReaderOpensForTests() < 0) return skip(platform("windows", "counts the Windows decoder pool"))
        const src = await sources("place")
        const at = (x: number) => descriptor(1, [[clip(src.blue, "blue", 0)], [clip(src.red, "red", 0, { transform: { x, y: 0, scale: 0.5 } })]])
        const sid = magerie.video.createSession(at(-0.25))
        try {
            await showsAt(sid, "red on the left", 0.5, () => isRed(pixel(sid, 16, 24)) && isBlue(pixel(sid, 48, 24)))
            const before = counts()
            expect(magerie.video.setDescriptor(sid, at(0.25))).toBe(true)
            await settle("red on the right", () => isRed(pixel(sid, 48, 24)) && isBlue(pixel(sid, 16, 24)), { budgetMs: 8000 })
            const after = counts()
            expect({ opens: after.opens - before.opens, seeks: after.seeks - before.seeks }).toEqual({ opens: 0, seeks: 0 })
        } finally {
            magerie.video.destroySession(sid)
            src.all.forEach(p => magerie.fs.delete(p))
        }
    })

    test("a looped source lowered into four segments opens one reader pair", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (magerie.video._clipReaderOpensForTests() < 0) return skip(platform("windows", "counts the Windows decoder pool"))
        const src = await sources("loop")
        const segments = [0, 1, 2, 3].map(s => clip(src.red, "red", s, {}, src.matte))
        const before = counts()
        const sid = magerie.video.createSession(descriptor(4, [[clip(src.blue, "blue", 0, { duration: 4, speed: 0.25 })], segments]))
        try {
            await showsAt(sid, "red in the third segment", 2.5, () => isRed(pixel(sid, 32, 24)))
            await showsAt(sid, "red in the fourth segment", 3.5, () => isRed(pixel(sid, 32, 24)))
            expect(counts().opens - before.opens).toBe(3)   // blue, red and red's matte
        } finally {
            magerie.video.destroySession(sid)
            src.all.forEach(p => magerie.fs.delete(p))
        }
    })

    test("a setDescriptor that changes the composition keeps the readers of unchanged sources", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (magerie.video._clipReaderOpensForTests() < 0) return skip(platform("windows", "counts the Windows decoder pool"))
        const src = await sources("swap")
        const sid = magerie.video.createSession(descriptor(1, [[clip(src.blue, "blue", 0)], [clip(src.red, "red", 0, { transform: { scale: 0.5 } })]]))
        try {
            await showsAt(sid, "red over blue", 0.5, () => isRed(pixel(sid, 32, 24)) && isBlue(pixel(sid, 4, 4)))
            const before = counts()
            const longer = descriptor(2, [[clip(src.blue, "blue", 0), clip(src.blue, "blue", 1)], [clip(src.red, "red", 0, { transform: { scale: 0.5 } })]])
            expect(magerie.video.setDescriptor(sid, longer)).toBe(true)
            await showsAt(sid, "blue alone in the second second", 1.5, () => isBlue(pixel(sid, 32, 24)))
            expect(counts().opens - before.opens).toBe(0)
        } finally {
            magerie.video.destroySession(sid)
            src.all.forEach(p => magerie.fs.delete(p))
        }
    })
})
