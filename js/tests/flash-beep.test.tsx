// A film's flash and beep, both at exactly 1.000 s, stay there (#1536).
//
// Five films, one for each kind of edit list, and a WAV
// (fixtures/README.md): `skip` (B-frames and AAC priming, skipped at the
// start), `none`, `lead` (an empty first entry: a real delay of 0.5 s, which
// must stay), `lead-skip` (both) and `half` (the picture skips half a frame:
// a first frame half cut, and frame n on screen around n/30 s, not from it). Media Foundation on Windows 10 ADDS the
// skip to its stamps where Windows 11 takes it off (after a delay both take it
// off), so there the sound of `skip` came 42.7 ms late and its picture 4 frames,
// in playback and in exports.
//
// Every road that reads frames or sound by time is asked: the frame reader,
// thumbnails, paused seeks, the sound from the start and from a seek, the
// loop's join (Windows, whose mix is the engine's own), a proxy and an export.
// The last two are read back by the same engine; what it writes has no edit
// list on Windows, so that reading needs no rule.
//
// Frame n is grey, level n % 4 of four, and frames 30 to 32 are white, so a
// lost or repeated frame shows too. count-90.mp4 shows each frame's number:
// its export must start with frame 0 and end with frame 89 (Windows 10 wrote
// frame 0 five times and lost the last four).
//
// MAGERIE_KEEP_EXPORTS=<an existing folder> keeps a copy of every export there,
// <film>-<platform>.mp4, to look at frame by frame.

import { describe, test, expect, skip, settle, advanceFrames, repoPath, missing, readTexture } from "./framework"
import { envelopeSamples } from "./test-helpers"
import type { VideoCompositionDesc } from "../src/video"

const W = 320, H = 180, FPS = 30, SECONDS = 3
const WHITE = 9
const FLASH = 30

/** `start`: the first frame of the film's own picture. `mid`: how far into
 *  frame n's own 1/30 s its middle lies, where the film is read. */
const FILMS = [
    { file: "beep-skip.mp4", kind: "a skip", start: 0, mid: 0.5 },
    { file: "beep-none.mp4", kind: "no edit list", start: 0, mid: 0.5 },
    { file: "beep-lead-skip.mp4", kind: "a delay, then a skip", start: 15, mid: 0.5 },
    { file: "beep-lead.mp4", kind: "a delay", start: 15, mid: 0.5 },
    { file: "beep-half.mp4", kind: "a skip of half a frame", start: 0, mid: 0 },
]
const WAV = "beep.wav"
/** The WAV's export: the Mac writes no film without a picture. No sound of its own. */
const SILENT = "grey-64x36.mp4"

/** 3 s of film whose 440 Hz tone goes on to its last moment, unlike the beeps. */
const TONES = [
    { file: "tone-end.mp4", kind: "no delay", from: 0 },
    { file: "tone-end-lead.mp4", kind: "a delay at the start", from: 0.5 },
]

/** Where a film's beep sounds. The Mac takes AAC with no edit list to begin
 *  with 2112 samples of encoder lead-in and leaves them out: 44 ms early. */
const beepAt = (file: string) => magerie.platform === "macos" && file === "beep-none.mp4" ? 1 - 2112 / 48000 : 1

const fixture = (file: string) => repoPath(`js/tests/fixtures/video/${file}`)
const wanted = (n: number, start: number) => n >= FLASH && n < FLASH + 3 ? WHITE : (n - start) % 4

/** Which grey a texture shows: 0 to 3, or WHITE. Luma 40 to 100 in steps of 20. */
function greyOf(textureId: string): number {
    const p = readTexture(textureId)
    const { g } = p.at(p.width >> 1, p.height >> 1)
    return g > 200 ? WHITE : Math.round((g - 28) / 23.3)
}

/** The number a frame of count-90.mp4 shows: n + 1 in eight blocks. */
function numberOf(textureId: string): number {
    const p = readTexture(textureId)
    let v = 0
    for (let b = 0; b < 8; b++) v = v * 2 + (p.at(Math.floor((b + 0.5) * p.width / 8), p.height >> 1).g > 128 ? 1 : 0)
    return v - 1
}

/** What every frame of a film shows, by the frame reader. */
async function framesOf(path: string, mid = 0.5, maxDim = 32, shows = greyOf): Promise<(number | null)[]> {
    const reader = magerie.video.createFrameReader(path, maxDim)
    if (!reader) throw new Error(`flash and beep: no reader for ${path}`)
    const out: (number | null)[] = []
    try {
        for (let n = 0; n < FPS * SECONDS; n++) {
            const got = await new Promise<{ textureId: string } | null>(r => magerie.video.readFrameUpTo(reader, (n + mid) / FPS, r))
            out.push(got ? shows(got.textureId) : null)
            if (got) magerie.gpu!.releaseTexture(got.textureId)
        }
    } finally {
        magerie.video.closeFrameReader(reader)
    }
    return out
}

/** The frames that are not what the film shows then: "31: 2, not 9". */
function wrongFrames(got: (number | null)[], start: number): string {
    return got.map((g, n) => ({ g, n })).filter(({ g, n }) => n >= start && g !== wanted(n, start))
        .map(({ g, n }) => `${n}: ${g}, not ${wanted(n, start)}`).join("; ")
}

/** Where a sound first passes 0.02, in seconds. */
const beepIn = (samples: ArrayLike<number>, rate: number, fromSec: number): number => {
    for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > 0.02) return fromSec + i / rate
    return -1
}

/** The beep of a file, read from `fromSec` on, in 1 ms steps. */
const beepOf = async (path: string, fromSec: number) => beepIn(await envelopeSamples(path, fromSec, 1.2 - fromSec, 1000, "peak"), 1000, fromSec)

/** The beep in what the engine's own mix gave from `fromSec` on. No answer is
 *  a fault, but on the Mac: it plays through the system's own renderer. */
function expectMixBeep(what: string, sound: number[] | null, rate: number, fromSec: number, want = 1) {
    if (sound) expectBeep(what, beepIn(sound, rate, fromSec), want)
    else expect(`${what}: no sound on ${magerie.platform}`).toBe(`${what}: no sound on macos`)
}

/** Within 4 ms of `want`: an AAC encoder smears a start by a millisecond or
 *  two, and a file is read in steps of one. The bug was 21 ms or more. */
function expectBeep(what: string, got: number, want = 1) {
    const ok = Math.abs(got - want) <= 0.004
    expect(`${what}: beep at ${ok ? want : got.toFixed(4)}`).toBe(`${what}: beep at ${want}`)
}

function descriptor(file: string): string {
    const clip = { sourceRef: { path: fixture(file), guid: `flash-beep-${file}` }, timelineStart: 0, duration: SECONDS, sourceIn: 0, speed: 1 }
    const desc = file === WAV
        ? { version: 2, width: W, height: H, fps: FPS, duration: SECONDS, tracks: [
            { clips: [{ ...clip, sourceRef: { path: fixture(SILENT), guid: "flash-beep-silent" }, duration: 2 }] },
            { kind: "audio", clips: [{ kind: "audio", ...clip }] },
        ] }
        : { version: 2, width: W, height: H, fps: FPS, duration: SECONDS, tracks: [{ clips: [clip] }] }
    return JSON.stringify(desc as unknown as VideoCompositionDesc)
}

/** What paused seeks to the middle of these frames show, on one session. */
async function seeksShow(file: string, mid: number, frames: number[]): Promise<(number | null)[]> {
    const sid = magerie.video.createSession(descriptor(file))
    if (!sid) throw new Error("flash and beep: session refused")
    const out: (number | null)[] = []
    try {
        for (const n of frames) {
            const t = (n + mid) / FPS
            const before = magerie.video.getStatus(sid)?.composeCount ?? -1
            magerie.video.seek(sid, t)
            let prev: number | null = null
            let got: number | null = null
            await settle(`a settled frame ${n}`, () => {
                advanceFrames(2)
                const st = magerie.video.getStatus(sid)
                if (!st || !st.textureId || Math.abs(st.time - t) > 1e-3 || (st.composeCount ?? 0) <= before) return false
                const g = greyOf(st.textureId)
                if (g === prev) { got = g; return true }
                prev = g
                return false
            })
            out.push(got)
        }
    } finally {
        magerie.video.destroySession(sid)
    }
    return out
}

async function exported(file: string): Promise<string> {
    const fs = magerie.fs
    const dir = fs.join(fs.tempDir, "magerie-flash-beep")
    fs.mkdir(dir, true)
    const out = fs.join(dir, `${file}-${Date.now()}.mp4`)
    let written: string | undefined
    let why = ""
    magerie.video.exportComposition(descriptor(file), JSON.stringify({ container: "mp4", codec: "h264", quality: "high" }), out,
        () => {}, (p, error) => { written = p; why = error ?? "" })
    await settle(`the export of ${file}`, () => written !== undefined, { budgetMs: 60000 })
    if (written !== out) throw new Error(`flash and beep: the export of ${file} wrote "${written}" (${why})`)
    const keep = magerie.getenv?.("MAGERIE_KEEP_EXPORTS")
    if (keep) fs.copy(out, fs.join(keep, `${file}-${magerie.platform}.mp4`))
    return out
}

/** Makes a film's proxy in a cache folder of its own and hands it to `look`. */
async function withProxy(file: string, look: (proxy: string) => Promise<void>): Promise<void> {
    const fs = magerie.fs
    const cache = fs.join(fs.tempDir, "magerie-flash-beep", `cache-${Date.now()}`)
    fs.mkdir(cache, true)
    magerie.video.setProxyCacheDir(cache)
    try {
        let proxy: string | undefined
        magerie.video.createProxy(fixture(file), 90, () => {}, p => { proxy = p })
        await settle(`the proxy of ${file}`, () => proxy !== undefined, { budgetMs: 40000 })
        if (!proxy) throw new Error(`flash and beep: no proxy of ${file}`)
        await look(proxy)
    } finally {
        magerie.video.setProxyCacheDir("")
    }
}

/** Where a steady tone begins and ends in a file, in seconds, and how many ms
 *  between the two are quiet (the first and last 60 ms left out). */
async function toneSpan(path: string): Promise<{ from: number, to: number, holes: number }> {
    const level = await envelopeSamples(path, 0, SECONDS + 1, 1000, "peak")
    const bar = Math.max(...level) / 4
    const from = level.findIndex(v => v > bar)
    let to = level.length
    while (to > 0 && level[to - 1] <= bar) to--
    return { from: from / 1000, to: to / 1000, holes: level.slice(from + 60, to - 60).filter(v => v <= bar).length }
}

/** The tone of a file begins at `from`, goes on to the film's end and has no
 *  hole. Within 60 ms: an AAC packet is 21 to 23 ms, and an encoder may leave
 *  its last one or two unfinished. */
async function expectWholeTone(what: string, path: string, from: number) {
    const got = await toneSpan(path)
    const at = (t: number, want: number) => Math.abs(t - want) <= 0.06 ? String(want) : t.toFixed(3)
    expect(`${what}: from ${at(got.from, from)} to ${at(got.to, SECONDS)} s, ${got.holes} ms quiet`)
        .toBe(`${what}: from ${from} to ${SECONDS} s, 0 ms quiet`)
}

describe("a film's flash and beep stay at 1.000 s (#1536)", () => {
    for (const { file, kind, start, mid } of FILMS) {
        test(`${kind}: every frame in its place, none missing at either end`, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video"))
            const got = await framesOf(fixture(file), mid)
            expect(got.length).toBe(FPS * SECONDS)
            expect(wrongFrames(got, start)).toBe("")
        })

        test(`${kind}: thumbnails and paused seeks show the frame of their time`, async () => {
            if (!magerie.video.capabilities().playback || !magerie.gpu) return skip(missing("video-playback"))
            // Both sides of the flash, forward, a step back and a jump.
            const at = [start, 29, 30, 32, 33, 29, 31, 89, 30]
            for (const n of [29, 30, 32, 33]) {
                const got = await new Promise<{ textureId: string } | null>(r => magerie.video.thumbnail(fixture(file), (n + mid) / FPS, 32, r))
                const grey = got ? greyOf(got.textureId) : null
                if (got) magerie.gpu.releaseTexture(got.textureId)
                expect(`thumbnail ${n}: ${grey}`).toBe(`thumbnail ${n}: ${wanted(n, start)}`)
            }
            expect(await seeksShow(file, mid, at)).toEqual(at.map(n => wanted(n, start)))
        })
    }

    for (const { file, kind } of [...FILMS, { file: WAV, kind: "a WAV" }]) {
        test(`${kind}: the beep sounds at 1.000 s, from the start, after a seek and past the loop's join`, async () => {
            if (!magerie.video.isAvailable()) return skip(missing("video"))
            expectBeep("from the start", await beepOf(fixture(file), 0), beepAt(file))
            expectBeep("from 0.9 s", await beepOf(fixture(file), 0.9), beepAt(file))
            const rate = 48000
            expectMixBeep("the mix from 0.95 s", magerie.video._clipSoundForTests(fixture(file), rate, 0.95, rate / 5), rate, 0.95)
            expectMixBeep("the next pass", magerie.video._mixSoundForTests(fixture(file), rate, SECONDS, 2.5, 2 * rate, true), rate, 2.5, 4)
        })
    }

    for (const { file, kind, start, mid } of FILMS) {
        test(`${kind}: a proxy keeps both`, { timeout: 60000 }, async () => {
            if (!magerie.video.capabilities().proxy || !magerie.gpu) return skip(missing("video-proxy"))
            await withProxy(file, async proxy => {
                expect(wrongFrames(await framesOf(proxy, mid), start)).toBe("")
                expectBeep("the proxy", await beepOf(proxy, 0), beepAt(file))
            })
        })
    }

    for (const { file, kind, from } of TONES) {
        test(`${kind}: a proxy's sound goes on to the film's end`, { timeout: 60000 }, async () => {
            if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
            await expectWholeTone("liveness: the film", fixture(file), from)
            await withProxy(file, proxy => expectWholeTone("the proxy", proxy, from))
        })
    }

    // Printed, not asserted: what the system states for a film with a delay or
    // a skip. Nothing may hang on it, the proxy's sound least of all. A line
    // that starts with "=" is shown by test.ps1 too.
    test("the stated length of each film is printed", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const said: string[] = []
        for (const { file } of [...FILMS, ...TONES]) {
            const info = await new Promise<{ duration: number } | null>(r => magerie.video.probe(fixture(file), r))
            expect(`${file} read: ${info !== null}`).toBe(`${file} read: true`)
            const off = info!.duration - SECONDS
            said.push(`${file} ${info!.duration.toFixed(4)}${Math.abs(off) <= 1 / FPS ? "" : off < 0 ? " TOO SHORT" : " too long"}`)
        }
        console.log(`=== STATED LENGTH on ${magerie.platform}, ${SECONDS} s is right: ${said.join(", ")}`)
    })

    for (const { file, kind, start } of [...FILMS, { file: WAV, kind: "a WAV", start: 0 }]) {
        test(`${kind}: an export keeps both`, { timeout: 90000 }, async () => {
            if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("video-export"))
            const out = await exported(file)
            if (file !== WAV) expect(wrongFrames(await framesOf(out), start)).toBe("")
            expectBeep("the export", await beepOf(out, 0), beepAt(file))
            magerie.fs.delete(out)
        })
    }

    // Read at 90 px: a reader that crops where it should scale shows two blocks.
    test("a numbered film's export has every frame once, the first and the last too", { timeout: 90000 }, async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("video-export"))
        const all = Array.from({ length: FPS * SECONDS }, (_, n) => n)
        expect(await framesOf(fixture("count-90.mp4"), 0.5, 90, numberOf), "liveness: the film itself, read").toEqual(all)
        const out = await exported("count-90.mp4")
        expect(await framesOf(out, 0.5, 90, numberOf)).toEqual(all)
        magerie.fs.delete(out)
    })
})
