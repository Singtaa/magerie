// EXR of a float texture keeps its floats (#1250).
//
// Every export read the texture into 8-bit bytes before ImageIO saw it, so a
// 32-bit float chain's EXR held 256 levels: too coarse for a warp or a height.
// A float texture going to EXR now writes a 32-bit float image of straight
// RGBA, alpha divided in float. An 8-bit texture keeps its 8-bit path, and so
// do the other formats. Windows writes no EXR (#888); the read-back hook is Mac.

import { describeIf, test, expect, afterEach, readFloatImageFile } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { gradientNode } from "../src/nodes/generators/gradient"
import { getFS, hasNativeFS } from "../src/fs"

const W = 2048
const H = 4

async function rampTexture(gpu: GPUContext, bitDepth: "8" | "32"): Promise<string> {
    const out = await gradientNode.execute(
        { ...gradientNode.getDefaultParams(), bitDepth, type: "linear", angle: 0, width: W, height: H },
        createMockContext({ nodeId: `ramp-${bitDepth}`, gpu, outputSize: { width: W, height: H } }),
    )
    const o = out[0].output
    if (o.type !== "image" || !o.handle.isGPU) throw new Error(`no ramp: ${JSON.stringify(o)}`)
    return o.handle.textureId
}

/** Distinct red values along row 1 of a file read back as floats. */
function distinctReds(path: string): { count: number; first: number; last: number } {
    const reds = readFloatImageFile(path).row(1, "r")
    return { count: new Set(reds).size, first: reds[0], last: reds[reds.length - 1] }
}

describeIf(isGPUAvailable() && hasNativeFS() && magerie.platform === "macos" && typeof magerie.gpu?._readFloatImageForTests === "function",
    "Export: an EXR of a float texture keeps its floats (#1250)", () => {
    const made: string[] = []
    afterEach(() => {
        for (const p of made.splice(0)) if (magerie.fs.exists(p)) magerie.fs.delete(p)
    })

    function tempPath(name: string): string {
        const p = getFS().join(getFS().tempDir, `magerie-1250-${Date.now()}-${name}`)
        made.push(p)
        return p
    }

    test("a 32-bit ramp 2048 wide: its EXR row holds over 1000 values, not 256", async () => {
        const gpu = createGPUContext()!
        const tex = await rampTexture(gpu, "32")
        const path = tempPath("ramp32.exr")
        expect(gpu.exportTexture(tex, path, "exr", 100)).toBe(true)
        const got = distinctReds(path)
        expect(got.count).toBeGreaterThan(1000)
        // The ends are the ramp's ends: black to white.
        expect(got.first).toBeLessThan(0.01)
        expect(got.last).toBeGreaterThan(0.99)
        gpu.releaseTexture(tex)
    })

    test("the float EXR reads as the 8-bit EXR did, within the 8-bit ramp's dither: only the precision changed", async () => {
        const gpu = createGPUContext()!
        const t32 = await rampTexture(gpu, "32")
        const t8 = await rampTexture(gpu, "8")
        const p32 = tempPath("ramp32.exr"), p8 = tempPath("ramp8.exr")
        expect(gpu.exportTexture(t32, p32, "exr", 100)).toBe(true)
        expect(gpu.exportTexture(t8, p8, "exr", 100)).toBe(true)
        const a = readFloatImageFile(p32), b = readFloatImageFile(p8)
        let worst = 0
        for (let y = 0; y < H; y++) {
            for (const k of ["r", "g", "b", "a"] as const) {
                const ra = a.row(y, k), rb = b.row(y, k)
                for (let x = 0; x < W; x++) worst = Math.max(worst, Math.abs(ra[x] - rb[x]))
            }
        }
        // The 8-bit Gradient dithers its last bit, so the two ramps differ by
        // up to about 2/255 before any export; a colour-space or alpha shift
        // in the float path would be far larger.
        console.log(`[1250] worst float vs 8-bit EXR: ${(worst * 255).toFixed(3)}/255`)
        expect(worst).toBeLessThanOrEqual(3 / 255)
        // Liveness: the 8-bit EXR still holds 256 levels at most.
        expect(distinctReds(p8).count).toBeLessThanOrEqual(256)
        gpu.releaseTexture(t32); gpu.releaseTexture(t8)
    })
}, { platformGated: magerie.platform !== "macos" })
