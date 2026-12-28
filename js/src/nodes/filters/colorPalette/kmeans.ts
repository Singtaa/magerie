// k-means in OKLCH: dominant colours by perceptual distance. sin/cos of hue
// are precomputed per sample, so the iterations are pure arithmetic. The start
// is deterministic (#908), as in the native twin (ColorPaletteExtract.cpp): the
// same image always gives the same palette.

import { srgbToOklch, oklchToSrgb, clampRgb } from "../../../utils"

export interface ClusterResult {
    /** sRGB 0-1 */
    r: number
    g: number
    b: number
    /** 0-1 */
    weight: number
    lightness: number
    chroma: number
    /** Degrees. */
    hue: number
}

export type SortMode = "frequency" | "hue" | "lightness" | "chroma"

/** Chroma-weighted hue distance, circular hue averaging. */
export function extractPalette(
    data: Uint8Array,
    k: number,
    sampleCount: number,
    ignoreTransparent: boolean,
    sortBy: SortMode,
): ClusterResult[] {
    // Flat typed arrays for cache efficiency.
    const totalPixels = data.length / 4
    const stride = Math.max(1, Math.floor(totalPixels / sampleCount))
    const maxSamples = Math.min(sampleCount, totalPixels)
    const sL = new Float32Array(maxSamples)
    const sC = new Float32Array(maxSamples)
    const sH = new Float32Array(maxSamples)
    const sSinH = new Float32Array(maxSamples)
    const sCosH = new Float32Array(maxSamples)
    // Population bin of each sample: 16 levels per channel.
    const sBin = new Int32Array(maxSamples)
    const binCount = new Int32Array(16 * 16 * 16)
    let n = 0

    for (let i = 0; i < totalPixels && n < maxSamples; i += stride) {
        const off = i * 4
        if (ignoreTransparent && data[off + 3] < 25) continue
        const oklch = srgbToOklch(data[off] / 255, data[off + 1] / 255, data[off + 2] / 255)
        sL[n] = oklch.L
        sC[n] = oklch.C
        sH[n] = oklch.H
        const hRad = oklch.H * Math.PI / 180
        sSinH[n] = Math.sin(hRad)
        sCosH[n] = Math.cos(hRad)
        sBin[n] = ((data[off] >> 4) << 8) | ((data[off + 1] >> 4) << 4) | (data[off + 2] >> 4)
        binCount[sBin[n]]++
        n++
    }

    if (n === 0) {
        return Array.from({ length: k }, () => ({
            r: 0, g: 0, b: 0, weight: 1 / k,
            lightness: 0, chroma: 0, hue: 0,
        }))
    }

    const effectiveK = Math.min(k, n)

    // Maximin start weighted by population: the first centre is the most
    // populated bin, each next one the sample with the largest bin count x
    // squared distance to its nearest centre (plain maximin picks outliers).
    // Ties go to the lowest index. No randomness.
    const cL = new Float32Array(effectiveK)
    const cC = new Float32Array(effectiveK)
    const cH = new Float32Array(effectiveK)
    const distances = new Float32Array(n)

    let first = 0
    for (let i = 1; i < n; i++) {
        if (binCount[sBin[i]] > binCount[sBin[first]]) first = i
    }
    cL[0] = sL[first]; cC[0] = sC[first]; cH[0] = sH[first]

    for (let ci = 1; ci < effectiveK; ci++) {
        const pi = ci - 1
        let sel = 0
        let bestScore = -1
        for (let i = 0; i < n; i++) {
            const d = oklchDistSq(sL[i], sC[i], sH[i], cL[pi], cC[pi], cH[pi])
            if (ci === 1 || d < distances[i]) distances[i] = d
            const score = binCount[sBin[i]] * distances[i]
            if (score > bestScore) { bestScore = score; sel = i }
        }
        cL[ci] = sL[sel]; cC[ci] = sC[sel]; cH[ci] = sH[sel]
    }

    const maxIter = 20
    const assignments = new Int32Array(n)
    const accumL = new Float64Array(effectiveK)
    const accumC = new Float64Array(effectiveK)
    const accumSin = new Float64Array(effectiveK)
    const accumCos = new Float64Array(effectiveK)
    const counts = new Float64Array(effectiveK)

    for (let iter = 0; iter < maxIter; iter++) {
        let changed = false
        for (let i = 0; i < n; i++) {
            const iL = sL[i], iC = sC[i], iH = sH[i]
            let best = 0, bestDist = Infinity
            for (let ci = 0; ci < effectiveK; ci++) {
                const d = oklchDistSq(iL, iC, iH, cL[ci], cC[ci], cH[ci])
                if (d < bestDist) { bestDist = d; best = ci }
            }
            if (best !== assignments[i]) { assignments[i] = best; changed = true }
        }
        if (!changed) break

        // Circular mean for hue.
        accumL.fill(0); accumC.fill(0); accumSin.fill(0); accumCos.fill(0); counts.fill(0)
        for (let i = 0; i < n; i++) {
            const ci = assignments[i]
            accumL[ci] += sL[i]
            accumC[ci] += sC[i]
            accumSin[ci] += sSinH[i]
            accumCos[ci] += sCosH[i]
            counts[ci]++
        }
        for (let ci = 0; ci < effectiveK; ci++) {
            if (counts[ci] > 0) {
                cL[ci] = accumL[ci] / counts[ci]
                cC[ci] = accumC[ci] / counts[ci]
                let h = Math.atan2(accumSin[ci] / counts[ci], accumCos[ci] / counts[ci]) * 180 / Math.PI
                if (h < 0) h += 360
                cH[ci] = h
            }
        }
    }

    counts.fill(0)
    for (let i = 0; i < n; i++) counts[assignments[i]]++

    const results: ClusterResult[] = []
    for (let ci = 0; ci < effectiveK; ci++) {
        const rgb = clampRgb(oklchToSrgb(cL[ci], cC[ci], cH[ci]))
        results.push({
            r: rgb.r, g: rgb.g, b: rgb.b,
            weight: counts[ci] / n,
            lightness: cL[ci], chroma: cC[ci], hue: cH[ci],
        })
    }

    while (results.length < k) {
        results.push({ ...results[results.length - 1], weight: 0 })
    }

    sortPalette(results, sortBy)
    return results
}

/** Squared OKLCH distance; hue weighs by chroma (it matters more for
 *  saturated colours). */
function oklchDistSq(
    L1: number, C1: number, H1: number,
    L2: number, C2: number, H2: number,
): number {
    const dL = L1 - L2
    const dC = C1 - C2
    let dH = H1 - H2
    if (dH > 180) dH -= 360
    else if (dH < -180) dH += 360
    const avgC = (C1 + C2) * 0.5
    const hueWeight = avgC * 0.01
    return dL * dL + dC * dC + hueWeight * dH * dH
}

function sortPalette(results: ClusterResult[], sortBy: SortMode): void {
    switch (sortBy) {
        case "frequency": results.sort((a, b) => b.weight - a.weight); break
        case "hue": results.sort((a, b) => a.hue - b.hue); break
        case "lightness": results.sort((a, b) => a.lightness - b.lightness); break
        case "chroma": results.sort((a, b) => b.chroma - a.chroma); break
    }
}
