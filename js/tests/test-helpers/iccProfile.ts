// An ICC v2 / v4 matrix-TRC profile built byte by byte from published
// colorimetry, and the spaces the tests build (sRGB, Display P3, Adobe RGB,
// ROMM). Moved out of import-wide-gamut.test.tsx for its second user,
// script-file-pixels.test.tsx. No vendor profile bytes are committed.
import { u32be } from "./pngBytes"

export const u16 = (v: number) => [(v >>> 8) & 255, v & 255]
export const ascii = (s: string) => [...s].map(ch => ch.charCodeAt(0))

export type XYZ = [number, number, number]
/** `para3` is ICC parametricCurveType function 3, Y = (aX + b)^g for X >= d,
 *  else cX; `p` is [g, a, b, c, d] as s15Fixed16 integers. */
export type Curve = { kind: "srgb" } | { kind: "gamma"; gamma: number } | { kind: "para3"; p: number[] }

export interface Space {
    name: string
    /** D50-adapted colorants, as rXYZ / gXYZ / bXYZ carry them. */
    r: XYZ
    g: XYZ
    b: XYZ
    curve: Curve
    /** ICC major version: 4 writes mluc text tags and a chad tag. Default 2. */
    version?: 2 | 4
    /** wtpt. Default D50 (a v4 profile always says D50; a v2 one may carry
     *  the media white, as Adobe RGB (1998) does). */
    white?: XYZ
    /** v4 chad, row-major. */
    chad?: number[]
    /** Writes a zero bkpt tag (Adobe RGB (1998) carries one). */
    blackPoint?: boolean
    /** One tone-curve tag the three TRC entries share, as Apple's profiles
     *  do; false writes three copies, as Adobe's does. Default true. */
    sharedTrc?: boolean
}

export const SRGB: Space = { name: "sRGB", r: [0.43607, 0.22249, 0.01392], g: [0.38515, 0.71687, 0.09708], b: [0.14307, 0.06061, 0.71410], curve: { kind: "srgb" } }
export const DISPLAY_P3: Space = { name: "Display P3", r: [0.51512, 0.24120, -0.00105], g: [0.29198, 0.69225, 0.04189], b: [0.15710, 0.06657, 0.78407], curve: { kind: "srgb" } }
// 563/256 is the u8Fixed8 gamma Adobe RGB (1998) profiles store for 2.2.
export const ADOBE_RGB: Space = { name: "Adobe RGB (1998)", r: [0.60974, 0.31111, 0.01947], g: [0.20528, 0.62567, 0.06087], b: [0.14919, 0.06322, 0.74457], curve: { kind: "gamma", gamma: 563 / 256 } }

// Built from the published parameters, at the shipping profiles' exact
// s15Fixed16 values (given as integers, /65536). The P3 curve is sRGB's
// (2.4, 1/1.055, 0.055/1.055, 1/12.92, 0.04045); ROMM's is 1.8 with a 1/16
// toe below 1/512. The D65 -> D50 chad is Bradford.
export const fx = (...v: number[]) => v.map(n => n / 65536) as XYZ
export const D50_WTPT = fx(63189, 65536, 54060)
export const PUBLISHED: Space[] = [
    {
        name: "Display P3", version: 4, white: D50_WTPT,
        r: fx(33759, 15807, -69), g: fx(19135, 45367, 2745), b: fx(10296, 4363, 51385),
        curve: { kind: "para3", p: [157286, 62119, 3417, 5072, 2651] },
        chad: [68674, 1502, -3290, 1939, 64912, -1118, -605, 988, 49262].map(n => n / 65536),
    },
    {
        name: "ROMM RGB", version: 4, white: D50_WTPT,
        r: fx(52276, 18877, 0), g: fx(8860, 46654, 0), b: fx(2055, 6, 54080),
        curve: { kind: "para3", p: [117965, 65536, 0, 4096, 128] },
        chad: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    },
    {
        name: "Adobe RGB (1998)", version: 2, white: fx(62289, 65536, 71372), blackPoint: true, sharedTrc: false,
        r: fx(39960, 20389, 1276), g: fx(13453, 41004, 3989), b: fx(9777, 4143, 48796),
        curve: { kind: "gamma", gamma: 563 / 256 },
    },
]

export const CURVE_POINTS = 1024
export const s15 = (v: number) => Math.round(v * 65536)
/** What a profile reader gets back from a s15Fixed16Number we wrote. */
export const fromS15 = (v: number) => s15(v) / 65536
export const srgbDecode = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
export const srgbEncode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)

export function curveTable(c: Curve): number[] {
    if (c.kind !== "srgb") return []
    const t: number[] = []
    for (let i = 0; i < CURVE_POINTS; i++) t.push(Math.round(srgbDecode(i / (CURVE_POINTS - 1)) * 65535))
    return t
}

/** Decode one 8-bit channel through the curve as the profile stores it. */
export function decodeChannel(c: Curve, v8: number): number {
    const x = v8 / 255
    if (c.kind === "gamma") return Math.pow(x, c.gamma)
    if (c.kind === "para3") {
        const [g, a, b, cc, d] = c.p.map(v => v / 65536)
        return x >= d ? Math.pow(a * x + b, g) : cc * x
    }
    const t = curveTable(c)
    const p = x * (CURVE_POINTS - 1)
    const i = Math.min(Math.floor(p), CURVE_POINTS - 2)
    return (t[i] + (t[i + 1] - t[i]) * (p - i)) / 65535
}

export function sint(v: number): number[] { return u32be(v < 0 ? v + 0x100000000 : v) }

export function xyzTag(v: XYZ): number[] { return [...ascii("XYZ "), 0, 0, 0, 0, ...v.flatMap(c => sint(s15(c)))] }

export function curvTag(c: Curve): number[] {
    if (c.kind === "para3") return [...ascii("para"), 0, 0, 0, 0, ...u16(3), 0, 0, ...c.p.flatMap(sint)]
    if (c.kind === "gamma") return [...ascii("curv"), 0, 0, 0, 0, ...u32be(1), ...u16(Math.round(c.gamma * 256))]
    return [...ascii("curv"), 0, 0, 0, 0, ...u32be(CURVE_POINTS), ...curveTable(c).flatMap(u16)]
}

export function descTag(text: string): number[] {
    const a = [...ascii(text), 0]
    return [...ascii("desc"), 0, 0, 0, 0, ...u32be(a.length), ...a, ...u32be(0), ...u32be(0), 0, 0, 0, ...new Array(67).fill(0)]
}

export function textTag(text: string): number[] { return [...ascii("text"), 0, 0, 0, 0, ...ascii(text), 0] }

/** v4 text: one en-US record, UTF-16BE. */
export function mlucTag(text: string): number[] {
    const utf16 = [...text].flatMap(ch => u16(ch.charCodeAt(0)))
    return [...ascii("mluc"), 0, 0, 0, 0, ...u32be(1), ...u32be(12), ...ascii("enUS"), ...u32be(utf16.length), ...u32be(28), ...utf16]
}

export function sf32Tag(v: number[]): number[] { return [...ascii("sf32"), 0, 0, 0, 0, ...v.flatMap(c => sint(s15(c)))] }

export const D50: XYZ = [0.9642, 1.0, 0.82491]
export const COPYRIGHT = "Copyright 2026 Magerie. Test fixture built from published colorimetry."

export function iccProfile(s: Space): number[] {
    const v4 = s.version === 4
    const trc = curvTag(s.curve)
    const tags: Array<[string, number[]]> = [
        ["desc", v4 ? mlucTag(s.name) : descTag(s.name)], ["cprt", v4 ? mlucTag(COPYRIGHT) : textTag(COPYRIGHT)],
        ["wtpt", xyzTag(s.white ?? D50)],
        ...(s.blackPoint ? [["bkpt", xyzTag([0, 0, 0])] as [string, number[]]] : []),
        ["rXYZ", xyzTag(s.r)], ["gXYZ", xyzTag(s.g)], ["bXYZ", xyzTag(s.b)],
        ["rTRC", trc], ["gTRC", trc], ["bTRC", trc],
        ...(s.chad ? [["chad", sf32Tag(s.chad)] as [string, number[]]] : []),
    ]
    const shareTrc = s.sharedTrc !== false
    const tableEnd = 128 + 4 + tags.length * 12
    const table: number[] = [...u32be(tags.length)]
    const data: number[] = []
    let trcOffset = -1
    for (const [sig, body] of tags) {
        const shared = shareTrc && sig.endsWith("TRC") && trcOffset >= 0
        const offset = shared ? trcOffset : tableEnd + data.length
        if (sig.endsWith("TRC") && trcOffset < 0) trcOffset = offset
        table.push(...ascii(sig), ...u32be(offset), ...u32be(body.length))
        if (shared) continue
        data.push(...body)
        while (data.length % 4) data.push(0)
    }
    const size = tableEnd + data.length
    const header = [
        ...u32be(size), 0, 0, 0, 0, ...u32be(v4 ? 0x04000000 : 0x02100000), ...ascii("mntr"), ...ascii("RGB "), ...ascii("XYZ "),
        ...u16(2026), ...u16(10), ...u16(12), 0, 0, 0, 0, 0, 0,   // date
        ...ascii("acsp"), 0, 0, 0, 0, ...u32be(0), 0, 0, 0, 0, 0, 0, 0, 0, ...new Array(8).fill(0),
        ...u32be(0),   // rendering intent: perceptual
        ...[0.9642, 1.0, 0.8249].flatMap(c => sint(s15(c))),   // PCS illuminant D50
        0, 0, 0, 0, ...new Array(16).fill(0), ...new Array(28).fill(0),
    ]
    if (header.length !== 128) throw new Error(`ICC header is ${header.length} bytes`)
    return [...header, ...table, ...data]
}
