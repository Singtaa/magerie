// Windows Media Foundation engine: probe + thumbnail e2e (#411, W1).
//
// These call magerie.video.probe / magerie.video.thumbnail DIRECTLY and do
// NOT gate on magerie.video.isAvailable() — probe/thumbnail work regardless of
// the availability gate (which stays false on Windows until playback lands in
// W2). The SAME tests exercise the Apple engine on macOS, so they are the
// cross-platform acceptance for probe/thumbnail behavior.
//
// Fixtures (js/tests/fixtures/video/, made by scripts/make-video-fixture.swift):
//   tiny.mp4       64x36 H.264, 16 frames @ 8fps = 2.0s, silent
//   tiny-audio.mp4 tiny.mp4 video + a 2s 440Hz tone (video WITH audio)
//   tiny-tone.m4a  audio-only 2s 440Hz AAC (no video track)

import { skip, describe, test, expect, settle, wallSleep, repoPath, missing } from "./framework"

function fixture(name: string): string {
    return repoPath(`js/tests/fixtures/video/${name}`)
}

type ProbeInfo = Parameters<Parameters<typeof magerie.video.probe>[1]>[0]

async function probe(path: string): Promise<ProbeInfo | undefined> {
    let info: ProbeInfo | undefined
    let settled = false
    magerie.video.probe(path, (i) => { info = i; settled = true })
    await settle(`the probe of ${path}`, () => settled)
    return info
}

describe("windows video engine: probe + thumbnail (fixture e2e)", () => {
    test("probe reads tiny.mp4 metadata (64x36 / 2s / 8fps / no audio)", async () => {
        const info = await probe(fixture("tiny.mp4"))
        expect(info).not.toBe(null)
        if (!info) return
        expect(Math.abs(info.duration - 2) < 0.05).toBe(true)
        expect(info.width).toBe(64)
        expect(info.height).toBe(36)
        expect(Math.round(info.fps)).toBe(8)
        expect(info.hasAudio).toBe(false)
        expect(info.rotation).toBe(0)
    })

    test("probe reports hasAudio for a video-with-audio source", async () => {
        const info = await probe(fixture("tiny-audio.mp4"))
        expect(info).not.toBe(null)
        if (!info) return
        expect(info.hasAudio).toBe(true)
        // Still a normal video source: same raster as tiny.mp4.
        expect(info.width).toBe(64)
        expect(info.height).toBe(36)
    })

    test("probe: audio-only source succeeds with no raster + hasAudio (#415 contract)", async () => {
        const info = await probe(fixture("tiny-tone.m4a"))
        expect(info).not.toBe(null)
        if (!info) return
        expect(info.width).toBe(0)
        expect(info.height).toBe(0)
        expect(info.fps).toBe(0)
        expect(info.hasAudio).toBe(true)
        expect(Math.abs(info.duration - 2) < 0.1).toBe(true)
    })

    test("probe reports null for a missing file", async () => {
        const info = await probe("/nonexistent/nope.mp4")
        expect(info).toBe(null)
    })

    // tiny-frag.mp4 = tiny.mp4 re-encoded with `-movflags frag_keyframe+empty_moov`
    // (ffmpeg, -bf 0): a FRAGMENTED MP4 whose mvhd duration is 0 and whose
    // samples live in moof fragments. NOTE: as a finalized file it DOES carry a
    // trailing mfra index (a live OBS mux would not), but MF_PD_DURATION still
    // reports 0 (mvhd), which imported these as zero-length clips on Windows
    // until the demux-scan fallback (ScanContainerDurationSec in
    // WindowsVideoMedia.cpp). Apple derives the duration with the
    // precise-timing asset option, so this pins parity.
    test("probe: fragmented MP4 (mvhd duration 0) still reports the real duration", async () => {
        const info = await probe(fixture("tiny-frag.mp4"))
        expect(info).not.toBe(null)
        if (!info) return
        expect(Math.abs(info.duration - 2) < 0.1).toBe(true)
        expect(info.width).toBe(64)
        expect(info.height).toBe(36)
        expect(info.hasAudio).toBe(false)
    })

    // Filmstrip reads the same duration to place its uniform sample times; it
    // returned null (label-only pills) for fragmented sources before the scan
    // (Windows) / before the precise-timing asset option (Mac FilmstripSync).
    test("filmstrip: fragmented MP4 samples tiles via the duration fallback", async () => {
        if (!magerie.video.capabilities().filmstrip) return skip(missing("video-filmstrip"))
        let result: Parameters<Parameters<typeof magerie.video.filmstrip>[3]>[0] | undefined
        magerie.video.filmstrip(fixture("tiny-frag.mp4"), 4, 24, (r) => { result = r })
        await settle("result !== undefined", () => result !== undefined, { budgetMs: 8000 })
        // Strict on both platforms: Windows via the demux-scan duration
        // fallback, Mac via AVURLAssetPreferPreciseDurationAndTimingKey in
        // FilmstripSync (verified on Mac hardware 2026-07-22).
        expect(result).not.toBe(null)
        if (!result) return
        expect(result.tileCount).toBeGreaterThan(0)
        expect(result.textureId.length > 0).toBe(true)
        magerie.gpu?.releaseTexture(result.textureId)
    })

    test("thumbnail decodes a poster frame into a registered texture (32x18)", async () => {
        let result: Parameters<Parameters<typeof magerie.video.thumbnail>[3]>[0] | undefined
        magerie.video.thumbnail(fixture("tiny.mp4"), 0.5, 32, (r) => { result = r })
        await settle("result !== undefined", () => result !== undefined)
        expect(result).not.toBe(null)
        if (!result) return
        expect(result.textureId.length > 0).toBe(true)
        expect(result.width).toBe(32)
        expect(result.height).toBe(18)
        magerie.gpu?.releaseTexture(result.textureId)
    })
})

// Export orientation (#418): the exported video must not be upside down. The MF
// SinkWriter treats RGB32 as bottom-up by default, so the headless compositor
// (which feeds top-down BGRA) needs MF_MT_DEFAULT_STRIDE set positive. This
// pins it cross-platform: export tiny.mp4, thumbnail the EXPORTED file, and
// assert the fixture's white top-left marker (rows at y < h/4) stays on TOP.
// Gated on capabilities().export so it runs on both engines (Apple + MF).
// 64x36 on purpose: at the old lowest bitrate an NVIDIA encoder made it a
// level 9 film, of which Windows (10 and 11) gives no picture back (#1533).
describe("windows video engine: export orientation (#418)", () => {
    test("exported video is right-side up (white marker stays top-left)", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        if (!magerie.gpu) return skip(missing("gpu"))
        const out = magerie.fs.join(magerie.fs.join(magerie.fs.tempDir, "magerie-orient-test"), "orient.mp4")
        magerie.fs.delete(out)
        const desc = {
            width: 64, height: 36, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path: fixture("tiny.mp4"), guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        }
        let done = false
        let result = ""
        magerie.video.exportComposition(JSON.stringify(desc),
            JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), out,
            () => {}, (p) => { result = p; done = true })
        await settle("exportComposition to finish", () => done, { budgetMs: 15000 })
        expect(result).toBe(out)

        // Thumbnail a late frame of the EXPORTED file (marker spans wide there).
        let thumb: Parameters<Parameters<typeof magerie.video.thumbnail>[3]>[0] | undefined
        magerie.video.thumbnail(out, 1.0, 64, (r) => { thumb = r })
        await settle("thumb !== undefined", () => thumb !== undefined)
        expect(thumb).not.toBe(null)
        if (!thumb) return
        const rb = magerie.gpu.readbackTexture(thumb.textureId)
        expect(!!rb && rb.width === 64 && rb.height === 36).toBe(true)
        if (!rb) { magerie.gpu.releaseTexture(thumb.textureId); return }
        // Order-invariant brightness (dodges the BGRA/RGBA readback seam): the
        // white marker (~765 summed) is far brighter than the solid color
        // (<=510). Top rows carry it in correct orientation; upside down flips it.
        const sum = (x: number, y: number) => { const i = (y * rb.width + x) * 4; return rb.data[i] + rb.data[i + 1] + rb.data[i + 2] }
        const top = sum(8, 2)
        const bottom = sum(8, 33)
        expect(top > bottom + 150).toBe(true)
        magerie.gpu.releaseTexture(thumb.textureId)
    })

    // An RTX 3080 gives 64x48 a higher level (11), so that size proves nothing
    // there; these two it wrote as level 9.
    for (const [width, height, fps] of [[160, 90, 8], [176, 144, 15]]) test(`an export of ${width}x${height} at ${fps} fps has its pictures (#1533)`, async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        if (!magerie.gpu) return skip(missing("gpu"))
        const out = magerie.fs.join(magerie.fs.join(magerie.fs.tempDir, "magerie-orient-test"), `small-slow-${width}.mp4`)
        magerie.fs.delete(out)
        const desc = {
            width, height, fps, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path: fixture("tiny.mp4"), guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        }
        let result: string | undefined
        magerie.video.exportComposition(JSON.stringify(desc),
            JSON.stringify({ container: "mp4", codec: "h264", quality: "low" }), out, () => {}, (p) => { result = p })
        await settle("the export", () => result !== undefined, { budgetMs: 15000 })
        expect(result).toBe(out)
        const reader = magerie.video.createFrameReader(out, 0)
        expect(reader, "liveness: the film opens").not.toBe("")
        let pictures = 0
        try {
            for (let n = 0; n < 2 * fps; n++) {
                const got = await new Promise<{ textureId: string } | null>(res => magerie.video.readFrameUpTo(reader, (n + 0.5) / fps, res))
                if (got) { pictures++; magerie.gpu.releaseTexture(got.textureId) }
            }
        } finally {
            magerie.video.closeFrameReader(reader)
        }
        expect(pictures).toBe(2 * fps)
    })
})

describe("video engine: forward frame reader (#440)", () => {
    test("createFrameReader opens tiny.mp4; readFrameUpTo returns forward frames", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const readerId = magerie.video.createFrameReader(fixture("tiny.mp4"), 0)
        expect(readerId !== "").toBe(true)   // opened (fixture is not rotated -> reader path, not thumbnail fallback)
        try {
            const f0 = await new Promise<{ textureId: string; width: number; height: number } | null>(
                (res) => magerie.video.readFrameUpTo(readerId, 0, res))
            expect(f0).not.toBe(null)
            if (f0) {
                expect(f0.width > 0 && f0.height > 0).toBe(true)
                magerie.gpu.releaseTexture(f0.textureId)
            }
            // A later time advances forward and still returns a frame (or null past EOF).
            const f1 = await new Promise<{ textureId: string; width: number; height: number } | null>(
                (res) => magerie.video.readFrameUpTo(readerId, 0.15, res))
            if (f1) magerie.gpu.releaseTexture(f1.textureId)
        } finally {
            magerie.video.closeFrameReader(readerId)
        }
    })
})

describe("windows video engine: audio fade ramp (#419 V1)", () => {
    // The numeric fade verification Mac cannot do (RMS-per-window unreadable
    // there): export a clip with a 1s audio fadeIn, then read the exported file's
    // peak envelope back with audioPeaks. The first bins fall inside the ramp and
    // must be well below the steady bins after the fade completes. This exercises
    // the WASAPI/export per-sample gain ramp end to end through a real encode.
    test("fadeIn ramps the exported audio: early window quieter than steady", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const out = magerie.fs.join(magerie.fs.join(magerie.fs.tempDir, "magerie-fade-test"), "fade.mp4")
        magerie.fs.delete(out)
        const desc = {
            width: 64, height: 36, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path: fixture("tiny-audio.mp4"), guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, volume: 1, fadeInSec: 1.0 }] }],
        }
        let done = false
        let result = ""
        magerie.video.exportComposition(JSON.stringify(desc),
            JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), out,
            () => {}, (p) => { result = p; done = true })
        await settle("exportComposition to finish", () => done, { budgetMs: 20000 })
        expect(result).toBe(out)

        // 16 bins over ~2s = ~0.125s each. Bin 1 (~0.19s) is deep in the 1s fadeIn;
        // bins 8-11 (~1.0-1.5s) are past it at full gain.
        let peaks: number[] | null = null
        magerie.video.audioPeaks(out, 16, (p) => { peaks = p })
        await settle("peaks !== null", () => peaks !== null, { budgetMs: 8000 })
        const pk = peaks as unknown as number[]
        expect(pk.length).toBe(16)
        const early = pk[1]
        const steady = Math.max(pk[8], pk[9], pk[10], pk[11])
        expect(steady).toBeGreaterThan(0.02)          // the tone survives to steady
        expect(steady).toBeGreaterThan(early * 2)      // fadeIn ramp: early well below steady
    })
})

describe("video engine: volume envelope (#448 L1a)", () => {
    // The engine-level numeric verification of the volume envelope, mirroring the
    // #419 fade test above: export a clip carrying volumeRamps, then read the
    // exported file's peak envelope back with audioPeaks. Runs on BOTH engines
    // (Apple AVAudioMix + Windows WASAPI/export mix loop) so it doubles as the
    // cross-platform acceptance for the mix-loop mirror against the
    // Mac reference. A rampless clip's audio is unchanged (existing tests above).

    async function exportPeaks(clipExtra: Record<string, unknown>, bins: number): Promise<number[]> {
        const out = magerie.fs.join(magerie.fs.join(magerie.fs.tempDir, "magerie-env-test"), "env.mp4")
        magerie.fs.delete(out)
        const desc = {
            width: 64, height: 36, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path: fixture("tiny-audio.mp4"), guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, volume: 1, ...clipExtra }] }],
        }
        let done = false
        let result = ""
        magerie.video.exportComposition(JSON.stringify(desc),
            JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), out,
            () => {}, (p) => { result = p; done = true })
        await settle("exportComposition to finish", () => done, { budgetMs: 20000 })
        expect(result).toBe(out)
        let peaks: number[] | null = null
        magerie.video.audioPeaks(out, bins, (p) => { peaks = p })
        await settle("peaks !== null", () => peaks !== null, { budgetMs: 8000 })
        magerie.fs.delete(out)
        return peaks as unknown as number[]
    }

    // A down-ramp envelope (the task's literal check): points (0, 1.0) and
    // (2, 0.0) over the 2s tone -> the peak envelope must ramp DOWN across bins.
    test("down-ramp envelope: exported audio ramps from loud to quiet", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const pk = await exportPeaks({ volumeRamps: [{ t: 0, v: 1.0 }, { t: 2, v: 0.0 }] }, 16)
        expect(pk.length).toBe(16)
        const early = Math.max(pk[1], pk[2])
        const late = Math.max(pk[13], pk[14])
        expect(early).toBeGreaterThan(0.02)     // full-gain start survives
        expect(early).toBeGreaterThan(late * 3) // envelope ramps the tail toward silence
    })

    // The distinguishing test: a VALLEY (loud-quiet-loud), points (0, 1.0),
    // (1, 0.0), (2, 1.0). No fadeIn/fadeOut combination can make a valley (fades
    // only make a hill), so a quiet MIDDLE with loud ENDS proves the envelope is
    // parsed, sorted, lerped, and REPLACES the flat volume per-sample.
    test("valley envelope: loud ends, quiet middle (fades cannot do this)", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const pk = await exportPeaks({ volumeRamps: [{ t: 0, v: 1.0 }, { t: 1, v: 0.0 }, { t: 2, v: 1.0 }] }, 16)
        expect(pk.length).toBe(16)
        const leftEdge = Math.max(pk[1], pk[2])
        const rightEdge = Math.max(pk[13], pk[14])
        const middle = Math.max(pk[7], pk[8])          // ~t=1.0, envelope bottom
        expect(leftEdge).toBeGreaterThan(0.02)
        expect(rightEdge).toBeGreaterThan(0.02)
        expect(leftEdge).toBeGreaterThan(middle * 3)   // envelope dips in the middle
        expect(rightEdge).toBeGreaterThan(middle * 3)  // ...and climbs back on the far side
    })
})
