// Flood Fill labels every region whole, whatever its size or shape (comic
// flats on a 1024 px line drawing came out as stripes and noise over the
// background and the body).
//
// The labelling moved a label one pixel per pass and stopped at 256 passes,
// so a region whose longest path inside it passed 256 px split into many
// colours, with only a console warning. A pass count tied to width also fails
// on the worst-shaped region, not only the widest: a thin spiral is one region
// whose inside path runs the length of the corridor. The labels are a GPU
// union-find now (gpu.labelComponents), three passes at any size and shape.
//
// Two levels. The node: its output against a union-find reference over the
// same mask, every reference region one colour and no colour across two, with
// no CPU fallback taken. The op: every label exactly its region's smallest
// raster index + 1, which colours cannot show where regions outnumber them (a
// one-pixel checkerboard at connectivity 4). Both log [ff-cost] lines, the
// numbers sent with the fix (op ms = labels + one readback, less a readback of
// the same size alone).
//
// The op unites each 16 x 16 block in threadgroup memory first, then only
// across block borders. One-pixel diagonal lines pin the links a border
// crossing has only on a diagonal: a "/" line joins only up and to the right.

import { describeIf, test, expect, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { ExecutionContext, GPUContext, NodeOutput } from "../src/pipeline"
import { floodFillNode } from "../src/nodes/filters/floodFill"
import { _kernelFallbackCountForTests } from "../src/nodes/testing"

function gpuContext(gpu: GPUContext, w: number, h: number, input: NodeOutput): ExecutionContext {
    return createMockContext({
        nodeId: "flood-fill-large",
        outputSize: { width: w, height: h },
        gpu,
        getInput: (id: string) => id === "in-image" ? input : null,
    })
}

/** `null` as a mask: every pixel foreground, one region whose smallest
 *  index is 0. Lets the 2048 px case skip a 4M-pixel reference in QuickJS. */
type Fg = Uint8Array | null

/** A white-on-black mask: fg(x, y) true is white (foreground). */
function mask(w: number, h: number, fg: Fg): Uint8Array {
    if (!fg) return new Uint8Array(w * h * 4).fill(255)
    const bytes = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        const v = fg[i] ? 255 : 0
        const o = i * 4
        bytes[o] = v; bytes[o + 1] = v; bytes[o + 2] = v; bytes[o + 3] = 255
    }
    return bytes
}

/** Union-find over the foreground: each pixel's region root (-1 background).
 *  The smaller root always wins, so a root is its region's smallest index. */
function referenceRegions(w: number, h: number, fg: Fg, conn: "4" | "8"): Int32Array {
    if (!fg) return new Int32Array(w * h)
    const parent = new Int32Array(w * h).fill(-1)
    const find = (a: number): number => {
        while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a] }
        return a
    }
    const unite = (a: number, b: number) => {
        const ra = find(a), rb = find(b)
        if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb)
    }
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x
            if (!fg[i]) continue
            parent[i] = i
            if (x > 0 && fg[i - 1]) unite(i, i - 1)
            if (y > 0 && fg[i - w]) unite(i, i - w)
            if (conn === "8" && y > 0) {
                if (x > 0 && fg[i - w - 1]) unite(i, i - w - 1)
                if (x < w - 1 && fg[i - w + 1]) unite(i, i - w + 1)
            }
        }
    }
    const root = new Int32Array(w * h)
    for (let i = 0; i < w * h; i++) root[i] = fg[i] ? find(i) : -1
    return root
}

interface Verdict { regions: number; colours: number; split: number; merged: number; transparentFg: number; opaqueBg: number; fallbacks: number; ms: number }

/** Runs the node on the mask and compares its colours with the reference. */
async function fill(w: number, h: number, fg: Fg, conn: "4" | "8"): Promise<Verdict> {
    const gpu = createGPUContext()!
    const textureId = gpu.createTextureFromRGBA(mask(w, h, fg), w, h)
    const input: NodeOutput = { type: "image", handle: { id: "ff-mask", width: w, height: h, refCount: 1, textureId, isGPU: true } }
    try {
        const fallbacks0 = _kernelFallbackCountForTests()
        const t0 = Date.now()
        const result = await floodFillNode.execute({ threshold: 0.5, seed: 42, connectivity: conn }, gpuContext(gpu, w, h, input))
        const out = result[0].output
        if (out.type !== "image" || !out.handle.isGPU) throw new Error(`no GPU image out: ${JSON.stringify(out).slice(0, 200)}`)
        const rb = readTexture(out.handle.textureId)
        const ms = Date.now() - t0
        const fallbacks = _kernelFallbackCountForTests() - fallbacks0
        gpu.releaseTexture(out.handle.textureId)
        const ref = referenceRegions(w, h, fg, conn)
        const colourOf = new Map<number, number>()   // reference region -> colour
        const regionOf = new Map<number, number>()   // colour -> reference region
        const splitRegions = new Set<number>(), mergedColours = new Set<number>()
        let transparentFg = 0, opaqueBg = 0
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = y * w + x, o = i * 4
                const a = rb.data[o + 3]
                if (ref[i] < 0) { if (a !== 0) opaqueBg++; continue }
                if (a !== 255) { transparentFg++; continue }
                const c = rb.data[o] << 16 | rb.data[o + 1] << 8 | rb.data[o + 2]
                const had = colourOf.get(ref[i])
                if (had === undefined) colourOf.set(ref[i], c)
                else if (had !== c) splitRegions.add(ref[i])
                const r = regionOf.get(c)
                if (r === undefined) regionOf.set(c, ref[i])
                else if (r !== ref[i]) mergedColours.add(c)
            }
        }
        return { regions: colourOf.size, colours: regionOf.size, split: splitRegions.size, merged: mergedColours.size, transparentFg, opaqueBg, fallbacks, ms }
    } finally {
        gpu.releaseTexture(textureId)
    }
}

/** The claim, as one string so a failure names every count. */
function whole(v: Verdict, regions: number): string {
    return `${v.regions} regions, ${v.colours} colours, ${v.split} split, ${v.merged} merged, ${v.transparentFg} fg transparent, ${v.opaqueBg} bg opaque, ${v.fallbacks} CPU fallbacks`
        + (v.regions === regions ? "" : ` (expected ${regions} regions)`)
}
const WHOLE = (regions: number) => `${regions} regions, ${regions} colours, 0 split, 0 merged, 0 fg transparent, 0 bg opaque, 0 CPU fallbacks`

interface LabelVerdict { wrong: number; first: string; regions: number; opMs: number; readbackMs: number }

/** gpu.labelComponents on the mask: every label against the reference root
 *  + 1 (background 0). */
function labels(n: number, fg: Fg, conn: "4" | "8"): LabelVerdict {
    const gpu = createGPUContext()!
    const textureId = gpu.createTextureFromRGBA(mask(n, n, fg), n, n)
    try {
        // A readback alone, so the op's own time can be taken out of one.
        const r0 = Date.now()
        readTexture(textureId)
        const readbackMs = Date.now() - r0
        const t0 = Date.now()
        const labelId = gpu.labelComponents!(textureId, 0.5, conn === "4" ? 4 : 8)
        if (!labelId) throw new Error("labelComponents gave no texture")
        const rb = readTexture(labelId)
        const opMs = Math.max(0, Date.now() - t0 - readbackMs)
        gpu.releaseTexture(labelId)
        const ref = referenceRegions(n, n, fg, conn)
        const roots = new Set<number>()
        let wrong = 0, first = ""
        for (let y = 0; y < n; y++) {
            for (let x = 0; x < n; x++) {
                const i = y * n + x, o = i * 4
                const got = (rb.data[o] | rb.data[o + 1] << 8 | rb.data[o + 2] << 16 | rb.data[o + 3] << 24) >>> 0
                const want = ref[i] < 0 ? 0 : ref[i] + 1
                if (ref[i] >= 0) roots.add(ref[i])
                if (got !== want) {
                    if (!wrong) first = ` (first at ${x},${y}: ${got}, want ${want})`
                    wrong++
                }
            }
        }
        return { wrong, first, regions: roots.size, opMs, readbackMs }
    } finally {
        gpu.releaseTexture(textureId)
    }
}

/** A square spiral corridor `corridor` px wide with `wall` px walls: one
 *  region whose inside path runs the corridor's whole length. */
function spiral(n: number, corridor: number, wall: number): Uint8Array {
    const fg = new Uint8Array(n * n)
    const carve = (x0: number, y0: number, x1: number, y1: number) => {
        for (let y = Math.min(y0, y1); y <= Math.max(y0, y1) + corridor - 1; y++) {
            for (let x = Math.min(x0, x1); x <= Math.max(x0, x1) + corridor - 1; x++) {
                if (x >= 0 && y >= 0 && x < n && y < n) fg[y * n + x] = 1
            }
        }
    }
    const step = corridor + wall
    let x = wall, y = wall
    let len = n - 2 * wall - corridor
    const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]]
    for (let k = 0; len > 0; k++) {
        const [dx, dy] = dirs[k % 4]
        const nx = x + dx * len, ny = y + dy * len
        carve(x, y, nx, ny)
        x = nx; y = ny
        // The first three arms run the full length; then each pair shortens
        // by a corridor and a wall, so the arms stay a wall apart.
        if (k >= 2 && k % 2 === 0) len -= step
    }
    return fg
}

/** A comb: a 2 px spine along the bottom and 2 px teeth 2 px apart up to the
 *  top. One region whose smallest index is the first tooth's tip, so the
 *  label must run down that tooth, along the spine and up every other. */
function comb(n: number): Uint8Array {
    const fg = new Uint8Array(n * n)
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            if (y >= n - 2 || x % 4 < 2) fg[y * n + x] = 1
        }
    }
    return fg
}

/** A one-pixel checkerboard: one region at connectivity 8 (the diagonals
 *  join it), and every foreground pixel its own region at 4. */
function checkerboard(n: number): Uint8Array {
    const fg = new Uint8Array(n * n)
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) fg[y * n + x] = (x + y) % 2 === 0 ? 1 : 0
    }
    return fg
}

/** One-pixel diagonal lines 37 px apart, "/" (x + y) or "\" (x - y): at
 *  connectivity 8 each line is one region, joined only along its diagonal. */
function diagonals(n: number, rising: boolean): Uint8Array {
    const fg = new Uint8Array(n * n)
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const k = rising ? x + y : x - y
            fg[y * n + x] = ((k % 37) + 37) % 37 === 0 ? 1 : 0
        }
    }
    return fg
}

/** Line art: black 4 px lines on white, a circle with a cross inside it.
 *  Regions: the outside, and the circle's four quarters. */
function lineArt(n: number): Uint8Array {
    const fg = new Uint8Array(n * n).fill(1)
    const c = n / 2, r = n * 0.4, half = 2
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const d = Math.hypot(x + 0.5 - c, y + 0.5 - c)
            const onCircle = Math.abs(d - r) < half
            const onCross = d < r && (Math.abs(x + 0.5 - c) < half || Math.abs(y + 0.5 - c) < half)
            if (onCircle || onCross) fg[y * n + x] = 0
        }
    }
    return fg
}

describeIf(isGPUAvailable(), "Flood Fill: every region whole at any size and shape", () => {
    // One picture through the node: its colours follow the op's labels, which
    // the cases below check shape by shape.
    test("512 px line art: the outside and the circle's four quarters, each one colour", { timeout: 120000 }, async () => {
        const n = 512
        const v = await fill(n, n, lineArt(n), "8")
        console.log(`[ff-cost] node line art ${n}: ${v.ms} ms (execute + readback)`)
        expect(whole(v, 5)).toBe(WHOLE(5))
    })
})

describeIf(isGPUAvailable(), "gpu.labelComponents: each label is its region's smallest index + 1", () => {
    // 512 px holds what these shapes are for: a path inside the region longer
    // than 256 px, and 32 blocks a side to join across. One 2048 px case holds
    // the size.
    const cases: Array<{ name: string; n: number; fg: () => Fg; conn: "4" | "8"; regions: number }> = [
        { name: "spiral", n: 512, fg: () => spiral(512, 2, 2), conn: "8", regions: 1 },
        { name: "spiral", n: 512, fg: () => spiral(512, 2, 2), conn: "4", regions: 1 },
        { name: "comb", n: 512, fg: () => comb(512), conn: "8", regions: 1 },
        { name: "comb", n: 512, fg: () => comb(512), conn: "4", regions: 1 },
        { name: "checkerboard", n: 512, fg: () => checkerboard(512), conn: "8", regions: 1 },
        { name: "checkerboard", n: 512, fg: () => checkerboard(512), conn: "4", regions: 512 * 512 / 2 },
        { name: "line art", n: 512, fg: () => lineArt(512), conn: "8", regions: 5 },
        { name: "rising diagonals", n: 512, fg: () => diagonals(512, true), conn: "8", regions: 28 },
        { name: "falling diagonals", n: 512, fg: () => diagonals(512, false), conn: "8", regions: 27 },
        { name: "whole", n: 2048, fg: () => null, conn: "8", regions: 1 },
    ]
    for (const c of cases) {
        test(`${c.name} ${c.n} px, connectivity ${c.conn}: ${c.regions} region(s), every label exact`, { timeout: 120000 }, () => {
            const v = labels(c.n, c.fg(), c.conn)
            console.log(`[ff-cost] op ${c.name} ${c.n} conn ${c.conn}: ${v.opMs} ms (readback alone ${v.readbackMs} ms)`)
            expect(`${v.regions} regions, ${v.wrong} wrong labels${v.first}`).toBe(`${c.regions} regions, 0 wrong labels`)
        })
    }
})
