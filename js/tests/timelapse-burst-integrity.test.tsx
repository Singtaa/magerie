// Timelapse burst integrity (#534 whiteout).
//
// Field report: an agent drew a penguin through the MCP paint tool, and at
// ~24s the timelapse turned mostly WHITE and diverged from the final image
// (which was correct). A near-blank frame mid-log means content REGRESSED:
// the replay lost pixels it had already shown.
//
// The distinguishing condition of an agent drawing is that hundreds of
// stroke commits run inside ONE main-thread call, so the recorder's
// per-frame pending-capture drain never runs between them. This drives that
// exact shape and asserts coverage is monotonic across the whole replay:
// once content is on the canvas, no later frame may drop most of it.

import { skip, describe, test, expect, missing } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

const SIZE = 128

function strokeOpts(): CanvasStrokeOpts {
    return { size: 8, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 } }
}

/** Opaque-pixel count of a texture (the "how much is drawn" signal). */
function coverage(texId: string): number {
    const px = magerie.gpu!.readbackTexture(texId)
    if (!px) throw new Error("readback failed")
    let n = 0
    for (let i = 3; i < px.data.length; i += 4) {
        if (px.data[i] > 128) n++
    }
    return n
}

describe("timelapse burst integrity (#534)", () => {
    test("replay coverage never collapses mid-log during a synchronous stroke burst", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))

        const handle = magerie.canvas.create(SIZE, SIZE)!
        try {
            const layer = handle.addLayer()
            handle.startTimelapseRecording()

            // 200 stroke commits back to back, NO frame boundary between
            // them (an agent paint call). This deliberately exceeds the
            // recorder's pending-capture cap (64) so the inline-materialize
            // backstop fires repeatedly - the agent-burst condition. Each
            // adds a distinct dab, so true coverage only ever grows.
            for (let i = 0; i < 200; i++) {
                const x = 6 + (i % 14) * 9
                const y = 6 + Math.floor(i / 14) * 9
                handle.beginStroke(layer, strokeOpts())
                handle.dab(x, y, 5, 1, 0)
                handle.commitStroke()
            }

            const frames = handle.timelapseFrameCount()
            expect(frames).toBeGreaterThan(1)

            // Walk the whole replay: coverage must never drop substantially.
            // A whiteout frame shows up as a big negative step.
            let prev = 0
            let peak = 0
            for (let f = 0; f < frames; f++) {
                const tex = handle.renderTimelapseFrame(f)
                if (typeof tex !== "string" || !tex) throw new Error(`frame ${f} did not render`)
                const cov = coverage(tex)
                peak = Math.max(peak, cov)
                // Allow tiny AA jitter, catch a collapse.
                if (peak > 200 && cov < peak * 0.5) {
                    throw new Error(`frame ${f}/${frames} collapsed: coverage ${cov} after peak ${peak} (prev ${prev})`)
                }
                prev = cov
            }

            // And the last frame must agree with the live canvas.
            const last = handle.renderTimelapseFrame(frames - 1)
            const replayCov = coverage(last as string)
            const liveCov = coverage(handle.compositeTextureId())
            if (Math.abs(replayCov - liveCov) > liveCov * 0.1) {
                throw new Error(`final replay ${replayCov} px vs live canvas ${liveCov} px`)
            }
        } finally {
            handle.release()
        }
    })
})
