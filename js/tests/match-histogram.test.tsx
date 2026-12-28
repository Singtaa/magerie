// Match Histogram: a picture given a reference picture's values, or the Low /
// Mid / High targets. Pinned here: the native table (built on the GPU from the
// histograms) equals its JS twin from read-back bins, in both modes and with
// targets; a picture matched to itself is unchanged; after a match the
// picture's luma quantiles are the reference's (or the targets); Luma keeps
// the picture's colours and Each channel takes the reference's cast; Amount 0
// and transparent pixels are left alone.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { NodeOutput } from "../src/pipeline"
import type { MatchHistogramParams } from "../src/node-types"
import { getNodeRegistry } from "../src/nodes"
import { buildMatchTable } from "../src/nodes/filters/matchHistogram/core"

const W = 64, H = 48

/** A warm picture with its values bunched dark: luma mostly 0.1-0.4. */
function darkWarm(): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const t = ((x * 37 + y * 101) % 97) / 96
            const v = 0.1 + 0.3 * t * t
            px[i] = Math.round(255 * Math.min(1, v * 1.5))
            px[i + 1] = Math.round(255 * v)
            px[i + 2] = Math.round(255 * v * 0.6)
            px[i + 3] = 255
        }
    }
    return px
}

/** A cool picture with a wide, light spread: luma 0.3-0.95. */
function lightCool(): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const v = 0.3 + 0.65 * (((x * 13 + y * 29) % 61) / 60)
            px[i] = Math.round(255 * v * 0.8)
            px[i + 1] = Math.round(255 * v * 0.95)
            px[i + 2] = Math.round(255 * Math.min(1, v * 1.15))
            px[i + 3] = 255
        }
    }
    return px
}

/** Six flat grey planes, as a posterize leaves: [value, share] in order, so
 *  the 10% point sits in the second (6-26% of the pixels), the median in the
 *  third (26-52%) and the 90% point in the fifth (72-92%), no anchor on a
 *  plane's edge. */
const PLANES: [number, number][] = [[0.1, 0.06], [0.2, 0.2], [0.3, 0.26], [0.45, 0.2], [0.6, 0.2], [0.8, 0.08]]
function planes(): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    const n = W * H
    let p = 0, upTo = PLANES[0][1] * n
    for (let k = 0; k < n; k++) {
        while (k >= upTo && p < PLANES.length - 1) upTo += PLANES[++p][1] * n
        const g = Math.round(255 * PLANES[p][0])
        px.set([g, g, g, 255], k * 4)
    }
    return px
}

/** Grey, with long tails: the darkest tenth spread over 0.2-0.3, the middle
 *  over 0.3-0.5, the brightest tenth over 0.5-0.65, each even in its share. */
function tails(): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    const n = W * H
    for (let k = 0; k < n; k++) {
        const q = (k + 0.5) / n
        const v = q < 0.1 ? 0.2 + q : q <= 0.9 ? 0.3 + (q - 0.1) / 0.8 * 0.2 : 0.5 + (q - 0.9) * 1.5
        const g = Math.round(255 * v)
        px.set([g, g, g, 255], k * 4)
    }
    return px
}

function upload(px: Uint8Array): string {
    return magerie.gpu!.createTextureFromRGBA(px, W, H)
}

function imageInput(textureId: string): NodeOutput {
    return { type: "image", handle: { id: textureId, isGPU: true, textureId, width: W, height: H, refCount: 1 } } as NodeOutput
}

async function run(src: string, ref: string | null, p: Partial<MatchHistogramParams>): Promise<Uint8Array> {
    const def = getNodeRegistry().get("matchHistogram")!
    const gpu = createGPUContext()!
    const inputs: Record<string, NodeOutput> = { "in-image": imageInput(src) }
    if (ref) inputs["in-reference"] = imageInput(ref)
    const ctx = createMockContext({ nodeId: "mh", gpu, getInput: (id: string) => inputs[id] ?? null })
    const [out] = await def.execute({ ...def.getDefaultParams!(), ...p }, ctx)
    if (out.output.type !== "image" || !out.output.handle.isGPU) throw new Error(`Match Histogram gave ${JSON.stringify(out.output)}`)
    const id = out.output.handle.textureId
    try {
        return new Uint8Array(readTexture(id).data)
    } finally {
        gpu.releaseTexture(id)
    }
}

const luma = (px: Uint8Array, i: number) => (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255

/** The luma at share q of the pixels, from sorted values. */
function quantile(px: Uint8Array, q: number): number {
    const v: number[] = []
    for (let i = 0; i < px.length; i += 4) v.push(luma(px, i))
    v.sort((a, b) => a - b)
    return v[Math.min(v.length - 1, Math.floor(q * v.length))]
}

function mean(px: Uint8Array, c: number): number {
    let s = 0
    for (let i = c; i < px.length; i += 4) s += px[i]
    return s / (px.length / 4) / 255
}

describe("Match Histogram: registration", () => {
    test("is registered, with a Reference input", () => {
        const def = getNodeRegistry().get("matchHistogram")
        expect(def?.displayName).toBe("Match Histogram")
        expect(def?.ports.inputs.slice(0, 2).map(p => p.id).join(",")).toBe("in-image,in-reference")
    })
})

describeIf(isGPUAvailable(), "Match Histogram: the table", () => {
    const cases: [string, number, boolean, () => Uint8Array][] = [
        ["Luma, a reference", 0, true, darkWarm], ["Each channel, a reference", 1, true, darkWarm],
        ["Luma, the targets", 0, false, darkWarm], ["Luma, the targets on flat planes", 0, false, planes],
        ["Luma, the targets with long tails", 0, false, tails],
    ]
    for (const [name, mode, withRef, picture] of cases) {
        test(`${name}: the native table equals its twin from the read-back bins`, () => {
            const a = upload(picture()), b = upload(lightCool())
            const table = magerie.gpu!.computeHistogramMatch(a, withRef ? b : "", mode, 0.1, 0.45, 0.85)
            try {
                expect(table.length).toBeGreaterThan(0)
                const read = magerie.gpu!.readbackTextureFloat(table)!
                expect(read.width).toBe(256)
                const channels = mode === 1 ? [1, 2, 3] : [0]
                const bins = (t: string) => channels.map(c => magerie.gpu!.computeHistogram(t, c)!)
                const twin = buildMatchTable(bins(a), withRef ? bins(b) : null, 0.1, 0.45, 0.85)
                let worst = 0
                for (let i = 0; i < 256; i++) {
                    for (let c = 0; c < 3; c++) {
                        const want = twin[mode === 1 ? c : 0][i]
                        worst = Math.max(worst, Math.abs(read.data[i * 4 + c] - want))
                    }
                }
                // RGBA16F stores about 3 decimal digits near 1.
                expect(worst).toBeLessThan(0.002)
            } finally {
                magerie.gpu!.releaseTexture(table)
                magerie.gpu!.releaseTexture(a)
                magerie.gpu!.releaseTexture(b)
            }
        })
    }
})

describeIf(isGPUAvailable(), "Match Histogram: the picture", () => {
    test("a picture matched to itself is unchanged, in both modes", async () => {
        const src = darkWarm()
        const a = upload(src)
        try {
            for (const mode of ["luma", "rgb"] as const) {
                const out = await run(a, a, { mode })
                let worst = 0
                for (let i = 0; i < src.length; i++) worst = Math.max(worst, Math.abs(out[i] - src[i]))
                expect(worst).toBeLessThanOrEqual(2)
            }
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    test("Luma: the picture takes the reference's luma quantiles and keeps its own warm colour", async () => {
        const src = darkWarm(), refPx = lightCool()
        const a = upload(src), b = upload(refPx)
        try {
            const out = await run(a, b, { mode: "luma" })
            // Before: far apart.
            expect(quantile(refPx, 0.5) - quantile(src, 0.5)).toBeGreaterThan(0.25)
            for (const q of [0.05, 0.25, 0.5, 0.75, 0.95]) {
                expect(Math.abs(quantile(out, q) - quantile(refPx, q))).toBeLessThan(0.03)
            }
            // Still warm: red over blue, as the source was and the reference is not.
            expect(mean(out, 0)).toBeGreaterThan(mean(out, 2) + 0.1)
        } finally {
            magerie.gpu!.releaseTexture(a)
            magerie.gpu!.releaseTexture(b)
        }
    })

    test("Each channel: the picture takes the reference's cast", async () => {
        const src = darkWarm(), refPx = lightCool()
        const a = upload(src), b = upload(refPx)
        try {
            const out = await run(a, b, { mode: "rgb" })
            for (const c of [0, 1, 2]) expect(Math.abs(mean(out, c) - mean(refPx, c))).toBeLessThan(0.02)
            expect(mean(out, 2)).toBeGreaterThan(mean(out, 0))
        } finally {
            magerie.gpu!.releaseTexture(a)
            magerie.gpu!.releaseTexture(b)
        }
    })

    test("no reference: the 10%, 50% and 90% points (stats()'s p10, p50, p90) land on Low, Mid and High", async () => {
        const a = upload(darkWarm())
        try {
            const out = await run(a, null, { low: 0.2, mid: 0.5, high: 0.8 })
            expect(Math.abs(quantile(out, 0.1) - 0.2)).toBeLessThan(0.03)
            expect(Math.abs(quantile(out, 0.5) - 0.5)).toBeLessThan(0.03)
            expect(Math.abs(quantile(out, 0.9) - 0.8)).toBeLessThan(0.03)
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    test("no reference, flat planes: the planes holding the 10%, 50% and 90% points land on Low, Mid and High", async () => {
        const a = upload(planes())
        try {
            const out = await run(a, null, { low: 0.2, mid: 0.5, high: 0.8 })
            const at = (share: number) => luma(out, Math.floor(share * W * H) * 4)
            // Each plane's middle pixel: a plane holding an anchor gave its
            // own middle before (a posterized cave), and the 5% / 95%
            // anchors missed the zones' p10 / p90.
            expect(Math.abs(at(0.16) - 0.2)).toBeLessThan(2 / 255)
            expect(Math.abs(at(0.39) - 0.5)).toBeLessThan(2 / 255)
            expect(Math.abs(at(0.82) - 0.8)).toBeLessThan(2 / 255)
            for (const [q, want] of [[0.1, 0.2], [0.5, 0.5], [0.9, 0.8]]) expect(Math.abs(quantile(out, q) - want)).toBeLessThan(2 / 255)
            // The planes between and beyond keep their order.
            const middles = [0.03, 0.16, 0.39, 0.62, 0.82, 0.96]
            for (let k = 1; k < middles.length; k++) expect(at(middles[k])).toBeGreaterThan(at(middles[k - 1]) + 0.01)
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    // On the 9 texture zones (Low/Mid/High = each zone's p10/p50/p90) every
    // zone lands within 0.02. One dark tail sits darker than both the kit and
    // the reference: leaf-A's p5, 0.128 against 0.148 and 0.159. Start the
    // next dark-side tuning there.
    test("no reference: past the 10% and 90% points the tails keep their spread, at that side's slope", async () => {
        const src = tails()
        const a = upload(src)
        try {
            const out = await run(a, null, { low: 0.2, mid: 0.4, high: 0.6 })
            const [x10, x50, x90] = [0.1, 0.5, 0.9].map(q => quantile(src, q))
            // The slope each side: Mid - Low over the picture's own 10%-50% values, likewise above.
            const below = (x: number) => 0.2 - (x10 - x) * 0.2 / (x50 - x10)
            const above = (x: number) => 0.6 + (x - x90) * 0.2 / (x90 - x50)
            for (const q of [0.01, 0.05]) expect(Math.abs(quantile(out, q) - below(quantile(src, q)))).toBeLessThan(0.02)
            for (const q of [0.95, 0.99]) expect(Math.abs(quantile(out, q) - above(quantile(src, q)))).toBeLessThan(0.02)
            // Squeezed linear in quantile, the brightest tenth reached only
            // High + (High - Mid) / 4 = 0.65, and the darkest Low - 0.05.
            expect(quantile(out, 0.99)).toBeGreaterThan(0.75)
            expect(quantile(out, 0.01)).toBeLessThan(0.1)
            // The anchors still land.
            for (const [q, want] of [[0.1, 0.2], [0.5, 0.4], [0.9, 0.6]]) expect(Math.abs(quantile(out, q) - want)).toBeLessThan(0.02)
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    test("Amount 0 leaves the picture; transparent pixels stay transparent", async () => {
        const src = darkWarm()
        for (let i = 0; i < 8 * 4; i += 4) { src[i] = 0; src[i + 1] = 0; src[i + 2] = 0; src[i + 3] = 0 }
        const a = upload(src), b = upload(lightCool())
        try {
            const still = await run(a, b, { amount: 0 })
            let worst = 0
            for (let i = 0; i < src.length; i++) worst = Math.max(worst, Math.abs(still[i] - src[i]))
            expect(worst).toBeLessThanOrEqual(1)
            const full = await run(a, b, {})
            for (let i = 0; i < 8 * 4; i++) expect(full[i]).toBe(0)
            // Liveness: the full match did change the opaque pixels.
            expect(Math.abs(quantile(full, 0.5) - quantile(src, 0.5))).toBeGreaterThan(0.2)
        } finally {
            magerie.gpu!.releaseTexture(a)
            magerie.gpu!.releaseTexture(b)
        }
    })
})
