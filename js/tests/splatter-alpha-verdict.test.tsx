// Circular Splatter's Stamp Alpha `auto`, decided on the GPU (#1309).
//
// Before: each new stamp texture paid gpu.computeHistogram(stamp, 4), a
// synchronous readback of 256 bins, so a drag of the stamp's chain (the
// Handbook frame recipe's Shape disc) waited on the GPU queue every value.
// Now computeHistogramRange(stamp, 2) writes the lowest alpha present into a
// 2x1 texture and AUTO_STAMP_ALPHA_KERNEL reads it per pixel: an opaque stamp
// (no alpha below 252) is keyed off its luma, any other keeps its own alpha.
// The pins: mode 2 holds the same range a readback of channel 4 gives, the
// splatter's picture is byte for byte the CPU verdict's on both sides of the
// 252 rule, and nothing is read back.

import { describeIf, test, expect } from "./framework"
import { createMockContext, asGPUHandle } from "./test-helpers"
import type { GPUContext, ImageHandle } from "../src/pipeline"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { splatterCircularNode } from "../src/nodes/generators/splatterCircular"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"

const HAS_RANGE = isGPUAvailable() && typeof magerie !== "undefined" && typeof magerie.gpu?.computeHistogramRange === "function"

// A 32x32 stamp: a white disc whose ring has alpha `ring`, inside alpha 255,
// outside alpha `outside`. Straight bytes; the texture keeps the alpha bytes.
function ringStamp(gpu: GPUContext, ring: number, outside: number): ImageHandle {
    const S = 32, d = new Uint8Array(S * S * 4)
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const r = Math.hypot(x - 15.5, y - 15.5), i = (y * S + x) * 4
        const a = r < 10 ? 255 : r < 13 ? ring : outside
        const v = r < 13 ? 255 : 40
        d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = a
    }
    const textureId = gpu.createTextureFromRGBA(d, S, S)
    return { id: `stamp-${ring}-${outside}`, width: S, height: S, refCount: 1, isGPU: true, textureId } as ImageHandle
}

async function sdfDisc(gpu: GPUContext, backgroundColor: string): Promise<ImageHandle> {
    const sdf = await sdfShapeNode.execute(
        { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 0.7, width: 48, height: 48,
          fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor } as never,
        createMockContext({ nodeId: "disc", outputSize: { width: 48, height: 48 }, gpu }),
    )
    for (const o of sdf) if (o.portId !== "out-image" && o.output.type === "image") gpu.releaseTexture(asGPUHandle(o.output.handle).textureId)
    const out = sdf.find(o => o.portId === "out-image")?.output
    if (out?.type !== "image") throw new Error(`the SDF Shape disc gave ${out?.type ?? "no output"}`)
    return out.handle
}

describeIf(HAS_RANGE, "Circular Splatter stamp alpha on the GPU (#1309)", () => {
    test("computeHistogramRange mode 2 holds the alpha range a readback of channel 4 gives", async () => {
        const gpu = createGPUContext()!
        const stamps = [ringStamp(gpu, 252, 255), ringStamp(gpu, 251, 255), ringStamp(gpu, 128, 0), await sdfDisc(gpu, "#00000000"), await sdfDisc(gpu, "#000000ff")]
        for (const s of stamps) {
            const tex = asGPUHandle(s).textureId
            const bins = gpu.computeHistogram!(tex, 4)!
            const lo = bins.findIndex(n => n > 0)
            let hi = 255; while (hi > 0 && bins[hi] === 0) hi--
            const range = gpu.computeHistogramRange!(tex, 2)
            const rb = gpu.readbackTexture(range)!
            gpu.releaseTexture(range)
            expect(`${s.id}: ${rb.data[0]},${rb.data[1]},${rb.data[2]} .. ${rb.data[4]},${rb.data[5]},${rb.data[6]}`)
                .toBe(`${s.id}: ${lo},${lo},${lo} .. ${hi},${hi},${hi}`)
            gpu.releaseTexture(tex)
        }
    })

    test("auto: the GPU verdict draws the CPU verdict's picture byte for byte, with no readback", async () => {
        const real = createGPUContext()!
        let reads = 0
        const counted: GPUContext = {
            ...real,
            readbackTexture: (id: string) => { reads++; return real.readbackTexture(id) },
            computeHistogram: (id: string, ch?: number) => { reads++; return real.computeHistogram!(id, ch) },
        }
        // The CPU verdict: the same context without computeHistogramRange.
        const cpuVerdict: GPUContext = { ...real, computeHistogramRange: undefined }
        const draw = async (gpu: GPUContext, stamp: ImageHandle, stampAlpha = "auto") => {
            const r = await splatterCircularNode.execute(
                { ...splatterCircularNode.getDefaultParams(), count: 20, radius: 0.7, stampScale: 1, seed: 9, stampAlpha, width: 384, height: 384 } as never,
                createMockContext({ nodeId: "splat", outputSize: { width: 384, height: 384 }, gpu,
                    getInput: (id: string) => id === "in-image" ? { type: "image", handle: stamp } : null }),
            )
            const out = r.find(o => o.portId === "out-image")?.output
            if (out?.type !== "image") throw new Error("no splatter output")
            const tex = asGPUHandle(out.handle, "the splatter output").textureId
            const before = reads
            const bytes = real.readbackTexture(tex)!.data
            reads = before
            real.releaseTexture(tex)
            return bytes
        }
        const cases: Array<[string, ImageHandle, boolean]> = [
            ["opaque, lowest alpha 252 (luma-keyed)", ringStamp(real, 252, 255), true],
            ["lowest alpha 251 (keeps its alpha)", ringStamp(real, 251, 255), false],
            ["white disc on transparent", await sdfDisc(real, "#00000000"), false],
            ["white disc on opaque black (luma-keyed)", await sdfDisc(real, "#000000ff"), true],
        ]
        const same = (a: Uint8Array, b: Uint8Array) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return a.length === b.length }
        for (const [name, stamp, keyed] of cases) {
            reads = 0
            const gpuBytes = await draw(counted, stamp)
            expect(`${name}: ${reads} reads`).toBe(`${name}: 0 reads`)
            const cpuBytes = await draw(cpuVerdict, stamp)
            let diff = -1
            for (let i = 0; i < gpuBytes.length; i++) if (gpuBytes[i] !== cpuBytes[i]) { diff = i; break }
            expect(`${name}: first differing byte ${diff}`).toBe(`${name}: first differing byte -1`)
            // Liveness: auto drew what the forced mode on its side of the rule
            // draws, and the two forced modes differ for this stamp.
            const luma = await draw(real, stamp, "luma"), alpha = await draw(real, stamp, "alpha")
            expect(`${name}: luma and alpha differ ${!same(luma, alpha)}`).toBe(`${name}: luma and alpha differ true`)
            expect(`${name}: auto = ${same(gpuBytes, luma) ? "luma" : same(gpuBytes, alpha) ? "alpha" : "neither"}`).toBe(`${name}: auto = ${keyed ? "luma" : "alpha"}`)
            real.releaseTexture(asGPUHandle(stamp).textureId)
        }
    })
})
