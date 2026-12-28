// A wide-gamut image converts to sRGB on import, on both platforms (#790).
//
// An image tagged Display P3 (every iPhone photo) or Adobe RGB holds numbers
// that mean different colours than the same numbers in sRGB. Magerie works in
// sRGB, so a tagged image converts once on import. The Mac does that since
// 08f94cdaf (its decoders draw into an sRGB-tagged bitmap). The Windows WIC
// decoders converted the pixel format only, so a P3 file came in with its raw
// P3 numbers read as sRGB: duller and shifted, and a different picture from
// the Mac's. They now convert (D2DRenderer.cpp, SRGBSourceForFrame): a
// matrix-shaper profile in-house, clipping out-of-gamut colour as ColorSync
// does (WIC's IWICColorTransform compressed it instead, up to 19 levels off).
//
// The PNGs are built here byte by byte, each with an iCCP chunk holding a
// hand-built ICC v2 matrix/TRC profile (the colorants of Apple's Display P3
// and of Adobe RGB (1998), D50-adapted as the profiles carry them). The
// expected sRGB value is computed here from the same profile numbers: decode
// the curve, map through the source colorants to XYZ (D50), back through
// sRGB's colorants, clip, encode. A CMM's 8-bit rounding and curve-table
// interpolation is within TOL of that.
//
// The second block holds both platforms to ONE answer, not just to TOL of the
// oracle: profiles built here from the published parameters of Display P3
// (ICC v4, parametric curve type 3), ROMM RGB (v4, type 3) and Adobe RGB
// (1998) (v2, curv gamma 563/256), with the same s15Fixed16 colorants, white,
// chad and curve encodings the shipping profiles carry and our own text tags.
// The Mac's ColorSync result is recorded as a kernel-parity baseline
// (fixtures/kernel-parity/image-import/), and Windows must land within 1 of
// it. No vendor profile bytes are committed.
//
// The sRGB-profile case is the other half: Magerie's Mac exports carry an
// sRGB profile, and a .mage saved on the Mac and opened on Windows must keep
// its exact bytes, so an sRGB-tagged file is not run through a transform.

import { describeIf, test, expect, skip, missing } from "./framework"
import { assertKernelOutput } from "./framework/kernel-parity"
import { PNG_SIGNATURE, pngChunk, u32be, zlibStored } from "./test-helpers"
import { ascii, SRGB, DISPLAY_P3, ADOBE_RGB, PUBLISHED, fromS15, srgbEncode, decodeChannel, D50, iccProfile } from "./test-helpers/iccProfile"
import type { XYZ, Space } from "./test-helpers/iccProfile"

const TOL = 3
/** Some land outside sRGB once converted (60,140,200 and 40,90,40 in P3 clip
 *  red to 0), which pins the clip; white and black pin the D50 white point:
 *  a source white must land on 255,255,255, or the matrices disagree on it. */
const COLOURS: Array<[number, number, number]> = [
    [200, 100, 50], [60, 140, 200], [128, 128, 128], [230, 200, 160],
    [40, 90, 40], [170, 60, 120], [20, 20, 20], [250, 250, 250],
    [255, 255, 255], [0, 0, 0],
]
const H = 1

// PNG


function taggedPng(profile: number[], colours = COLOURS): ArrayBuffer {
    const raw: number[] = [0]   // filter: none
    for (const [r, g, b] of colours) raw.push(r, g, b)
    return new Uint8Array([
        ...PNG_SIGNATURE,
        ...pngChunk("IHDR", [...u32be(colours.length), ...u32be(H), 8, 2, 0, 0, 0]),
        ...pngChunk("iCCP", [...ascii("ICC Profile"), 0, 0, ...zlibStored(profile)]),
        ...pngChunk("IDAT", zlibStored(raw)),
        ...pngChunk("IEND", []),
    ]).buffer
}

/** Every channel at 0, 9 (P3's linear toe), 12, 64, 128, 200 and 255: the
 *  curves' segments, the clip on every face of the cube, and the white. */
const GRID_LEVELS = [0, 9, 12, 64, 128, 200, 255]
const GRID: Array<[number, number, number]> = GRID_LEVELS.flatMap(r => GRID_LEVELS.flatMap(g => GRID_LEVELS.map(b => [r, g, b] as [number, number, number])))

// Expected values

type M3 = number[][]
const matrixOf = (s: Space): M3 => [0, 1, 2].map(row => [fromS15(s.r[row]), fromS15(s.g[row]), fromS15(s.b[row])])

function invert(m: M3): M3 {
    const [[a, b, c], [d, e, f], [g, h, i]] = m
    const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    return [
        [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
        [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
        [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
    ]
}

const mul = (m: M3, v: number[]) => m.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])

function toSrgb(s: Space, px: [number, number, number]): [number, number, number] {
    const xyz = mul(matrixOf(s), px.map(v => decodeChannel(s.curve, v)))
    const lin = mul(invert(matrixOf(SRGB)), xyz)
    return lin.map(v => Math.round(Math.max(0, Math.min(1, srgbEncode(v))) * 255)) as [number, number, number]
}

// Decode and compare

/** The texture's pixels as [r, g, b], whatever the byte order. The first
 *  source colour with far more blue than red stays blue-dominant in every
 *  space here, so it tells RGBA from BGRA. */
function pixelsOf(textureId: string, colours = COLOURS): Array<[number, number, number]> {
    const n = colours.length
    const rb = magerie.gpu!.readbackTexture(textureId)
    if (!rb || rb.width !== n || rb.height !== H) throw new Error(`readback ${rb?.width}x${rb?.height}, expected ${n}x${H}`)
    const out: Array<[number, number, number]> = []
    for (let i = 0; i < n * H; i++) out.push([rb.data[i * 4], rb.data[i * 4 + 1], rb.data[i * 4 + 2]])
    const probe = colours.findIndex(([r, , b]) => b - r > 100)
    const bgra = out[probe][0] > out[probe][2]
    return bgra ? out.map(([b, g, r]) => [r, g, b]) : out
}

/** Every pixel further than `tol` from `want`, as "x: got r,g,b want r,g,b". */
function misses(textureId: string, want: Array<[number, number, number]>, tol: number, colours = COLOURS): string {
    const got = pixelsOf(textureId, colours)
    const out: string[] = []
    for (let x = 0; x < colours.length; x++) {
        if (got[x].some((v, c) => Math.abs(v - want[x][c]) > tol)) out.push(`${x}: got ${got[x].join(",")} want ${want[x].join(",")}`)
    }
    return out.length === 0 ? "within tolerance" : `${out.length} px off: ${out.join("; ")}`
}

type Decode = (png: ArrayBuffer, label: string) => Promise<{ textureIds: string[] } | "skip">

const DECODERS: Array<[string, Decode]> = [
    ["loadImageFromBytes", async (png) => {
        const t = magerie.gpu!.loadImageFromBytes(png)
        if (!t) throw new Error("decode failed")
        return { textureIds: [t.textureId] }
    }],
    ["loadImageFromFile", async (png, label) => {
        const path = magerie.fs.join(magerie.fs.tempDir, `magerie-790-${label}-${Date.now()}.png`)
        const w = magerie.fs.writeFileBuffer(path, png)
        if (!w.ok) throw new Error(`write ${path}: ${w.error.message}`)
        try {
            const t = magerie.gpu!.loadImageFromFile(path)
            if (!t) throw new Error("decode failed")
            return { textureIds: [t.textureId] }
        } finally {
            magerie.fs.delete(path)
        }
    }],
    ["loadImageFromBytesAsync (the Image executor's decode)", async (png) => {
        const t = await new Promise<{ textureId: string } | null>(resolve => magerie.gpu!.loadImageFromBytesAsync(png, "", resolve))
        if (!t) throw new Error("decode failed")
        return { textureIds: [t.textureId] }
    }],
    ["decodeAnimatedImage (one frame)", async (png) => {
        const d = magerie.gpu!.decodeAnimatedImage(png)
        if (!d) return "skip"
        if (d.frames.length !== 1) throw new Error(`${d.frames.length} frames`)
        return { textureIds: d.frames.map(f => f.textureId) }
    }],
]

describeIf(!!magerie.gpu, "a wide-gamut image converts to sRGB on import (#790)", () => {
    // A neutral grey keeps its numbers in P3 (same white, same curve), so only
    // the chromatic colours prove a conversion ran.
    test("liveness: each fixture moves every chromatic colour further than the tolerance (or the pins below prove nothing)", () => {
        for (const s of [DISPLAY_P3, ADOBE_RGB]) {
            for (const px of COLOURS.filter(([r, g, b]) => r !== g || g !== b)) {
                const want = toSrgb(s, px)
                const moved = Math.max(...want.map((v, c) => Math.abs(v - px[c])))
                expect(`${s.name} ${px.join(",")} moves ${moved > TOL ? "enough" : `only ${moved}`}`).toBe(`${s.name} ${px.join(",")} moves enough`)
            }
        }
    })

    for (const [entry, decode] of DECODERS) {
        for (const s of [DISPLAY_P3, ADOBE_RGB, SRGB]) {
            const srgb = s === SRGB
            test(`${s.name}: ${entry} ${srgb ? "keeps the exact bytes" : "converts to sRGB"}`, async () => {
                const r = await decode(taggedPng(iccProfile(s)), s.name.replace(/\W+/g, ""))
                if (r === "skip") return skip(missing("animated-decoder"))
                try {
                    const want = srgb ? COLOURS : COLOURS.map(px => toSrgb(s, px))
                    expect(misses(r.textureIds[0], want, srgb ? 0 : TOL)).toBe("within tolerance")
                } finally {
                    for (const id of r.textureIds) magerie.gpu!.releaseTexture(id)
                }
            })
        }
    }
})

describeIf(!!magerie.gpu, "a profile built from published parameters decodes to the Mac's ColorSync result (#790)", () => {
    for (const [entry, decode] of DECODERS) {
        for (const s of PUBLISHED) {
            const slug = s.name.toLowerCase().replace(/\W+/g, "-").replace(/-+$/, "")
            test(`${s.name} (ICC v${s.version}): ${entry} lands within 1 of the Mac baseline`, async () => {
                const r = await decode(taggedPng(iccProfile(s), GRID), slug)
                if (r === "skip") return skip(missing("animated-decoder"))
                try {
                    // Liveness: the decode converted at all (an unconverted
                    // ROMM or Adobe RGB grid is up to 128 levels off the oracle).
                    expect(misses(r.textureIds[0], GRID.map(px => toSrgb(s, px)), TOL, GRID)).toBe("within tolerance")
                    assertKernelOutput(r.textureIds[0], `image-import/${slug}`)
                } finally {
                    for (const id of r.textureIds) magerie.gpu!.releaseTexture(id)
                }
            })
        }
    }
})
