// A frame export whose writer stalls fails cleanly, and the UI never waits on
// it (#845 W1).
//
// An append into a full queue used to wait for the writer with no bound, on
// the main thread. An encoder stuck inside a write never fails, so nothing
// ended the wait: the whole UI held for as long as the writer did, and Cancel,
// which runs on that same thread, could not get in. Now a bake asks
// frameExportRoom before each frame (waitForFrameExportRoom) and yields while
// the writer is behind, and a writer that takes no frame from its full queue
// for the stall limit fails the export.
//
// `_stallFrameExportWritersForTests` makes writers slow or stuck inside a
// write; `_setFrameExportStallLimitForTests` shortens the 10 s limit.

import { skip, describe, test, expect, wallSleep, missing } from "./framework"
import { waitForFrameExportRoom } from "../src/app"

const EW = 64
const EH = 48
const EFPS = 8
/** The engine's queue (kFrameExportMaxQueued) plus the frame the writer holds. */
const FILL = 9
/** "At once" on a loaded box. */
const AT_ONCE_MS = 1000

let seq = 0
function uniquePath(dir: string, label: string): string {
    // Unique per process AND per call: concurrent suites share the temp dir (#697).
    seq++
    return magerie.fs.join(dir, `${label}-${Date.now()}-${Math.floor(Math.random() * 1e9)}-${seq}.mp4`)
}

/** The writer's temp file (CreateFrameExport's tmp + rename). */
const partOf = (path: string) => `${path}.part.mp4`

async function gone(path: string, withinMs: number): Promise<boolean> {
    const start = Date.now()
    while (magerie.fs.exists(path) && Date.now() - start < withinMs) await wallSleep(20)
    return !magerie.fs.exists(path)
}

/** Ticks a timer while `work` runs: the longest gap between two ticks is how
 *  long the JS thread (the UI) was held. */
async function heldWhile<T>(work: () => Promise<T>): Promise<{ value: T; worstGapMs: number; ticks: number }> {
    let ticking = true, ticks = 0, worst = 0, last = Date.now()
    const tick = () => {
        const now = Date.now()
        worst = Math.max(worst, now - last)
        last = now
        ticks++
        if (ticking) setTimeout(tick, 10)
    }
    setTimeout(tick, 10)
    const value = await work()
    ticking = false
    worst = Math.max(worst, Date.now() - last)
    return { value, worstGapMs: worst, ticks }
}

interface Rig { dir: string; texId: string }

function rig(): Rig | null {
    if (!magerie.gpu) return null
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-export-stall-845")
    magerie.fs.mkdir(dir, true)
    const rgba = new Uint8Array(EW * EH * 4)
    for (let i = 0; i < EW * EH; i++) { rgba[i * 4 + 1] = 180; rgba[i * 4 + 3] = 255 }
    return { dir, texId: magerie.gpu.createTextureFromRGBA(rgba, EW, EH) }
}

function unrig(r: Rig, paths: string[]): void {
    magerie.video._stallFrameExportWritersForTests(0)
    magerie.video._setFrameExportStallLimitForTests(0)
    magerie.gpu?.releaseTexture(r.texId)
    for (const p of paths) for (const f of [p, partOf(p)]) { try { magerie.fs.delete(f) } catch { /* temp sweep */ } }
}

/** Appends FILL frames the way a bake does, so the stuck writer holds one and
 *  its queue is full. The count, for the liveness gate. */
async function fill(exportId: string, texId: string): Promise<number> {
    let appended = 0
    for (let i = 0; i < FILL; i++) {
        if (await waitForFrameExportRoom([exportId]) !== "room") break
        if (!magerie.video.appendFrameExport(exportId, texId)) break
        appended++
    }
    return appended
}

describe("Frame export with a stalled writer (#845)", () => {
    test("a stuck writer fails the export at the stall limit while the UI runs, and Cancel does not wait for it", async () => {
        const r = rig()
        if (!r) return skip(missing("gpu"))
        const path = uniquePath(r.dir, "stuck")
        try {
            if (!magerie.video._setFrameExportStallLimitForTests(1500) || !magerie.video._stallFrameExportWritersForTests(-1)) {
                return skip(missing("writer-stall"))
            }
            const exportId = magerie.video.createFrameExport(path, EW, EH, EFPS)
            expect(`open: ${exportId ? "ok" : "createFrameExport FAILED"}`).toBe("open: ok")

            // Liveness: the queue really is full behind a writer that took a frame.
            expect(`filled: ${await fill(exportId, r.texId)}`).toBe(`filled: ${FILL}`)
            expect(`room after the fill: ${magerie.video.frameExportRoom(exportId)}`).toBe("room after the fill: full")

            const t0 = Date.now()
            const held = await heldWhile(() => waitForFrameExportRoom([exportId]))
            const waited = Date.now() - t0
            expect(`wait ended: ${held.value}`).toBe("wait ended: stopped")
            // It waited out the limit (the writer was behind all along) ...
            expect(`waited the limit: ${waited >= 1200 ? "yes" : `NO, ${waited}ms`}`).toBe("waited the limit: yes")
            // ... with the JS thread free throughout: a main-thread wait would
            // show one gap as long as the limit.
            expect(`UI held at most: ${held.worstGapMs < 500 ? "briefly" : `${held.worstGapMs}ms`} (${held.ticks > 20 ? "ticking" : `${held.ticks} TICKS`})`)
                .toBe("UI held at most: briefly (ticking)")

            let t = Date.now()
            const appended = magerie.video.appendFrameExport(exportId, r.texId)
            let ms = Date.now() - t
            expect(`append after the stall: ${appended ? "ACCEPTED" : "refused"} ${ms < AT_ONCE_MS ? "at once" : `after ${ms}ms`}`)
                .toBe("append after the stall: refused at once")

            // The bake's failure path: Cancel. The writer is still stuck; the
            // old Cancel waited 2 s for it.
            t = Date.now()
            magerie.video.cancelFrameExport(exportId)
            ms = Date.now() - t
            expect(`cancel: ${ms < AT_ONCE_MS ? "at once" : `after ${ms}ms`}`).toBe("cancel: at once")

            // Once the writer comes back it throws the temp file away.
            magerie.video._stallFrameExportWritersForTests(0)
            expect(`temp file: ${await gone(partOf(path), 5000) ? "deleted" : "LEFT BEHIND"}`).toBe("temp file: deleted")
            expect(`output: ${magerie.fs.exists(path) ? "PRESENT" : "absent"}`).toBe("output: absent")
        } finally {
            unrig(r, [path])
        }
    })

    test("an append into a full queue waits at most the stall limit, and Finish reports the failure without waiting", async () => {
        const r = rig()
        if (!r) return skip(missing("gpu"))
        const path = uniquePath(r.dir, "finish")
        try {
            if (!magerie.video._setFrameExportStallLimitForTests(1000) || !magerie.video._stallFrameExportWritersForTests(-1)) {
                return skip(missing("writer-stall"))
            }
            const exportId = magerie.video.createFrameExport(path, EW, EH, EFPS)
            expect(`open: ${exportId ? "ok" : "createFrameExport FAILED"}`).toBe("open: ok")
            expect(`filled: ${await fill(exportId, r.texId)}`).toBe(`filled: ${FILL}`)
            expect(`room after the fill: ${magerie.video.frameExportRoom(exportId)}`).toBe("room after the fill: full")

            // A caller that does not ask for room first: the append waits for
            // the writer, and the stall limit ends it.
            const t0 = Date.now()
            const appended = magerie.video.appendFrameExport(exportId, r.texId)
            const ms = Date.now() - t0
            expect(`append into the full queue: ${appended ? "ACCEPTED" : "refused"}`).toBe("append into the full queue: refused")
            expect(`it waited: ${ms >= 800 && ms < 3000 ? "the limit" : `${ms}ms`}`).toBe("it waited: the limit")
            expect(`room: ${magerie.video.frameExportRoom(exportId)}`).toBe("room: failed")

            // Finish on the stalled export answers without the writer.
            let done: string | undefined
            const t1 = Date.now()
            magerie.video.finishFrameExport(exportId, (p) => { done = p })
            while (done === undefined && Date.now() - t1 < 5000) await wallSleep(10)
            const finishMs = Date.now() - t1
            expect(`finish: ${done === undefined ? "NEVER CALLED BACK" : done === "" ? "failed" : `WROTE ${done}`} ${finishMs < AT_ONCE_MS ? "at once" : `after ${finishMs}ms`}`)
                .toBe("finish: failed at once")

            // The writer comes back to an export that has failed: nothing is
            // published, and the temp file goes.
            magerie.video._stallFrameExportWritersForTests(0)
            expect(`temp file: ${await gone(partOf(path), 5000) ? "deleted" : "LEFT BEHIND"}`).toBe("temp file: deleted")
            expect(`output: ${magerie.fs.exists(path) ? "PRESENT" : "absent"}`).toBe("output: absent")
        } finally {
            unrig(r, [path])
        }
    })

    test("a slow writer that keeps taking frames is never failed as stalled", async () => {
        const r = rig()
        if (!r) return skip(missing("gpu"))
        const path = uniquePath(r.dir, "slow")
        const FRAMES = 24
        try {
            // Each write takes 150 ms; the limit is well above one write but
            // far below the whole bake.
            if (!magerie.video._setFrameExportStallLimitForTests(600) || !magerie.video._stallFrameExportWritersForTests(150)) {
                return skip(missing("writer-slow"))
            }
            const exportId = magerie.video.createFrameExport(path, EW, EH, EFPS)
            expect(`open: ${exportId ? "ok" : "createFrameExport FAILED"}`).toBe("open: ok")
            let appended = 0, fullSeen = 0
            for (let i = 0; i < FRAMES; i++) {
                if (magerie.video.frameExportRoom(exportId) === "full") fullSeen++
                if (await waitForFrameExportRoom([exportId]) !== "room") break
                if (!magerie.video.appendFrameExport(exportId, r.texId)) break
                appended++
            }
            // Liveness: the writer really was behind, so the bake waited on it.
            expect(`writer behind: ${fullSeen > 0 ? "yes" : "NEVER"}`).toBe("writer behind: yes")
            expect(`appended: ${appended}/${FRAMES}`).toBe(`appended: ${FRAMES}/${FRAMES}`)

            magerie.video._stallFrameExportWritersForTests(0)
            let done: string | undefined
            magerie.video.finishFrameExport(exportId, (p) => { done = p })
            const t0 = Date.now()
            while (done === undefined && Date.now() - t0 < 10000) await wallSleep(16)
            expect(`finish: ${done ? "written" : done === "" ? "FAILED" : "NEVER CALLED BACK"}`).toBe("finish: written")
        } finally {
            unrig(r, [path])
        }
    })
})
