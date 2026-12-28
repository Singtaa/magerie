// The stills encode, run back to back until a finish reports no file (#970).
// A Timeline still is a two-frame H.264 the App encodes twice (colour + matte,
// app/useTimelineStills.ts). On Windows the sink writer's default mode lost
// both frames in about 1 in 1100 finishes (Finalize: 0xC00D4A44,
// MF_E_SINK_NO_SAMPLES_PROCESSED), on an idle machine too, so one suite run
// almost never shows it. This loop is the instrument that does: it is an
// opt-in local check, since a useful count takes minutes.
//   MAGERIE_STILL_ENCODE_LOOP=<pairs> .\test.ps1 -Filter still-encode-loop
// 7500 pairs (15000 finishes) take about 3 min on the Windows box: 7-18 fails
// on main, 0 with the drain before Finalize (2 runs).

import { test, expect, describe, skip, settle, optIn } from "./framework"
import { STILL_BAKE_FPS, STILL_BAKE_FRAMES } from "../src/video"

const PAIRS = Number(magerie.getenv?.("MAGERIE_STILL_ENCODE_LOOP") ?? "") || 0
// The stills tests' picture size (timeline-stills-depth): above the writers' 48 floor.
const W = 64
const H = 48

interface Tally { landed: number; colourFails: number; matteFails: number; refused: number }

/** One still, the way the App encodes it: a colour and a matte export fed by split appends. */
function encodeStill(dir: string, tex: string, n: number, t: Tally): Promise<void> {
    const stem = magerie.fs.join(dir, `still-${n}`)
    const colourId = magerie.video.createFrameExport(`${stem}.mp4`, W, H, STILL_BAKE_FPS)
    const matteId = colourId ? magerie.video.createFrameExport(`${stem}-matte.mp4`, W, H, STILL_BAKE_FPS) : ""
    let ok = !!colourId && !!matteId
    for (let i = 0; ok && i < STILL_BAKE_FRAMES; i++) ok = magerie.video.appendFrameExportSplit(colourId, matteId, tex)
    if (!ok) {
        if (colourId) magerie.video.cancelFrameExport(colourId)
        if (matteId) magerie.video.cancelFrameExport(matteId)
        t.refused++
        return Promise.resolve()
    }
    return new Promise(resolve => {
        let left = 2
        const finished = (path: string, fails: "colourFails" | "matteFails") => {
            if (!path) t[fails]++
            else magerie.fs.delete(path)
            if (--left === 0) { t.landed++; resolve() }
        }
        magerie.video.finishFrameExport(colourId, p => finished(p, "colourFails"))
        magerie.video.finishFrameExport(matteId, p => finished(p, "matteFails"))
    })
}

describe("the stills encode, back to back (#970, opt-in)", () => {
    test("every finish of a run of stills writes its file", { timeout: 30000 + PAIRS * 100 }, async () => {
        if (!PAIRS) return skip(optIn("MAGERIE_STILL_ENCODE_LOOP", "a number of stills (7500 for a useful count)"))
        const dir = magerie.fs.join(magerie.fs.tempDir, `still-encode-loop-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const px = new Uint8Array(W * H * 4)
        for (let i = 0; i < px.length; i += 4) { px[i + 1] = 255; px[i + 3] = 255 }
        const tex = magerie.gpu!.createTextureFromRGBA(px, W, H)
        const t: Tally = { landed: 0, colourFails: 0, matteFails: 0, refused: 0 }
        try {
            for (let n = 0; n < PAIRS; n++) {
                let done = false
                encodeStill(dir, tex, n, t).then(() => { done = true })
                await settle(`still ${n}'s two finishes`, () => done, { budgetMs: 20000 })
            }
        } finally {
            magerie.gpu!.releaseTexture(tex)
            magerie.fs.delete(dir)
        }
        console.log(`[still-encode-loop] ${t.landed} of ${PAIRS} stills finished: colour fails ${t.colourFails}, matte fails ${t.matteFails}, refused ${t.refused}`)
        // Liveness first: every still was encoded and both its finishes came back.
        expect(t.refused).toBe(0)
        expect(t.landed).toBe(PAIRS)
        expect({ colour: t.colourFails, matte: t.matteFails }).toEqual({ colour: 0, matte: 0 })
    })
})
