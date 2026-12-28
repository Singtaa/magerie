// PNG bytes by hand: chunks with their CRC, and a stored (uncompressed) zlib stream; and a
// small decoder for a PNG an exporter wrote (decodePngRGBA).

import { inflate } from "../../src/lottie"

export const PNG_SIGNATURE = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]

export function crc32(bytes: Uint8Array): number {
    let c = ~0
    for (let i = 0; i < bytes.length; i++) {
        c ^= bytes[i]
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1))
    }
    return ~c >>> 0
}

function adler32(bytes: Uint8Array): number {
    let a = 1, b = 0
    for (let i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521 }
    return ((b << 16) | a) >>> 0
}

export const u32be = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]

export function pngChunk(type: string, data: number[]): number[] {
    const body = new Uint8Array([...type].map(ch => ch.charCodeAt(0)).concat(data))
    return [...u32be(data.length), ...body, ...u32be(crc32(body))]
}

/** zlib stream of one stored block (raw.length < 65536). */
export function zlibStored(raw: number[]): number[] {
    const n = raw.length
    return [0x78, 0x01, 0x01, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255, ...raw, ...u32be(adler32(new Uint8Array(raw)))]
}

/** Unfiltered scanlines of 8-bit RGBA pixels, row-major. */
export function rgbaScanlines(width: number, pixels: number[][]): number[] {
    const raw: number[] = []
    for (let i = 0; i < pixels.length; i++) {
        if (i % width === 0) raw.push(0)
        raw.push(...pixels[i])
    }
    return raw
}

/**
 * The straight RGBA a PNG file holds, decoded in JS (8-bit RGBA or RGB, not
 * interlaced): what a game engine reads, with no GPU upload to premultiply
 * it again. IDAT is a zlib stream; its deflate body goes through the lottie
 * zip inflate.
 */
export function decodePngRGBA(file: Uint8Array): { width: number; height: number; data: Uint8Array } {
    const be = (o: number) => ((file[o] << 24) | (file[o + 1] << 16) | (file[o + 2] << 8) | file[o + 3]) >>> 0
    let o = 8, width = 0, height = 0, colorType = 0
    const idat: number[] = []
    while (o < file.length) {
        const len = be(o)
        const type = String.fromCharCode(file[o + 4], file[o + 5], file[o + 6], file[o + 7])
        const body = file.subarray(o + 8, o + 8 + len)
        if (type === "IHDR") {
            width = be(o + 8); height = be(o + 12); colorType = body[9]
            if (body[8] !== 8 || body[12] !== 0 || (colorType !== 6 && colorType !== 2)) {
                throw new Error(`decodePngRGBA: depth ${body[8]}, colour type ${colorType}, interlace ${body[12]}`)
            }
        } else if (type === "IDAT") {
            for (let i = 0; i < body.length; i++) idat.push(body[i])
        }
        o += 12 + len
    }
    const ch = colorType === 6 ? 4 : 3
    const stride = width * ch
    const raw = inflate(new Uint8Array(idat).subarray(2), (stride + 1) * height)
    const px = new Uint8Array(stride * height)
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)]
        for (let x = 0; x < stride; x++) {
            const v = raw[y * (stride + 1) + 1 + x]
            const a = x >= ch ? px[y * stride + x - ch] : 0
            const b = y > 0 ? px[(y - 1) * stride + x] : 0
            const c = x >= ch && y > 0 ? px[(y - 1) * stride + x - ch] : 0
            let pred = 0
            if (filter === 1) pred = a
            else if (filter === 2) pred = b
            else if (filter === 3) pred = (a + b) >> 1
            else if (filter === 4) {
                const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
                pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
            }
            px[y * stride + x] = (v + pred) & 255
        }
    }
    if (ch === 4) return { width, height, data: px }
    const data = new Uint8Array(width * height * 4)
    for (let i = 0; i < width * height; i++) {
        data[i * 4] = px[i * 3]; data[i * 4 + 1] = px[i * 3 + 1]; data[i * 4 + 2] = px[i * 3 + 2]; data[i * 4 + 3] = 255
    }
    return { width, height, data }
}
