// The input histogram lands on a later frame (#1308). The synchronous
// gpu.computeHistogram after each Levels-family run waited for ALL the GPU
// work queued ahead of it, on the main thread. engine.histograms (the pipeline handle's requestHistogram, not
// gpu.*, which a JavaScript node's code reaches) queues the pass and calls
// back from a later App::Update. Pinned:
//
// - no wait on Windows: publishing a Levels input histogram behind a slow
//   GPU job returns long before that job finishes (the synchronous read,
//   timed beside it, waits for most of it). On the Mac the wait is kept on
//   purpose and pinned too: without it macOS clocks the GPU down and a drag
//   loses frames (measured beside the wait, MetalRenderer+Histogram.mm);
// - the bins that land are gpu.computeHistogram's, byte for byte;
// - latest wins: a newer request for a key supersedes the older, whose
//   callback never runs, and a cancelled one never runs;
// - at most one pass per key in flight: requests made while it runs wait,
//   unencoded, and only the newest of them is encoded (a drag asks faster
//   than the GPU answers; the rest would be GPU work nobody sees). On the
//   Mac each pass is done when Begin returns, so each request supersedes it
//   at once and is encoded, as the synchronous read was;
// - a result for a texture released while its pass was in flight never
//   calls back (the pass reads what the GPU still holds, safely);
// - a fed filter's readout (the store) never shows a replaced or released
//   input's bins;
// - a frame's landings reach the readouts in one notification, not one per
//   result (a drag lands a few per frame, each a redraw).

import { describeIf, test, expect, settle } from "./framework"
import { newEngine, SLOW_JOB_SIZE, queueSlowJob, calibrateSlowJob } from "./test-helpers"
import { createGPUContext, isGPUAvailable, PlaybackStore } from "../src/pipeline"
import { publishInputHistogram } from "../src/pipeline/nativePipelineHelpers"
import { getNodeRegistry } from "../src/nodes"

type GPU = NonNullable<ReturnType<typeof createGPUContext>>
const W = 64
const H = 64

/** Varied colour and alpha, so the bins spread and transparent pixels are
 *  skipped where alpha is 0. `shift` makes a second, different picture. */
function patternBytes(shift = 0): Uint8Array {
    const out = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const a = (x + y) % 7 === 0 ? 0 : 96 + ((x * y + shift) % 160)
            // Premultiplied: colour never above alpha.
            out[i] = Math.min(a, (x * 4 + shift) & 255)
            out[i + 1] = Math.min(a, (y * 4) & 255)
            out[i + 2] = Math.min(a, ((x + y) * 2 + shift) & 255)
            out[i + 3] = a
        }
    }
    return out
}

function sameBins(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): boolean {
    if (!a || !b || a.length !== 256 || b.length !== 256) return false
    for (let i = 0; i < 256; i++) if (a[i] !== b[i]) return false
    return true
}

/** A frame for TickHistograms (App::Update). */
async function frames(n: number): Promise<void> {
    let left = n
    await settle(`${n} frames`, () => --left <= 0, { pump: "frames" })
}

describeIf(isGPUAvailable(), "the input histogram lands on a later frame (#1308)", () => {
    test("publishing a Levels input histogram returns before the slow GPU job ahead of it finishes on Windows, and waits for it on the Mac", { timeout: 60000 }, async () => {
        const gpu = createGPUContext()!
        const big = gpu.createBlankTexture(SLOW_JOB_SIZE, SLOW_JOB_SIZE, 0, 0, 0, 1)
        const input = gpu.createTextureFromRGBA(patternBytes(0), W, H)
        const engine = newEngine([], [])
        // The engine's seam (its batch delivery), on a Levels wired to input.
        // Timed here, not as a whole run: Metal's ApplyLevels still waits for
        // the GPU (#272), and that wait would hide this one.
        const registry = getNodeRegistry()
        const nodeMap = new Map([["lv1", { type: "levels" }]])
        const connections = new Map([["lv1", [{ id: "w1", fromNodeId: "s1", fromPortId: "s1-out-image", toNodeId: "lv1", toPortId: "lv1-in-image" }]]])
        const output = { portId: "out-image", textureId: input, valueJson: "", byteSize: W * H * 4 }
        let landed: number[] | null | undefined
        const publish = () => publishInputHistogram("lv1", nodeMap, (t) => registry.get(t), connections, engine.histograms,
            () => output, (_n, bins) => { landed = bins })
        try {
            const want = gpu.computeHistogram(input, 0)
            const cal = calibrateSlowJob(gpu, big)
            const sync: number[] = []
            const published: number[] = []
            for (let k = 0; k < 3; k++) {
                // The read the engine made before: it waits for the job.
                let slow = queueSlowJob(gpu, big, cal.iterations)
                let t0 = Date.now()
                gpu.computeHistogram(input, 0)
                sync.push(Date.now() - t0)
                gpu.releaseTexture(slow)
                slow = queueSlowJob(gpu, big, cal.iterations)
                landed = undefined
                t0 = Date.now()
                publish()
                published.push(Date.now() - t0)
                await settle("the published bins land", () => landed !== undefined, { pump: "frames", budgetMs: 10000 })
                gpu.releaseTexture(slow)
                expect(sameBins(landed, want)).toBe(true)
            }
            console.log(`[input-histogram-async] slow job ${cal.ms} ms; the synchronous read took ${sync.join(", ")} ms behind it, publishing ${published.join(", ")} ms`)
            // Liveness: behind this job a read that waits takes most of it.
            expect(Math.min(...sync)).toBeGreaterThanOrEqual(cal.ms / 2)
            if (magerie.platform === "macos") {
                // Metal's BeginHistogram keeps the wait (the GPU's clock,
                // #1308): publishing waits as the synchronous read does.
                expect(Math.min(...published)).toBeGreaterThanOrEqual(cal.ms / 2)
            } else {
                // A wait costs about the whole job; none costs a small part.
                expect(Math.max(...published)).toBeLessThan(cal.ms / 4)
            }
        } finally {
            engine.dispose()
            gpu.releaseTexture(input)
            gpu.releaseTexture(big)
        }
    })

    test("the bins that land are gpu.computeHistogram's, byte for byte", async () => {
        const gpu = createGPUContext()!
        const engine = newEngine([], [])
        const ids = [gpu.createTextureFromRGBA(patternBytes(0), W, H), gpu.createTextureFromRGBA(patternBytes(37), W, H)]
        try {
            for (const id of ids) {
                const want = gpu.computeHistogram(id, 0)
                // Liveness: the bins spread over more than a few values.
                expect((want ?? []).filter(v => v > 0).length).toBeGreaterThan(20)
                let got: number[] | null | undefined
                engine.histograms.request("k", id, (bins) => { got = bins })
                await settle("the bins land", () => got !== undefined, { pump: "frames" })
                expect(sameBins(got, want)).toBe(true)
            }
        } finally {
            for (const id of ids) gpu.releaseTexture(id)
            engine.dispose()
        }
    })

    test("a newer request for a key supersedes the older; a cancelled one never calls back", async () => {
        const gpu = createGPUContext()!
        const engine = newEngine([], [])
        const a = gpu.createTextureFromRGBA(patternBytes(0), W, H)
        const b = gpu.createTextureFromRGBA(patternBytes(37), W, H)
        try {
            const wantB = gpu.computeHistogram(b, 0)
            // Liveness: the two pictures' bins differ.
            expect(sameBins(gpu.computeHistogram(a, 0), wantB)).toBe(false)
            const calls: string[] = []
            let gotB: number[] | null | undefined
            engine.histograms.request("node", a, () => calls.push("a"))
            engine.histograms.request("node", b, (bins) => { calls.push("b"); gotB = bins })
            engine.histograms.request("gone", a, () => calls.push("cancelled"))
            engine.histograms.cancel("gone")
            await settle("b's bins land", () => gotB !== undefined, { pump: "frames" })
            await frames(4)
            expect(calls).toEqual(["b"])
            expect(sameBins(gotB, wantB)).toBe(true)
        } finally {
            gpu.releaseTexture(a)
            gpu.releaseTexture(b)
            engine.dispose()
        }
    })

    test("requests made while a key's pass is in flight encode only the newest of them", { timeout: 60000 }, async () => {
        const gpu = createGPUContext()!
        const big = gpu.createBlankTexture(SLOW_JOB_SIZE, SLOW_JOB_SIZE, 0, 0, 0, 1)
        const engine = newEngine([], [])
        const handle = (engine as unknown as { handle: { histogramPassesBegunForTests?: () => number } }).handle
        const ids = [0, 37, 71, 13].map(s => gpu.createTextureFromRGBA(patternBytes(s), W, H))
        try {
            if (!handle.histogramPassesBegunForTests) throw new Error("liveness: no histogramPassesBegunForTests (a --test build)")
            const wantLast = gpu.computeHistogram(ids[3], 0)
            const cal = calibrateSlowJob(gpu, big)
            const slow = queueSlowJob(gpu, big, cal.iterations)
            const before = handle.histogramPassesBegunForTests()
            const calls: number[] = []
            let got: number[] | null | undefined
            // The first is encoded behind the slow job; the next three come
            // while it is in flight.
            ids.forEach((id, i) => engine.histograms.request("k", id, (bins) => { calls.push(i); got = bins }))
            await settle("the newest lands", () => got !== undefined, { pump: "frames", budgetMs: 10000 })
            await frames(4)
            gpu.releaseTexture(slow)
            expect(calls).toEqual([3])
            expect(sameBins(got, wantLast)).toBe(true)
            // Windows: the first and the newest; the two between were never
            // encoded. Mac: each pass is done before the next request (its
            // Begin waits), so none is held and each is encoded at once.
            expect(handle.histogramPassesBegunForTests() - before).toBe(magerie.platform === "macos" ? 4 : 2)
        } finally {
            for (const id of ids) gpu.releaseTexture(id)
            gpu.releaseTexture(big)
            engine.dispose()
        }
    })

    test("a texture released while its pass is in flight never calls back", { timeout: 60000 }, async () => {
        const gpu = createGPUContext()!
        const big = gpu.createBlankTexture(SLOW_JOB_SIZE, SLOW_JOB_SIZE, 0, 0, 0, 1)
        const engine = newEngine([], [])
        const kept = gpu.createTextureFromRGBA(patternBytes(0), W, H)
        try {
            const want = gpu.computeHistogram(kept, 0)
            const cal = calibrateSlowJob(gpu, big)
            const slow = queueSlowJob(gpu, big, cal.iterations)
            const doomed = gpu.createTextureFromRGBA(patternBytes(37), W, H)
            const calls: string[] = []
            let gotKept: number[] | null | undefined
            engine.histograms.request("doomed", doomed, () => calls.push("doomed"))
            engine.histograms.request("kept", kept, (bins) => { calls.push("kept"); gotKept = bins })
            // Released at once, its pass still behind the slow job; the
            // allocator pressed so a freed texture would be reused.
            gpu.releaseTexture(doomed)
            const churn = Array.from({ length: 8 }, () => gpu.createTextureFromRGBA(new Uint8Array(W * H * 4), W, H))
            // Liveness: the kept request, queued behind the same job, lands.
            await settle("the kept texture's bins land", () => gotKept !== undefined, { pump: "frames", budgetMs: 10000 })
            await frames(4)
            for (const id of churn) gpu.releaseTexture(id)
            gpu.releaseTexture(slow)
            expect(calls).toEqual(["kept"])
            expect(sameBins(gotKept, want)).toBe(true)
        } finally {
            gpu.releaseTexture(kept)
            gpu.releaseTexture(big)
            engine.dispose()
        }
    })

    test("a fed filter's readout never shows a replaced or released input's bins", async () => {
        const gpu = createGPUContext()!
        const engine = newEngine([], [])
        const store = new PlaybackStore()
        store.setHistogramRequester(engine.histograms)
        // The store owns what it is handed: the wanted bins are read first.
        const a = gpu.createTextureFromRGBA(patternBytes(0), W, H)
        const b = gpu.createTextureFromRGBA(patternBytes(37), W, H)
        const c = gpu.createTextureFromRGBA(patternBytes(71), W, H)
        const wantA = gpu.computeHistogram(a, 0)
        const wantB = gpu.computeHistogram(b, 0)
        const wantC = gpu.computeHistogram(c, 0)
        const shown: Array<number[] | undefined> = []
        const unsub = store.subscribeInputHistograms(() => shown.push(store.getFedHistogram("lv")))
        try {
            // Replaced before its bins landed: only the second shows.
            store.setFedInput("lv", a)
            store.setFedInput("lv", b)
            await settle("b's bins show", () => sameBins(store.getFedHistogram("lv"), wantB), { pump: "frames" })
            await frames(4)
            expect(shown.some(s => sameBins(s, wantA)), "a's bins never showed").toBe(false)
            // Released (the input went away) before its bins landed: the
            // readout clears and stays clear.
            store.setFedInput("lv", c)
            store.setFedInput("lv", undefined)
            // Liveness: a request on another key, made after, lands.
            const probe = gpu.createTextureFromRGBA(patternBytes(0), W, H)
            let probed: number[] | null | undefined
            engine.histograms.request("probe", probe, (bins) => { probed = bins })
            await settle("the probe lands", () => probed !== undefined, { pump: "frames" })
            await frames(4)
            gpu.releaseTexture(probe)
            expect(store.getFedHistogram("lv")).toBe(undefined)
            expect(shown.some(s => sameBins(s, wantC)), "c's bins never showed").toBe(false)
        } finally {
            unsub()
            engine.dispose()
        }
    })

    test("a frame's landings reach the readouts in one notification", async () => {
        const gpu = createGPUContext()!
        const engine = newEngine([], [])
        const store = new PlaybackStore()
        store.setHistogramRequester(engine.histograms)
        const ids = ["a", "b", "c"]
        const wants = ids.map((_, i) => {
            const t = gpu.createTextureFromRGBA(patternBytes(i * 37), W, H)
            const want = gpu.computeHistogram(t, 0)
            gpu.releaseTexture(t)
            return want
        })
        let notified = 0
        const unsub = store.subscribeInputHistograms(() => notified++)
        try {
            // The store owns each texture it is fed.
            ids.forEach((id, i) => store.setFedInput(id, gpu.createTextureFromRGBA(patternBytes(i * 37), W, H)))
            // A synchronous read waits for the GPU work queued before it, the
            // three passes included: the next frame finds them all done.
            const probe = gpu.createTextureFromRGBA(patternBytes(0), W, H)
            gpu.computeHistogram(probe, 0)
            gpu.releaseTexture(probe)
            await settle("all three land", () => ids.every(id => store.getFedHistogram(id) !== undefined), { pump: "frames" })
            // Liveness: each readout has its own input's bins.
            ids.forEach((id, i) => expect(sameBins(store.getFedHistogram(id), wants[i])).toBe(true))
            expect(notified).toBe(1)
        } finally {
            unsub()
            for (const id of ids) store.setFedInput(id, undefined)
            engine.dispose()
        }
    })
})
