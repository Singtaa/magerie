// 32-bit float height from the generators (docs/design/height-precision.md).
//
// A gentle height born at 8 bits has a few dozen levels; Auto Levels stretches
// them into terraces and Ambient Occlusion, which reads the neighbourhood,
// draws a contour line at every terrace step. Born at 32-bit float (RGBA32F)
// the same height stays smooth through the chain.
//
// Drives the production path, NativePipelineEngine: Noise runs its C++
// executor (ExecutorRegistry.cpp ExecuteNoise), Auto Levels and AO their JS
// executors.
//
// Two measures:
// - Terraces in the height, reference-free: the share of horizontal neighbour
//   pairs holding the identical value. A smooth float field almost never
//   repeats a value next door; a terraced one mostly does.
// - Bands in the AO, against the float chain: every kernel runs in float32,
//   and an RGBA32F chain stores each result unrounded, so its AO is what the
//   kernels compute on the true height. The AO's own per-pixel grain (#589's
//   rotated directions) depends only on the pixel, so it cancels in the
//   difference. A band pixel differs from it by more than 2/255: more than
//   the 8-bit AO's own rounding (half a level) and a display's rounding of
//   the reference (another half) can account for.

import { test, expect, describeIf } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { defineFilterKernel } from "../src/nodes/_kernel"

const BAND = 2 / 255

function node(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function wire(from: string, to: string, toPort: string): Connection {
    return { id: `${from}->${to}`, fromNodeId: from, fromPortId: `${from}-out-image`, toNodeId: to, toPortId: `${to}-${toPort}` }
}

interface Read { data: Float32Array; float: boolean }

/** The texture's values in 0..1, exactly (readbackTextureFloat gives an 8-bit
 *  texture as byte / 255). `float`: some value is not a whole number of
 *  1/255 steps, which an 8-bit texture cannot hold. */
function readUnit(textureId: string): Read {
    const f = magerie.gpu!.readbackTextureFloat(textureId)
    if (!f) throw new Error("readback failed")
    let float = false
    for (let i = 0; i < f.data.length && !float; i++) {
        const v = f.data[i] * 255
        if (Math.abs(v - Math.round(v)) > 1e-3) float = true
    }
    return { data: f.data, float }
}

/** Share of horizontal neighbour pairs (channel R) with the identical value. */
function terraceShare(h: Float32Array, n: number): number {
    let same = 0
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n - 1; x++) {
            const i = (y * n + x) * 4
            if (h[i] === h[i + 4]) same++
        }
    }
    return same / (n * (n - 1))
}

interface Chain { height: Read; ao: Read }

interface Field { n: number; scale: number; octaves: number; intensity: number }

async function runChain(f: Field, bitDepth: "8" | "32"): Promise<Chain> {
    const registry = getNodeRegistry()
    const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
    try {
        // Auto Levels stretches the noise to 0..1, as the snow and concrete
        // recipes do; AO reads it.
        engine.setGraph([
            node("n", "noise", { type: "perlin", scale: f.scale, octaves: f.octaves, seed: 7, tile: true, width: f.n, height: f.n, bitDepth }),
            node("lv", "autoLevels", {}),
            node("ao", "ambientOcclusion", { radius: 16, intensity: f.intensity, samples: 16, edges: "wrap" }),
        ], [wire("n", "lv", "in-image"), wire("lv", "ao", "in-image")])
        await engine.execute()
        const grab = (id: string): Read => {
            const out = engine.getNodeOutput(id, "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`${id} output is ${out?.type ?? "missing"}`)
            return readUnit(out.handle.textureId)
        }
        return { height: grab("lv"), ao: grab("ao") }
    } finally {
        engine.dispose()
    }
}

/** Band pixels of `ao` against `ref` (channel R), and the mean difference. */
function bands(ao: Float32Array, ref: Float32Array): { share: number; mean: number } {
    let over = 0
    let sum = 0
    const count = ref.length / 4
    for (let i = 0; i < ref.length; i += 4) {
        const d = Math.abs(ao[i] - ref[i])
        sum += d
        if (d > BAND) over++
    }
    return { share: over / count, mean: sum / count }
}

async function compare(f: Field, label: string): Promise<void> {
    const c8 = await runChain(f, "8")
    const c32 = await runChain(f, "32")
    const t8 = terraceShare(c8.height.data, f.n)
    const t32 = terraceShare(c32.height.data, f.n)
    const b = bands(c8.ao.data, c32.ao.data)
    console.log(`[height-precision] ${label}: terraces 8-bit ${(t8 * 100).toFixed(1)}% 32F ${(t32 * 100).toFixed(2)}%; ` +
        `8-bit AO band pixels ${(b.share * 100).toFixed(1)}%, mean ${(b.mean * 255).toFixed(2)}/255`)

    // The 32-bit chain stays float through Auto Levels and AO.
    expect(c32.height.float).toBe(true)
    expect(c32.ao.float).toBe(true)
    // Auto Levels took the float height's exact min / max (rule 3): it spans
    // 0..1 with no clipped cap. The histogram's ends left 2.2% of the gentle
    // field's pairs flat at the peaks before.
    let lo = 1
    let hi = 0
    for (let i = 0; i < c32.height.data.length; i += 4) {
        lo = Math.min(lo, c32.height.data[i])
        hi = Math.max(hi, c32.height.data[i])
    }
    expect(lo).toBeLessThan(1e-5)
    expect(hi).toBeGreaterThan(1 - 1e-5)
    // ... and its height has no terraces; the 8-bit one is heavily terraced.
    // The recipe field's 8-bit share is about half and moves with the draw
    // (50.8% on the old float hash, 49.7% on pcg3d, #1251), so the floor sits
    // clear of it: the claim is the gap to the float chain's 0%.
    expect(t32).toBeLessThan(0.01)
    expect(t8).toBeGreaterThan(0.4)
    // The 8-bit chain is 8-bit at every hop (the control), and its AO bands.
    expect(c8.height.float).toBe(false)
    expect(c8.ao.float).toBe(false)
    expect(b.share).toBeGreaterThan(0.5)
    expect(b.mean).toBeGreaterThan(5 / 255)
}

describeIf(isGPUAvailable(), "height precision - a 32-bit float Noise keeps AO free of contour lines", () => {
    test("a gentle field (one octave at scale 1): terraces and AO bands at 8 bits, none at 32-bit float", async () => {
        await compare({ n: 256, scale: 1, octaves: 1, intensity: 2 }, "gentle")
    })

    test("a recipe's field (four octaves at scale 4, 512 px): the same", async () => {
        await compare({ n: 512, scale: 4, octaves: 4, intensity: 1 }, "recipe")
    })
})

// Rule 1 (float wins): an op that combines inputs is float when ANY input is,
// not only the first. Before, a float B under an 8-bit A came out 8-bit.
const TAKE_EXTRA = defineFilterKernel({
    name: "heightPrecisionTakeExtra",
    extraInputs: 1,
    body: `
    WRITE_OUTPUT(READ_INPUT_N(3, gid));`,
})

describeIf(isGPUAvailable(), "height precision - float wins: the widest input sets the output format", () => {
    const N = 64
    const noise = (float32: boolean, seed: number): string =>
        magerie.gpu!.createNoiseTexture(N, N, 0, 1, seed, 1, 0.5, 0, 0, 1, 0, 2, 0, 0, true, float32)

    test("Blend, Masked Blend, Mask, Composite, Channel Merge and a JS shader's extra input keep a float second input", () => {
        const gpu = magerie.gpu!
        const a8 = noise(false, 1)
        const b8 = noise(false, 2)
        const b32 = noise(true, 3)
        const made: string[] = []
        const isFloat = (id: string): boolean => {
            made.push(id)
            return gpu.getTextureFormat(id) !== 0
        }
        const take = (base: string, extra: string): string => {
            const r = gpu.compileAndRunShader(TAKE_EXTRA.forPlatform(), base, N, N, 0, 0, 0, 0, [extra], undefined, 2)
            return r!.textureId
        }
        try {
            expect(gpu.getTextureFormat(b32)).toBe(3)
            expect(gpu.getTextureFormat(a8)).toBe(0)
            // Float B under an 8-bit A.
            expect(isFloat(gpu.blendTextures(a8, b32, 0, 0.5))).toBe(true)
            expect(isFloat(gpu.blendTexturesMasked(a8, b32, b8, 0, 1))).toBe(true)
            expect(isFloat(gpu.applyMask(a8, b32, 0))).toBe(true)
            expect(isFloat(gpu.applyComposite(a8, b32))).toBe(true)
            expect(isFloat(gpu.mergeChannels(a8, b32, a8, "", N, N))).toBe(true)
            expect(isFloat(take(a8, b32))).toBe(true)
            // ... and the values come through unrounded: the shader hop copies B.
            const copied = readUnit(made[made.length - 1])
            expect(copied.float).toBe(true)
            // An all-8-bit hop stays 8-bit (byte-identical graphs).
            expect(isFloat(gpu.blendTextures(a8, b8, 0, 0.5))).toBe(false)
            expect(isFloat(gpu.applyMask(a8, b8, 0))).toBe(false)
            expect(isFloat(gpu.mergeChannels(a8, b8, a8, "", N, N))).toBe(false)
            expect(isFloat(take(a8, b8))).toBe(false)
        } finally {
            for (const id of [a8, b8, b32, ...made]) gpu.releaseTexture(id)
        }
    })
})
