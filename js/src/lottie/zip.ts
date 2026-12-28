import type { ZipEntry } from "./types"
// Minimal ZIP reader for dotLottie (K-P2, #633): central directory walk +
// STORED and DEFLATE entries. A dotLottie is a small Deflate ZIP holding
// manifest.json and a few JSON animations, so a JS inflate (the classic
// fixed / dynamic Huffman decoder) is enough; there is no native ZIP surface
// and adding one for tens of kilobytes is not worth a binding.
//
// Pure. No allocation beyond the output buffers.

function u16(b: Uint8Array, p: number): number { return b[p] | (b[p + 1] << 8) }
function u32(b: Uint8Array, p: number): number { return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 0x1000000 }

/** UTF-8 decode (QuickJS has no TextDecoder). */
export const utf8 = (b: Uint8Array): string => {
    // Chunked: one `fromCharCode.apply` per run of code units, never a
    // per-byte `s +=` (QuickJS took 27 s on a 2 MB file that way). Plain
    // .json drops never come here (read as native text);
    // this is the dotLottie route.
    const parts: string[] = []
    let units: number[] = []
    const flush = () => { if (units.length > 0) { parts.push(String.fromCharCode.apply(null, units)); units = [] } }
    for (let i = 0; i < b.length;) {
        const c = b[i]
        if (c < 0x80) { units.push(c); i++ }
        else if (c < 0xe0) { units.push(((c & 0x1f) << 6) | (b[i + 1] & 0x3f)); i += 2 }
        else if (c < 0xf0) { units.push(((c & 0x0f) << 12) | ((b[i + 1] & 0x3f) << 6) | (b[i + 2] & 0x3f)); i += 3 }
        else {
            const cp = ((c & 0x07) << 18) | ((b[i + 1] & 0x3f) << 12) | ((b[i + 2] & 0x3f) << 6) | (b[i + 3] & 0x3f)
            flush(); parts.push(String.fromCodePoint(cp)); i += 4
        }
        if (units.length >= 8192) flush()
    }
    flush()
    return parts.join("")
}

/** List the entries of a ZIP archive (central directory). */
export function listZipEntries(bytes: Uint8Array): ZipEntry[] {
    // End of central directory: scan back for the signature.
    let eocd = -1
    for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
        if (bytes[p] === 0x50 && bytes[p + 1] === 0x4b && bytes[p + 2] === 0x05 && bytes[p + 3] === 0x06) { eocd = p; break }
    }
    if (eocd < 0) throw new Error("Not a ZIP archive")
    const count = u16(bytes, eocd + 10)
    let p = u32(bytes, eocd + 16)
    const out: ZipEntry[] = []
    for (let i = 0; i < count; i++) {
        if (u32(bytes, p) !== 0x02014b50) throw new Error("Corrupt ZIP central directory")
        const method = u16(bytes, p + 10)
        const compressedSize = u32(bytes, p + 20)
        const uncompressedSize = u32(bytes, p + 24)
        const nameLen = u16(bytes, p + 28)
        const extraLen = u16(bytes, p + 30)
        const commentLen = u16(bytes, p + 32)
        const localOffset = u32(bytes, p + 42)
        const name = utf8(bytes.subarray(p + 46, p + 46 + nameLen))
        // Local header: its own name / extra lengths decide where data starts.
        if (u32(bytes, localOffset) !== 0x04034b50) throw new Error("Corrupt ZIP local header")
        const dataOffset = localOffset + 30 + u16(bytes, localOffset + 26) + u16(bytes, localOffset + 28)
        out.push({ name, method, compressedSize, uncompressedSize, dataOffset })
        p += 46 + nameLen + extraLen + commentLen
    }
    return out
}

/** Extract one entry as bytes (STORED or DEFLATE). */
function readZipEntry(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
    const data = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize)
    if (entry.method === 0) return data
    if (entry.method === 8) return inflate(data, entry.uncompressedSize)
    throw new Error(`Unsupported ZIP compression method ${entry.method}`)
}

/** Extract one entry as UTF-8 text. */
export function readZipText(bytes: Uint8Array, entry: ZipEntry): string {
    return utf8(readZipEntry(bytes, entry))
}

// Inflate (RFC 1951)

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

interface Huffman { counts: Uint16Array; symbols: Uint16Array }

function buildHuffman(lengths: Uint8Array | number[], n: number): Huffman {
    const counts = new Uint16Array(16)
    for (let i = 0; i < n; i++) counts[lengths[i]]++
    counts[0] = 0
    const offs = new Uint16Array(16)
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1]
    const symbols = new Uint16Array(n)
    for (let i = 0; i < n; i++) if (lengths[i]) symbols[offs[lengths[i]]++] = i
    return { counts, symbols }
}

class BitReader {
    pos = 0
    bit = 0
    constructor(private readonly src: Uint8Array) {}
    bits(n: number): number {
        let v = 0
        for (let i = 0; i < n; i++) {
            if (this.pos >= this.src.length) throw new Error("Inflate: unexpected end of data")
            v |= ((this.src[this.pos] >> this.bit) & 1) << i
            if (++this.bit === 8) { this.bit = 0; this.pos++ }
        }
        return v
    }
    align(): void { if (this.bit) { this.bit = 0; this.pos++ } }
    decode(h: Huffman): number {
        let code = 0, first = 0, index = 0
        for (let len = 1; len < 16; len++) {
            code |= this.bits(1)
            const count = h.counts[len]
            if (code - count < first) return h.symbols[index + (code - first)]
            index += count
            first += count
            first <<= 1
            code <<= 1
        }
        throw new Error("Inflate: bad Huffman code")
    }
}

let FIXED_LIT: Huffman | null = null
let FIXED_DIST: Huffman | null = null
function fixedTables(): [Huffman, Huffman] {
    if (!FIXED_LIT || !FIXED_DIST) {
        const l = new Uint8Array(288)
        for (let i = 0; i < 144; i++) l[i] = 8
        for (let i = 144; i < 256; i++) l[i] = 9
        for (let i = 256; i < 280; i++) l[i] = 7
        for (let i = 280; i < 288; i++) l[i] = 8
        FIXED_LIT = buildHuffman(l, 288)
        const d = new Uint8Array(30).fill(5)
        FIXED_DIST = buildHuffman(d, 30)
    }
    return [FIXED_LIT, FIXED_DIST]
}

export function inflate(src: Uint8Array, expectedSize?: number): Uint8Array {
    let out = new Uint8Array(expectedSize && expectedSize > 0 ? expectedSize : Math.max(256, src.length * 4))
    let n = 0
    const ensure = (extra: number) => {
        if (n + extra <= out.length) return
        const grown = new Uint8Array(Math.max(out.length * 2, n + extra))
        grown.set(out.subarray(0, n))
        out = grown
    }
    const r = new BitReader(src)
    let last = 0
    while (!last) {
        last = r.bits(1)
        const type = r.bits(2)
        if (type === 0) {
            r.align()
            const len = u16(src, r.pos)
            r.pos += 4
            ensure(len)
            out.set(src.subarray(r.pos, r.pos + len), n)
            n += len
            r.pos += len
            continue
        }
        let lit: Huffman, dist: Huffman
        if (type === 1) {
            [lit, dist] = fixedTables()
        } else if (type === 2) {
            const hlit = r.bits(5) + 257
            const hdist = r.bits(5) + 1
            const hclen = r.bits(4) + 4
            const cl = new Uint8Array(19)
            for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = r.bits(3)
            const clh = buildHuffman(cl, 19)
            const lengths = new Uint8Array(hlit + hdist)
            for (let i = 0; i < hlit + hdist;) {
                const sym = r.decode(clh)
                if (sym < 16) lengths[i++] = sym
                else if (sym === 16) { const prev = lengths[i - 1]; const rep = 3 + r.bits(2); for (let k = 0; k < rep; k++) lengths[i++] = prev }
                else if (sym === 17) { const rep = 3 + r.bits(3); for (let k = 0; k < rep; k++) lengths[i++] = 0 }
                else { const rep = 11 + r.bits(7); for (let k = 0; k < rep; k++) lengths[i++] = 0 }
            }
            lit = buildHuffman(lengths.subarray(0, hlit), hlit)
            dist = buildHuffman(lengths.subarray(hlit), hdist)
        } else {
            throw new Error("Inflate: invalid block type")
        }
        for (;;) {
            const sym = r.decode(lit)
            if (sym < 256) { ensure(1); out[n++] = sym; continue }
            if (sym === 256) break
            const li = sym - 257
            const len = LEN_BASE[li] + r.bits(LEN_EXTRA[li])
            const di = r.decode(dist)
            const d = DIST_BASE[di] + r.bits(DIST_EXTRA[di])
            ensure(len)
            for (let k = 0; k < len; k++) { out[n] = out[n - d]; n++ }
        }
    }
    return out.subarray(0, n)
}
