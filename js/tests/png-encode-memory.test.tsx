// A PNG encode returns its memory (#766).
//
// ApplePngEncoder.mm was compiled without ARC, so every EncodeRGBAToPng call
// leaked its NSBitmapImageRep, pixels included: a whole copy of the patch per
// encode. Every timelapse capture encodes one, so a long session leaked about
// the sum of its patches (a 300-stroke burst at 4096^2: +6.3 GB).
//
// Pinned on live allocations (#1276), not the process footprint. The footprint
// also counts the freed large blocks macOS malloc keeps, and staging the driver
// has not let go: it moved by about 100 MB with nothing leaked, twice the bound
// (one red at 98.9 MB in a gate full). heapBytes is what the heap holds in use
// (malloc on the Mac; private bytes on Windows, where the WIC encoder gets the
// same bound, #907); gpuBytes is what the GPU holds, where a leaked staging
// texture would land.

import { skip, describe, test, expect, missing } from "./framework"

const SIZE = 2048
const N = 12
/** A leaked copy is SIZE * SIZE * 4 = 16 MB an encode, 192 MB over N. */
const BOUND_MB = 48

describe("PNG encode memory (#766)", () => {
    // The gauge moves: a held texture shows in gpuBytes and a held buffer in
    // heapBytes, 16 MB each. Without it, a probe that read a constant would
    // pass the bound below for free.
    //
    // Up to three tries (#1363). The gauge is the whole process's, and on
    // Windows the driver keeps freed memory counted until a trim, which runs
    // on its own timer: in a full run another file's memory came free inside
    // the window and the GPU reading netted 7.9 MB for a 16 MB texture. A free
    // like that is one event, while a gauge that cannot see the pair misses
    // every try. Each try holds a fresh pair to the end: a released texture's
    // memory is the driver's to reuse, so the next try would read nothing new.
    // Each trims first: after a heavy file the driver held enough freed memory
    // for all three textures, and every try moved 0.0 MB (17 Dec 2026).
    test("the live-allocation probe sees a held texture and a held buffer", () => {
        const live = magerie._liveAllocationsForTests
        if (!magerie.gpu || !live) return skip(missing("gpu", "live-allocations"))
        const first = live()
        if (first.heapBytes < 0 || first.gpuBytes < 0) return skip(missing("live-allocations"))
        const SEES = "heap sees it, gpu sees it"
        const held: ReturnType<typeof magerie.gpu.createNoiseTexture>[] = []
        const buffers: Uint8Array[] = []
        const tries: string[] = []
        try {
            for (let i = 0; i < 3 && tries[tries.length - 1] !== SEES; i++) {
                magerie.runGC()
                const before = live(true)
                const tex = magerie.gpu.createNoiseTexture(SIZE, SIZE, 0, 6, 7, 5, 0.55)
                held.push(tex)
                buffers.push(new Uint8Array(SIZE * SIZE * 4).fill(1))
                // A readback waits for the GPU, so the texture is made by now.
                expect(magerie.gpu.readbackTexture(tex)?.width).toBe(SIZE)
                magerie.runGC()
                const during = live()
                const heapMB = (during.heapBytes - before.heapBytes) / 1048576
                const gpuMB = (during.gpuBytes - before.gpuBytes) / 1048576
                const moved = (what: string, mb: number) => mb >= 12 ? `${what} sees it` : `${what} moved ${mb.toFixed(1)} MB`
                tries.push(`${moved("heap", heapMB)}, ${moved("gpu", gpuMB)}`)
            }
            expect(tries[tries.length - 1] === SEES ? SEES : tries.join("; ")).toBe(SEES)
            for (const buffer of buffers) expect(buffer[buffer.length - 1]).toBe(1)
        } finally {
            for (const tex of held) magerie.gpu.releaseTexture(tex)
        }
    })

    test("freed memory the driver keeps does not hide a held texture from a trimmed reading", () => {
        const live = magerie._liveAllocationsForTests
        if (!magerie.gpu || !live) return skip(missing("gpu", "live-allocations"))
        if (live().gpuBytes < 0) return skip(missing("live-allocations"))
        const gpu = magerie.gpu
        const make = () => {
            const tex = gpu.createNoiseTexture(SIZE, SIZE, 0, 6, 7, 5, 0.55)
            expect(gpu.readbackTexture(tex)?.width).toBe(SIZE)
            return tex
        }
        for (const tex of Array.from({ length: 20 }, make)) magerie.gpu.releaseTexture(tex)
        const before = live(true)
        const held = make()
        const movedMB = (live().gpuBytes - before.gpuBytes) / 1048576
        magerie.gpu.releaseTexture(held)
        expect(movedMB >= 12 ? "gpu sees it" : `gpu moved ${movedMB.toFixed(1)} MB`).toBe("gpu sees it")
    })

    test("repeated encodes do not grow live allocations by a copy each", () => {
        const live = magerie._liveAllocationsForTests
        if (!magerie.gpu || !live) return skip(missing("gpu", "live-allocations"))
        const tex = magerie.gpu.createNoiseTexture(SIZE, SIZE, 0, 6, 7, 5, 0.55)
        try {
            // Warm up: the first encodes allocate the encoder's own caches.
            for (let i = 0; i < 2; i++) magerie.gpu.encodeTextureToPng(tex)
            // Collected first, so the PNGs the loop drops are not counted.
            magerie.runGC()
            const before = live(true)
            if (before.heapBytes < 0 || before.gpuBytes < 0) return skip(missing("live-allocations"))
            let bytes = 0
            for (let i = 0; i < N; i++) bytes += magerie.gpu.encodeTextureToPng(tex)?.length ?? 0
            magerie.runGC()
            const after = live(true)
            const heapMB = (after.heapBytes - before.heapBytes) / 1048576
            const gpuMB = (after.gpuBytes - before.gpuBytes) / 1048576
            // Liveness: every encode produced a PNG.
            expect(bytes).toBeGreaterThan(N * 1024)
            const under = (what: string, mb: number) => mb < BOUND_MB ? `${what} under ${BOUND_MB} MB` : `${what} grew ${mb.toFixed(1)} MB`
            expect(under("heap", heapMB)).toBe(`heap under ${BOUND_MB} MB`)
            expect(under("gpu", gpuMB)).toBe(`gpu under ${BOUND_MB} MB`)
        } finally {
            magerie.gpu.releaseTexture(tex)
        }
    })
})
