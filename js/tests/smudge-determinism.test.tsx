// Smudge is deterministic (#780).
//
// A smudge dab samples each pixel's source at the same offset from the
// PREVIOUS dab centre. The kernel used to read that source from the texture it
// was writing, in the same dispatch: where the dab's source and destination
// disks overlap (every real smudge stroke: spacing is below the diameter), a
// thread could read a pixel another thread of the dispatch had or had not
// written yet. Thread order within a dispatch is unspecified, so the result
// depended on scheduling: two identical strokes could differ, more so under
// GPU load (paint-commit-bounds' smudge twins, 300 bytes, 4-shard run).
//
// The defined result: every dab reads its source as the canvas was before
// that dab. These tests hold it:
//   - one large dab equals a CPU evaluation of the kernel over the PRE-dab
//     pixels (a large dispatch runs in waves, so the racy read differs from it
//     even on an idle GPU);
//   - the same dense multi-dab smudge stroke on twin canvases is byte for byte
//     identical.
//
// Both dab into a texture made the way a canvas layer is (createBlankTexture,
// filled by a blit). createTextureFromRGBA makes a legacy bitmap on Windows
// with no UAV, so the dab there took the CPU fallback, whose falloff differs
// from the kernel's, and neither test reached the kernel. The
// reference test is also the proof the kernel ran: the fallback's falloff
// disagrees with it far beyond +-1.

import { describe, test, expect } from "./framework"

const W = 512
const H = 512

function noise(w: number, h: number, seed: number): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    let s = seed >>> 0
    for (let i = 0; i < w * h; i++) {
        for (let c = 0; c < 3; c++) {
            s = (Math.imul(s, 1664525) + 1013904223) >>> 0
            out[i * 4 + c] = s >>> 24
        }
        out[i * 4 + 3] = 255
    }
    return out
}

function read(tex: string): Uint8Array {
    return magerie.gpu!.readbackTexture(tex)!.data.slice()
}

/** A texture holding `rgba`, made as a canvas layer is (compute-capable). */
function layerTexture(rgba: Uint8Array): string {
    const src = magerie.gpu!.createTextureFromRGBA(rgba, W, H)
    const tex = magerie.gpu!.createBlankTexture(W, H, 0, 0, 0, 0)
    try {
        // Normal at full opacity over transparent, every source alpha 255: an
        // exact copy (checked against the bytes below).
        magerie.gpu!.blitTexture(tex, src, 0, 0, 0, 0, W, H, 0, 1)
    } finally {
        magerie.gpu!.releaseTexture(src)
    }
    return tex
}

function differing(a: Uint8Array, b: Uint8Array): number {
    let n = 0
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
    return n
}

const smooth = (e0: number, e1: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)
}

/** brushSmudge (no mask) over `pre`, every source read from `pre`. */
function referenceDab(pre: Uint8Array, cur: [number, number], prev: [number, number],
                      radius: number, hardness: number, strength: number, opacity: number): Uint8Array {
    const out = pre.slice()
    const x0 = Math.max(0, Math.trunc(cur[0] - radius)), x1 = Math.min(W, Math.trunc(cur[0] + radius + 1))
    const y0 = Math.max(0, Math.trunc(cur[1] - radius)), y1 = Math.min(H, Math.trunc(cur[1] + radius + 1))
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const dx = x + 0.5 - cur[0], dy = y + 0.5 - cur[1]
            const dist = Math.sqrt(dx * dx + dy * dy)
            if (dist > radius) continue
            const t = dist / radius
            const fw = Math.max(1 - hardness, 0.001)
            const shape = 1 - smooth(0, 1, Math.min(1, Math.max(0, (t - hardness) / fw)))
            const pw = 1 / Math.max(radius, 1)
            const falloff = shape * (1 - smooth(1 - pw, 1, t))
            const sx = Math.min(W - 1, Math.max(0, Math.floor(prev[0] + dx)))
            const sy = Math.min(H - 1, Math.max(0, Math.floor(prev[1] + dy)))
            const b = Math.min(1, Math.max(0, strength * opacity * falloff))
            const d = (y * W + x) * 4, s = (sy * W + sx) * 4
            for (let c = 0; c < 4; c++) {
                const v = (pre[d + c] / 255) * (1 - b) + (pre[s + c] / 255) * b
                out[d + c] = Math.round(Math.min(1, Math.max(0, v)) * 255)
            }
        }
    }
    return out
}

describe("smudge reads the canvas as it was before the dab (#780)", () => {
    test("one large dab equals the kernel evaluated over the pre-dab pixels", () => {
        const pre = noise(W, H, 780)
        const tex = layerTexture(pre)
        try {
            expect(differing(read(tex), pre)).toBe(0)
            // Source 7 px left of the destination: the two disks overlap almost
            // entirely, and 400x400 threads run in many threadgroup waves.
            const cur: [number, number] = [256.3, 255.6], prev: [number, number] = [249.3, 255.6]
            magerie.gpu!.brushSmudge(tex, cur[0], cur[1], prev[0], prev[1], 200, 0.6, 1, 1)
            const got = read(tex)
            const want = referenceDab(pre, cur, prev, 200, 0.6, 1, 1)
            let changed = 0, off = 0, worst = 0, first = -1
            for (let i = 0; i < got.length; i++) {
                if (want[i] !== pre[i]) changed++
                const e = Math.abs(got[i] - want[i])
                if (e > 1) { off++; if (first < 0) first = i }
                worst = Math.max(worst, e)
            }
            // Liveness: the dab changed most of its disk.
            expect(changed).toBeGreaterThan(100000)
            const at = first < 0 ? "" : ` first at (${(first >> 2) % W},${Math.floor((first >> 2) / W)})`
            // +-1: the CPU evaluation rounds in doubles, the GPU in floats.
            expect(`${off} channel values off by more than 1, worst ${worst}${at}`)
                .toBe(`0 channel values off by more than 1, worst ${Math.min(worst, 1)}`)
        } finally {
            magerie.gpu!.releaseTexture(tex)
        }
    })

    test("the same dense smudge stroke on twin canvases is byte for byte identical", () => {
        const pre = noise(W, H, 2026)
        const a = layerTexture(pre)
        const b = layerTexture(pre)
        try {
            expect(differing(read(a), pre)).toBe(0)
            expect(differing(read(b), pre)).toBe(0)
            // Spacing 3 px at radius 60: every dab's source overlaps its target.
            for (const tex of [a, b]) {
                let px = 80, py = 120
                for (let i = 1; i <= 100; i++) {
                    const x = 80 + i * 3, y = 120 + i * 2.5
                    magerie.gpu!.brushSmudge(tex, x, y, px, py, 60, 0.5, 0.9, 1)
                    px = x; py = y
                }
            }
            const ra = read(a), rb = read(b)
            // Liveness: the stroke changed the canvas.
            expect(differing(ra, pre)).toBeGreaterThan(10000)
            expect(differing(ra, rb)).toBe(0)
        } finally {
            magerie.gpu!.releaseTexture(a)
            magerie.gpu!.releaseTexture(b)
        }
    })
})
