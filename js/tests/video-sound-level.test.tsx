// A film's sound keeps its level in an export and in a proxy, with one channel
// as with two (#1542).
//
// The Mac's AAC writer makes two channels out of one 3 dB quieter, so a film
// whose sound is all one channel came out too quiet.
//
// level-mono.mp4 and level-stereo.mp4 hold the same 440 Hz tone, in one channel
// and in both (fixtures/README.md). They are judged side by side, never a mono
// film against its own export: the engine's reader mixes two channels into one,
// and the Mac's reads such a file 3 dB louder, which hid the fault.
//
// MAGERIE_KEEP_EXPORTS=<an existing folder> keeps a copy of every film made
// here, level-<what>-<platform>.mp4, to compare sample by sample.

import { describe, test, expect, skip, settle, repoPath, missing } from "./framework"
import { envelopeSamples } from "./test-helpers"
import type { VideoCompositionDesc } from "../src/video"

const SECONDS = 2
const MONO = "level-mono.mp4"
const STEREO = "level-stereo.mp4"
const fixture = (file: string) => repoPath(`js/tests/fixtures/video/${file}`)
const folder = () => {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-sound-level")
    magerie.fs.mkdir(dir, true)
    return dir
}

/** The tone's level in dB, its first and last 0.2 s left out. */
async function levelOf(path: string): Promise<number> {
    const rms = await envelopeSamples(path, 0.2, SECONDS - 0.4, 100, "rms")
    const mean = rms.reduce((sum, v) => sum + v * v, 0) / Math.max(1, rms.length)
    return 10 * Math.log10(Math.max(mean, 1e-12))
}

/** `got` is as loud as `want`, to 0.3 dB: the fault was 3. */
function expectLevel(what: string, got: number, want: number) {
    expect(`${what}: ${Math.abs(got - want) <= 0.3 ? "the same level" : `${(got - want).toFixed(1)} dB off`}`).toBe(`${what}: the same level`)
}

function keep(path: string, what: string) {
    const to = magerie.getenv?.("MAGERIE_KEEP_EXPORTS")
    if (to) magerie.fs.copy(path, magerie.fs.join(to, `level-${what}-${magerie.platform}.mp4`))
}

interface Sound { file: string; from?: number; to?: number; proxy?: string }

/** The level of an export of these sounds, each on a track of its own.
 *  `under`: they are audio clips under a silent picture, not films. */
async function exportLevel(what: string, sounds: Sound[], under = false): Promise<number> {
    const clip = ({ file, from = 0, to = SECONDS, proxy }: Sound) => ({
        sourceRef: { path: fixture(file), guid: file, ...(proxy ? { proxyPath: proxy } : {}) },
        timelineStart: from, duration: to - from, sourceIn: from, speed: 1,
    })
    const desc = { version: 2, width: 320, height: 180, fps: 30, duration: SECONDS, tracks: under
        ? [{ clips: [{ ...clip({ file: MONO }), audioEnabled: false }] }, ...sounds.map(s => ({ kind: "audio", clips: [{ kind: "audio", ...clip(s) }] }))]
        : sounds.map(s => ({ clips: [clip(s)] })) }
    const out = magerie.fs.join(folder(), `${what}-${Date.now()}.mp4`)
    let written: string | undefined
    let why = ""
    magerie.video.exportComposition(JSON.stringify(desc as unknown as VideoCompositionDesc), JSON.stringify({ container: "mp4", codec: "h264", quality: "high" }), out,
        () => {}, (p, error) => { written = p; why = error ?? "" })
    await settle(`the export of ${what}`, () => written !== undefined, { budgetMs: 60000 })
    if (written !== out) throw new Error(`sound level: the export of ${what} wrote "${written}" (${why})`)
    keep(out, what)
    try {
        return await levelOf(out)
    } finally {
        magerie.fs.delete(out)
    }
}

/** A fresh proxy of each film, in a cache folder of its own, for `look`. */
async function withProxies(files: string[], look: (proxies: string[]) => Promise<void>): Promise<void> {
    const cache = magerie.fs.join(folder(), `cache-${Date.now()}`)
    magerie.fs.mkdir(cache, true)
    magerie.video.setProxyCacheDir(cache)
    try {
        const made: string[] = []
        for (const file of files) {
            let proxy: string | undefined
            magerie.video.createProxy(fixture(file), 144, () => {}, p => { proxy = p })
            await settle(`the proxy of ${file}`, () => proxy !== undefined, { budgetMs: 40000 })
            if (!proxy) throw new Error(`sound level: no proxy of ${file}`)
            keep(proxy, `proxy-${file.replace(".mp4", "").replace("level-", "")}`)
            made.push(proxy)
        }
        await look(made)
    } finally {
        magerie.video.setProxyCacheDir("")
    }
}

describe("a film's sound keeps its level (#1542)", () => {
    test("an export of one channel is as loud as one of two, and that one as its film", { timeout: 90000 }, async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const stereo = await exportLevel("stereo", [{ file: STEREO }])
        expectLevel("two channels against their film", stereo, await levelOf(fixture(STEREO)))
        expectLevel("one channel", await exportLevel("mono", [{ file: MONO }]), stereo)
    })

    test("two sounds at once and one after the other, with one channel, two and both kinds", { timeout: 180000 }, async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const both = await exportLevel("stereo-and-stereo", [{ file: STEREO }, { file: STEREO }])
        expectLevel("one channel and one channel at once", await exportLevel("mono-and-mono", [{ file: MONO }, { file: MONO }]), both)
        expectLevel("one channel and two at once", await exportLevel("mono-and-stereo", [{ file: MONO }, { file: STEREO }]), both)
        const one = await exportLevel("stereo-again", [{ file: STEREO }])
        expectLevel("one channel, then two", await exportLevel("mono-then-stereo", [{ file: MONO, to: 1 }, { file: STEREO, from: 1 }]), one)
    })

    test("an audio clip under a silent picture", { timeout: 90000 }, async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const stereo = await exportLevel("audio-clip-stereo", [{ file: STEREO }], true)
        expectLevel("one channel", await exportLevel("audio-clip-mono", [{ file: MONO }], true), stereo)
    })

    test("a proxy of one channel is as loud as one of two, and that one as its film", { timeout: 90000 }, async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        await withProxies([MONO, STEREO], async ([mono, stereo]) => {
            expectLevel("two channels against their film", await levelOf(stereo), await levelOf(fixture(STEREO)))
            expectLevel("one channel", await levelOf(mono), await levelOf(stereo))
        })
    })

    // Its sound here is another film's: were it read, nothing would be heard.
    test("an export takes its sound from the film, not from its proxy", { timeout: 90000 }, async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const plain = await exportLevel("no-proxy", [{ file: STEREO }])
        expectLevel("with a silent proxy", await exportLevel("silent-proxy", [{ file: STEREO, proxy: fixture("tiny.mp4") }]), plain)
    })
})
