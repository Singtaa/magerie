// The lastFrame a timelapse manifest names (the log's last frame, by its
// hash) costs the main thread no tile hashing at save time. MirrorHash
// rehashed every 256-px tile a stroke's patch wrote: 0.8 ms a tile on
// Windows, 24 of a crash backup's 25 ms manifest serialize after 100 strokes
// at 4096^2 (#922 lane8f). Each capture's tiles now hash on its encode
// worker: from its own pixels where it covers a tile, else from a copy of the
// tile taken as it lands in the mirror.
//
// Pinned:
//  - the lastFrame is the replay's last frame hashed here in JS (tile
//    digests, then dims + digests): for tiles a patch covers, tiles it
//    crosses, and the canvas's short edge tiles;
//  - strokes leave no tile for the main thread to hash;
//  - two strokes on one tile, the earlier one's digest landing after the
//    later one wrote it, end on the later one's: the earlier seed is refused;
//  - a capture copies only the tile pixels it does not cover: 310 MB of
//    whole-tile copies on main per 100 captures at 4096^2 (#922 lane8j).

import { describe, test, expect, afterEach } from "./framework"
import { createNativeStrokeSession } from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import type { CanvasStrokeOpts } from "../src/magerie"

const S = 1100          // 5 x 5 hash tiles, the last row and column 76 px
const TILE = 256
const HASH_AT = 20      // the v4 header's lastFrame: 64 hex chars

const stats = () => magerie.canvas!.timelapseCaptureStats()

/** Run app frames until no capture is on its way anywhere. */
function landCaptures(): void {
    for (let i = 0; i < 4000; i++) {
        magerie.forceRender()
        if (!stats().pendingWork) return
        const t0 = Date.now()
        while (Date.now() - t0 < 1) { /* let the GPU and the encode worker move */ }
    }
    throw new Error("timelapse captures never landed")
}

const opts = (i: number): CanvasStrokeOpts => ({
    size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
})

/** A straight stroke of `radius` dabs from (x0, y0) to (x1, y1). */
function stroke(s: NativeStrokeSession, layer: string, i: number, x0: number, y0: number, x1: number, y1: number, radius: number): void {
    s.begin(layer, opts(i))
    const n = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (radius / 2)))
    for (let k = 0; k <= n; k++) s.dab(x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n, radius, 1, 0)
    s.commit()
}

/** The recorder's frame hash, in JS: SHA-256 over w, h (u32 LE) and each
 *  tile's lowercase hex SHA-256, tiles in row order. */
function frameHash(rgba: Uint8Array, w: number, h: number): string {
    let digests = ""
    for (let y0 = 0; y0 < h; y0 += TILE) {
        for (let x0 = 0; x0 < w; x0 += TILE) {
            const tw = Math.min(TILE, w - x0), th = Math.min(TILE, h - y0)
            const tile = new Uint8Array(tw * th * 4)
            for (let y = 0; y < th; y++) {
                const at = ((y0 + y) * w + x0) * 4
                tile.set(rgba.subarray(at, at + tw * 4), y * tw * 4)
            }
            digests += magerie.crypto.sha256(tile)
        }
    }
    const bytes = new Uint8Array(8 + digests.length)
    const v = new DataView(bytes.buffer)
    v.setUint32(0, w, true)
    v.setUint32(4, h, true)
    for (let i = 0; i < digests.length; i++) bytes[8 + i] = digests.charCodeAt(i)
    return magerie.crypto.sha256(bytes)
}

function lastFrameOf(manifest: Uint8Array): string {
    const s = String.fromCharCode(...manifest.subarray(HASH_AT, HASH_AT + 64))
    return /^[0-9a-f]{64}$/.test(s) ? s : ""
}

function replayedLastFrame(s: NativeStrokeSession): Uint8Array {
    const tex = s.renderTimelapseFrame(s.timelapseFrameCount() - 1)
    return new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data)
}

describe("timelapse tile hashes off the main thread (#922 lane8f)", () => {
    const sessions: NativeStrokeSession[] = []
    afterEach(() => {
        for (const s of sessions.splice(0)) s.release()
    })

    /** A recording session past its Base, with the counters zeroed. */
    function recording(): { s: NativeStrokeSession; layer: string } {
        const s = createNativeStrokeSession(S, S)!
        sessions.push(s)
        const layer = s.addLayer()
        s.startTimelapseRecording()
        landCaptures()
        magerie.canvas!.resetTimelapseCaptureStats()
        return { s, layer }
    }

    /** Covered, crossed and short edge tiles, each stroke landing alone. */
    function paintMix(s: NativeStrokeSession, layer: string): void {
        stroke(s, layer, 1, 40, 40, 90, 70, 6)            // inside tile 0,0
        landCaptures()
        stroke(s, layer, 2, 230, 230, 290, 290, 8)        // across four tiles
        landCaptures()
        stroke(s, layer, 3, 700, 700, 1090, 1090, 40)     // covers the corner tiles, the 76-px ones too
        landCaptures()
        stroke(s, layer, 4, 100, 1085, 500, 1095, 10)     // along the bottom edge
        landCaptures()
    }

    test("the manifest's lastFrame is the replay's last frame, hashed in JS", () => {
        const { s, layer } = recording()
        paintMix(s, layer)
        const named = lastFrameOf(s.serializeTimelapse()!)
        expect({ frames: s.timelapseFrameCount(), named: named.length }).toEqual({ frames: 5, named: 64 })
        expect(named).toBe(frameHash(replayedLastFrame(s), S, S))
    })

    test("strokes leave no tile for the main thread to hash", () => {
        const { s, layer } = recording()
        paintMix(s, layer)
        const named = lastFrameOf(s.serializeTimelapse()!)
        // Liveness: the save named a last frame, so it hashed one.
        expect({ named: named.length, mainTileHashes: stats().mainTileHashes }).toEqual({ named: 64, mainTileHashes: 0 })
    })

    test("a capture copies only the tile pixels its patch does not cover", () => {
        const { s, layer } = recording()
        stroke(s, layer, 7, 230, 230, 290, 290, 8)        // crosses four whole tiles, covers none
        landCaptures()
        const st = stats()
        // What the copies leave out, in pixels: the patch's area (about the
        // stroke's 76 px square, give or take the capture's margin).
        const left = (st.tileCopies * TILE * TILE * 4 - st.tileCopyBytes) / 4
        expect({ copies: st.tileCopies, patchSized: left >= 60 * 60 && left <= 160 * 160 })
            .toEqual({ copies: 4, patchSized: true })
        expect(lastFrameOf(s.serializeTimelapse()!)).toBe(frameHash(replayedLastFrame(s), S, S))
    })

    test("two strokes on one tile in flight together end on the later one's digest", () => {
        const { s, layer } = recording()
        // A long encode, then a small stroke on a tile it covers, committed
        // at once: the second lands in the mirror before the first's digests.
        stroke(s, layer, 5, 60, 60, 1040, 1040, 20)
        stroke(s, layer, 6, 560, 560, 600, 580, 6)
        landCaptures()
        const named = lastFrameOf(s.serializeTimelapse()!)
        const st = stats()
        expect({ refused: st.refusedTileSeeds > 0, mainTileHashes: st.mainTileHashes }).toEqual({ refused: true, mainTileHashes: 0 })
        expect(named).toBe(frameHash(replayedLastFrame(s), S, S))
    })
})
