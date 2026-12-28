// A frame export whose writer died mid-bake fails cleanly (#698).
//
// Field crash, twice under load: AppendFrameExport trapped inside
// CVPixelBufferPoolCreatePixelBuffer. The Mac path borrowed the pool from the
// writer's adaptor unretained and never looked at the writer's status, so once
// the encoder failed underneath an open export the next append used a pool
// AVFoundation had already torn down. A user whose export writer fails must get
// a failed export, not a dead app.
//
// `_failFrameExportForTests` ends the writer the way a failure does and keeps
// the exportId live, so the next Append / Finish meets the dead writer.

import { skip, describe, test, expect, wallSleep, missing } from "./framework"

const EW = 64
const EH = 48
const EFPS = 8
/** A dead writer should be refused at once. The old path could spin on
 *  readyForMoreMediaData for 10 s before failing; the margin is for a loaded box. */
const REFUSED_AT_ONCE_MS = 1000

async function finish(exportId: string): Promise<string | undefined> {
    let done: string | undefined
    magerie.video.finishFrameExport(exportId, (p) => { done = p })
    const start = Date.now()
    while (done === undefined && Date.now() - start < 10000) await wallSleep(16)
    return done
}

let seq = 0
function uniquePath(dir: string, label: string): string {
    // Unique per process AND per call: concurrent suites share the temp dir (#697).
    seq++
    return magerie.fs.join(dir, `${label}-${Date.now()}-${Math.floor(Math.random() * 1e9)}-${seq}.mp4`)
}

describe("Frame export survives its writer dying mid-bake (#698)", () => {
    test("append and finish on a dead writer fail at once, and the next export still works", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-export-writer-698")
        magerie.fs.mkdir(dir, true)
        const rgba = new Uint8Array(EW * EH * 4)
        for (let i = 0; i < EW * EH; i++) { rgba[i * 4] = 200; rgba[i * 4 + 3] = 255 }
        const texId = magerie.gpu.createTextureFromRGBA(rgba, EW, EH)
        const deadPath = uniquePath(dir, "dead")
        const livePath = uniquePath(dir, "live")
        try {
            const exportId = magerie.video.createFrameExport(deadPath, EW, EH, EFPS)
            expect(`open: ${exportId ? "ok" : "createFrameExport FAILED"}`).toBe("open: ok")
            // Liveness: the writer takes frames before it dies.
            expect(`first frame: ${magerie.video.appendFrameExport(exportId, texId) ? "appended" : "REFUSED"}`)
                .toBe("first frame: appended")

            if (!magerie.video._failFrameExportForTests(exportId)) {
                magerie.video.cancelFrameExport(exportId)
                return skip(missing("writer-end-under-export"))
            }

            let t0 = Date.now()
            const appended = magerie.video.appendFrameExport(exportId, texId)
            let ms = Date.now() - t0
            expect(`append on dead writer: ${appended ? "ACCEPTED" : "refused"} ${ms < REFUSED_AT_ONCE_MS ? "at once" : `after ${ms}ms`}`)
                .toBe("append on dead writer: refused at once")

            t0 = Date.now()
            const split = magerie.video.appendFrameExportSplit(exportId, exportId, texId)
            ms = Date.now() - t0
            expect(`split append on dead writer: ${split ? "ACCEPTED" : "refused"} ${ms < REFUSED_AT_ONCE_MS ? "at once" : `after ${ms}ms`}`)
                .toBe("split append on dead writer: refused at once")

            const deadOut = await finish(exportId)
            expect(`dead finish: ${deadOut === undefined ? "NEVER CALLED BACK" : deadOut === "" ? "failed" : `WROTE ${deadOut}`}`)
                .toBe("dead finish: failed")
            expect(`dead output on disk: ${magerie.fs.exists(deadPath) ? "PRESENT" : "absent"}`).toBe("dead output on disk: absent")

            // The engine is not wedged: a fresh export bakes normally.
            const liveId = magerie.video.createFrameExport(livePath, EW, EH, EFPS)
            let frames = 0
            if (liveId) {
                for (let i = 0; i < EFPS; i++) if (magerie.video.appendFrameExport(liveId, texId)) frames++
            }
            const liveOut = liveId ? await finish(liveId) : ""
            expect(`next export: ${frames}/${EFPS} frames, ${liveOut ? "written" : "NOT WRITTEN"}`)
                .toBe(`next export: ${EFPS}/${EFPS} frames, written`)
        } finally {
            magerie.gpu.releaseTexture(texId)
            for (const p of [deadPath, livePath]) { try { magerie.fs.delete(p) } catch { /* temp sweep */ } }
        }
    })
})
