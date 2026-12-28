// The timelapse log's byte formats, for tests (the reference layout is the
// format comment in src/core/canvas/CanvasRecorder.cpp): hand-built logs,
// and the older formats a new build only reads, made from what
// serializeTimelapse writes now (a v4 manifest with every payload inline).

export const TLRC_MAGIC = 0x434C5254

/** The event's encoding byte. */
export const PATCH_RAW = 0
export const PATCH_PNG = 1
export const PATCH_MASKED = 2

/** EventKind values. */
export const KIND_BASE = 0
export const KIND_STROKE = 1

export interface TimelapseEvent {
    kind: number
    encoding: number
    x: number
    y: number
    w: number
    h: number
    canvasW: number
    canvasH: number
    timeMs: number
    bytes: Uint8Array
}

export interface TimelapseLog {
    stale: boolean
    events: TimelapseEvent[]
}

const HASH_CHARS = 64
const SEGMENT_RECORD = 68

/** Where a manifest's parts start (v3 or v4, segments or not). */
export function timelapseManifestLayout(buf: ArrayBuffer): { version: number; events: number; segments: number; segmentsAt: number; eventsAt: number } | null {
    if (buf.byteLength < 20) return null
    const v = new DataView(buf)
    const version = v.getUint32(4, true)
    if (v.getUint32(0, true) !== TLRC_MAGIC || (version !== 3 && version !== 4)) return null
    const segments = v.getUint32(16, true)
    const segmentsAt = version === 4 ? 20 + HASH_CHARS : 20
    return { version, events: v.getUint32(12, true), segments, segmentsAt, eventsAt: segmentsAt + segments * SEGMENT_RECORD }
}

/** A manifest of `log` with every payload inline and no segment, as
 *  serializeTimelapse writes it (v4), or as a v3 build wrote it. */
export function writeTimelapseManifest(log: TimelapseLog, version: 3 | 4 = 4): Uint8Array {
    const head = version === 4 ? 20 + HASH_CHARS : 20
    const size = log.events.reduce((n, e) => n + 44 + e.bytes.byteLength, head)
    const out = new Uint8Array(size)
    const v = new DataView(out.buffer)
    v.setUint32(0, TLRC_MAGIC, true)
    v.setUint32(4, version, true)
    v.setUint32(8, log.stale ? 1 : 0, true)
    v.setUint32(12, log.events.length, true)
    v.setUint32(16, 0, true)
    let o = head
    for (const e of log.events) {
        o = writeEventHead(v, o, e)
        v.setInt32(o, -1, true)
        v.setUint32(o + 4, 0, true)
        v.setUint32(o + 8, e.bytes.byteLength, true)
        out.set(e.bytes, o + 12)
        o += 12 + e.bytes.byteLength
    }
    return out
}

/** The log of a manifest with every payload inline (v3 or v4). */
export function readInlineTimelapse(bytes: Uint8Array): TimelapseLog | null {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const layout = timelapseManifestLayout(buf)
    if (!layout || layout.segments !== 0) return null
    const v = new DataView(buf)
    const events: TimelapseEvent[] = []
    let o = layout.eventsAt
    for (let i = 0; i < layout.events; i++) {
        const length = v.getUint32(o + 40, true)
        if (v.getInt32(o + 32, true) !== -1) return null
        events.push({
            kind: v.getUint8(o),
            encoding: v.getUint8(o + 1),
            x: v.getInt32(o + 4, true),
            y: v.getInt32(o + 8, true),
            w: v.getInt32(o + 12, true),
            h: v.getInt32(o + 16, true),
            canvasW: v.getUint32(o + 20, true),
            canvasH: v.getUint32(o + 24, true),
            timeMs: v.getUint32(o + 28, true),
            bytes: new Uint8Array(buf.slice(o + 44, o + 44 + length)),
        })
        o += 44 + length
    }
    return { stale: (v.getUint32(8, true) & 1) !== 0, events }
}

/** The single blob a build before segments wrote: v2, or v1 (no times). */
export function writeTimelapseBlob(log: TimelapseLog, version: 1 | 2 = 2): Uint8Array {
    const eventHead = version === 2 ? 36 : 32
    const size = log.events.reduce((n, e) => n + eventHead + e.bytes.byteLength, 16)
    const out = new Uint8Array(size)
    const v = new DataView(out.buffer)
    v.setUint32(0, TLRC_MAGIC, true)
    v.setUint32(4, version, true)
    v.setUint32(8, log.stale ? 1 : 0, true)
    v.setUint32(12, log.events.length, true)
    let o = 16
    for (const e of log.events) {
        v.setUint8(o, e.kind)
        v.setUint8(o + 1, e.encoding)
        v.setInt32(o + 4, e.x, true)
        v.setInt32(o + 8, e.y, true)
        v.setInt32(o + 12, e.w, true)
        v.setInt32(o + 16, e.h, true)
        v.setUint32(o + 20, e.canvasW, true)
        v.setUint32(o + 24, e.canvasH, true)
        o += 28
        if (version === 2) { v.setUint32(o, e.timeMs, true); o += 4 }
        v.setUint32(o, e.bytes.byteLength, true)
        out.set(e.bytes, o + 4)
        o += 4 + e.bytes.byteLength
    }
    return out
}

/** RGBA8 premultiplied bytes as the recorder's PNG (gpu.encodeTextureToPng
 *  runs the recorder's encoder, EncodeRGBAToPng). */
export function encodePatchPng(rgba: Uint8Array, w: number, h: number): Uint8Array {
    const gpu = magerie.gpu!
    const tex = gpu.createTextureFromRGBA(rgba, w, h)
    const png = gpu.encodeTextureToPng(tex)
    gpu.releaseTexture(tex)
    if (!png) throw new Error(`PNG encode failed (${w}x${h})`)
    return png
}

export interface PatchStep {
    kind?: number
    x: number
    y: number
    w: number
    h: number
    /** The patch's pixels after the step, w x h RGBA8 premultiplied. */
    after: Uint8Array
}

export interface PatchTwins {
    /** Every step as its whole patch. */
    full: TimelapseLog
    /** Every step as the pixels that differ from the log's previous frame
     *  (raw bytes compared), transparent elsewhere, plus the mask. */
    masked: TimelapseLog
    /** Per step: the masked patch and mask pixels, and how many changed. */
    steps: { patch: Uint8Array; mask: Uint8Array; changed: number }[]
}

/** The same recording twice, from a whole-canvas Base: the reference for
 *  what masking must replay as. */
export function buildPatchTwins(base: Uint8Array, canvasW: number, canvasH: number, steps: PatchStep[]): PatchTwins {
    const frame = base.slice()
    const head = (kind: number, s: { x: number; y: number; w: number; h: number }, i: number) => ({
        kind, x: s.x, y: s.y, w: s.w, h: s.h, canvasW, canvasH, timeMs: i * 10,
    })
    const basePng = encodePatchPng(base, canvasW, canvasH)
    const whole = { x: 0, y: 0, w: canvasW, h: canvasH }
    const full: TimelapseLog = { stale: false, events: [{ ...head(KIND_BASE, whole, 0), encoding: PATCH_PNG, bytes: basePng }] }
    const masked: TimelapseLog = { stale: false, events: [{ ...head(KIND_BASE, whole, 0), encoding: PATCH_PNG, bytes: basePng }] }
    const out: PatchTwins["steps"] = []
    steps.forEach((s, n) => {
        const patch = new Uint8Array(s.w * s.h * 4)
        const mask = new Uint8Array(s.w * s.h * 4)
        let changed = 0
        for (let j = 0; j < s.h; j++) {
            for (let i = 0; i < s.w; i++) {
                const p = (j * s.w + i) * 4
                const f = ((s.y + j) * canvasW + s.x + i) * 4
                let differs = false
                for (let c = 0; c < 4; c++) if (s.after[p + c] !== frame[f + c]) differs = true
                if (!differs) continue
                changed++
                for (let c = 0; c < 4; c++) {
                    patch[p + c] = s.after[p + c]
                    frame[f + c] = s.after[p + c]
                }
                mask[p + 3] = 255
            }
        }
        const kind = s.kind ?? KIND_STROKE
        full.events.push({ ...head(kind, s, n + 1), encoding: PATCH_PNG, bytes: encodePatchPng(s.after, s.w, s.h) })
        masked.events.push({
            ...head(kind, s, n + 1), encoding: PATCH_MASKED,
            bytes: maskedPayload(encodePatchPng(patch, s.w, s.h), encodePatchPng(mask, s.w, s.h)),
        })
        out.push({ patch, mask, changed })
    })
    return { full, masked, steps: out }
}

/** A masked patch's payload: u32 patch length, the patch PNG, the mask PNG. */
export function maskedPayload(patchPng: Uint8Array, maskPng: Uint8Array): Uint8Array {
    const out = new Uint8Array(4 + patchPng.byteLength + maskPng.byteLength)
    new DataView(out.buffer).setUint32(0, patchPng.byteLength, true)
    out.set(patchPng, 4)
    out.set(maskPng, 4 + patchPng.byteLength)
    return out
}

function writeEventHead(v: DataView, o: number, e: TimelapseEvent): number {
    v.setUint8(o, e.kind)
    v.setUint8(o + 1, e.encoding)
    v.setUint16(o + 2, 0, true)
    v.setInt32(o + 4, e.x, true)
    v.setInt32(o + 8, e.y, true)
    v.setInt32(o + 12, e.w, true)
    v.setInt32(o + 16, e.h, true)
    v.setUint32(o + 20, e.canvasW, true)
    v.setUint32(o + 24, e.canvasH, true)
    v.setUint32(o + 28, e.timeMs, true)
    return o + 32
}
