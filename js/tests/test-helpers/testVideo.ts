// Test clips via the frame exporter (audit H5). Throws at the refusing step;
// the local copies returned "" and failed later, elsewhere.

import { settle } from "../framework"

export interface TestVideoOptions {
    width: number
    height: number
    fps: number
    frames: number
}

export function solidFrame(width: number, height: number, rgb: readonly [number, number, number]): Uint8Array {
    const rgba = new Uint8Array(width * height * 4)
    for (let i = 0; i < width * height; i++) {
        rgba[i * 4] = rgb[0]; rgba[i * 4 + 1] = rgb[1]; rgba[i * 4 + 2] = rgb[2]; rgba[i * 4 + 3] = 255
    }
    return rgba
}

/** `frames` samples of `rgba`; resolves to the written path. */
export async function writeTestVideo(path: string, rgba: Uint8Array, o: TestVideoOptions): Promise<string> {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("writeTestVideo: no GPU")
    const texId = gpu.createTextureFromRGBA(rgba, o.width, o.height)
    try {
        return await encodeFrames(path, o, () => texId, 20000)
    } finally {
        gpu.releaseTexture(texId)
    }
}

/** Frame i is `frameAt(i)`, a texture this releases once appended; resolves
 *  to the written path. */
export async function writeTestVideoFrames(path: string, o: TestVideoOptions, frameAt: (i: number) => string): Promise<string> {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("writeTestVideoFrames: no GPU")
    return encodeFrames(path, o, i => frameAt(i), 60000, id => gpu.releaseTexture(id))
}

async function encodeFrames(
    path: string, o: TestVideoOptions, frameAt: (i: number) => string, budgetMs: number, done?: (texId: string) => void,
): Promise<string> {
    const exportId = magerie.video.createFrameExport(path, o.width, o.height, o.fps)
    if (!exportId) throw new Error(`writeTestVideo: createFrameExport refused ${path}`)
    for (let i = 0; i < o.frames; i++) {
        const texId = frameAt(i)
        const ok = magerie.video.appendFrameExport(exportId, texId)
        done?.(texId)
        if (!ok) {
            magerie.video.cancelFrameExport(exportId)
            throw new Error(`writeTestVideo: appendFrameExport refused frame ${i} of ${path}`)
        }
    }
    let written: string | undefined
    magerie.video.finishFrameExport(exportId, p => { written = p })
    await settle(`the encode of ${path}`, () => written !== undefined, { budgetMs })
    if (!written) throw new Error(`writeTestVideo: finishFrameExport wrote nothing for ${path}`)
    return written
}

/** The first AAC track's format, from its mp4a sample entry (no decode); null: none. */
export function mp4AudioFormat(path: string): { channels: number; sampleRate: number } | null {
    const r = magerie.fs.readFileBuffer(path)
    if (!r.ok) throw new Error(`mp4AudioFormat: ${r.error.message}`)
    const b = new Uint8Array(r.value)
    for (let i = 4; i + 30 <= b.length; i++) {
        if (b[i] !== 0x6d || b[i + 1] !== 0x70 || b[i + 2] !== 0x34 || b[i + 3] !== 0x61) continue   // "mp4a"
        // After the type: reserved 6, data ref 2, reserved 8, channels 2, sample size 2, 4 more, rate 16.16.
        const e = i + 4
        return { channels: (b[e + 16] << 8) | b[e + 17], sampleRate: (b[e + 24] << 8) | b[e + 25] }
    }
    return null
}

interface Mp4Box { type: string; start: number; end: number }

/** The boxes in [from, to) of an mp4's bytes, each with its 8-byte header. */
function mp4Boxes(v: DataView, from: number, to: number): Mp4Box[] {
    const boxes: Mp4Box[] = []
    for (let at = from; at + 8 <= to;) {
        const type = String.fromCharCode(v.getUint8(at + 4), v.getUint8(at + 5), v.getUint8(at + 6), v.getUint8(at + 7))
        const size32 = v.getUint32(at)
        const size = size32 === 1 ? Number(v.getBigUint64(at + 8)) : size32 === 0 ? to - at : size32
        if (size < 8) throw new Error(`mp4Boxes: ${type} at ${at} has size ${size}`)
        boxes.push({ type, start: at, end: at + size })
        at += size
    }
    return boxes
}

function mp4Child(v: DataView, parent: Mp4Box, ...path: string[]): Mp4Box | undefined {
    let box: Mp4Box | undefined = parent
    for (const type of path) box = box && mp4Boxes(v, box.start + 8, box.end).find(b => b.type === type)
    return box
}

function mp4Movie(path: string): { v: DataView; moov: Mp4Box; trak: Mp4Box } {
    const r = magerie.fs.readFileBuffer(path)
    if (!r.ok) throw new Error(`mp4Movie: ${r.error.message}`)
    const v = new DataView(r.value)
    const moov = mp4Boxes(v, 0, v.byteLength).find(b => b.type === "moov")
    const trak = moov && mp4Child(v, moov, "trak")
    if (!moov || !trak) throw new Error(`mp4Movie: no track in ${path}`)
    return { v, moov, trak }
}

/** How many frames the first track of an mp4 holds (its stsz count, no decode). */
export function mp4FrameCount(path: string): number {
    const { v, trak } = mp4Movie(path)
    const stsz = mp4Child(v, trak, "mdia", "minf", "stbl", "stsz")
    if (!stsz) throw new Error(`mp4FrameCount: no stsz in ${path}`)
    return v.getUint32(stsz.start + 16)
}

/** Rewrites a silent test clip in place so its picture starts `sec` after the
 *  file does: an empty edit before the track's own, what ffmpeg writes for a
 *  cut that starts between two frames (#1514). */
export function delayPictureStart(path: string, sec: number): void {
    const { v, moov, trak } = mp4Movie(path)
    const mvhd = mp4Child(v, moov, "mvhd")!
    const tkhd = mp4Child(v, trak, "tkhd")!
    const elst = mp4Child(v, trak, "edts", "elst")
    if (moov.end !== v.byteLength) throw new Error("delayPictureStart: moov is not last, so the frame offsets would move")
    if (v.getUint8(mvhd.start + 8) || v.getUint8(tkhd.start + 8)) throw new Error("delayPictureStart: 64-bit headers")
    if (elst && (v.getUint8(elst.start + 8) || v.getUint32(elst.start + 12) !== 1)) throw new Error("delayPictureStart: not one plain edit")
    const lead = Math.round(sec * v.getUint32(mvhd.start + 20))
    const shown = v.getUint32(tkhd.start + 28)
    const mediaStart = elst ? v.getInt32(elst.start + 20) : 0
    v.setUint32(mvhd.start + 24, v.getUint32(mvhd.start + 24) + lead)
    v.setUint32(tkhd.start + 28, shown + lead)

    const edts = new DataView(new ArrayBuffer(48))
    const words = [48, 0x65647473, 40, 0x656c7374, 0, 2, lead, -1, 0x10000, shown, mediaStart, 0x10000]   // edts > elst, two edits
    words.forEach((w, i) => edts.setInt32(i * 4, w))
    const old = mp4Child(v, trak, "edts") ?? { start: tkhd.end, end: tkhd.end }
    const grown = 48 - (old.end - old.start)
    v.setUint32(moov.start, moov.end - moov.start + grown)
    v.setUint32(trak.start, trak.end - trak.start + grown)
    const src = new Uint8Array(v.buffer as ArrayBuffer)
    const out = new Uint8Array(src.length + grown)
    out.set(src.subarray(0, old.start))
    out.set(new Uint8Array(edts.buffer), old.start)
    out.set(src.subarray(old.end), old.start + 48)
    const w = magerie.fs.writeFileBuffer(path, out.buffer)
    if (!w.ok) throw new Error(`delayPictureStart: ${w.error.message}`)
}
