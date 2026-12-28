// Composition export feeds the encoder D3D11 surfaces (#1052): the frames go
// in on the video device, and the GPU compositor draws them there, so a frame
// never comes back to the CPU. The same matted board exported through system
// memory, through surfaces, and with the CPU compositor reads back the same,
// the right way up, live filters included.

import { skip, describe, test, expect, settle, missing, platform, readTexture } from "./framework"
import { writeTestVideo } from "./test-helpers"

const W = 256
const H = 144
const FPS = 8
const FRAMES = 8

type Rgb = [number, number, number]
const RED: Rgb = [230, 20, 20], GREEN: Rgb = [20, 220, 20], BLUE: Rgb = [20, 20, 230], GRAY: Rgb = [128, 128, 128]
const YELLOW: Rgb = [230, 230, 20], BLACK: Rgb = [0, 0, 0]
const inverted = (c: Rgb): Rgb => [255 - c[0], 255 - c[1], 255 - c[2]]

type Descriptor = (extra?: Record<string, unknown>, filters?: { base?: string; color?: string }) => string

/** Quadrants: top-left, top-right, bottom-left, bottom-right. */
function quadrants(tl: Rgb, tr: Rgb, bl: Rgb, br: Rgb): Uint8Array {
    const out = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const c = y < H / 2 ? (x < W / 2 ? tl : tr) : (x < W / 2 ? bl : br)
            const i = (y * W + x) * 4
            out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = 255
        }
    }
    return out
}

const SAMPLES: { x: number; y: number }[] = [
    { x: W / 4, y: H / 4 }, { x: (3 * W) / 4, y: H / 4 }, { x: W / 4, y: (3 * H) / 4 }, { x: (3 * W) / 4, y: (3 * H) / 4 },
]

interface Exported { surfaceFrames: number; gpuFrames: number; px: Rgb[] }

async function exportAndSample(descriptor: string, outPath: string): Promise<Exported> {
    let exported: string | undefined
    const job = magerie.video.exportComposition(descriptor, JSON.stringify({ container: "mp4", codec: "h264", quality: "high" }),
        outPath, () => {}, p => { exported = p })
    expect(job !== 0).toBe(true)
    await settle("the export", () => exported !== undefined, { budgetMs: 20000 })
    expect(exported).toBeTruthy()
    const surfaceFrames = magerie.video._exportSurfaceFramesForTests()
    const gpuFrames = magerie.video._exportGpuFramesForTests()
    let thumb: { textureId: string; width: number; height: number } | null | undefined
    magerie.video.thumbnail(exported!, 0.5, W, r => { thumb = r })
    await settle("the export's thumbnail", () => thumb !== undefined, { budgetMs: 8000 })
    expect(thumb).toBeTruthy()
    try {
        const pixels = readTexture(thumb!.textureId)
        expect(pixels.width).toBe(W)
        const px = SAMPLES.map(({ x, y }): Rgb => {
            const p = pixels.at(x, y)
            return [p.r, p.g, p.b]
        })
        return { surfaceFrames, gpuFrames, px }
    } finally {
        magerie.gpu!.releaseTexture(thumb!.textureId)
    }
}

// Under a matted overlay: the left half shows the overlay, the right half the base.
async function buildBoard(dir: string): Promise<Descriptor> {
    const fs = magerie.fs
    const o = { width: W, height: H, fps: FPS, frames: FRAMES }
    const base = await writeTestVideo(fs.join(dir, "base.mp4"), quadrants(BLUE, BLUE, GRAY, GRAY), o)
    const color = await writeTestVideo(fs.join(dir, "color.mp4"), quadrants(RED, GREEN, GREEN, RED), o)
    const matte = await writeTestVideo(fs.join(dir, "matte.mp4"), quadrants([255, 255, 255], [0, 0, 0], [255, 255, 255], [0, 0, 0]), o)
    const clip = (path: string, guid: string, liveFilter: string | undefined, mattePath?: string) => ({
        sourceRef: { path, guid, hasAudio: false, ...(mattePath ? { mattePath } : {}) },
        timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false,
        ...(liveFilter ? { liveFilter } : {}),
    })
    return (extra = {}, filters = {}) => JSON.stringify({
        width: W, height: H, fps: FPS, duration: 1,
        tracks: [{ clips: [clip(base, "base", filters.base)] }, { clips: [clip(color, "color", filters.color, matte)] }],
        ...extra,
    })
}

// Top-left red, top-right blue, bottom-left green, bottom-right gray: the
// overlay where the matte is white, the base where it is black.
const WANT: Rgb[] = [RED, BLUE, GREEN, GRAY]

function expectSameBoard(a: Exported, b: Exported, want: Rgb[] = WANT): void {
    for (const [k, w] of want.entries()) {
        for (let c = 0; c < 3; c++) {
            expect(Math.abs(a.px[k][c] - w[c]) <= 40).toBe(true)
            expect(Math.abs(b.px[k][c] - a.px[k][c]) <= 12).toBe(true)
        }
    }
}

async function withBoard(run: (dir: string, descriptor: Descriptor) => Promise<void>): Promise<void> {
    const fs = magerie.fs
    const dir = fs.join(fs.tempDir, `magerie-export-surfaces-${Date.now()}`)
    fs.mkdir(dir, true)
    try {
        await run(dir, await buildBoard(dir))
    } finally {
        magerie.video._setExportMemoryInputForTests(false)
        fs.deleteRecursive(dir)
    }
}

// skip() throws: a test past this runs on the Windows export path.
function skipUnlessWindowsExport(): void {
    if (!magerie.video.isAvailable() || !magerie.gpu) skip(missing("video", "gpu"))
    if (!magerie.video.capabilities().export) skip(missing("video-export"))
    if (magerie.video._exportSurfaceFramesForTests() < 0) skip(platform("windows", "the Mac encodes through AVFoundation"))
}

describe("Composition export through GPU surfaces (#1052)", () => {
    test("feeds the encoder surfaces, and the file matches the system-memory export", { timeout: 90000 }, async () => {
        skipUnlessWindowsExport()
        await withBoard(async (dir, descriptor) => {
            magerie.video._setExportMemoryInputForTests(true)
            const memory = await exportAndSample(descriptor(), magerie.fs.join(dir, "memory.mp4"))
            magerie.video._setExportMemoryInputForTests(false)
            const surfaces = await exportAndSample(descriptor(), magerie.fs.join(dir, "surfaces.mp4"))
            expect(memory.surfaceFrames).toBe(0)
            expect(surfaces.surfaceFrames).toBe(FRAMES)
            expectSameBoard(memory, surfaces)
        })
    })

    test("composes every frame on the GPU into the encoder's surface, matching the CPU compositor", { timeout: 90000 }, async () => {
        skipUnlessWindowsExport()
        await withBoard(async (dir, descriptor) => {
            const cpu = await exportAndSample(descriptor({ __cpuCompositor: true }), magerie.fs.join(dir, "cpu.mp4"))
            const gpu = await exportAndSample(descriptor(), magerie.fs.join(dir, "gpu.mp4"))
            expect(cpu.surfaceFrames).toBe(FRAMES)
            expect(cpu.gpuFrames).toBe(0)
            expect(gpu.gpuFrames).toBe(FRAMES)
            expectSameBoard(cpu, gpu)
        })
    })

    // The overlay's filter inverts it (the matte still applies after it). The
    // base's keys out its bottom half: a filtered frame keeps its premultiplied
    // alpha (#1060), so the keyed quadrant exports the opaque black under it.
    test("composes live filters on the GPU too, as the CPU compositor does", { timeout: 90000 }, async () => {
        skipUnlessWindowsExport()
        const gpuApi = magerie.gpu!
        const keyBytes = new Uint8Array(W * H * 4)
        for (let i = 0; i < W * H / 2; i++) keyBytes.set([...YELLOW, 255], i * 4)
        const key = gpuApi.createTextureFromRGBA(keyBytes, W, H)
        const served = new Map<string, number>()
        magerie.video.setLiveFrameProvider((requestId, ref, src) => {
            served.set(ref, (served.get(ref) ?? 0) + 1)
            if (ref.endsWith("key")) return magerie.video.completeLiveFrame(requestId, key)
            const out = gpuApi.applyInvert(src, 0)
            magerie.video.completeLiveFrame(requestId, out)
            gpuApi.releaseTexture(out)
        })
        try {
            await withBoard(async (dir, descriptor) => {
                const filters = (who: string) => ({ base: `${who}-key`, color: `${who}-invert` })
                const cpu = await exportAndSample(descriptor({ __cpuCompositor: true }, filters("cpu")), magerie.fs.join(dir, "cpu.mp4"))
                const gpu = await exportAndSample(descriptor({}, filters("gpu")), magerie.fs.join(dir, "gpu.mp4"))
                const each = (who: string) => (served.get(`${who}-key`) ?? 0) > 0 && (served.get(`${who}-invert`) ?? 0) > 0
                expect({ cpu: each("cpu"), gpu: each("gpu") }).toEqual({ cpu: true, gpu: true })
                expect(cpu.gpuFrames).toBe(0)
                expect(gpu.gpuFrames).toBe(FRAMES)
                expectSameBoard(cpu, gpu, [inverted(RED), YELLOW, inverted(GREEN), BLACK])
            })
        } finally {
            magerie.video.setLiveFrameProvider((requestId) => magerie.video.completeLiveFrame(requestId, ""))
            gpuApi.releaseTexture(key)
        }
    })
})
