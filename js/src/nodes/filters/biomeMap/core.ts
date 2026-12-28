// Biome Map's chart: the three rows as a small picture, and the CPU twin of
// the kernel (unit tests, a CPU input). The kernel and this file read the
// chart the same way, so both paths paint the same pixels.

import type { GradientStop } from "../../types"
import { packGradientStops, sampleGradientStops } from "../../generators/gradient"

/** Chart width: one texel per height step of 1/256, as 8-bit height has. */
export const BIOME_CHART_WIDTH = 256

/** The default rows, matched to a map whose sea sits under 0.02 and coast at
 *  0.03 (the map generator's height): water, sand, low ground, hills, rock,
 *  snow. Only the land between the coast and the rock changes with wetness. */
export const BIOME_DRY_STOPS: GradientStop[] = [
    { position: 0, color: "#14365a" }, { position: 0.015, color: "#2a6f8f" },
    { position: 0.03, color: "#e3d19a" }, { position: 0.08, color: "#cdb877" },
    { position: 0.25, color: "#a89a5e" }, { position: 0.45, color: "#8a7b5c" },
    { position: 0.62, color: "#8d8577" }, { position: 0.88, color: "#e9ecef" },
    { position: 1, color: "#ffffff" },
]
export const BIOME_DAMP_STOPS: GradientStop[] = [
    { position: 0, color: "#14365a" }, { position: 0.015, color: "#2a6f8f" },
    { position: 0.03, color: "#d8c98f" }, { position: 0.07, color: "#9bb056" },
    { position: 0.25, color: "#6f9442" }, { position: 0.45, color: "#7a7351" },
    { position: 0.62, color: "#8d8577" }, { position: 0.88, color: "#e9ecef" },
    { position: 1, color: "#ffffff" },
]
export const BIOME_WET_STOPS: GradientStop[] = [
    { position: 0, color: "#14365a" }, { position: 0.015, color: "#2a6f8f" },
    { position: 0.03, color: "#8f9a6a" }, { position: 0.07, color: "#4f7f3a" },
    { position: 0.25, color: "#2f5f2c" }, { position: 0.45, color: "#4f5f42" },
    { position: 0.62, color: "#7d7a70" }, { position: 0.88, color: "#e9ecef" },
    { position: 1, color: "#ffffff" },
]

/** One row's colour at height t. Sharp: the stop at or below t holds until
 *  the next stop, so each band is one flat colour. Straight 0..255. */
function rowColor(stops: number[], t: number, sharp: boolean): [number, number, number, number] {
    if (!sharp) return sampleGradientStops(stops, t)
    let k = 0
    for (let i = 0; i < stops.length / 5; i++) if (stops[i * 5] <= t) k = i
    return sampleGradientStops(stops, stops[k * 5])
}

/** The chart as premultiplied RGBA8, BIOME_CHART_WIDTH x 3: the wet row on
 *  top, dry at the bottom, as a picture wired to Chart is read (height
 *  across, wetness up). */
export function buildBiomeChart(rows: { dry: GradientStop[]; damp: GradientStop[]; wet: GradientStop[] }, sharp: boolean): Uint8Array {
    const w = BIOME_CHART_WIDTH
    const out = new Uint8Array(w * 3 * 4)
    const packed = [rows.wet, rows.damp, rows.dry].map(r => packGradientStops(r))
    for (let row = 0; row < 3; row++) {
        for (let x = 0; x < w; x++) {
            const [r, g, b, a] = rowColor(packed[row], (x + 0.5) / w, sharp)
            const o = (row * w + x) * 4
            out[o] = Math.round(r * a / 255)
            out[o + 1] = Math.round(g * a / 255)
            out[o + 2] = Math.round(b * a / 255)
            out[o + 3] = a
        }
    }
    return out
}

/** An RGBA8 picture, premultiplied. */
export interface BiomePixels { data: Uint8Array | Uint8ClampedArray; width: number; height: number }

/** Straight luma 0..1 of a premultiplied texel (0 where it is clear). */
function lumaAt(p: BiomePixels, i: number): number {
    const a = p.data[i + 3]
    if (a === 0) return 0
    const l = (0.299 * p.data[i] + 0.587 * p.data[i + 1] + 0.114 * p.data[i + 2]) / a
    return Math.min(1, Math.max(0, l))
}

/** Linear sample with clamp-to-edge at uv 0..1, as the kernel's sampler. */
function sampleLinear(p: BiomePixels, u: number, v: number, out: number[]): void {
    const x = u * p.width - 0.5, y = v * p.height - 0.5
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0
    const cx = (i: number) => Math.min(p.width - 1, Math.max(0, i))
    const cy = (i: number) => Math.min(p.height - 1, Math.max(0, i))
    for (let c = 0; c < 4; c++) out[c] = 0
    const taps: Array<[number, number, number]> = [
        [cx(x0), cy(y0), (1 - fx) * (1 - fy)], [cx(x0 + 1), cy(y0), fx * (1 - fy)],
        [cx(x0), cy(y0 + 1), (1 - fx) * fy], [cx(x0 + 1), cy(y0 + 1), fx * fy],
    ]
    for (const [tx, ty, wgt] of taps) {
        const i = (ty * p.width + tx) * 4
        for (let c = 0; c < 4; c++) out[c] += p.data[i + c] * wgt
    }
}

/** The CPU twin of BIOME_MAP_KERNEL: premultiplied RGBA8 at the height's size. */
export function renderBiomeMapCPU(height: BiomePixels, wetness: BiomePixels | null, chart: BiomePixels, sharp: boolean): Uint8Array {
    const w = height.width, h = height.height
    const out = new Uint8Array(w * h * 4)
    const px = [0, 0, 0, 0]
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            const ht = lumaAt(height, i)
            let wet = 0
            if (wetness) {
                sampleLinear(wetness, (x + 0.5) / w, (y + 0.5) / h, px)
                wet = px[3] > 0 ? Math.min(1, Math.max(0, (0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2]) / px[3])) : 0
            }
            if (sharp) {
                const cx = Math.min(chart.width - 1, Math.floor(ht * chart.width))
                const cy = Math.min(chart.height - 1, Math.floor((1 - wet) * chart.height))
                const ci = (cy * chart.width + cx) * 4
                for (let c = 0; c < 4; c++) px[c] = chart.data[ci + c]
            } else {
                sampleLinear(chart, ht, 1 - wet, px)
            }
            const ha = height.data[i + 3] / 255
            for (let c = 0; c < 4; c++) out[i + c] = Math.round(px[c] * ha)
        }
    }
    return out
}
