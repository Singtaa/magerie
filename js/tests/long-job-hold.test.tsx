// The long-job hold (src/core/power/LongJob.h, #941): an export, a Render, a
// proxy or an add-on download keeps the machine out of idle sleep for exactly
// its duration. Each test runs a real job and reads the hold before, during
// and after it: taken while the job runs, gone once it finishes, is
// cancelled or fails.
//
// Counts are read against the count before the job, so a hold another suite
// left behind cannot pass or fail a release here. The platform half (the
// assertion `pmset -g assertions` lists on macOS) is the product check in
// #941.

import { describeIf, test, expect, settle, skip, repoPath, missing } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"
import { TEST_PORTS } from "./ports"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._longJobHoldForTests === "function" && !!magerie.video

const W = 64
const H = 36
const FPS = 8
const FRAMES = 8   // 1 s

const hold = () => magerie._longJobHoldForTests()

function outPath(name: string, ext = "mp4"): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-long-job-941")
    magerie.fs.mkdir(dir, true)
    return magerie.fs.join(dir, `${name}-${Date.now()}.${ext}`)
}

/** Held by this job alone on top of `before`, and the platform hold is on. */
function expectHeldOver(before: ReturnType<typeof hold>): void {
    const now = hold()
    expect(now.jobs).toBe(before.jobs + 1)
    expect(now.held).toBe(true)
}

/** This job's share is gone: back to `before`, and the platform hold is off unless another job still holds it. */
function expectReleasedTo(before: ReturnType<typeof hold>): void {
    const now = hold()
    expect(now.jobs).toBe(before.jobs)
    expect(now.held).toBe(before.jobs > 0)
}

function tinyDescriptor(path: string, duration = FRAMES / FPS, speed = 1): string {
    return JSON.stringify({
        schemaVersion: 2, width: W, height: H, fps: FPS, duration,
        tracks: [{ clips: [{ sourceRef: { path, guid: "g941" }, timelineStart: 0, duration, sourceIn: 0, speed }] }],
    })
}

const SETTINGS = JSON.stringify({ container: "mp4", codec: "h264", quality: "low", bitrateKbps: 0 })

describeIf(hooksPresent, "long-job hold: a frame export (the Render and every bake) holds from Create until it ends", () => {
    test("held from Create through the encode drain; released when Finish's onDone fires", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const tex = magerie.gpu.createTextureFromRGBA(solidFrame(W, H, [0, 120, 200]), W, H)
        try {
            const before = hold()
            const path = outPath("finish")
            const id = magerie.video.createFrameExport(path, W, H, FPS)
            expect(id.length > 0).toBe(true)
            expectHeldOver(before)
            for (let i = 0; i < FRAMES; i++) expect(magerie.video.appendFrameExport(id, tex)).toBe(true)
            let written: string | undefined
            magerie.video.finishFrameExport(id, (p) => { written = p })
            // The writer finalizes on a worker; the job is not over until onDone.
            expectHeldOver(before)
            await settle("the frame export's onDone", () => written !== undefined, { budgetMs: 20000 })
            expect(written).toBe(path)
            expectReleasedTo(before)
        } finally {
            magerie.gpu.releaseTexture(tex)
        }
    })

    test("released at Cancel, which has no onDone", async () => {
        const before = hold()
        const id = magerie.video.createFrameExport(outPath("cancel"), W, H, FPS)
        expect(id.length > 0).toBe(true)
        expectHeldOver(before)
        magerie.video.cancelFrameExport(id)
        expectReleasedTo(before)
    })

    test("released when a failed writer's Finish reports nothing", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const tex = magerie.gpu.createTextureFromRGBA(solidFrame(W, H, [200, 40, 0]), W, H)
        try {
            const before = hold()
            const id = magerie.video.createFrameExport(outPath("fail"), W, H, FPS)
            expect(id.length > 0).toBe(true)
            expect(magerie.video.appendFrameExport(id, tex)).toBe(true)
            if (!magerie.video._failFrameExportForTests(id)) {
                magerie.video.cancelFrameExport(id)
                return skip(missing("writer-fail"))
            }
            expectHeldOver(before)
            let written: string | undefined
            magerie.video.finishFrameExport(id, (p) => { written = p })
            await settle("the failed export's onDone", () => written !== undefined, { budgetMs: 20000 })
            expect(written).toBe("")
            expectReleasedTo(before)
        } finally {
            magerie.gpu.releaseTexture(tex)
        }
    })

    test("two open exports (a color and a matte stream) share one platform hold", async () => {
        const before = hold()
        const color = magerie.video.createFrameExport(outPath("color"), W, H, FPS)
        const matte = magerie.video.createFrameExport(outPath("matte"), W, H, FPS)
        expect(color.length > 0 && matte.length > 0).toBe(true)
        const both = hold()
        expect(both.jobs).toBe(before.jobs + 2)
        expect(both.held).toBe(true)
        expect(both.begins).toBe(before.begins + (before.jobs > 0 ? 0 : 1))
        magerie.video.cancelFrameExport(color)
        const one = hold()
        expect(one.jobs).toBe(before.jobs + 1)
        expect(one.held).toBe(true)
        expect(one.ends).toBe(before.ends)
        magerie.video.cancelFrameExport(matte)
        expectReleasedTo(before)
    })
})

describeIf(hooksPresent, "long-job hold: a composition export (Video Exporter) holds until its onDone", () => {
    async function runExport(desc: string, path: string, during: (jobId: number) => void): Promise<{ written: string; error: string }> {
        let result: { written: string; error: string } | undefined
        const jobId = magerie.video.exportComposition(desc, SETTINGS, path, () => {},
            (w: string, e?: string) => { result = { written: w, error: e ?? "" } })
        during(jobId)
        await settle("the export's onDone", () => result !== undefined, { budgetMs: 20000 })
        return result!
    }

    test("held while it encodes; released when it finishes", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const src = await writeTestVideo(outPath("src-a"), solidFrame(W, H, [0, 200, 0]), { width: W, height: H, fps: FPS, frames: FRAMES })
        const before = hold()
        const path = outPath("export")
        const { written, error } = await runExport(tinyDescriptor(src), path, (jobId) => {
            expect(jobId > 0).toBe(true)
            expectHeldOver(before)
        })
        expect(error).toBe("")
        expect(written).toBe(path)
        expectReleasedTo(before)
    })

    test("released after a cancel unwinds", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const src = await writeTestVideo(outPath("src-c"), solidFrame(W, H, [0, 0, 200]), { width: W, height: H, fps: FPS, frames: FRAMES })
        const before = hold()
        // The 1 s source over a 120 s timeline, so the encode is still running at the cancel.
        const { written, error } = await runExport(tinyDescriptor(src, 120, 1 / 120), outPath("cancelled"), (jobId) => {
            expect(jobId > 0).toBe(true)
            expectHeldOver(before)
            magerie.video.cancelExport(jobId)
        })
        expect(written).toBe("")
        expect(error).toBe("")
        expectReleasedTo(before)
    })

    test("released after a failure (a missing source)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const before = hold()
        const absent = magerie.fs.join(magerie.fs.tempDir, "magerie-long-job-941-does-not-exist.mp4")
        // The job starts and fails on its own thread, so it holds until then.
        const { written, error } = await runExport(tinyDescriptor(absent), outPath("missing"), (jobId) => {
            expect(jobId > 0).toBe(true)
            expectHeldOver(before)
        })
        expect(written).toBe("")
        expect(error.length > 0).toBe(true)
        expectReleasedTo(before)
    })
})

describeIf(hooksPresent, "long-job hold: Make proxy holds until its onDone", () => {
    function startProxy(onDone: (p: string) => void): number {
        // A fresh cache, so the transcode runs instead of finding a proxy.
        magerie.video.setProxyCacheDir(magerie.fs.join(magerie.fs.tempDir, `magerie-long-job-941-proxy-${Date.now()}`))
        return magerie.video.createProxy(repoPath("js/tests/fixtures/video/tiny.mp4"), 240, () => {}, onDone)
    }

    test("held while it transcodes; released when it finishes", async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        const before = hold()
        let result: string | undefined
        const jobId = startProxy((p) => { result = p })
        expect(jobId > 0).toBe(true)
        expectHeldOver(before)
        await settle("the proxy's onDone", () => result !== undefined, { budgetMs: 15000 })
        expect(result!.length > 0).toBe(true)
        expectReleasedTo(before)
    })

    test("released after a cancel unwinds", async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        const before = hold()
        let result: string | undefined
        const jobId = startProxy((p) => { result = p })
        expect(jobId > 0).toBe(true)
        expectHeldOver(before)
        magerie.video.cancelProxy(jobId)
        // A 2 s clip can finish before the cancel lands; either way onDone ends the job.
        await settle("the cancelled proxy's onDone", () => result !== undefined, { budgetMs: 15000 })
        expectReleasedTo(before)
    })
})

describeIf(hooksPresent && !!magerie.http && !!magerie.mcp, "long-job hold: a download (an add-on install) holds until onComplete", () => {
    const PORT = TEST_PORTS.longJobHold
    const url = (path: string) => `http://127.0.0.1:${PORT}${path}`

    function download(path: string): { done: () => boolean; result: () => { ok: boolean } | undefined } {
        let result: { ok: boolean } | undefined
        magerie.http.download({ url: url(path), destPath: outPath("download", "bin"), timeoutSeconds: 5 },
            { onComplete: (r) => { result = r } })
        return { done: () => result !== undefined, result: () => result }
    }

    test("held while it streams; released after onComplete, when it lands and when it is refused", async () => {
        const body = "m".repeat(256 * 1024)
        expect(magerie.mcp.startServer(PORT, () => ({ status: 200, contentType: "application/octet-stream", body }))).toBe(true)
        try {
            const before = hold()
            const dl = download("/model.bin")
            expectHeldOver(before)
            await settle("the download's onComplete", dl.done, { budgetMs: 10000 })
            expect(dl.result()!.ok).toBe(true)
            expectReleasedTo(before)
        } finally {
            magerie.mcp.stopServer()
        }
        // Nothing listens now: the connection is refused.
        const before = hold()
        const dl = download("/gone.bin")
        expectHeldOver(before)
        await settle("the refused download's onComplete", dl.done, { budgetMs: 10000 })
        expect(dl.result()!.ok).toBe(false)
        expectReleasedTo(before)
    })
})
