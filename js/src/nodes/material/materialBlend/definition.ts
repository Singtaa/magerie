// Mixes two materials channel by channel. One blend mode + opacity drives
// albedo; normals always combine via Reoriented Normal Mapping so the result
// stays unit length whatever the mode. The optional mask's red channel
// modulates the per-pixel blend factor.
//
// Output takes A's dimensions per channel, B sampled into A's space. If only
// B has a normal, the normal output is sized to B and A counts as flat-up, so
// RNM keeps a well-defined identity.
//
// Bundle outputs carry independent refs on every channel, as Material does,
// so evicting an upstream Image node cannot free a texture mid-flight.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle, GPUImageHandle, GPUContext } from "../../../pipeline"
import type { MaterialBlendParams, BlendMode } from "../../../node-types"
import { BLEND_MODE_MAP } from "../../blend"
import { cloneHandle, createCPUImageHandle, createGPUImageHandle, passThroughGPUHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { fitInputs, mixOutputSize } from "../../_mixSize"
import { renderLitPreview, DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, type LitPreviewExtras } from "../litPreview"
import { waitingFor } from "../../_waiting"

/** For the in-body thumbnail. Undefined without a GPU or on shader failure:
 *  the bundle is still valid and the preview falls back to raw albedo. */
function bakeDefaultLitPreview(
    label: string,
    albedo: ImageHandle,
    normal: ImageHandle | undefined,
    roughness: ImageHandle | undefined,
    metallic: ImageHandle | undefined,
    gpu: GPUContext | undefined,
    extras?: LitPreviewExtras,
): ImageHandle | undefined {
    if (!gpu) return undefined
    const result = renderLitPreview(
        gpu, albedo, normal, DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, roughness, metallic,
        undefined, undefined, extras,
    )
    if ("error" in result) return undefined
    return createGPUImageHandle(label, result.textureId, result.width, result.height)
}

// Scalars for a missing grayscale channel.
const ROUGHNESS_DEFAULT = 0.5
const METALLIC_DEFAULT = 0
const AO_DEFAULT = 1
const OPACITY_DEFAULT = 1

/** Same mode + opacity + mask path as albedo. The missing side is a 1x1
 *  scalar default. Undefined when neither side has a usable GPU texture. */
function blendGrayChannel(
    gpu: GPUContext,
    aChannel: ImageHandle | undefined,
    bChannel: ImageHandle | undefined,
    defaultVal: number,
    modeNum: number,
    opacity: number,
    maskTexId: string | null,
    label: string,
): ImageHandle | undefined {
    const aReal = aChannel && aChannel.isGPU && aChannel.textureId ? aChannel : null
    const bReal = bChannel && bChannel.isGPU && bChannel.textureId ? bChannel : null
    if (!aReal && !bReal) return undefined

    // The mix size rule (_mixSize.ts): A's map sets the size unless it is a
    // slider's 1x1 constant, and the other side is stretched to it.
    const fit = fitInputs([aReal, bReal], gpu)!
    const { width, height } = fit

    const temps: string[] = []
    const conform = (real: ImageHandle | null): string => {
        if (real && real.isGPU) return real.textureId
        const id = gpu.createBlankTexture(width, height, defaultVal, defaultVal, defaultVal, 1)
        temps.push(id)
        return id
    }

    const aTexId = conform(fit.handles[0])
    const bTexId = conform(fit.handles[1])

    let blendedId: string | null
    if (maskTexId) {
        const fullId = gpu.blendTextures(aTexId, bTexId, modeNum, 1.0)
        if (fullId && fullId.length > 0) {
            const lerp = gpu.compileAndRunShader(
                ALBEDO_MASK_LERP_KERNEL.forPlatform(),
                aTexId, width, height, opacity, 0, 0, 0, [fullId, maskTexId],
            )
            gpu.releaseTexture(fullId)
            blendedId = lerp?.textureId ?? null
        } else {
            blendedId = null
        }
    } else {
        const id = gpu.blendTextures(aTexId, bTexId, modeNum, opacity)
        blendedId = id && id.length > 0 ? id : null
    }

    for (const id of temps) gpu.releaseTexture(id)
    fit.release()

    return blendedId ? createGPUImageHandle(label, blendedId, width, height) : undefined
}

// Runs only with a mask: lerps from A toward the full-strength blend
// (gpu.blendTextures at opacity 1, in slot 3) by `opacity * mask.r`, rather
// than duplicating the engine's blend-mode switch.
//
// Texture slots: 0=A(read), 1=A(sampled), 2=output(write),
//                3=fullBlendedAB(sampled), 4=mask(sampled)
// Params packing: params.x = opacity

export const ALBEDO_MASK_LERP_KERNEL = defineFilterKernel({
    name: "materialBlendAlbedoMaskLerp",
    extraInputs: 2,
    body: `
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    float opacity = params.x;

    float4 a = SAMPLE_INPUT(uv);
    float4 blended = SAMPLE_INPUT_N(3, uv);
    float maskValue = SAMPLE_INPUT_N(4, uv).r;
    float t = clamp(opacity * maskValue, 0.0, 1.0);

    float4 outColor = mix(a, blended, t);
    WRITE_OUTPUT(outColor);`,
})

// Reoriented Normal Mapping (Christopher Oat, "Blending in Detail").
// Interpolating tangent-space normals denormalizes them and lights wrong; RNM
// combines base A with detail B into a proper unit vector.
//   - RNM(A, flat) = A    (a missing B passes A through)
//   - RNM(flat, B) = B    (a missing A propagates B)
// Output is `mix(A, RNM(A, B), opacity * mask)` re-normalised.
//
// The Y-flip on (un)pack matches the normalMap filter and Material Preview:
// "+Y in tangent space" is "image up".
//
// Texture slots: 0=Anormal(read), 1=Anormal(sampled), 2=output(write),
//                3=Bnormal(sampled), 4=mask(sampled)
// Params packing: params.x = opacity

export const NORMAL_RNM_KERNEL = defineFilterKernel({
    name: "materialBlendNormalRNM",
    extraInputs: 2,
    prelude: `
float3 unpackNormal(float3 s) {
    return float3(
        s.r * 2.0 - 1.0,
        (1.0 - s.g) * 2.0 - 1.0,
        s.b * 2.0 - 1.0
    );
}

float3 packNormal(float3 n) {
    float3 p = n * 0.5 + 0.5;
    return float3(p.r, 1.0 - p.g, p.b);
}`,
    body: `
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    float opacity = params.x;

    float3 nA = unpackNormal(SAMPLE_INPUT(uv).rgb);
    float3 nB = unpackNormal(SAMPLE_INPUT_N(3, uv).rgb);
    float maskValue = SAMPLE_INPUT_N(4, uv).r;
    float t = clamp(opacity * maskValue, 0.0, 1.0);

    // Reoriented Normal Mapping.
    float3 base = float3(nA.x, nA.y, nA.z + 1.0);
    float3 detail = float3(-nB.x, -nB.y, nB.z);
    float denom = max(base.z, 1e-6);
    float3 rnm = normalize(base * (dot(base, detail) / denom) - detail);

    float3 outNormal = normalize(mix(nA, rnm, t));
    WRITE_OUTPUT(float4(packNormal(outNormal), 1.0));`,
})

// Unpacks to (0, 0, 1): the identity normal, passing the other side through
// RNM unchanged.
const FLAT_NORMAL = { r: 0.5, g: 0.5, b: 1.0, a: 1.0 }

function rebundleHandle(
    label: string,
    handle: ImageHandle,
    gpu: GPUContext | undefined,
): ImageHandle {
    if (handle.isGPU) {
        if (gpu) return passThroughGPUHandle(label, handle, gpu)
        // No GPU: an empty CPU placeholder keeps the bundle well-formed (as
        // material/definition.ts rebundleHandle does).
        return createCPUImageHandle(label, handle.width, handle.height)
    }
    return cloneHandle(label, handle)
}

export const materialBlendNode: NodeDefinition<"materialBlend"> = {
    type: "materialBlend",
    displayName: "Material Blend",
    description: "Mixes two materials channel by channel, normals included",
    category: "BLEND",
    icon: "layers",

    ports: {
        inputs: [
            { id: "in-a", name: "A", type: "material" },
            { id: "in-b", name: "B", type: "material" },
            { id: "in-mask", name: "Mask", type: "image" },
        ],
        outputs: [
            { id: "out-material", name: "Material", type: "material" },
        ],
    },

    parameters: {
        mode: {
            type: "select",
            label: "Mode",
            description: "Blend mode applied to the albedo channel",
            default: "normal",
            options: [
                { label: "Normal", value: "normal" },
                { label: "Multiply", value: "multiply" },
                { label: "Screen", value: "screen" },
                { label: "Overlay", value: "overlay" },
                { label: "Soft Light", value: "softLight" },
                { label: "Hard Light", value: "hardLight" },
                { label: "Add", value: "add" },
                { label: "Darken", value: "darken" },
                { label: "Lighten", value: "lighten" },
                { label: "Color Dodge", value: "colorDodge" },
                { label: "Color Burn", value: "colorBurn" },
                { label: "Linear Burn", value: "linearBurn" },
                { label: "Vivid Light", value: "vividLight" },
                { label: "Linear Light", value: "linearLight" },
                { label: "Pin Light", value: "pinLight" },
                { label: "Difference", value: "difference" },
                { label: "Exclusion", value: "exclusion" },
                { label: "Subtract", value: "subtract" },
                { label: "Hue", value: "hue" },
                { label: "Saturation", value: "saturation" },
                { label: "Color", value: "color" },
                { label: "Luminosity", value: "luminosity" },
            ],
        },
        opacity: {
            type: "slider",
            label: "Opacity",
            description: "Uniform blend opacity (per-pixel when a mask is connected)",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
    },

    getDefaultParams(): MaterialBlendParams {
        return { mode: "normal", opacity: 1 }
    },

    async execute(
        params: MaterialBlendParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        const inputA = context.getInput("in-a")
        const inputB = context.getInput("in-b")
        const inputMask = context.getInput("in-mask")

        const aMaterial = inputA && inputA.type === "material" ? inputA : null
        const bMaterial = inputB && inputB.type === "material" ? inputB : null

        if (!aMaterial && !bMaterial) {
            return waitingFor(["in-a", "in-b"], "out-material")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-material", output: { type: "empty" } }]
        }

        // Single input: re-emit with independent refcounts, no blend.
        if (!aMaterial || !bMaterial) {
            const present = (aMaterial ?? bMaterial)!
            const albedo = rebundleHandle("materialBlend-albedo", present.albedo, context.gpu)
            const normal = present.normal
                ? rebundleHandle("materialBlend-normal", present.normal, context.gpu)
                : undefined
            const roughness = present.roughness
                ? rebundleHandle("materialBlend-roughness", present.roughness, context.gpu)
                : undefined
            const metallic = present.metallic
                ? rebundleHandle("materialBlend-metallic", present.metallic, context.gpu)
                : undefined
            // The extra channels ride through unchanged; dropping them would strip AO /
            // emissive / opacity / height from a material that merely passed through.
            const height = present.height
                ? rebundleHandle("materialBlend-height", present.height, context.gpu)
                : undefined
            const ao = present.ao
                ? rebundleHandle("materialBlend-ao", present.ao, context.gpu)
                : undefined
            const emissive = present.emissive
                ? rebundleHandle("materialBlend-emissive", present.emissive, context.gpu)
                : undefined
            const opacity = present.opacity
                ? rebundleHandle("materialBlend-opacity", present.opacity, context.gpu)
                : undefined
            const preview = bakeDefaultLitPreview(
                "materialBlend-preview", albedo, normal, roughness, metallic, context.gpu,
                { ao, emissive, opacity },
            )
            return [{
                portId: "out-material",
                output: { type: "material", albedo, normal, roughness, metallic, height, ao, emissive, opacity, preview },
            }]
        }

        // Both present: the blend needs the GPU.
        const aAlbedo = aMaterial.albedo
        const bAlbedo = bMaterial.albedo
        if (!context.gpu || !aAlbedo.isGPU || !aAlbedo.textureId
            || !bAlbedo.isGPU || !bAlbedo.textureId) {
            return [{
                portId: "out-material",
                output: { type: "error", message: "MaterialBlend requires GPU materials (no CPU path in v1)" },
            }]
        }
        const gpu = context.gpu

        const mode: BlendMode = params.mode ?? "normal"
        const opacity = Math.max(0, Math.min(1, params.opacity ?? 1))
        const modeNum = BLEND_MODE_MAP[mode] ?? 0

        const maskHandle = inputMask && inputMask.type === "image" ? inputMask.handle : null
        const maskTexId = (maskHandle?.isGPU && maskHandle.textureId)
            ? maskHandle.textureId
            : null

        // Albedo: without a mask, blendTextures does it in one pass. With one, run
        // blendTextures at opacity 1, then lerp from A toward it by `opacity*mask`.
        const albedoFit = fitInputs([aAlbedo, bAlbedo], gpu)!
        const albedoA = (albedoFit.handles[0] as GPUImageHandle).textureId
        const albedoB = (albedoFit.handles[1] as GPUImageHandle).textureId
        const albedoWidth = albedoFit.width
        const albedoHeight = albedoFit.height

        let blendedAlbedoTexId: string | undefined
        try {
            if (maskTexId) {
                const fullBlendedId = gpu.blendTextures(
                    albedoA, albedoB, modeNum, 1.0,
                )
                if (!fullBlendedId || fullBlendedId.length === 0) {
                    return [{
                        portId: "out-material",
                        output: { type: "error", message: "MaterialBlend: gpu.blendTextures failed (albedo pre-pass)" },
                    }]
                }
                const lerpResult = gpu.compileAndRunShader(
                    ALBEDO_MASK_LERP_KERNEL.forPlatform(),
                    albedoA,
                    albedoWidth, albedoHeight,
                    opacity, 0, 0, 0,
                    [fullBlendedId, maskTexId],
                )
                gpu.releaseTexture(fullBlendedId)
                if (!lerpResult || !lerpResult.textureId) {
                    return [{
                        portId: "out-material",
                        output: { type: "error", message: lerpResult?.error || "MaterialBlend: albedo mask-lerp shader failed" },
                    }]
                }
                blendedAlbedoTexId = lerpResult.textureId
            } else {
                const id = gpu.blendTextures(
                    albedoA, albedoB, modeNum, opacity,
                )
                if (!id || id.length === 0) {
                    return [{
                        portId: "out-material",
                        output: { type: "error", message: "MaterialBlend: gpu.blendTextures failed" },
                    }]
                }
                blendedAlbedoTexId = id
            }
        } finally {
            albedoFit.release()
        }

        const outAlbedoHandle = createGPUImageHandle(
            "materialBlend-albedo", blendedAlbedoTexId, albedoWidth, albedoHeight,
        )

        // Normal (RNM): sized by the mix size rule; the kernel samples both by uv.
        const aNormal = aMaterial.normal
        const bNormal = bMaterial.normal

        let outNormalHandle: ImageHandle | undefined
        if (aNormal || bNormal) {
            const normalSource = aNormal && aNormal.isGPU && aNormal.textureId
                ? { texId: aNormal.textureId, width: aNormal.width, height: aNormal.height, owns: false }
                : bNormal && bNormal.isGPU && bNormal.textureId
                    ? { texId: gpu.createBlankTexture(1, 1, FLAT_NORMAL.r, FLAT_NORMAL.g, FLAT_NORMAL.b, FLAT_NORMAL.a),
                        width: bNormal.width, height: bNormal.height, owns: true }
                    : null
            const normalDetail = bNormal && bNormal.isGPU && bNormal.textureId
                ? { texId: bNormal.textureId, owns: false }
                : { texId: gpu.createBlankTexture(1, 1, FLAT_NORMAL.r, FLAT_NORMAL.g, FLAT_NORMAL.b, FLAT_NORMAL.a),
                    owns: true }

            if (!normalSource) {
                // Neither normal has a usable GPU texture: output no normal rather than
                // wrong lighting.
                if (normalDetail.owns) gpu.releaseTexture(normalDetail.texId)
            } else {
                const maskForNormal = maskTexId
                    ?? gpu.createBlankTexture(1, 1, 1, 1, 1, 1)
                const ownsMaskForNormal = maskTexId === null

                const normalSize = mixOutputSize([
                    aNormal && aNormal.isGPU && aNormal.textureId ? aNormal : null,
                    bNormal && bNormal.isGPU && bNormal.textureId ? bNormal : null,
                ])!
                const rnmResult = gpu.compileAndRunShader(
                    NORMAL_RNM_KERNEL.forPlatform(),
                    normalSource.texId,
                    normalSize.width, normalSize.height,
                    opacity, 0, 0, 0,
                    [normalDetail.texId, maskForNormal],
                )

                if (normalSource.owns) gpu.releaseTexture(normalSource.texId)
                if (normalDetail.owns) gpu.releaseTexture(normalDetail.texId)
                if (ownsMaskForNormal) gpu.releaseTexture(maskForNormal)

                if (rnmResult && rnmResult.textureId) {
                    outNormalHandle = createGPUImageHandle(
                        "materialBlend-normal", rnmResult.textureId,
                        normalSize.width, normalSize.height,
                    )
                } else {
                    // Release the albedo side and surface a node error.
                    gpu.releaseTexture(blendedAlbedoTexId)
                    return [{
                        portId: "out-material",
                        output: { type: "error", message: rnmResult?.error || "MaterialBlend: RNM shader failed" },
                    }]
                }
            }
        }

        // Roughness / metallic: a side missing the channel uses its scalar default
        // (0.5 / 0).
        const outRoughnessHandle = blendGrayChannel(
            gpu, aMaterial.roughness, bMaterial.roughness, ROUGHNESS_DEFAULT,
            modeNum, opacity, maskTexId, "materialBlend-roughness",
        )
        const outMetallicHandle = blendGrayChannel(
            gpu, aMaterial.metallic, bMaterial.metallic, METALLIC_DEFAULT,
            modeNum, opacity, maskTexId, "materialBlend-metallic",
        )

        // Height blends too: a scalar field mixes meaningfully, unlike normals
        // (hence RNM).
        const outAoHandle = blendGrayChannel(
            gpu, aMaterial.ao, bMaterial.ao, AO_DEFAULT,
            modeNum, opacity, maskTexId, "materialBlend-ao",
        )
        const outOpacityHandle = blendGrayChannel(
            gpu, aMaterial.opacity, bMaterial.opacity, OPACITY_DEFAULT,
            modeNum, opacity, maskTexId, "materialBlend-opacity",
        )
        // Height and emissive only when a side carries them, so an all-absent pair
        // does not cost a flat black texture.
        const outHeightHandle = (aMaterial.height || bMaterial.height)
            ? blendGrayChannel(
                gpu, aMaterial.height, bMaterial.height, 0,
                modeNum, opacity, maskTexId, "materialBlend-height",
            )
            : undefined
        const outEmissiveHandle = (aMaterial.emissive || bMaterial.emissive)
            ? blendGrayChannel(
                gpu, aMaterial.emissive, bMaterial.emissive, 0,
                modeNum, opacity, maskTexId, "materialBlend-emissive",
            )
            : undefined

        const preview = bakeDefaultLitPreview(
            "materialBlend-preview", outAlbedoHandle, outNormalHandle,
            outRoughnessHandle, outMetallicHandle, context.gpu,
            { ao: outAoHandle, emissive: outEmissiveHandle, opacity: outOpacityHandle },
        )

        return [{
            portId: "out-material",
            output: {
                type: "material",
                albedo: outAlbedoHandle,
                normal: outNormalHandle,
                roughness: outRoughnessHandle,
                metallic: outMetallicHandle,
                height: outHeightHandle,
                ao: outAoHandle,
                emissive: outEmissiveHandle,
                opacity: outOpacityHandle,
                preview,
            },
        }]
    },
}
