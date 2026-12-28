// Masked timelapse patches (docs/archive/design/timelapse-segments-design.md, "Masked
// patches"): a patch may hold only the pixels that changed since the
// recording's previous frame, with a mask PNG saying which. Replay places
// exactly those, so every frame is the one the whole patch gives.
//
// Pinned here with hand-built logs:
//  - a masked log replays byte for byte as its whole-patch twin, frame by
//    frame: pixels changed to opaque, to partial alpha and to transparent,
//    pixels kept under a patch, overlapping patches, a patch that changes
//    nothing; and the same once its events are sealed into segments;
//  - the mask decides: a changed pixel left out of it keeps the old pixel,
//    there and nowhere else;
//  - the PNG round trip through replay on every premultiplied RGBA8 value;
//  - a v3 manifest and v2/v1 blobs (what older builds wrote) replay as the
//    v4 manifest of the same events; serializeTimelapse writes v4 and keeps
//    each event's encoding and bytes;
//  - an unknown encoding is refused at load, and a malformed masked payload
//    fails its frame, without a crash.

import { describe, test, expect } from "./framework"
import {
    buildPatchTwins, encodePatchPng, maskedPayload, readInlineTimelapse, writeTimelapseBlob, writeTimelapseManifest,
    KIND_BASE, PATCH_MASKED, PATCH_PNG,
} from "./test-helpers"
import type { PatchTwins, TimelapseLog } from "./test-helpers"

const W = 16
const H = 8

const OPAQUE_A = [200, 40, 10, 255]
const OPAQUE_B = [10, 220, 120, 255]
const PARTIAL_A = [60, 30, 90, 128]
const PARTIAL_B = [20, 64, 33, 77]
const CLEAR = [0, 0, 0, 0]

function basePixels(): Uint8Array {
    const out = new Uint8Array(W * H * 4)
    const kinds = [OPAQUE_A, PARTIAL_A, CLEAR, OPAQUE_B]
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) out.set(kinds[(x + y * 3) % 4], (y * W + x) * 4)
    }
    return out
}

/** A step over `rect` of `frame`: pixels kept, or changed to opaque, partial
 *  alpha or transparent, by position. `frame` moves to the step's result. */
function step(frame: Uint8Array, x: number, y: number, w: number, h: number, seed: number) {
    const after = new Uint8Array(w * h * 4)
    for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
            const f = ((y + j) * W + x + i) * 4
            const k = (i * 5 + j * 3 + seed) % 5
            const px = k === 1 ? [250, 250, 0, 255]
                : k === 2 ? PARTIAL_B
                : k === 3 ? CLEAR
                : Array.from(frame.subarray(f, f + 4))
            after.set(px, (j * w + i) * 4)
            frame.set(px, f)
        }
    }
    return { x, y, w, h, after }
}

/** Base, two overlapping steps, and a step that changes nothing. */
function twins(): PatchTwins {
    const base = basePixels()
    const frame = base.slice()
    const steps = [step(frame, 2, 1, 8, 5, 0), step(frame, 6, 3, 8, 5, 2)]
    const still = new Uint8Array(4 * 3 * 4)
    for (let j = 0; j < 3; j++) still.set(frame.subarray(((4 + j) * W + 1) * 4, ((4 + j) * W + 5) * 4), j * 16)
    steps.push({ x: 1, y: 4, w: 4, h: 3, after: still })
    return buildPatchTwins(base, W, H, steps)
}

/** Every frame of a log, read back. */
function replay(bytes: Uint8Array, w = W, h = H): Uint8Array[] {
    const handle = magerie.canvas!.create(w, h)!
    try {
        if (!handle.loadTimelapse(bytes)) throw new Error("the log did not load")
        const out: Uint8Array[] = []
        for (let k = 0; k < handle.timelapseFrameCount(); k++) {
            const tex = handle.renderTimelapseFrame(k)
            if (!tex) throw new Error(`frame ${k} did not render`)
            const rb = magerie.gpu!.readbackTexture(tex)
            if (!rb) throw new Error(`frame ${k} readback failed`)
            out.push(rb.data.slice())
        }
        return out
    } finally {
        handle.release()
    }
}

/** The pixels at which two frames differ. */
function diffPixels(a: Uint8Array, b: Uint8Array): number[] {
    const out: number[] = []
    for (let p = 0; p < a.length; p += 4) {
        if (a[p] !== b[p] || a[p + 1] !== b[p + 1] || a[p + 2] !== b[p + 2] || a[p + 3] !== b[p + 3]) out.push(p / 4)
    }
    return out
}

function expectSameFrames(actual: Uint8Array[], expected: Uint8Array[]): void {
    expect(actual.length).toBe(expected.length)
    for (let k = 0; k < expected.length; k++) {
        const diff = diffPixels(actual[k], expected[k])
        if (diff.length) throw new Error(`frame ${k}: ${diff.length} pixels differ, first at ${diff[0] % W},${Math.floor(diff[0] / W)}`)
    }
}

describe("timelapse masked patches: replay", () => {
    test("a masked log replays as its whole-patch twin, frame by frame", () => {
        const t = twins()
        // Liveness: the steps change opaque, partial and transparent pixels,
        // keep others, and the last changes nothing.
        expect(t.steps[0].changed).toBeGreaterThan(0)
        expect(t.steps[0].changed).toBeLessThan(8 * 5)
        expect(t.steps[1].changed).toBeGreaterThan(0)
        expect(t.steps[2].changed).toBe(0)
        expect(t.masked.events.slice(1).every(e => e.encoding === PATCH_MASKED)).toBe(true)
        const full = replay(writeTimelapseManifest(t.full))
        expect(full.length).toBe(4)
        expect(diffPixels(full[0], full[1]).length).toBeGreaterThan(0)
        expectSameFrames(replay(writeTimelapseManifest(t.masked)), full)
    })

    test("sealed into segments, a masked log still replays as its twin", () => {
        const t = twins()
        const full = replay(writeTimelapseManifest(t.full))
        magerie.canvas!.setTimelapseSegmentBytes(64)   // every event seals
        const handle = magerie.canvas!.create(W, H)!
        try {
            expect(handle.loadTimelapse(writeTimelapseManifest(t.masked))).toBe(true)
            handle.finishTimelapseWrites()
            expect(handle.timelapseStorage().segments).toBeGreaterThan(1)
            const frames: Uint8Array[] = []
            for (let k = 0; k < handle.timelapseFrameCount(); k++) {
                frames.push(magerie.gpu!.readbackTexture(handle.renderTimelapseFrame(k))!.data.slice())
            }
            expectSameFrames(frames, full)
        } finally {
            handle.release()
            magerie.canvas!.setTimelapseSegmentBytes(null)
        }
    })

    test("the mask decides: a changed pixel left out keeps the old pixel, only there", () => {
        const t = twins()
        const s = t.steps[0]
        let p = -1
        for (let i = 0; i < s.mask.length / 4; i++) if (s.mask[i * 4 + 3] === 255) { p = i; break }
        expect(p).toBeGreaterThanOrEqual(0)
        const patch = s.patch.slice()
        const mask = s.mask.slice()
        patch.fill(0, p * 4, p * 4 + 4)
        mask.fill(0, p * 4, p * 4 + 4)
        const broken: TimelapseLog = {
            stale: false,
            events: t.masked.events.map((e, i) => i === 1
                ? { ...e, bytes: maskedPayload(encodePatchPng(patch, e.w, e.h), encodePatchPng(mask, e.w, e.h)) }
                : e),
        }
        const good = replay(writeTimelapseManifest(t.masked))
        const bad = replay(writeTimelapseManifest(broken))
        const e = t.masked.events[1]
        const at = (e.y + Math.floor(p / e.w)) * W + e.x + (p % e.w)
        expect(diffPixels(bad[1], good[1])).toEqual([at])
        expect(Array.from(bad[1].subarray(at * 4, at * 4 + 4))).toEqual(Array.from(good[0].subarray(at * 4, at * 4 + 4)))
    })

    test("the PNG round trip through replay on every premultiplied value", () => {
        // x = the value, y = alpha: r, g and b each run every value <= alpha.
        const N = 256
        const rgba = new Uint8Array(N * N * 4)
        for (let a = 0; a < N; a++) {
            for (let x = 0; x < N; x++) {
                rgba.set([Math.min(x, a), Math.min(255 - x, a), Math.min((x * 7) & 255, a), a], (a * N + x) * 4)
            }
        }
        const log: TimelapseLog = {
            stale: false,
            events: [{ kind: KIND_BASE, encoding: PATCH_PNG, x: 0, y: 0, w: N, h: N, canvasW: N, canvasH: N, timeMs: 0, bytes: encodePatchPng(rgba, N, N) }],
        }
        const [frame] = replay(writeTimelapseManifest(log), N, N)
        const diff = diffPixels(frame, rgba)
        const first = diff.length ? `first (value ${diff[0] % N}, alpha ${Math.floor(diff[0] / N)}): ${Array.from(frame.subarray(diff[0] * 4, diff[0] * 4 + 4))} for ${Array.from(rgba.subarray(diff[0] * 4, diff[0] * 4 + 4))}` : ""
        if (diff.length) throw new Error(`${diff.length} of ${N * N} pixels changed: ${first}`)
    })
})

describe("timelapse masked patches: formats", () => {
    test("v3 manifests and v2/v1 blobs replay as the v4 manifest of the same events", () => {
        const { full } = twins()
        const v4 = replay(writeTimelapseManifest(full))
        expectSameFrames(replay(writeTimelapseManifest(full, 3)), v4)
        expectSameFrames(replay(writeTimelapseBlob(full, 2)), v4)
        expectSameFrames(replay(writeTimelapseBlob(full, 1)), v4)
    })

    test("serializeTimelapse writes v4 and keeps each event's encoding and bytes", () => {
        const { masked } = twins()
        const handle = magerie.canvas!.create(W, H)!
        try {
            expect(handle.loadTimelapse(writeTimelapseManifest(masked))).toBe(true)
            const out = handle.serializeTimelapse()!
            expect(new DataView(out.buffer, out.byteOffset).getUint32(4, true)).toBe(4)
            const log = readInlineTimelapse(out)!
            expect(log.events.map(e => e.encoding)).toEqual(masked.events.map(e => e.encoding))
            log.events.forEach((e, i) => expect(Array.from(e.bytes)).toEqual(Array.from(masked.events[i].bytes)))
        } finally {
            handle.release()
        }
    })

    test("an unknown encoding is refused, a malformed masked payload fails its frame", () => {
        const { masked } = twins()
        const handle = magerie.canvas!.create(W, H)!
        try {
            const unknown = { ...masked, events: masked.events.map((e, i) => i === 1 ? { ...e, encoding: 3 } : e) }
            expect(handle.loadTimelapse(writeTimelapseManifest(unknown))).toBe(false)
            expect(handle.timelapseFrameCount()).toBe(0)

            // A patch length past the payload's end.
            const short = { ...masked, events: masked.events.map((e, i) => i === 1 ? { ...e, bytes: new Uint8Array([255, 255, 0, 0, 1, 2, 3]) } : e) }
            expect(handle.loadTimelapse(writeTimelapseManifest(short))).toBe(true)
            expect(handle.renderTimelapseFrame(0).length).toBeGreaterThan(0)
            expect(handle.renderTimelapseFrame(1)).toBe("")
        } finally {
            handle.release()
        }
    })
})
