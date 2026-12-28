// A GPU job slow enough to tell a CPU wait on it from none (#272, #1308):
// queue it, then time a call that should not wait for it. Measured against
// the job's own time, so a loaded box scales both.
//
// The calibration was fooled once (Windows, 23 Nov 2026): after an idle
// predecessor (ojplay-tex-table) the GPU was clocked down, one take picked
// 4096 iterations at 65-88 ms, and by the reads the clock was up and the job
// took 18-30 ms, so a read that did wait for it fell under the floor. So the
// first take warms the GPU and is thrown away, and the count is kept only
// once two takes in a row agree on the time an iteration costs, within 20%.
// Agreeing on the count as well never settled when the job sat on the bar
// (#1375, a Mac full: 8192 iterations in 59 ms doubled to 16384, the next
// take stopped at 8192 in 60 ms, and so on over 9 takes on a steady GPU).

import { readTexture } from "../framework"
import { defineFilterKernel } from "../../src/nodes"
import type { createGPUContext } from "../../src/pipeline"

type GPU = NonNullable<ReturnType<typeof createGPUContext>>

// A dependent loop the compiler cannot fold: params.x iterations per pixel.
const SLOW_KERNEL = defineFilterKernel({
    name: "test-slow-job",
    body: `
        float4 c = READ_INPUT(gid);
        float acc = c.r + float(gid.x) * 0.001;
        int n = int(params.x);
        for (int i = 0; i < n; i++) {
            acc = frac(acc * 1.00013 + 0.371);
        }
        WRITE_OUTPUT(float4(acc, c.g, c.b, 1.0));
    `,
})

export const SLOW_JOB_SIZE = 2048

/** The slow job over srcId (a SLOW_JOB_SIZE texture), not waited on: its
 *  output id, which the caller releases. */
export function queueSlowJob(gpu: GPU, srcId: string, iterations: number): string {
    const r = gpu.compileAndRunShader(SLOW_KERNEL.forPlatform(), srcId, SLOW_JOB_SIZE, SLOW_JOB_SIZE, iterations, 0, 0, 0)
    if (!r?.textureId) throw new Error(`slow job failed: ${r?.error ?? "no texture"}`)
    return r.textureId
}

/** Iterations that make the slow job take at least minMs, and that time,
 *  on a GPU whose clock has settled (two takes in a row agree). */
export function calibrateSlowJob(gpu: GPU, srcId: string, minMs = 60): { iterations: number, ms: number } {
    // The first dispatch compiles the kernel: time only warm runs.
    const warm = queueSlowJob(gpu, srcId, 1)
    readTexture(warm)
    gpu.releaseTexture(warm)
    const take = (): { iterations: number, ms: number } => {
        let iterations = 64
        for (;;) {
            const t0 = Date.now()
            const id = queueSlowJob(gpu, srcId, iterations)
            readTexture(id)
            const ms = Date.now() - t0
            gpu.releaseTexture(id)
            if (ms >= minMs || iterations >= 1 << 16) return { iterations, ms }
            iterations *= 2
        }
    }
    const takes = [take()]  // warms the GPU's clock; never kept alone
    for (let k = 0; k < 8; k++) {
        const prev = takes[takes.length - 1]
        const next = take()
        takes.push(next)
        const a = prev.ms / prev.iterations, b = next.ms / next.iterations
        if (Math.abs(a - b) <= 0.2 * Math.max(a, b)) return next
    }
    throw new Error(`liveness: the slow job's time did not settle over ${takes.length} takes: ${takes.map(t => `${t.iterations} in ${t.ms} ms`).join(", ")}`)
}
