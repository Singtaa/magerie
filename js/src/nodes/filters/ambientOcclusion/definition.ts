// Horizon tracing in several directions over a height map.
//
// Up to a radius of AO_STEPS a ray takes one step a pixel. Past it a ray takes
// AO_STEPS steps, close together near the pixel and further apart out along
// the ray (a power law whose first step is one pixel), so the cost stops
// growing with the radius: a 4k map's radius 96 took 1.6 s of GPU at one step
// a pixel. The per-pixel jitter turns the far steps' gaps into fine noise. A
// height pyramid for the far steps was tried and dropped: averaged levels lose
// the peaks that set a horizon (lighter), max levels widen them (darker), and
// both sat further from one step a pixel than full-size reads do.
//
// `edges`: on a tiling height the trace reads round the edge (every read is a
// SAMPLE_INPUT, through the repeat sampler in the wrap variant), so a crease
// across the edge darkens both sides.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { AmbientOcclusionParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createGPUImageHandle, createCPUImageHandle } from "../../imageHandles"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { computeLuminance } from "../../colorUtils"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles, edgeIndex } from "../../_edges"
import { waitingFor } from "../../_waiting"

/** Steps per ray past which a ray stops growing with the radius. */
export const AO_STEPS = 16

export const AO_KERNEL = defineFilterKernel({
    name: "ambientOcclusion",
    edges: true,
    prelude: LUMA_HELPER,
    body: `
    float radius = params.x;
    float intensity = params.y;
    int numSamples = int(params.z);
    float stepsF = ${AO_STEPS}.0;
    bool longRay = radius > stepsF;
    // The power law t = q^p puts the first of AO_STEPS steps one pixel out.
    float power = longRay ? log2(radius) / log2(stepsF) : 1.0;

    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    float centerH = luma(SAMPLE_INPUT(uv).rgb);

    float occlusion = 0.0;
    float pi = 3.14159265;

    // Per-pixel rotation of the direction set (#589). Every pixel used the
    // SAME N directions, so the sample pattern itself became the image: rounded
    // SDF corners fanned into visible spokes and a long thin recess darkened
    // into bowtie wedges at its short ends. Rotating by interleaved gradient
    // noise turns that coherent structure into high-frequency noise, which is
    // what HBAO/GTAO implementations do - and it usually lets the sample count
    // come DOWN rather than forcing it up.
    float ign = fract(52.9829189 * fract(0.06711056 * float(gid.x) + 0.00583715 * float(gid.y)));
    float angleStep = 2.0 * pi / float(numSamples);
    float rotation = ign * angleStep;
    // Offset the first step too, so the radial sample positions do not line up
    // into rings across neighbouring pixels.
    float stepJitter = ign;

    // Trace horizon in N directions
    LOOP for (int d = 0; d < numSamples; d++) {
        float angle = float(d) * angleStep + rotation;
        float2 dir = float2(cos(angle), sin(angle));

        // Actual distance per step in normalized UV space, accounting for aspect ratio
        float dirLen = length(dir * texel);

        float maxAngle = 0.0;

        // Step along direction, checking height difference
        int steps = longRay ? ${AO_STEPS} : max(1, int(radius));
        LOOP for (int s = 1; s <= steps; s++) {
            float q = (float(s) - 1.0 + stepJitter) / float(steps);
            q = max(q, 1.0 / float(steps) * 0.25);
            float t = longRay ? pow(q, power) : q;
            float2 sampleUV = uv + dir * texel * radius * t;

            float sampleH = luma(SAMPLE_INPUT(sampleUV).rgb);
            float heightDiff = sampleH - centerH;
            float dist = radius * t;

            // Angle from horizontal to the sample point
            // Use actual UV distance (accounts for aspect ratio)
            float horizonAngle = atan2(heightDiff, dist * dirLen);
            maxAngle = max(maxAngle, horizonAngle);
        }

        // Convert max horizon angle to occlusion contribution
        // sin(angle) gives the fraction of hemisphere blocked in this direction
        occlusion += sin(clamp(maxAngle, 0.0, pi * 0.5));
    }

    occlusion /= float(numSamples);
    float ao = 1.0 - occlusion * intensity;
    ao = saturate(ao);

    WRITE_OUTPUT(float4(ao, ao, ao, 1.0));`,
})

function executeCPU(
    inputData: Uint8Array,
    width: number,
    height: number,
    radius: number,
    intensity: number,
    samples: number,
    wrap: boolean,
): Uint8Array {
    const out = new Uint8Array(width * height * 4)

    const lum = new Float32Array(width * height)
    for (let i = 0; i < width * height; i++) {
        const j = i * 4
        lum[i] = computeLuminance(inputData[j], inputData[j + 1], inputData[j + 2]) / 255
    }

    const sampleLum = (x: number, y: number) => {
        x = edgeIndex(Math.round(x), width, wrap)
        y = edgeIndex(Math.round(y), height, wrap)
        return lum[y * width + x]
    }

    const PI = Math.PI
    const longRay = radius > AO_STEPS
    const steps = longRay ? AO_STEPS : Math.max(1, Math.round(radius))
    const power = longRay ? Math.log2(radius) / Math.log2(AO_STEPS) : 1

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const centerH = lum[y * width + x]
            let occlusion = 0

            for (let d = 0; d < samples; d++) {
                const angle = d * (2 * PI / samples)
                const dx = Math.cos(angle)
                const dy = Math.sin(angle)
                // In UV space, so the aspect ratio counts.
                const dirLen = Math.sqrt((dx / width) ** 2 + (dy / height) ** 2)
                let maxAngle = 0

                for (let s = 1; s <= steps; s++) {
                    const t = (s / steps) ** power
                    const sx = x + dx * radius * t
                    const sy = y + dy * radius * t
                    const sampleH = sampleLum(sx, sy)
                    const heightDiff = sampleH - centerH
                    const dist = radius * t
                    const horizonAngle = Math.atan2(heightDiff, dist * dirLen)
                    maxAngle = Math.max(maxAngle, horizonAngle)
                }

                occlusion += Math.sin(Math.max(0, Math.min(PI * 0.5, maxAngle)))
            }

            occlusion /= samples
            let ao = 1.0 - occlusion * intensity
            ao = Math.min(1, Math.max(0, ao))

            const v = Math.round(ao * 255)
            const i = (y * width + x) * 4
            out[i] = v; out[i + 1] = v; out[i + 2] = v; out[i + 3] = 255
        }
    }

    return out
}

/** The GPU path, shared by the executor and the script API. */
export function runAmbientOcclusionGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<AmbientOcclusionParams>): GPUOpResult {
    const wrap = resolveEdges(params.edges, input)
    const result = gpu.compileAndRunShader(
        AO_KERNEL.forPlatform(wrap),
        input.textureId,
        input.width,
        input.height,
        params.radius ?? 16, params.intensity ?? 1.0, params.samples ?? 16, 0,
    )
    if (!result || !result.textureId) return { error: result?.error || "Ambient Occlusion shader failed" }
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: wrap }
}

export const ambientOcclusionNode: NodeDefinition<"ambientOcclusion"> = {
    type: "ambientOcclusion",
    displayName: "Ambient Occlusion",
    description: "Darkens the creases and corners of a height map, like soft contact shadows",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },
    icon: "eye-off",

    ports: {
        inputs: [{ id: "in-image", name: "Height", type: "image" }],
        outputs: [{ id: "out-image", name: "AO", type: "image" }],
    },

    parameters: {
        radius: {
            type: "slider",
            label: "Radius",
            description: "Search radius in pixels for occlusion testing",
            default: 16,
            min: 2,
            max: 64,
            step: 1,
        },
        intensity: {
            type: "slider",
            label: "Intensity",
            description: "Occlusion darkening strength",
            default: 1.0,
            min: 0.1,
            max: 5,
            step: 0.1,
        },
        samples: {
            type: "slider",
            label: "Samples",
            description: "Number of directions to sample (higher = smoother, slower)",
            default: 16,
            min: 4,
            max: 64,
            step: 4,
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): AmbientOcclusionParams {
        return {
            radius: 16,
            intensity: 1.0,
            samples: 16,
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: AmbientOcclusionParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const inputHandle = input.handle
        const radius = params.radius ?? 16
        const intensity = params.intensity ?? 1.0
        const samples = params.samples ?? 16
        const wrap = resolveEdges(params.edges, inputHandle)

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const r = runAmbientOcclusionGPU(gpu, { textureId, width: inputHandle.width, height: inputHandle.height, tiles: inputHandle.tiles }, params)
            return "error" in r ? undefined : gpuOpOutputs("ao", r)
        } : null

        return runKernelOrFallback(context, "Ambient Occlusion", kernel, () => {
            if (context.gpu && textureId) {
                const readback = context.gpu.readbackTexture(textureId)
                if (readback) {
                    const outData = executeCPU(readback.data, readback.width, readback.height, radius, intensity, samples, wrap)
                    const handle = markTiles(createCPUImageHandle("ao", readback.width, readback.height), wrap)
                    handle.data.set(outData)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }

            if (!inputHandle.isGPU) {
                const outData = executeCPU(inputHandle.data, inputHandle.width, inputHandle.height, radius, intensity, samples, wrap)
                const handle = markTiles(createCPUImageHandle("ao", inputHandle.width, inputHandle.height), wrap)
                handle.data.set(outData)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }

            return [{ portId: "out-image", output: { type: "error", message: "No image data available" } }]
        })
    },
}
