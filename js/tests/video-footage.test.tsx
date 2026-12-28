// Demo FOOTAGE for the Handbook "video" clip, made in Magerie.
//
// Gated behind MAGERIE_FOOTAGE so it is a no-op in the normal suite:
//
//   mkdir -p build/video-footage
//   MAGERIE_FOOTAGE=1 ./test.sh --filter "video footage"
//
// The video clip edits two clips on a timeline, and the fixtures in
// js/tests/fixtures/video are 64x36 and 2 s - unit-test assets nobody would
// watch. Third-party footage is out (ownership matters for a published clip),
// so the footage is procedural motion rendered by Magerie's own generator
// kernels - the Noise node's dispatch (runNoiseGPU) drifting over time, through
// the Gradient Map kernel - and encoded by the same native frame writer the
// Image to Video node's bake uses (magerie.video.createFrameExport). It is
// what "Image to Video: bake a Time-driven image graph into a clip" makes.
//
// Deterministic: every frame is a pure function of its index (no clock, no
// rng), so two runs write the same frames.

import { describe, test, expect } from "./framework"
import { runNoiseGPU } from "../src/nodes"
import { createGPUContext } from "../src/pipeline"
import { FOOTAGE, footagePath } from "./video/footage"
import type { FootageSpec } from "./video/footage"

const FOOTAGE_ON = magerie.getenv?.("MAGERIE_FOOTAGE") === "1"

/** Render one frame of `spec` at time `t` seconds. Returns a texture id the
 *  caller releases. */
function renderFrame(spec: FootageSpec, t: number): string {
    const gpu = createGPUContext()
    if (!gpu) throw new Error("video footage: no GPU")
    const noise = runNoiseGPU(gpu, {
        ...spec.noise,
        offsetX: spec.drift.x * t,
        offsetY: spec.drift.y * t,
    }, spec.width, spec.height)
    if (!noise) throw new Error(`video footage: noise failed at t=${t}`)
    const out = gpu.applyGradientMap(noise, spec.stops)
    gpu.releaseTexture(noise)
    if (!out) throw new Error(`video footage: gradient map failed at t=${t}`)
    return out
}

function encode(spec: FootageSpec, path: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const id = magerie.video.createFrameExport(path, spec.width, spec.height, spec.fps)
        if (!id) { reject(new Error(`video footage: createFrameExport failed for ${path}`)); return }
        const frames = Math.round(spec.seconds * spec.fps)
        for (let i = 0; i < frames; i++) {
            const tex = renderFrame(spec, i / spec.fps)
            const ok = magerie.video.appendFrameExport(id, tex)
            magerie.gpu!.releaseTexture(tex)
            if (!ok) {
                magerie.video.cancelFrameExport(id)
                reject(new Error(`video footage: appendFrameExport failed at frame ${i} of ${path}`))
                return
            }
        }
        magerie.video.finishFrameExport(id, out => (out ? resolve(out) : reject(new Error(`video footage: finish failed for ${path}`))))
    })
}

// Registered ONLY when asked for, like the recorder: an opt-in tool, not a
// capability-gated suite.
if (FOOTAGE_ON) describe("video footage", () => {
    test("renders the demo footage", { timeout: 600_000 }, async () => {
        for (const spec of FOOTAGE) {
            const out = await encode(spec, footagePath(spec.name))
            expect(magerie.fs?.exists(out)).toBe(true)
        }
    })
})
