// Export audio format (#991): a composition export carries 48 kHz stereo AAC,
// as YouTube asks. Read from the file's mp4a sample entry.

import { describe, test, expect, settle, skip, missing } from "./framework"
import { writeTestVideo, solidFrame, writeTestWav, mp4AudioFormat } from "./test-helpers"

const W = 64
const H = 36
const FPS = 8
const FRAMES = 8   // 1 s

const dir = () => {
    const d = magerie.fs.join(magerie.fs.tempDir, "magerie-export-audio")
    magerie.fs.mkdir(d, true)
    return d
}

describe("export audio format (#991)", () => {
    test("a composition export is 48 kHz stereo", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const stamp = Date.now()
        const video = await writeTestVideo(magerie.fs.join(dir(), `clip-${stamp}.mp4`), solidFrame(W, H, [200, 0, 0]),
            { width: W, height: H, fps: FPS, frames: FRAMES })
        const wav = writeTestWav(magerie.fs.join(dir(), `tone-${stamp}.wav`), 1)
        const out = magerie.fs.join(dir(), `export-${stamp}.mp4`)
        try {
            const desc = JSON.stringify({
                schemaVersion: 2, width: W, height: H, fps: FPS, duration: 1,
                tracks: [
                    { clips: [{ sourceRef: { path: video, guid: "v991" }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] },
                    { kind: "audio", clips: [{ sourceRef: { path: wav, guid: "a991", hasAudio: true }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, kind: "audio", audioEnabled: true }] },
                ],
            })
            let written: string | undefined
            magerie.video.exportComposition(desc, JSON.stringify({ container: "mp4", codec: "h264", quality: "low" }), out,
                () => {}, (p) => { written = p })
            await settle("the export's onDone", () => written !== undefined, { budgetMs: 30000 })
            expect(written).toBe(out)
            expect(mp4AudioFormat(out)).toEqual({ channels: 2, sampleRate: 48000 })
        } finally {
            for (const p of [video, wav, out]) {
                try { magerie.fs.delete(p) } catch { /* temp sweep */ }
            }
        }
    })
})
