// Timelapse capture-failure recovery (#534).
//
// A capture can fail (crop allocation under burst pressure). Before the fix
// the event was DROPPED silently: the log kept replaying patches computed
// against pixels that no longer matched, so from that point on the timelapse
// showed a DIFFERENT drawing than the canvas - field-reported as "everything
// turns mostly white at ~24s and diverges from the final image", after an
// agent drew hundreds of strokes synchronously (no frames between commits,
// so the recorder's per-frame drain never ran).
//
// Contract now: a failed capture flags the log, and the NEXT event is
// promoted to a full-canvas Bridge (jump-cut) that resynchronizes replay.
// The failure path is unreachable normally, so it is fault-injected via
// MAGERIE_TIMELAPSE_FAIL_NTH (see CanvasRecorder.cpp).

import { skip, describe, test, expect, missing } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

const SIZE = 128

function strokeOpts(color: { r: number; g: number; b: number; a: number }): CanvasStrokeOpts {
    return { size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color }
}

describe("timelapse capture recovery (#534)", () => {
    test("replay matches the canvas even when captures fail mid-log", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        const injecting = (magerie.getenv?.("MAGERIE_TIMELAPSE_FAIL_NTH") ?? "") !== ""

        const handle = magerie.canvas.create(SIZE, SIZE)!
        try {
            const layer = handle.addLayer()
            handle.startTimelapseRecording()

            // A run of strokes across the canvas. Under fault injection some
            // of these captures fail; the log must still end up representing
            // the real pixels rather than drifting.
            const spots = [[20, 20], [40, 40], [60, 60], [80, 80], [100, 100], [30, 90], [90, 30]]
            for (const [x, y] of spots) {
                handle.beginStroke(layer, strokeOpts({ r: 1, g: 0, b: 0, a: 1 }))
                handle.dab(x, y, 6, 1, 0)
                handle.commitStroke()
            }

            const frames = handle.timelapseFrameCount()
            expect(frames).toBeGreaterThan(0)

            // Replay the LAST frame and compare against the live canvas: the
            // whole point of the Bridge recovery is that the end of the log
            // agrees with reality even after a drop.
            const replayTex = handle.renderTimelapseFrame(frames - 1)
            expect(typeof replayTex).toBe("string")
            const replay = magerie.gpu.readbackTexture(replayTex as string)
            const live = magerie.gpu.readbackTexture(handle.compositeTextureId())
            if (!replay || !live) throw new Error("readback failed")

            // Sample the painted spots plus a blank corner.
            const probes: Array<[number, number]> = [...spots as Array<[number, number]>, [5, 120]]
            let mismatches = 0
            for (const [x, y] of probes) {
                const i = (y * SIZE + x) * 4
                const dr = Math.abs(replay.data[i] - live.data[i])
                const da = Math.abs(replay.data[i + 3] - live.data[i + 3])
                if (dr > 24 || da > 24) mismatches++
            }
            if (mismatches > 0) {
                throw new Error(`replay diverged from canvas at ${mismatches}/${probes.length} probes` +
                    (injecting ? " (with fault injection active)" : ""))
            }
        } finally {
            handle.release()
        }
    })
})
