// Past a radius of AO_STEPS, Ambient Occlusion takes AO_STEPS steps a ray,
// spaced wider out along it (filters/ambientOcclusion). This holds it
// to the kernel it replaced, one step a pixel (TODAY_AO below, copied as it
// was), on a terrain with creases at every scale: the look may move a little,
// but the darkness and where it falls may not.

import { describe, test, expect, skip, missing, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { defineFilterKernel } from "../src/nodes"
import { LUMA_HELPER } from "../src/nodes/_kernel"
import { ambientOcclusionNode, AO_STEPS } from "../src/nodes/filters/ambientOcclusion/definition"

declare const magerie: { gpu?: unknown }

type GPU = NonNullable<ReturnType<typeof createGPUContext>>

/** The kernel before long rays took fixed steps: one step a pixel. */
const TODAY_AO = defineFilterKernel({
    name: "ambientOcclusionOneStepAPixel",
    edges: true,
    prelude: LUMA_HELPER,
    body: `
    float radius = params.x;
    float intensity = params.y;
    int numSamples = int(params.z);
    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    float centerH = luma(SAMPLE_INPUT(uv).rgb);
    float occlusion = 0.0;
    float pi = 3.14159265;
    float ign = fract(52.9829189 * fract(0.06711056 * float(gid.x) + 0.00583715 * float(gid.y)));
    float angleStep = 2.0 * pi / float(numSamples);
    float rotation = ign * angleStep;
    float stepJitter = ign;
    LOOP for (int d = 0; d < numSamples; d++) {
        float angle = float(d) * angleStep + rotation;
        float2 dir = float2(cos(angle), sin(angle));
        float dirLen = length(dir * texel);
        float maxAngle = 0.0;
        int steps = max(1, int(radius));
        LOOP for (int s = 1; s <= steps; s++) {
            float t = (float(s) - 1.0 + stepJitter) / float(steps);
            t = max(t, 1.0 / float(steps) * 0.25);
            float2 sampleUV = uv + dir * texel * radius * t;
            float sampleH = luma(SAMPLE_INPUT(sampleUV).rgb);
            float heightDiff = sampleH - centerH;
            float dist = radius * t;
            float horizonAngle = atan2(heightDiff, dist * dirLen);
            maxAngle = max(maxAngle, horizonAngle);
        }
        occlusion += sin(clamp(maxAngle, 0.0, pi * 0.5));
    }
    occlusion /= float(numSamples);
    float ao = 1.0 - occlusion * intensity;
    ao = saturate(ao);
    WRITE_OUTPUT(float4(ao, ao, ao, 1.0));`,
})

const N = 512

/** Ridges, valleys and pits from octaves of sines, plus a little grit. */
function terrain(gpu: GPU): string {
    const px = new Uint8Array(N * N * 4)
    let seed = 99
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
            let h = 0.5
            for (let o = 0; o < 5; o++) {
                const f = (2 ** o) * 0.012
                h += 0.22 / (o + 1) * Math.sin(x * f + o * 1.7) * Math.cos(y * f * 1.3 + o)
            }
            h += ((seed >>> 24) / 255 - 0.5) * 0.03
            const v = Math.max(0, Math.min(255, Math.round(h * 255)))
            const i = (y * N + x) * 4
            px[i] = px[i + 1] = px[i + 2] = v
            px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, N, N)
}

async function runNode(gpu: GPU, src: string, radius: number): Promise<string> {
    const outputs = await ambientOcclusionNode.execute(
        { radius, intensity: 1.0, samples: 16, edges: "clamp" },
        {
            nodeId: "ao",
            getInput: () => ({
                type: "image" as const,
                handle: { id: "h", width: N, height: N, refCount: 1, textureId: src, isGPU: true as const },
            }),
            isCancelled: () => false,
            gpu,
            outputSize: { width: N, height: N },
        } as never,
    )
    const out = outputs[0].output
    if (out.type !== "image" || !out.handle.isGPU) throw new Error("AO produced no GPU output")
    return out.handle.textureId
}

function today(gpu: GPU, src: string, radius: number): string {
    return gpu.compileAndRunShader(TODAY_AO.forPlatform(false), src, N, N, radius, 1.0, 16, 0)!.textureId
}

interface AODiff { mean: number; max: number; darkA: number; darkB: number; corr: number }

/** Over the red channel, 0..255: the mean and largest difference, each
 *  picture's mean darkness, and their correlation (where the darkness falls). */
function diff(a: string, b: string): AODiff {
    const da = readTexture(a).data
    const db = readTexture(b).data
    let sum = 0, max = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0
    const n = da.length / 4
    for (let i = 0; i < da.length; i += 4) {
        const x = da[i], y = db[i]
        const d = Math.abs(x - y)
        sum += d
        if (d > max) max = d
        sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y
    }
    const cov = sab / n - (sa / n) * (sb / n)
    const corr = cov / Math.sqrt((saa / n - (sa / n) ** 2) * (sbb / n - (sb / n) ** 2))
    return { mean: sum / n, max, darkA: 255 - sa / n, darkB: 255 - sb / n, corr }
}

describe("Ambient Occlusion: a long ray takes a fixed number of steps", () => {
    test("up to AO_STEPS the output is today's, pixel for pixel", async () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const src = terrain(gpu)
        try {
            for (const radius of [8, AO_STEPS]) {
                const a = await runNode(gpu, src, radius)
                const b = today(gpu, src, radius)
                const d = diff(a, b)
                console.log(`[ao-long-ray] r${radius} ${JSON.stringify(d)}`)
                // Liveness: the terrain occludes.
                expect(d.darkB).toBeGreaterThan(5)
                expect(d.max).toBe(0)
                gpu.releaseTexture(a); gpu.releaseTexture(b)
            }
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("past it the darkness and where it falls hold", async () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const src = terrain(gpu)
        try {
            const results: AODiff[] = []
            for (const radius of [24, 48, 96, 160]) {
                const a = await runNode(gpu, src, radius)
                const b = today(gpu, src, radius)
                const d = diff(a, b)
                console.log(`[ao-long-ray] r${radius} ${JSON.stringify(d)}`)
                results.push(d)
                gpu.releaseTexture(a); gpu.releaseTexture(b)
            }
            // Measured on the Mac (intensity 1, levels of 255): lighter by
            // 1.4 / 3.1 / 4.8 / 6.4 at radius 24 / 48 / 96 / 160 (a sparse
            // step can miss a peak, never invent one), correlation 0.990-0.998.
            for (const d of results) {
                expect(d.darkB).toBeGreaterThan(5)
                expect(d.darkB - d.darkA).toBeGreaterThan(-0.5)
                expect(d.darkB - d.darkA).toBeLessThan(8)
                expect(d.corr).toBeGreaterThan(0.985)
            }
        } finally {
            gpu.releaseTexture(src)
        }
    })
})
