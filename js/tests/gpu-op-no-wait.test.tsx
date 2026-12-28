// A compute op called from JS returns without waiting for the GPU (#272), as
// compileAndRunShader does (#503 P0-D). A wait there blocks the main thread (a
// JS executor's) on ALL the GPU work queued ahead of the op. D3D11 does not
// wait; these hold on both platforms.
//
// - no wait: an op queued behind a slow GPU job returns long before that job
//   finishes (measured against the job's own time, so a loaded box scales both);
// - ordering: a chain of ops with no read between them gives the same bytes as
//   the chain read back after every op (each op sees the one before it);
// - lifetime: releasing an op's input right after the call does not change its
//   output (the command buffer keeps the input alive until it completes).
// applyScatter joined in #1309: every Circular Splatter run waited for the
// whole queue on the Mac, 80 ms a run with a busy board.

import { describeIf, test, expect, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { SLOW_JOB_SIZE, queueSlowJob, calibrateSlowJob } from "./test-helpers"

// The shared slow job (test-helpers/slowGpuJob.ts): its calibration waits for
// the GPU's clock to settle. A take on a clocked-down GPU overstates the job
// and loosens the floor below (a wait could pass).
const SLOW_SIZE = SLOW_JOB_SIZE
const W = 64
const H = 64

function patternBytes(): Uint8Array {
    const out = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            out[i] = (x * 4) & 255
            out[i + 1] = (y * 4) & 255
            out[i + 2] = ((x + y) * 2) & 255
            out[i + 3] = 160 + ((x * y) % 96)
        }
    }
    return out
}

type GPU = NonNullable<ReturnType<typeof createGPUContext>>

const queueSlow = queueSlowJob
const calibrate = (gpu: GPU, srcId: string) => calibrateSlowJob(gpu, srcId)

// Three stamps of the input over a W x H output (the 16-float instance), so
// the chain keeps one size.
const SCATTER_INSTANCES = [
    16, 16, 0.5, 0, 1, 1, 0, 0, 0.5, 1, 1, 1, 0, 0, 0, 0,
    44, 22, 0.6, Math.PI / 5, 1, 0, 1, 0, 0.6, 1, 1, 1, 0, 0, 0, 0,
    28, 46, 0.4, 0, 0.5, 0, 0, 1, 0.4, 1, 1, 1, 0, 0, 0, 0,
]

/** applyScatter's image (the id texture released at once). */
function scatter(gpu: GPU, stampId: string): string {
    const r = gpu.applyScatter(stampId, W, H, SCATTER_INSTANCES, 0, 0, 0, 0)
    if (!r) throw new Error("applyScatter returned undefined")
    gpu.releaseTexture(r.idId)
    return r.imageId
}

const OPS: Array<[string, (gpu: GPU, id: string) => string]> = [
    ["applyColorAdjust", (gpu, id) => gpu.applyColorAdjust(id, 0.1, 1.2, 0.9, 15)],
    ["applyBlur", (gpu, id) => gpu.applyBlur(id, 3, 0)],
    // Every Circular Splatter and Scatter run (#1309).
    ["applyScatter", scatter],
]

describeIf(isGPUAvailable(), "GPU compute ops called from JS do not wait for the GPU (#272)", () => {
    for (const [name, run] of OPS) {
        test(`${name} returns before the slow job queued ahead of it finishes`, { timeout: 60000 }, () => {
            const gpu = createGPUContext()!
            const big = gpu.createBlankTexture(SLOW_SIZE, SLOW_SIZE, 0, 0, 0, 1)
            const small = gpu.createTextureFromRGBA(patternBytes(), W, H)
            try {
                const cal = calibrate(gpu, big)
                // Liveness: the job is slow enough to tell a wait from none.
                expect(cal.ms).toBeGreaterThanOrEqual(60)
                // The op's first call pays one-time costs that are not a wait
                // (10-26 ms on Windows, where D3D11 never waited): warm it.
                const warm = run(gpu, small)
                readTexture(warm)
                gpu.releaseTexture(warm)
                const times: number[] = []
                for (let k = 0; k < 3; k++) {
                    const slow = queueSlow(gpu, big, cal.iterations)
                    const t0 = Date.now()
                    const out = run(gpu, small)
                    times.push(Date.now() - t0)
                    expect(out).toBeTruthy()
                    readTexture(out)
                    gpu.releaseTexture(out)
                    gpu.releaseTexture(slow)
                }
                console.log(`[gpu-op-no-wait] ${name}: slow job ${cal.ms} ms (${cal.iterations} iterations); the op returned in ${times.join(", ")} ms`)
                // A wait costs about the whole job; none costs a small part of it.
                expect(Math.max(...times)).toBeLessThan(cal.ms / 4)
            } finally {
                gpu.releaseTexture(big)
                gpu.releaseTexture(small)
            }
        })
    }

    test("a chain with no reads between its ops gives the bytes of the chain read after every op", { timeout: 60000 }, () => {
        const gpu = createGPUContext()!
        const big = gpu.createBlankTexture(SLOW_SIZE, SLOW_SIZE, 0, 0, 0, 1)
        const src = gpu.createTextureFromRGBA(patternBytes(), W, H)
        const chain = (sync: boolean): Uint8Array => {
            const ids: string[] = []
            let cur = src
            for (const step of [
                (id: string) => gpu.applyColorAdjust(id, 0.1, 1.2, 0.9, 15),
                (id: string) => scatter(gpu, id),
                (id: string) => gpu.applyBlur(id, 3, 0),
                (id: string) => gpu.applyColorAdjust(id, -0.05, 0.9, 1.1, -30),
                (id: string) => gpu.applyBlur(id, 2, 0),
            ]) {
                cur = step(cur)
                expect(cur).toBeTruthy()
                ids.push(cur)
                if (sync) readTexture(cur)
            }
            const bytes = new Uint8Array(readTexture(cur).data)
            for (const id of ids) gpu.releaseTexture(id)
            return bytes
        }
        try {
            const reference = chain(true)
            // In flight behind a slow job, so each op is encoded before the one
            // before it has run.
            const slow = queueSlow(gpu, big, calibrate(gpu, big).iterations)
            const unsynced = chain(false)
            gpu.releaseTexture(slow)
            expect(unsynced.length).toBe(W * H * 4)
            let diffs = 0
            for (let i = 0; i < reference.length; i++) if (reference[i] !== unsynced[i]) diffs++
            expect(diffs).toBe(0)
            // Liveness: the chain changed the pixels.
            const input = patternBytes()
            let changed = 0
            for (let i = 0; i < input.length; i++) if (input[i] !== reference[i]) changed++
            expect(changed).toBeGreaterThan(1000)
        } finally {
            gpu.releaseTexture(big)
            gpu.releaseTexture(src)
        }
    })

    test("releasing applyScatter's stamp right after the call keeps its output (#1309)", { timeout: 60000 }, () => {
        const gpu = createGPUContext()!
        const big = gpu.createBlankTexture(SLOW_SIZE, SLOW_SIZE, 0, 0, 0, 1)
        try {
            const kept = gpu.createTextureFromRGBA(patternBytes(), W, H)
            const refId = scatter(gpu, kept)
            const reference = new Uint8Array(readTexture(refId).data)
            gpu.releaseTexture(refId)
            gpu.releaseTexture(kept)

            const slow = queueSlow(gpu, big, calibrate(gpu, big).iterations)
            const stamp = gpu.createTextureFromRGBA(patternBytes(), W, H)
            const outId = scatter(gpu, stamp)
            gpu.releaseTexture(stamp)
            const churn = Array.from({ length: 8 }, () => gpu.createTextureFromRGBA(new Uint8Array(W * H * 4), W, H))
            const got = new Uint8Array(readTexture(outId).data)
            for (const id of churn) gpu.releaseTexture(id)
            gpu.releaseTexture(outId)
            gpu.releaseTexture(slow)
            // Liveness: the scatter drew something.
            let lit = 0
            for (let i = 3; i < reference.length; i += 4) if (reference[i] > 0) lit++
            expect(lit).toBeGreaterThan(400)
            let diffs = 0
            for (let i = 0; i < reference.length; i++) if (reference[i] !== got[i]) diffs++
            expect(diffs).toBe(0)
        } finally {
            gpu.releaseTexture(big)
        }
    })

    test("releasing an op's input right after the call keeps its output", { timeout: 60000 }, () => {
        const gpu = createGPUContext()!
        const big = gpu.createBlankTexture(SLOW_SIZE, SLOW_SIZE, 0, 0, 0, 1)
        try {
            const kept = gpu.createTextureFromRGBA(patternBytes(), W, H)
            const refId = gpu.applyColorAdjust(kept, 0.1, 1.2, 0.9, 15)
            const reference = new Uint8Array(readTexture(refId).data)
            gpu.releaseTexture(refId)
            gpu.releaseTexture(kept)

            const slow = queueSlow(gpu, big, calibrate(gpu, big).iterations)
            const input = gpu.createTextureFromRGBA(patternBytes(), W, H)
            const outId = gpu.applyColorAdjust(input, 0.1, 1.2, 0.9, 15)
            gpu.releaseTexture(input)
            // Pressure the allocator so a freed input would be reused at once.
            const churn = Array.from({ length: 8 }, () => gpu.createTextureFromRGBA(new Uint8Array(W * H * 4), W, H))
            const got = new Uint8Array(readTexture(outId).data)
            for (const id of churn) gpu.releaseTexture(id)
            gpu.releaseTexture(outId)
            gpu.releaseTexture(slow)
            let diffs = 0
            for (let i = 0; i < reference.length; i++) if (reference[i] !== got[i]) diffs++
            expect(diffs).toBe(0)
        } finally {
            gpu.releaseTexture(big)
        }
    })
})
