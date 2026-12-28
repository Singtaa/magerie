// A video clip whose frames name themselves by their pixels (#723): frame i
// is a white band at x in [BAND * i, BAND * (i + 1)) on black. A test that
// asks a session for a frame reads which band its texture holds, instead of
// trusting a time the engine reports (on Apple the output echoes the time it
// was asked for, whatever the buffer holds).

import { advanceFrames } from "../framework"

export const BAND_CLIP = {
    fps: 10,
    frames: 20,          // 2 s
    band: 8,
    width: 8 * 20,
    height: 48,
} as const

/** A texture with no band at all (the row is black). */
export const BAND_BLACK = -1

const realDelay = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

let written: Promise<string> | null = null

/** Write the clip once per process (a unique temp file) and return its path. */
export function bandClip(): Promise<string> {
    if (written) return written
    written = (async () => {
        const { fps, frames, band, width: W, height: H } = BAND_CLIP
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-band-clip")
        magerie.fs.mkdir(dir, true)
        const path = magerie.fs.join(dir, `bands-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mp4`)
        const id = magerie.video.createFrameExport(path, W, H, fps)
        if (!id) throw new Error("bandClip: the frame exporter would not start")
        for (let i = 0; i < frames; i++) {
            const rgba = new Uint8Array(W * H * 4)
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const o = (y * W + x) * 4
                    const v = x >= band * i && x < band * (i + 1) ? 255 : 0
                    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255
                }
            }
            const tex = magerie.gpu!.createTextureFromRGBA(rgba, W, H)
            const ok = magerie.video.appendFrameExport(id, tex)
            magerie.gpu!.releaseTexture(tex)
            if (!ok) { magerie.video.cancelFrameExport(id); throw new Error(`bandClip: frame ${i} refused`) }
        }
        let done: string | undefined
        magerie.video.finishFrameExport(id, p => { done = p })
        const start = Date.now()
        while (done === undefined && Date.now() - start < 30000) { advanceFrames(1); await realDelay(16) }
        if (!done) throw new Error("bandClip: the export never finished")
        return done
    })()
    return written
}

/** A one-clip composition of the band clip, starting at `timelineStart`. */
export function bandDescriptor(path: string, timelineStart = 0, guid = "g-band-clip"): string {
    const { fps, frames, width, height } = BAND_CLIP
    return JSON.stringify({
        width, height, fps, duration: timelineStart + frames / fps,
        tracks: [{ clips: [{ sourceRef: { path, guid }, timelineStart, duration: frames / fps, sourceIn: 0, speed: 1 }] }],
    })
}

/** The frame a session texture holds, by its band: BAND_BLACK for none, null
 *  for no readable texture of the clip's width. Green is byte 1 in both BGRA
 *  and RGBA. */
export function bandFrameIn(textureId: string): number | null {
    const { frames, band, width, height } = BAND_CLIP
    const rb = magerie.gpu?.readbackTexture(textureId)
    if (!rb || rb.width !== width) return null
    let best = -1, bestSum = -1
    for (let bin = 0; bin < frames; bin++) {
        let sum = 0
        for (let x = bin * band + 2; x < (bin + 1) * band - 2; x++) sum += rb.data[(height / 2 * rb.width + x) * 4 + 1]
        if (sum > bestSum) { bestSum = sum; best = bin }
    }
    return bestSum < 255 ? BAND_BLACK : best
}

/** The ORACLE for a time: the frame a paused scrub to `t` settles on, on a
 *  WARM session (its opening frame landed, then one seek to `t`), with the
 *  playback clock off. Which frame a time between two frames shows is the
 *  engine's call (Mac at-or-before t, Windows at-or-after, #687), so a test of
 *  what a FRESH session shows compares with this, not with a hardcoded index,
 *  the same contract as video-playback-clock's oracle. Cached per (desc, t);
 *  call it before a test sets the clock. */
const oracleCache = new Map<string, Promise<number>>()
export function bandScrubFrame(desc: string, t: number): Promise<number> {
    const key = `${t}|${desc}`
    const hit = oracleCache.get(key)
    if (hit) return hit
    const run = (async () => {
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(desc)
        if (!sid) throw new Error("bandScrubFrame: createSession refused the descriptor")
        const poll = async (ready: () => boolean): Promise<boolean> => {
            const start = Date.now()
            while (Date.now() - start < 10000) { advanceFrames(1); if (ready()) return true; await realDelay(4) }
            return false
        }
        try {
            magerie.video.seek(sid, 0)
            if (!(await poll(() => (magerie.video.getStatus(sid)?.composeCount ?? 0) >= 1))) {
                throw new Error("bandScrubFrame: the warm session's opening frame never landed")
            }
            if (t === 0) {
                const tex = magerie.video.getStatus(sid)?.textureId ?? ""
                const f = tex ? bandFrameIn(tex) : null
                if (f === null) throw new Error("bandScrubFrame: no readable texture at t=0")
                return f
            }
            const before = magerie.video.getStatus(sid)?.composeCount ?? 0
            magerie.video.seek(sid, t)
            let prev: number | null = null
            let got: number | null = null
            const settled = await poll(() => {
                const s = magerie.video.getStatus(sid)
                if (!s || !s.textureId || Math.abs(s.time - t) > 1e-3) return false
                if ((s.composeCount ?? 0) <= before) return false
                const f = bandFrameIn(s.textureId)
                if (f !== null && f === prev) { got = f; return true }
                prev = f
                return false
            })
            if (!settled || got === null) throw new Error(`bandScrubFrame: the scrub to t=${t} never settled`)
            return got
        } finally {
            magerie.video.destroySession(sid)
        }
    })()
    oracleCache.set(key, run)
    return run
}
