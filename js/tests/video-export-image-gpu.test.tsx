// A PNG sequence or GIF export composes on the GPU too (#1052): the image
// writers take the GPU compositor's raster, read back once a frame since WIC
// encodes from memory, where they took the CPU compositor's. PNG keeps every
// pixel, so the four-lane matted board exported both ways is compared whole,
// frame by frame, and the difference is printed: the export's pixel parity
// with the CPU compositor, opaque and transparent.
//
// Where they differ, and why. The pond lane is an untransformed "fit" clip,
// 1672x940 fitted to 1079.43 rows of 1080, so its top and bottom edges fall
// inside a row. The GPU ramps coverage over that row, as the Mac's compositor
// does for every clip (AppleVideoEngine.mm, magerie_matte_fragment); the
// CPU's untransformed-fit path (BlitFit) rounds the rect to whole rows and
// draws row 0 fully and row 1079 not at all. Those two rows are counted
// apart. Everywhere else the two stay within the Monitor's bound.

import { skip, describe, test, expect, settle, missing, platform, readTexture, diffCounts, Pixels } from "./framework"
import { buildFourLaneBoard, FOUR_LANE_COMP } from "./test-helpers"

// Three frames: the lanes move, so each is its own picture, and the last is
// past the first frame's setup. A frame costs two 1080p PNG writes and reads.
const FRAMES = 3
const SECONDS = FRAMES / FOUR_LANE_COMP.fps
const SEQ_SETTINGS = JSON.stringify({ container: "png-seq", codec: "h264", quality: "low", bitrateKbps: 0 })
// The Monitor's bound (video-gpu-compositor): float bilinear and coverage on
// the GPU against the CPU's double math and its own resample grid.
const MAX_LEVELS = 3
// The frame; the pond lane's fractional edges are its first and last row.
const W = FOUR_LANE_COMP.width, H = FOUR_LANE_COMP.height

// "<dir>/shot.png" -> "<dir>/shot_00003.png".
function frameName(base: string, n: number): string {
    return `${base.slice(0, -4)}_${String(n).padStart(5, "0")}.png`
}

async function exportFrames(descriptor: string, base: string): Promise<{ gpuFrames: number }> {
    let result: { written: string; error: string } | undefined
    const job = magerie.video.exportComposition(descriptor, SEQ_SETTINGS, base, () => {},
        (w: string, e?: string) => { result = { written: w, error: e ?? "" } })
    expect(job !== 0).toBe(true)
    await settle("the PNG export", () => result !== undefined, { budgetMs: 120000 })
    expect(result!.error).toBe("")
    return { gpuFrames: magerie.video._exportGpuFramesForTests() }
}

// Pixels compared, those that differ at all, those by more than a level,
// and the largest channel difference.
interface Diff { pixels: number; differing: number; overOne: number; max: number }

const newDiff = (): Diff => ({ pixels: 0, differing: 0, overOne: 0, max: 0 })

function describeDiff(d: Diff): string {
    return `${d.pixels} pixels, ${d.differing} differ (${(100 * d.differing / Math.max(1, d.pixels)).toFixed(3)}%), ` +
        `${d.differing - d.overOne} by 1 level, ${d.overOne} by more; max ${d.max} levels`
}

// One pass for both bounds: a 1080p frame is about 0.3 s of QuickJS a pass.
function addDiff(d: Diff, a: Pixels, b: Pixels): void {
    const { counts: [differing, overOne], maxDelta } = diffCounts(a, b, [0, 1])
    d.pixels += a.width * a.height
    d.differing += differing
    d.overOne += overOne
    d.max = Math.max(d.max, maxDelta)
}

/** `p` without its first and last row, or (`edges`) only those two. */
function rows(p: Pixels, edges: boolean): Pixels {
    const row = p.width * 4
    if (!edges) return new Pixels(p.width, p.height - 2, p.data.subarray(row, (p.height - 1) * row), `${p.source} rows 1-${p.height - 2}`)
    const out = new Uint8Array(2 * row)
    out.set(p.data.subarray(0, row), 0)
    out.set(p.data.subarray((p.height - 1) * row), row)
    return new Pixels(p.width, 2, out, `${p.source} rows 0 and ${p.height - 1}`)
}

/** Two frames, every pixel: off the edge rows into `body`, on them into `edges`. */
function compareFrame(a: string, b: string, body: Diff, edges: Diff): void {
    const gpuApi = magerie.gpu!
    const ia = gpuApi.loadImageFromFile(a), ib = gpuApi.loadImageFromFile(b)
    try {
        expect({ a: !!ia, b: !!ib }).toEqual({ a: true, b: true })
        const pa = readTexture(ia!.textureId), pb = readTexture(ib!.textureId)
        expect([pa.width, pa.height, pb.width, pb.height]).toEqual([W, H, W, H])
        addDiff(body, rows(pa, false), rows(pb, false))
        addDiff(edges, rows(pa, true), rows(pb, true))
    } finally {
        if (ia) gpuApi.releaseTexture(ia.textureId)
        if (ib) gpuApi.releaseTexture(ib.textureId)
    }
}

describe("Image-sequence export composes on the GPU (#1052)", () => {
    for (const transparent of [false, true]) {
        const kind = transparent ? "transparent" : "opaque"
        test(`every ${kind} PNG frame of the four-lane board matches the CPU compositor off the fit lane's fractional edges`, { timeout: 300000 }, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            if (!magerie.video.capabilities().export) return skip(missing("video-export"))
            if (magerie.video._exportGpuFramesForTests() < 0) return skip(platform("windows", "the Mac's export compositor is Metal only"))
            const board = await buildFourLaneBoard()
            try {
                const extra = { duration: SECONDS, ...(transparent ? { __previewTransparent: true } : {}) }
                const cpuBase = magerie.fs.join(board.dir, "cpu.png"), gpuBase = magerie.fs.join(board.dir, "gpu.png")
                const cpu = await exportFrames(board.descriptor({ ...extra, __cpuCompositor: true }), cpuBase)
                const gpu = await exportFrames(board.descriptor(extra), gpuBase)
                expect({ cpu: cpu.gpuFrames, gpu: gpu.gpuFrames }).toEqual({ cpu: 0, gpu: FRAMES })

                const body = newDiff(), edges = newDiff()
                for (let n = 1; n <= FRAMES; n++) compareFrame(frameName(cpuBase, n), frameName(gpuBase, n), body, edges)
                console.log(`[export-parity] ${kind}, ${FRAMES} frames. Off the edge rows: ${describeDiff(body)}`)
                console.log(`[export-parity] ${kind}, the fit lane's edge rows 0 and ${H - 1}: ${describeDiff(edges)}`)
                expect(body.pixels).toBe(FRAMES * W * (H - 2))
                expect(body.max <= MAX_LEVELS ? "within" : `${body.max} levels apart`).toBe("within")
            } finally {
                board.remove()
            }
        })
    }
})
