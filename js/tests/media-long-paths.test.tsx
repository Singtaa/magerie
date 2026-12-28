// Media and image files in a folder past Windows' MAX_PATH (#952, the #949
// follow-up). #949 routed every file-system and SQLite path through
// core/fs/LongPath; Media Foundation, WIC and the clipboard still took the
// plain wide string, which Win32 refuses past 260 chars: a user's video or
// image in a deep folder would not import, play or export there. Pinned past
// 260 on both platforms; macOS (PATH_MAX 1024) passes as is.

import { describeIf, test, expect, afterEach, wallSleep, repoPath, advanceFrames, skip, missing } from "./framework"
import type { VideoCompositionDesc } from "../src/video"

// Past CreateDirectoryW's 248, so every file in it is past 260.
const LONG_FOLDER = 250
const W = 64
const H = 48
const FPS = 8
const WAIT_MS = 10000

type ProbeInfo = Parameters<Parameters<typeof magerie.video.probe>[1]>[0]
type Thumb = Parameters<Parameters<typeof magerie.video.thumbnail>[3]>[0]

/** A callback answer within WAIT_MS, or "timeout". */
async function answer<T>(start: (done: (v: T) => void) => void): Promise<T | "timeout"> {
    let got: { v: T } | undefined
    start(v => { got = { v } })
    const t0 = Date.now()
    while (!got && Date.now() - t0 < WAIT_MS) await wallSleep(16)
    return got ? got.v : "timeout"
}

const probe = (path: string) => answer<ProbeInfo>(done => magerie.video.probe(path, done))
const thumbnail = (path: string) => answer<Thumb>(done => magerie.video.thumbnail(path, 0, W, done))

describeIf(!!magerie.gpu && !!magerie.video, "media and image paths past 260 chars (#952)", () => {
    const roots: string[] = []
    afterEach(() => {
        for (const r of roots.splice(0)) if (magerie.fs.exists(r)) magerie.fs.deleteRecursive(r)
    })

    function deepFolder(tag: string): string {
        const fs = magerie.fs
        const root = fs.join(fs.tempDir, `magerie-952-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        roots.push(root)
        let dir = root
        for (let i = 0; dir.length < LONG_FOLDER; i++) dir = fs.join(dir, `seg${i}-${"x".repeat(36)}`)
        expect(fs.mkdir(dir, true).ok).toBe(true)
        return dir
    }

    function solidTexture(): string {
        const rgba = new Uint8Array(W * H * 4)
        for (let i = 0; i < W * H; i++) { rgba[i * 4] = 200; rgba[i * 4 + 1] = 60; rgba[i * 4 + 3] = 255 }
        return magerie.gpu!.createTextureFromRGBA(rgba, W, H)
    }

    test("an image is written there and read back", () => {
        const gpu = magerie.gpu!
        const path = magerie.fs.join(deepFolder("image"), `${"i".repeat(24)}.png`)
        expect(path.length).toBeGreaterThan(260)
        const tex = solidTexture()
        try {
            expect(`export: ${gpu.exportTexture(tex, path, "png", 100) ? "written" : "REFUSED"}`).toBe("export: written")
            expect(magerie.fs.exists(path)).toBe(true)
        } finally {
            gpu.releaseTexture(tex)
        }
        const loaded = gpu.loadImageFromFile(path)
        expect(`load: ${loaded ? `${loaded.width}x${loaded.height}` : "FAILED"}`).toBe(`load: ${W}x${H}`)
        if (loaded) gpu.releaseTexture(loaded.textureId)
    })

    test("a video there probes, gives a frame and its sound", async () => {
        const path = magerie.fs.join(deepFolder("video"), `${"v".repeat(24)}.mp4`)
        expect(path.length).toBeGreaterThan(260)
        expect(magerie.fs.copy(repoPath("js/tests/fixtures/video/tiny-audio.mp4"), path).ok).toBe(true)

        const info = await probe(path)
        expect(`probe: ${info === "timeout" ? "TIMEOUT" : info ? `${info.width}x${info.height} audio ${info.hasAudio}` : "UNREADABLE"}`)
            .toMatch(/^probe: \d+x\d+ audio true$/)

        const thumb = await thumbnail(path)
        expect(`thumbnail: ${thumb === "timeout" ? "TIMEOUT" : thumb ? "decoded" : "FAILED"}`).toBe("thumbnail: decoded")
        if (thumb && thumb !== "timeout") magerie.gpu!.releaseTexture(thumb.textureId)

        // The sound decodes there (both engines: Media Foundation, AVFoundation).
        const peaks = await answer<number[] | null>(done => magerie.video.audioPeaks(path, 64, done))
        expect(`peaks: ${peaks === "timeout" ? "TIMEOUT" : peaks === null ? "FAILED" : peaks.some(p => p > 0) ? "a signal" : `${peaks.length} silent bins`}`)
            .toBe("peaks: a signal")

        // The mix's own reader, where the engine mixes sound itself (Windows).
        // The binding is in core, so the Mac has it too, but its default
        // reads nothing: the Mac's sound comes from AVFoundation, checked
        // below by playing.
        if (magerie.platform === "windows") {
            const sound = magerie.video._clipSoundForTests(path, 48000, 0, 4800)
            expect(`sound: ${sound ? `${sound.length} samples` : "UNREADABLE"}`).toMatch(/^sound: [1-9]\d* samples$/)
        }
    })

    test("a video there plays its sound", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = magerie.fs.join(deepFolder("play"), `${"p".repeat(24)}.mp4`)
        expect(path.length).toBeGreaterThan(260)
        expect(magerie.fs.copy(repoPath("js/tests/fixtures/video/tiny-audio.mp4"), path).ok).toBe(true)
        const info = await probe(path)
        if (info === "timeout" || !info) throw new Error(`the clip did not probe: ${info}`)
        const duration = Math.min(info.duration, 1)
        const desc: VideoCompositionDesc = {
            width: W, height: H, fps: FPS, duration,
            tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid: "g-952-play" }, timelineStart: 0, duration, sourceIn: 0, speed: 1 }] }],
        }
        const sid = magerie.video.createSession(JSON.stringify(desc))
        expect(sid).not.toBe("")
        try {
            magerie.video.play(sid)
            // soundDrives: the session's sound plays and leads the clock (both engines, #1099).
            const t0 = Date.now()
            let drives = false
            while (!drives && Date.now() - t0 < WAIT_MS) {
                advanceFrames(1)
                drives = magerie.video._clockDiagForTests(sid)?.soundDrives === 1
                if (!drives) await wallSleep(4)
            }
            const status = magerie.video.getStatus(sid)
            expect(`sound: ${drives ? "plays" : `never drove the clock (status ${JSON.stringify(status)})`}`).toBe("sound: plays")
            expect(status?.soundFailure).toBeUndefined()
        } finally {
            magerie.video.pause(sid)
            magerie.video.destroySession(sid)
        }
    })

    test("a frame export writes there and the file reads back", async () => {
        const path = magerie.fs.join(deepFolder("export"), `${"e".repeat(24)}.mp4`)
        expect(path.length).toBeGreaterThan(260)
        const tex = solidTexture()
        let out: string | "timeout" = "timeout"
        try {
            const id = magerie.video.createFrameExport(path, W, H, FPS)
            expect(`open: ${id ? "ok" : "createFrameExport FAILED"}`).toBe("open: ok")
            if (!id) return
            let frames = 0
            for (let i = 0; i < FPS; i++) if (magerie.video.appendFrameExport(id, tex)) frames++
            expect(frames).toBe(FPS)
            out = await answer<string>(done => magerie.video.finishFrameExport(id, done))
        } finally {
            magerie.gpu!.releaseTexture(tex)
        }
        expect(`finish: ${out === "timeout" ? "TIMEOUT" : out === "" ? "FAILED" : out === path ? "at the path" : `ELSEWHERE ${out}`}`)
            .toBe("finish: at the path")
        expect(magerie.fs.exists(path)).toBe(true)
        const info = await probe(path)
        expect(`reprobe: ${info === "timeout" ? "TIMEOUT" : info ? `${info.width}x${info.height}` : "UNREADABLE"}`).toBe(`reprobe: ${W}x${H}`)
    })
})
