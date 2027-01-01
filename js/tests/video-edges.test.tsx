// A film's picture reaches the frame's edge, and a clip's own edge is soft
// (#1543).
//
// The Mac's compositor softened a clip's left and top edge outside the clip and
// its right and bottom one inside, so every film ended in a half-dark column
// and row: in the preview and in every export, at the film's own size too. The
// ramp is centred on the edge now: a clip that ends on a pixel's border is
// whole up to it, one that ends inside a pixel covers that pixel in part.
//
// Solid films, so every pixel's right value is known. A bright film lies on the
// empty frame, a dark one on a bright film. Previews are read as the engine
// draws them, exports through the encoder (a few steps of 255 off).

import { describe, test, expect, skip, settle, advanceFrames, missing, platform, readTexture, repoPath } from "./framework"
import { solidFrame, writeTestVideo } from "./test-helpers"
import { isWindowsPlatform } from "../src/utils"
import type { VideoCompositionDesc } from "../src/video"

const FPS = 8
const FRAMES = 8
/** The preview's frame in the tests of a clip's own edges. */
const W = 320, H = 180

interface Clip { path: string; fit?: string; transform?: { x?: number; y?: number; scale?: number; rotation?: number } }
interface Picture { width: number; height: number; level: (x: number, y: number) => number }

const fs = () => magerie.fs
const films = new Map<string, string>()

/** A solid film, written once per run. */
async function film(width: number, height: number, tone: "white" | "black"): Promise<string> {
    const name = `${tone}-${width}x${height}`
    const had = films.get(name)
    if (had) return had
    const dir = fs().join(fs().tempDir, "magerie-video-edges")
    fs().mkdir(dir, true)
    const rgba = tone === "white" ? new Uint8Array(width * height * 4).fill(255) : solidFrame(width, height, [0, 0, 0])
    const path = await writeTestVideo(fs().join(dir, `${name}-${Date.now()}.mp4`), rgba, { width, height, fps: FPS, frames: FRAMES })
    films.set(name, path)
    return path
}

/** One track per clip, the first at the bottom. */
function descriptor(width: number, height: number, clips: Clip[]): string {
    const desc = { version: 2, width, height, fps: FPS, duration: 1, tracks: clips.map(({ path, fit, transform }) => ({ clips: [{
        sourceRef: { path, guid: path, hasAudio: false }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false,
        ...(fit ? { fit } : {}), ...(transform ? { transform } : {}),
    }] })) }
    return JSON.stringify(desc as unknown as VideoCompositionDesc)
}

function pictureOf(textureId: string): Picture {
    const p = readTexture(textureId)
    return { width: p.width, height: p.height, level: (x, y) => p.at(x, y).g }
}

/** The preview's picture at 0.5 s, once `ready` sees its film in it. */
async function previewed(desc: string, ready: (p: Picture) => boolean): Promise<Picture> {
    const sid = magerie.video.createSession(desc)
    if (!sid) throw new Error("video edges: session refused")
    try {
        magerie.video.seek(sid, 0.5)
        let got: Picture | undefined
        await settle("the preview's frame at 0.5 s", () => {
            advanceFrames(2)
            const st = magerie.video.getStatus(sid)
            if (!st || !st.textureId || Math.abs(st.time - 0.5) > 1e-3) return false
            const p = pictureOf(st.textureId)
            if (!ready(p)) return false
            got = p
            return true
        }, { budgetMs: 15000 })
        return got!
    } finally {
        magerie.video.destroySession(sid)
    }
}

/** A film's frame at 0.5 s, at its own size. */
async function frameOf(path: string, maxDim: number): Promise<Picture> {
    const got = await new Promise<{ textureId: string } | null>(r => magerie.video.thumbnail(path, 0.5, maxDim, r))
    if (!got) throw new Error(`video edges: no frame of ${path}`)
    try {
        return pictureOf(got.textureId)
    } finally {
        magerie.gpu!.releaseTexture(got.textureId)
    }
}

async function exported(desc: string, maxDim: number): Promise<Picture> {
    const dir = fs().join(fs().tempDir, "magerie-video-edges")
    fs().mkdir(dir, true)
    const out = fs().join(dir, `export-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mp4`)
    let written: string | undefined
    let why = ""
    magerie.video.exportComposition(desc, JSON.stringify({ container: "mp4", codec: "h264", quality: "high" }), out,
        () => {}, (p, error) => { written = p; why = error ?? "" })
    await settle("the export", () => written !== undefined, { budgetMs: 60000 })
    if (written !== out) throw new Error(`video edges: the export wrote "${written}" (${why})`)
    try {
        return await frameOf(out, maxDim)
    } finally {
        fs().delete(out)
    }
}

/** The pixel furthest from `want` in the outermost line of each side. */
function sides(p: Picture, want: number): Record<"left" | "top" | "right" | "bottom", number> {
    const worst = (n: number, at: (i: number) => number) => {
        let far = want
        for (let i = 0; i < n; i++) if (Math.abs(at(i) - want) > Math.abs(far - want)) far = at(i)
        return far
    }
    return {
        left: worst(p.height, y => p.level(0, y)), top: worst(p.width, x => p.level(x, 0)),
        right: worst(p.height, y => p.level(p.width - 1, y)), bottom: worst(p.width, x => p.level(x, p.height - 1)),
    }
}

/** Every side of `p` has the level of the film, up to its last pixel. */
function expectWhole(what: string, p: Picture, want: number, within: number) {
    const got = sides(p, want)
    const say = (v: number) => Math.abs(v - want) <= within ? want : v
    expect(`${what}: left ${say(got.left)}, top ${say(got.top)}, right ${say(got.right)}, bottom ${say(got.bottom)}`)
        .toBe(`${what}: left ${want}, top ${want}, right ${want}, bottom ${want}`)
}

const bright = (p: Picture) => p.level(p.width >> 1, p.height >> 1) > 200
const missingHere = () => !magerie.video.capabilities().export || !magerie.gpu ? missing("video-export") : null

/** [film, frame]: the film's own size, the usual smaller ones, a larger one, upright. */
const SIZES: [number, number, number, number][] = [
    [1920, 1080, 1920, 1080],
    [1920, 1080, 1280, 720],
    [1920, 1080, 960, 540],
    [640, 360, 640, 360],
    [640, 360, 320, 180],
    [640, 360, 1280, 720],
    [1080, 1920, 720, 1280],
]

describe("a film's picture reaches the frame's edge (#1543)", () => {
    for (const [fw, fh, w, h] of SIZES) {
        test(`a white ${fw}x${fh} film in a ${w}x${h} frame: white up to the first and last column and row, preview and export`, { timeout: 90000 }, async () => {
            const no = missingHere()
            if (no) return skip(no)
            const path = await film(fw, fh, "white")
            expectWhole("liveness: the film itself", await frameOf(path, Math.max(fw, fh)), 255, 6)
            const desc = descriptor(w, h, [{ path }])
            const shown = await previewed(desc, bright)
            expect([shown.width, shown.height]).toEqual([w, h])
            expectWhole("the preview", shown, 255, 4)
            const out = await exported(desc, Math.max(w, h))
            expect([out.width, out.height]).toEqual([w, h])
            expectWhole("the export", out, 255, 8)
        })
    }

    test("a black film over a white one: nothing of the white one shows at any side, preview and export", { timeout: 90000 }, async () => {
        const no = missingHere()
        if (no) return skip(no)
        const under = await film(640, 360, "white")
        const over = await film(640, 360, "black")
        // Black in the first and the last quarter, so all four of the frame's
        // sides are met, and white beside them: an empty frame is black too.
        const quarter = (at: number): Clip => ({ path: over, transform: { scale: 0.5, x: at, y: at } })
        const desc = descriptor(W, H, [{ path: under }, quarter(-0.25), quarter(0.25)])
        const part = (p: Picture, x0: number, y0: number): Picture => ({ width: W / 2, height: H / 2, level: (x, y) => p.level(x0 + x, y0 + y) })
        const check = (what: string, p: Picture, within: number) => {
            expect(p.level(3 * W / 4, H / 4), `liveness, ${what}: the white film shows beside them`).toBeGreaterThan(240)
            expectWhole(`${what}, first quarter`, part(p, 0, 0), 0, within)
            expectWhole(`${what}, last quarter`, part(p, W / 2, H / 2), 0, within)
        }
        const dark = (p: Picture) => p.level(3 * W / 4, H / 4) > 200 && p.level(W / 4, H / 4) < 30 && p.level(3 * W / 4, 3 * H / 4) < 30
        check("the preview", await previewed(desc, dark), 4)
        check("the export", await exported(desc, W), 20)
    })
})

// Phones store an upright film lying down, with a flag that turns it. The same
// picture is stored both ways here: a white rim round fields of one-pixel
// stripes, checks and noise. The Mac measured a turned film's sides the wrong
// way round, took it for one shown smaller, and softened it at its own size.
describe("a film stored lying down with a turn flag (#1543)", () => {
    const UPRIGHT = repoPath("js/tests/fixtures/video/detail-upright.mp4")
    const TURNED = repoPath("js/tests/fixtures/video/detail-turned.mp4")
    const rim = (p: Picture) => p.level(p.width >> 1, 4) > 200 && p.level(4, p.height >> 1) > 200

    for (const [what, w, h] of [["its own size", 360, 640], ["half its size", 180, 320]] as const) {
        test(`at ${what}: white up to all four sides, preview and export`, { timeout: 90000 }, async () => {
            const no = missingHere()
            if (no) return skip(no)
            const info = await new Promise<{ width: number; height: number; rotation: number } | null>(r => magerie.video.probe(TURNED, r))
            expect([info?.width, info?.height, (info?.rotation ?? 0) % 180], "liveness: stored lying down, with the flag").toEqual([640, 360, 90])
            const desc = descriptor(w, h, [{ path: TURNED }])
            const shown = await previewed(desc, rim)
            expect([shown.width, shown.height]).toEqual([w, h])
            expectWhole("the preview", shown, 255, 6)
            const out = await exported(desc, h)
            expect([out.width, out.height]).toEqual([w, h])
            expectWhole("the export", out, 255, 10)
        })

        test(`at ${what}: as sharp as the same picture stored upright`, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            const upright = await previewed(descriptor(w, h, [{ path: UPRIGHT }]), rim)
            const turned = await previewed(descriptor(w, h, [{ path: TURNED }]), rim)
            let most = 0, least = 255
            for (let y = 1; y < h - 1; y++) {
                for (let x = 1; x < w - 1; x++) {
                    most = Math.max(most, Math.abs(upright.level(x, y) - turned.level(x, y)))
                    least = Math.min(least, upright.level(x, y))
                }
            }
            expect(least, "liveness: the picture has its dark detail").toBeLessThan(40)
            // The sides have their own test. The two films are 4 steps apart as stored.
            expect(most, "the largest difference of a pixel").toBeLessThan(12)
        })
    }
})

describe("a clip's own edge is soft, the same on every side (#1543)", () => {
    // 160 x 90 in the middle, moved by half a pixel each way: every side ends
    // in the middle of a pixel.
    const HALF: Clip["transform"] = { scale: 0.5, x: 0.5 / W, y: 0.5 / H }

    test("a clip that ends in the middle of a pixel covers half of it, on all four sides", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = await film(640, 360, "white")
        const p = await previewed(descriptor(W, H, [{ path, transform: HALF }]), bright)
        const x = W / 2, y = H / 2
        const across = { left: [79, 80, 81].map(i => p.level(i, y)), right: [241, 240, 239].map(i => p.level(i, y)),
            top: [44, 45, 46].map(i => p.level(x, i)), bottom: [136, 135, 134].map(i => p.level(x, i)) }
        for (const [side, [out, on, inside]] of Object.entries(across)) {
            expect(out, `${side}: outside`).toBeLessThan(4)
            expect(Math.abs(on - 127.5), `${side}: on the edge, ${on}`).toBeLessThan(8)
            expect(inside, `${side}: inside`).toBeGreaterThan(251)
        }
    })

    test("a clip that ends on a pixel's border ends there, with nothing outside it", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = await film(640, 360, "white")
        const p = await previewed(descriptor(W, H, [{ path, transform: { scale: 0.5 } }]), bright)
        const x = W / 2, y = H / 2
        const at = [p.level(79, y), p.level(80, y), p.level(239, y), p.level(240, y), p.level(x, 44), p.level(x, 45), p.level(x, 134), p.level(x, 135)]
        expect(at.map(v => v < 4 ? "out" : v > 251 ? "in" : v)).toEqual(["out", "in", "in", "out", "out", "in", "in", "out"])
    })

    // The second is square and fills the frame: a part of it is cut off.
    const TURNED: { what: string; film: [number, number]; clip: Omit<Clip, "path"> }[] = [
        { what: "a turned clip", film: [640, 360], clip: { transform: { scale: 0.6, rotation: 20 } } },
        { what: "a turned clip that the frame crops", film: [360, 360], clip: { fit: "fill", transform: { scale: 0.7, rotation: 20 } } },
    ]
    for (const { what, film: [fw, fh], clip } of TURNED) {
        test(`${what}: its slanted edges have in-between pixels, on both sides`, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            const p = await previewed(descriptor(W, H, [{ path: await film(fw, fh, "white"), ...clip }]), bright)
            // Rows around the middle cross the left and the right edge alone.
            const soft = { left: 0, right: 0 }
            const rows = 40
            for (let y = H / 2 - rows / 2; y < H / 2 + rows / 2; y++) {
                const between = (from: number, to: number) => {
                    for (let x = from; x < to; x++) if (p.level(x, y) > 12 && p.level(x, y) < 243) return 1
                    return 0
                }
                soft.left += between(0, W / 2)
                soft.right += between(W / 2, W)
            }
            expect(soft.left, "rows with a soft left edge").toBeGreaterThan(rows * 0.6)
            expect(soft.right, "rows with a soft right edge").toBeGreaterThan(rows * 0.6)
        })

        test(`${what}: turned by half a turn it is the same picture`, async () => {
            // Windows places a turned clip half a pixel off, by its code.
            if (isWindowsPlatform()) return skip(platform("macos", "Windows places a turned clip half a pixel off"))
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            const p = await previewed(descriptor(W, H, [{ path: await film(fw, fh, "white"), ...clip }]), bright)
            let most = 0
            for (let y = 0; y < H / 2; y++) {
                for (let x = 0; x < W; x++) most = Math.max(most, Math.abs(p.level(x, y) - p.level(W - 1 - x, H - 1 - y)))
            }
            expect(most, "the largest difference of a pixel").toBeLessThan(6)
        })
    }

    test("two clips edge to edge have no seam, side by side and one above the other", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = await film(640, 360, "white")
        const quarter = (x: number, y: number): Clip => ({ path, transform: { scale: 0.5, x, y } })
        const all = [quarter(-0.25, -0.25), quarter(0.25, -0.25), quarter(-0.25, 0.25), quarter(0.25, 0.25)]
        const p = await previewed(descriptor(W, H, all), q => q.level(W / 4, H / 4) > 200 && q.level(3 * W / 4, 3 * H / 4) > 200)
        let least = 255
        for (let x = 0; x < W; x++) least = Math.min(least, p.level(x, H / 4), p.level(x, H / 2 - 1), p.level(x, H / 2), p.level(x, 3 * H / 4))
        for (let y = 0; y < H; y++) least = Math.min(least, p.level(W / 4, y), p.level(W / 2 - 1, y), p.level(W / 2, y), p.level(3 * W / 4, y))
        expect(least, "the darkest pixel along and across the seams").toBeGreaterThan(251)
    })
})
