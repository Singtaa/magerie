// Flat 2D lit preview of a material bundle. Material / Material Blend bake a
// default-lit version into their bundle's `preview` (the in-body thumbnail);
// Material Preview runs the same shader with user lighting. Living here keeps
// the callers from drifting. Output matches the albedo's size, or the first
// map's with a size of its own when the albedo is one colour (_mixSize.ts).

import type { ImageHandle, GPUContext } from "../../pipeline"
import { defineFilterKernel } from "../_kernel"
import { mixOutputSize } from "../_mixSize"

// Texture slots: 0=albedo(read), 1=albedo(sampled), 2=output(write),
//                3=normal(sampled), 4=roughness(sampled, R), 5=metallic(sampled, R),
//                6=ao(sampled, R), 7=emissive(sampled, RGB), 8=opacity(sampled, R)
//
// ao scales the AMBIENT term only: occlusion darkens indirect light, never
// the key light, or every crevice reads as a hole. emissive is COLOUR: sRGB
// decoded like albedo and added before the tonemap so it blooms through the
// same knee. opacity drives output alpha. `height` does not shade a flat
// preview; it rides the bundle for export.
// Params packing:
//   params.x = lightAngle      (radians; 0 = +X)
//   params.y = lightElevation  (radians; pi/2 = straight on)
//   params.z = lightStrength   (1.0 by default)
//   params.w = ambient         (0.15 by default; keeps shadow side readable)
//
// Colour space: albedo is sRGB-encoded (what a hex colour in a ramp means),
// decoded with pow(2.2), lit in linear, re-encoded with pow(1/2.2).
// Roughness and metallic are DATA, consumed linearly. Skipping the decode
// lifts sRGB twice and washes every material out.
//
// Lighting: single directional light + ambient, metalness workflow. specColor =
// mix(0.04, albedo, metallic); diffuse *= (1 - metallic). Roughness maps to a
// Blinn-Phong exponent (exp2(10*(1-r)+1)) with an energy-ish normalization so a
// polished (low-roughness) surface reads as a tight bright glint. View is
// straight-on (0,0,1) for the flat 2D preview. Tonemap is a soft-knee curve:
// identity below the knee (dielectric midtones keep their pre-metallic
// brightness) then a C1 shoulder that asymptotes to 1 so the glint blooms
// without banding.

// `edges`: the Toksvig 3x3 of normals reads round the edge on a tiling
// material (Material Preview on Edges Auto follows its maps' `tiles`).
export const MATERIAL_LIT_KERNEL = defineFilterKernel({
    name: "materialLitPreview",
    edges: true,
    extraInputs: 6,
    body: `
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    float lightAngle = params.x;
    float lightElev  = params.y;
    float strength   = params.z;
    float ambient    = params.w;

    // Light direction in tangent-space conventions: +Z is out of the surface,
    // +X is image-right, +Y is image-up.
    float cosE = cos(lightElev);
    float3 L = float3(cos(lightAngle) * cosE, sin(lightAngle) * cosE, sin(lightElev));

    // Tangent-space normal: unpack [0,1] to [-1,1]. Flip Y so a "bump up
    // in image space" maps to +Y here (image rows grow downward; matches
    // the convention used by the normalMap filter). #430 Part 6: also gather a
    // 3x3 neighbourhood of unpacked normals for Toksvig specular AA - where the
    // normal varies within a texel the average shrinks (|Navg| < 1), which widens
    // the specular lobe below and kills sub-pixel glint aliasing / fins.
    INPUT_N_DIMS(3, nw, nh);
    float2 nTexel = 1.0 / float2(nw, nh);
    float3 nAvg = float3(0.0, 0.0, 0.0);
    for (int ndy = -1; ndy <= 1; ndy++) {
        for (int ndx = -1; ndx <= 1; ndx++) {
            float3 s = SAMPLE_INPUT_N(3, uv + float2(ndx, ndy) * nTexel).rgb;
            nAvg += normalize(float3(s.r * 2.0 - 1.0, (1.0 - s.g) * 2.0 - 1.0, s.b * 2.0 - 1.0));
        }
    }
    float navgLen = length(nAvg / 9.0);

    float3 nSample = SAMPLE_INPUT_N(3, uv).rgb;
    float3 N = normalize(float3(nSample.r * 2.0 - 1.0,
                                (1.0 - nSample.g) * 2.0 - 1.0,
                                nSample.b * 2.0 - 1.0));

    float4 albedoSample = SAMPLE_INPUT(uv);
    // UN-PREMULTIPLY first (2026-08-22 review). Stored albedo is premultiplied,
    // so albedoSample.rgb already carries its own alpha. Decoding and lighting
    // that value made the diffuse term carry alpha while the specular floor
    // (0.04 on a dielectric) and the emissive term did not, and gamma-encoding
    // a premultiplied value is not premultiplied gamma. Working in STRAIGHT
    // space and premultiplying once at the end makes every term consistent,
    // and is exactly identity at alpha = 1 - the overwhelmingly common case.
    float3 albedoStraight = albedoSample.a > 0.0
        ? albedoSample.rgb / albedoSample.a
        : float3(0.0, 0.0, 0.0);
    // sRGB -> linear (#580). Albedo is the only COLOUR input; roughness and
    // metallic are data channels and stay linear. Without this the lighting
    // maths runs on sRGB-encoded values and the closing pow(color, 1/2.2)
    // lifts them a second time, so authored gold (#d8ab4a, chroma 0.66)
    // rendered at chroma 0.23. Exponent 2.2 rather than the piecewise sRGB
    // EOTF so the decode and the encode below are exact inverses.
    float3 albedo = pow(albedoStraight, float3(2.2, 2.2, 2.2));
    float roughness = clamp(SAMPLE_INPUT_N(4, uv).r, 0.04, 1.0);
    float metallic  = clamp(SAMPLE_INPUT_N(5, uv).r, 0.0, 1.0);
    float ao        = clamp(SAMPLE_INPUT_N(6, uv).r, 0.0, 1.0);
    float opacity   = clamp(SAMPLE_INPUT_N(8, uv).r, 0.0, 1.0);
    // Emissive is colour, so it decodes like albedo (#580).
    float3 emissive = pow(SAMPLE_INPUT_N(7, uv).rgb, float3(2.2, 2.2, 2.2));

    // Metalness workflow: metals have no diffuse and tint the highlight with
    // albedo; dielectrics keep a fixed 4% specular.
    float3 diffuseColor = albedo * (1.0 - metallic);
    float3 specColor    = mix(float3(0.04, 0.04, 0.04), albedo, metallic);

    // Blinn-Phong: half-vector against a straight-on viewer.
    float3 V = float3(0.0, 0.0, 1.0);
    float3 H = normalize(L + V);
    float shininess = exp2(10.0 * (1.0 - roughness) + 1.0);
    shininess = min(shininess, 512.0);   // #430 Part 6b: cap the peak sharpness
    // #430 Part 6a: Toksvig - widen the lobe where the normal varies within a texel.
    shininess = shininess * navgLen / (1.0 + shininess * (1.0 - navgLen));
    float specNorm  = (shininess + 8.0) / 8.0;   // tighter glint -> brighter peak

    float NdotL = max(dot(N, L), 0.0);
    float NdotH = max(dot(N, H), 0.0);
    float spec  = pow(NdotH, shininess) * specNorm;

    float3 diffuse  = diffuseColor * (NdotL * strength + ambient * ao);
    float3 specular = specColor * spec * NdotL * strength;
    // Ambient floor for metals (#431): diffuseColor -> 0 as metallic -> 1, so its
    // ambient term vanishes and the slider does nothing on a metal. Adding
    // ambient*albedo*metallic (combined with the diffuse's albedo*(1-metallic)*ambient)
    // reaches a full ambient*albedo floor at every metalness. This term is exactly 0
    // at metallic=0, so dielectrics stay byte-identical.
    float3 color = diffuse + specular + ambient * ao * albedo * metallic + emissive;

    // Soft-knee tonemap (#427): identity below the knee so dielectric midtones
    // keep their pre-metallic brightness, then a C1 shoulder that asymptotes to
    // 1 so the glint still blooms without banding. Then gamma.
    const float K = 0.8;
    float3 shoulder = K + (1.0 - K) * (1.0 - exp(-(color - K) / (1.0 - K)));
    color = mix(color, shoulder, step(float3(K, K, K), color));
    color = pow(clamp(color, 0.0, 1.0), float3(1.0 / 2.2, 1.0 / 2.2, 1.0 / 2.2));
    // #427 Phase 2: propagate the source albedo alpha, so a transparent-bg
    // material stays transparent through Preview / Light / baked thumbnails.
    // PREMULTIPLY by that same alpha (2026-08-22 review): this port feeds real
    // filters, compositing and export, all of which blend premultiplied. RGB
    // left at full brightness made a 50%-opacity material paint at ~93% of its
    // solid value, and let emissive glow at 229/255 over a fully transparent
    // background.
    float outA = albedoSample.a * opacity;
    WRITE_OUTPUT(float4(color * outA, outA));`,
})

// Top-left, mid elevation: "sunlight from the upper left".
export const DEFAULT_LIGHT_ANGLE = (3 * Math.PI) / 4
export const DEFAULT_LIGHT_ELEVATION = Math.PI / 4

export const LIGHT_STRENGTH = 1.0
export const AMBIENT = 0.15

// When no map exposes dimensions.
const LIT_PREVIEW_FALLBACK_RESOLUTION = 512

export type LitPreviewResult =
    | { textureId: string; width: number; height: number }
    | { error: string }

/** Trailing object rather than more positional params: the signature is
 *  already nine deep. */
export interface LitPreviewExtras {
    ao?: ImageHandle
    emissive?: ImageHandle
    opacity?: ImageHandle
    /** Read the normals round the edge (a tiling material); default clamps. */
    wrap?: boolean
}

/** The returned texture is at refcount 1: the caller releases it. Returns
 *  `{ error }` without a GPU, for a CPU-only albedo, or on shader failure. */
export function renderLitPreview(
    gpu: GPUContext | undefined,
    albedo: ImageHandle,
    normal: ImageHandle | undefined,
    lightAngle: number,
    lightElevation: number,
    roughness?: ImageHandle,
    metallic?: ImageHandle,
    // Material Preview exposes strength + ambient; the baked thumbnails keep
    // the defaults.
    strength: number = LIGHT_STRENGTH,
    ambient: number = AMBIENT,
    extras?: LitPreviewExtras,
): LitPreviewResult {
    if (!gpu || !albedo.isGPU || !albedo.textureId) {
        return { error: "Lit preview requires a GPU material (no CPU path in v1)" }
    }

    const size = mixOutputSize([albedo, normal, roughness, metallic, extras?.ao, extras?.emissive, extras?.opacity])
    const width = size?.width || LIT_PREVIEW_FALLBACK_RESOLUTION
    const height = size?.height || LIT_PREVIEW_FALLBACK_RESOLUTION

    // Channels the bundle omits get a 1x1 default: flat normal (0,0,1),
    // roughness 0.5, metallic 0, ao 1 (unoccluded), emissive 0, opacity 1.
    const temps: string[] = []
    const bind = (h: ImageHandle | undefined, r: number, g: number, b: number): string => {
        if (h?.isGPU && h.textureId) return h.textureId
        const id = gpu.createBlankTexture(1, 1, r, g, b, 1.0)
        temps.push(id)
        return id
    }

    const normalTexId = bind(normal, 0.5, 0.5, 1.0)
    const roughnessTexId = bind(roughness, 0.5, 0.5, 0.5)
    const metallicTexId = bind(metallic, 0.0, 0.0, 0.0)
    const aoTexId = bind(extras?.ao, 1.0, 1.0, 1.0)
    const emissiveTexId = bind(extras?.emissive, 0.0, 0.0, 0.0)
    const opacityTexId = bind(extras?.opacity, 1.0, 1.0, 1.0)

    const result = gpu.compileAndRunShader(
        MATERIAL_LIT_KERNEL.forPlatform(extras?.wrap === true),
        albedo.textureId,
        width,
        height,
        lightAngle,
        lightElevation,
        strength,
        ambient,
        // Slots 3..8, in the order the shader declares them.
        [normalTexId, roughnessTexId, metallicTexId, aoTexId, emissiveTexId, opacityTexId],
    )

    for (const id of temps) gpu.releaseTexture(id)

    if (!result || !result.textureId) {
        return { error: result?.error || "Lit preview shader failed" }
    }

    return { textureId: result.textureId, width, height }
}
