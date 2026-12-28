// Height filters, one run each to GPU idle (#1400): Run-off against Ambient
// Occlusion, the filter it was promised to cost about the same as
// (docs/design/run-off.md section 5). Each row runs the node's GPU path (the
// one its executor calls, sync) on a stepped height, then reads back a 1 x 1
// texture, which waits for the work queued before it, so the row times the
// GPU passes too. The outputs are released after the read.

import { bench, benchSuite } from "./runner"
import { createGPUContext } from "../../src/pipeline"
import type { GPUContext } from "../../src/pipeline"
import { runRunOffGPU } from "../../src/nodes/filters/runOff"
import { runAmbientOcclusionGPU } from "../../src/nodes/filters/ambientOcclusion"

let gpu: GPUContext | undefined
let height = ""
let drain = ""
let size = 0

/** Courses of stone: a ledge every 64 rows, a little unevenness along each. */
function prime(n: number): void {
    gpu ??= createGPUContext()
    if (!gpu) return
    if (height) gpu.releaseTexture(height)
    const px = new Uint8Array(n * n * 4)
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const v = 120 + 80 * ((y % 64) < 56 ? 1 : 0) + 12 * Math.sin(x * 0.05 + Math.floor(y / 64))
            const i = (y * n + x) * 4
            px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255
        }
    }
    height = gpu.createTextureFromRGBA(px, n, n)
    drain ||= gpu.createTextureFromRGBA(new Uint8Array(4), 1, 1)
    size = n
}

function toIdle(ids: string[]): void {
    gpu!.readbackTexture(drain)
    for (const id of ids) gpu!.releaseTexture(id)
}

const input = () => ({ textureId: height, width: size, height: size })

function runOff(): void {
    const r = runRunOffGPU(gpu!, input(), "", {})
    if ("error" in r) throw new Error(r.error)
    toIdle([r.stains, r.pools])
}

function ambientOcclusion(): void {
    const r = runAmbientOcclusionGPU(gpu!, input(), {})
    if ("error" in r) throw new Error(r.error)
    toIdle([r.textureId])
}

benchSuite("height filters to GPU idle", () => {
    for (const n of [1024, 2048]) {
        bench(`ambient occlusion ${n}`, ambientOcclusion, { setup: () => prime(n), warmup: 1, iterations: 5 })
        bench(`run-off ${n}`, runOff, { setup: () => prime(n), warmup: 1, iterations: 5 })
    }
})
