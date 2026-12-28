// A pillowed height map from a mask: edges ramp 0 -> 1 over `distance` px of
// inset onto a flat plateau. Shares the JFA helper with `distance` ("inside"
// mode) and its remap kernel with `distance` as the normaliser; a dedicated
// node rather than distance + Levels because it is the core of many recipes
// and one node skips the intermediate texture. The CPU fallback (chamfer DT)
// is for tests with no GPU.
//
// `edges`: on a tiling mask (or distance) every pass reads round the edge,
// the JFA measures the short way round, and both outputs tile.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { applyGaussianBlur } from "../../_gaussianBlur"
import type { BevelParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import {
    runJFASeedTransform,
    JFA_DISTANCE_REMAP_KERNEL,
    JFA_BEVEL_NORMAL_KERNEL,
    BEVEL_DIST_HEIGHT_KERNEL,
    BEVEL_DIST_NORMAL_KERNEL,
    chamferDistanceCPU,
} from "../../_jfaDistance"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"

const LUMA_R = 0.299
const LUMA_G = 0.587
const LUMA_B = 0.114

// Smooths the Voronoi-cell sawtooth in the analytic normal: an artifact fix,
// not a look knob. Measured on the acceptance ring: 2 px left the apex normal's
// R maxDelta at ~9, 5 px brings it to <= 2 (raw 35-57).
const NORMAL_REG_RADIUS = 5

export const bevelNode: NodeDefinition<"bevel"> = {
    type: "bevel",
    displayName: "Bevel",
    description: "Turns a flat shape into a raised bevel that rises from its edges",
    category: "FILTERS",
    family: "shadowGlow",
    capabilities: { followsInput: true },

    ports: {
        inputs: [
            { id: "in-image", name: "Mask", type: "image" },
            // An exact signed distance (SDF Shape's out-distance): when wired, JFA is
            // skipped and height + normal come from the smooth field.
            { id: "in-distance", name: "Distance", type: "image" },
        ],
        outputs: [
            { id: "out-image", name: "Height", type: "image" },
            // Packed like NormalMap: wires straight into Material.normal.
            { id: "out-normal", name: "Normal", type: "image" },
        ],
    },

    parameters: {
        distance: {
            type: "slider",
            label: "Distance",
            description: "Bevel inset width in pixels. The edge ramp goes from 0 to 1 across this many pixels.",
            default: 20,
            min: 1,
            max: 256,
            step: 1,
        },
        threshold: {
            type: "slider",
            label: "Threshold",
            description: "Luma threshold for binarisation.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        normalIntensity: {
            type: "slider",
            label: "Normal Intensity",
            description: "Scales the out-normal tilt. At 1 the bevel is as tall as it is wide: a quarter-round (Rounded) or a 45-degree chamfer (Linear). The height output is unaffected.",
            default: 1,
            min: 0,
            max: 10,
            step: 0.01,
        },
        profile: {
            type: "select",
            label: "Profile",
            description: "Bevel cross-section. Rounded is a true sphere (glossy dome); chisel is an eased face. Applied analytically to BOTH height and normal - no Sobel.",
            default: "linear",
            options: [
                { label: "Linear", value: "linear" },
                { label: "Rounded", value: "rounded" },
                { label: "Chisel", value: "chisel" },
            ],
        },
        smoothing: {
            type: "slider",
            label: "Smoothing",
            description: "Gaussian blur radius (px) on the height. Soft-pillow look; melts residual chatter. 0 = crisp.",
            default: 0,
            min: 0,
            max: 10,
            step: 0.5,
        },
        edges: EDGES_PARAM,
    },

    // v2 (#1214): the out-normal is as tall as the bevel is wide. v1 took the
    // height as 1 px however wide the bevel, so its tilt was 1 / distance of
    // v2's at the same intensity: dividing by the saved distance keeps an old
    // board's pixels. Omitted keys held the v1 defaults (Distance 20,
    // Intensity 1). There is no Intensity port, so no wire to convert.
    paramsVersion: 2,
    migrateParams(fromVersion: number, params: Record<string, unknown>): Record<string, unknown> {
        if (fromVersion < 2) {
            const distance = Math.max(1, typeof params.distance === "number" ? params.distance : 20)
            const intensity = typeof params.normalIntensity === "number" ? params.normalIntensity : 1
            params.normalIntensity = intensity / distance
        }
        return params
    },

    getDefaultParams(): BevelParams {
        return {
            distance: 20,
            threshold: 0.5,
            smoothing: 0,
            normalIntensity: 1,
            profile: "linear",
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: BevelParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const distInput = context.getInput("in-distance")
        const distGold = distInput?.type === "image" && distInput.handle.isGPU && !!distInput.handle.textureId

        const input = context.getInput("in-image")
        if (!distGold && (!input || input.type !== "image")) {
            return waitingFor("in-image")
        }

        const dimSource = distGold ? distInput.handle : (input as Extract<typeof input, { type: "image" }>).handle
        const w = dimSource.width
        const h = dimSource.height

        const distance = Math.max(1, params.distance ?? 20)
        const threshold = Math.max(0, Math.min(1, params.threshold ?? 0.5))
        const smoothingRadius = Math.round(Math.max(0, params.smoothing ?? 0))
        const normalIntensity = Math.max(0, params.normalIntensity ?? 1)
        const profileMode = params.profile === "rounded" ? 1 : params.profile === "chisel" ? 2 : 0
        // The input that drives the bevel (the distance when wired) decides Auto.
        const wrap = resolveEdges(params.edges, dimSource)

        // Normal = central differences of d.
        if (distGold && context.gpu?.compileAndRunShader && distInput?.type === "image" && distInput.handle.isGPU && distInput.handle.textureId) {
            const dtex = distInput.handle.textureId
            const height = context.gpu.compileAndRunShader(
                BEVEL_DIST_HEIGHT_KERNEL.forPlatform(), dtex, w, h,
                distance, profileMode, 0, 0, undefined, undefined, ShaderOutputFormat.RGBA16F,
            )
            const normal = context.gpu.compileAndRunShader(
                BEVEL_DIST_NORMAL_KERNEL.forPlatform(wrap), dtex, w, h,
                distance, normalIntensity, profileMode, 0, undefined, undefined, ShaderOutputFormat.RGBA16F,
            )
            if (height?.textureId && height.textureId.length > 0) {
                let outTexId = height.textureId
                if (smoothingRadius >= 1) {
                    const smoothed = applyGaussianBlur(context.gpu, outTexId, w, h, smoothingRadius, wrap)
                    if (smoothed) { context.gpu.releaseTexture(outTexId); outTexId = smoothed }
                }
                const outputs: PortOutput[] = [{
                    portId: "out-image",
                    output: { type: "image", handle: markTiles(createGPUImageHandle("bevel", outTexId, w, h), wrap) },
                }]
                if (normal?.textureId && normal.textureId.length > 0) {
                    outputs.push({
                        portId: "out-normal",
                        output: { type: "image", handle: markTiles(createGPUImageHandle("bevel-normal", normal.textureId, w, h), wrap) },
                    })
                }
                return outputs
            }
            if (normal?.textureId) context.gpu.releaseTexture(normal.textureId)
            // Distance-path failure with no mask -> error; else fall through to mask.
            if (!input || input.type !== "image") {
                return [{ portId: "out-image", output: { type: "error", message: "Bevel distance path failed" } }]
            }
        }

        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }
        const handle = input.handle

        const textureId = gpuTextureId(handle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const jfa = runJFASeedTransform(
                gpu, textureId, w, h, threshold, "inside", wrap,
            )
            if (jfa) {
                // 16F: 8-bit slope levels show as facets under a metallic specular.
                const remap = gpu.compileAndRunShader(
                    JFA_DISTANCE_REMAP_KERNEL.forPlatform(wrap), jfa.seedTextureId, w, h,
                    distance, profileMode, 0, 0,
                    undefined, undefined, ShaderOutputFormat.RGBA16F,
                )
                const normal = gpu.compileAndRunShader(
                    JFA_BEVEL_NORMAL_KERNEL.forPlatform(wrap), jfa.seedTextureId, w, h,
                    distance, threshold, normalIntensity, profileMode,
                    [textureId], undefined, ShaderOutputFormat.RGBA16F,
                )
                gpu.releaseTexture(jfa.seedTextureId)

                // The seed direction jumps at each Voronoi cell boundary: a
                // NORMAL_REG_RADIUS Gaussian on the packed normal removes the
                // sawtooth; the lit consumer re-normalizes.
                let normalTexId: string | null = normal?.textureId && normal.textureId.length > 0 ? normal.textureId : null
                if (normalTexId) {
                    const reg = applyGaussianBlur(gpu, normalTexId, w, h, NORMAL_REG_RADIUS, wrap)
                    if (reg) {
                        gpu.releaseTexture(normalTexId)
                        normalTexId = reg
                    }
                }

                if (remap?.textureId && remap.textureId.length > 0) {
                    let outTexId = remap.textureId
                    if (smoothingRadius >= 1) {
                        const smoothed = applyGaussianBlur(gpu, outTexId, w, h, smoothingRadius, wrap)
                        if (smoothed) {
                            gpu.releaseTexture(outTexId)
                            outTexId = smoothed
                        }
                    }
                    const outputs: PortOutput[] = [{
                        portId: "out-image",
                        output: { type: "image", handle: markTiles(createGPUImageHandle("bevel", outTexId, w, h), wrap) },
                    }]
                    if (normalTexId) {
                        outputs.push({
                            portId: "out-normal",
                            output: { type: "image", handle: markTiles(createGPUImageHandle("bevel-normal", normalTexId, w, h), wrap) },
                        })
                    }
                    return outputs
                }
                if (normalTexId) gpu.releaseTexture(normalTexId)
            }
            return undefined
        } : null

        return runKernelOrFallback(context, "Bevel", kernel, () => {
            let src: Uint8Array | undefined
            if (context.gpu && handle.isGPU && handle.textureId) {
                const readback = context.gpu.readbackTexture(handle.textureId)
                if (readback) src = readback.data
            }
            if (!src && !handle.isGPU) src = handle.data
            if (!src) {
                return [{
                    portId: "out-image",
                    output: { type: "error", message: "Bevel could not access input pixels" },
                }]
            }

            const thresh255 = threshold * 255

            // FG carries distance to BG.
            const dist = new Float32Array(w * h)
            for (let y = 0; y < h; y++) {
                if ((y & 63) === 0 && context.isCancelled()) {
                    return [{ portId: "out-image", output: { type: "empty" } }]
                }
                for (let x = 0; x < w; x++) {
                    const si = (y * w + x) * 4
                    const luma = src[si] * LUMA_R + src[si + 1] * LUMA_G + src[si + 2] * LUMA_B
                    dist[y * w + x] = luma >= thresh255 ? Infinity : 0
                }
            }

            chamferDistanceCPU(dist, w, h, wrap)

            const out = createCPUImageHandle("bevel", w, h)
            const outData = out.data!
            for (let i = 0; i < w * h; i++) {
                const d = dist[i]
                const norm = d === Infinity ? 1 : Math.min(1, d / distance)
                const v = Math.round(norm * 255)
                const oi = i * 4
                outData[oi] = v
                outData[oi + 1] = v
                outData[oi + 2] = v
                outData[oi + 3] = 255
            }

            // The analytic normal is GPU-only: flat-up here.
            const normalHandle = createCPUImageHandle("bevel-normal", w, h)
            const nd = normalHandle.data!
            for (let i = 0; i < w * h; i++) {
                const oi = i * 4
                nd[oi] = 128; nd[oi + 1] = 128; nd[oi + 2] = 255; nd[oi + 3] = 255
            }
            return [
                { portId: "out-image", output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("bevel", out, context.gpu), wrap) } },
                { portId: "out-normal", output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("bevel-normal", normalHandle, context.gpu), wrap) } },
            ]
        })
    },
}
