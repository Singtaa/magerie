// A released texture frees with no frame between (#1277).
//
// D3D11 destroys a released texture only once the work queued before its
// release has been submitted, and a CopyFromMemory upload waits in driver
// staging until then. Present submits it, so a run that made and released
// large textures with no frame held all of them: mask-rasterize-upload's #1100
// loop of 100 4K textures held 5.3 GB private and 3.6 GB dedicated VRAM at
// once on Windows, until the next frame. D2DRenderer::ReleaseTexture now
// flushes past 256 MB released (D2DRenderer+Memory.cpp). Metal frees a
// released texture at once.
//
// The same loop, the live-allocation probe (#1276) read after each release,
// and the peak's growth bounded at 1 GB on each reading: four budgets, room
// for a budget of VRAM waiting with its staging beside it (pinned at
// 256 MB: 0.74-0.81 GB private and 0.23-0.37 GB VRAM for the whole process).

import { describeIf, test, expect, skip, missing } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

const W = 3840, H = 2160, N = 100
const BOUND_MB = 1024

describeIf(isGPUAvailable(), "Released textures free with no frame (#1277)", () => {
    test("100 4K textures made and released in one loop never hold a gigabyte", () => {
        const live = magerie._liveAllocationsForTests
        if (!live) return skip(missing("live-allocations"))
        const gpu = createGPUContext()!
        const alpha = new Uint8Array(W * H)
        for (let i = 0; i < alpha.length; i += 7) alpha[i] = i & 255
        const rgba = new Uint8Array(W * H * 4)
        magerie.runGC()
        const base = live(true)
        if (base.heapBytes < 0 || base.gpuBytes < 0) return skip(missing("live-allocations"))

        // Liveness: the gauge moves. One held 4K texture is 33 MB of VRAM, read
        // back before the reading: on Windows the VRAM reading counts an upload
        // only once it is submitted (read straight after the create it moved
        // 0.0 MB), and a readback submits it. The base is read trimmed, or
        // a texture made from freed memory the driver kept moves it by part
        // (14.5 to 15.9 MB, 2, 3 and 10 Dec 2026).
        const held = gpu.createTextureFromRGBA(rgba, W, H)
        expect(gpu.readbackTexture(held)?.width).toBe(W)
        const holding = live()
        gpu.releaseTexture(held)
        const heldMB = (holding.gpuBytes - base.gpuBytes) / 1048576
        expect(heldMB >= 24 ? "gpu sees a held texture" : `gpu moved ${heldMB.toFixed(1)} MB for a held texture`)
            .toBe("gpu sees a held texture")

        // The loop's baseline, the readback's copy collected.
        magerie.runGC()
        const before = live()

        // The #1100 loop's shape: masks and ready RGBA, each released at once.
        let made = 0
        let peakHeap = before.heapBytes, peakGpu = before.gpuBytes
        for (let i = 0; i < N; i++) {
            const id = i % 2 ? gpu.createTextureFromRGBA(rgba, W, H) : gpu.createMaskTexture(alpha, W, H)
            if (id) made++
            gpu.releaseTexture(id)
            const now = live()
            peakHeap = Math.max(peakHeap, now.heapBytes)
            peakGpu = Math.max(peakGpu, now.gpuBytes)
        }
        expect(made).toBe(N)
        const grew = (peak: number, from: number) => ((peak - from) / 1048576).toFixed(0)
        console.log(`[texture-release-memory] ${N} 4K textures made and released: heap peak +${grew(peakHeap, before.heapBytes)} MB, gpu peak +${grew(peakGpu, before.gpuBytes)} MB (a held one moved gpu ${heldMB.toFixed(1)} MB)`)
        const under = (what: string, peak: number, from: number) => {
            const mb = (peak - from) / 1048576
            return mb < BOUND_MB ? `${what} peak under ${BOUND_MB} MB` : `${what} peak grew ${mb.toFixed(0)} MB`
        }
        expect(under("heap", peakHeap, before.heapBytes)).toBe(`heap peak under ${BOUND_MB} MB`)
        expect(under("gpu", peakGpu, before.gpuBytes)).toBe(`gpu peak under ${BOUND_MB} MB`)
    })
})
