// Lit-preview shader parity tests (issue #193 Wave E #7).
//
// The HLSL half only executes on Windows in production
// (`magerie.platform === "windows"`) but is testable on macOS via
// pure-string emission, so a refactor gets a signal before a Windows
// binary is in hand.
//
// MATERIAL_LIT_KERNEL.msl ↔ .hlsl: pin the structural parity of the
// lit-preview kernel's two emitted dialects (one body since the
// single-source sweep; js/tests/kernel-sweep-a.test.tsx pins the
// pixels against the retired hand-written twins).

import { describe, test, expect } from "./framework"
import { MATERIAL_LIT_KERNEL } from "../src/nodes/material/litPreview"

const MATERIAL_LIT_SHADER_MSL = MATERIAL_LIT_KERNEL.msl
const MATERIAL_LIT_SHADER_HLSL = MATERIAL_LIT_KERNEL.hlsl
import { LUMA_PRELUDE_MSL } from "../src/nodes/_luma"

// MATERIAL_LIT_SHADER_MSL ↔ _HLSL parity

describe("Material lit-preview shader — MSL/HLSL parity", () => {
    test("both shaders declare the same texture slots + params buffer", () => {
        // The binding contract IS the cross-platform invariant — slot drift
        // shows up as silent visual mis-renders, not compile errors.
        expect(MATERIAL_LIT_SHADER_MSL).toContain("[[texture(1)]]")  // sampled albedo
        expect(MATERIAL_LIT_SHADER_MSL).toContain("[[texture(2)]]")  // output
        expect(MATERIAL_LIT_SHADER_MSL).toContain("[[texture(3)]]")  // sampled normal
        expect(MATERIAL_LIT_SHADER_MSL).toContain("[[buffer(0)]]")

        expect(MATERIAL_LIT_SHADER_HLSL).toContain("register(t1)")  // sampled albedo
        expect(MATERIAL_LIT_SHADER_HLSL).toContain("register(u0)")  // output
        expect(MATERIAL_LIT_SHADER_HLSL).toContain("register(t3)")  // sampled normal
        expect(MATERIAL_LIT_SHADER_HLSL).toContain("register(b0)")  // params
        expect(MATERIAL_LIT_SHADER_HLSL).toContain("register(s0)")  // sampler
    })

    test("both shaders use the same 8x8 threadgroup size", () => {
        // Drift here changes per-pixel work distribution — not a visual bug
        // per se, but a perf regression that's hard to attribute later.
        expect(MATERIAL_LIT_SHADER_MSL).toContain("kernel void shaderMain")
        expect(MATERIAL_LIT_SHADER_HLSL).toContain("[numthreads(8, 8, 1)]")
    })

    test("both shaders apply the same lighting decomposition", () => {
        // The L vector construction is the load-bearing math — a sign flip
        // or coordinate-system change here puts the highlight on the wrong
        // side of the material, on one platform only.
        const sharedFragments = [
            "float lightAngle = params.x;",
            "float lightElev  = params.y;",
            "float strength   = params.z;",
            "float ambient    = params.w;",
            "float cosE = cos(lightElev);",
            "float3 L = float3(cos(lightAngle) * cosE, sin(lightAngle) * cosE, sin(lightElev));",
            "(1.0 - nSample.g) * 2.0 - 1.0",  // Y-flip is the convention pin
            "float NdotL = max(dot(N, L), 0.0);",
            // #427 Phase 1: Blinn-Phong metallic decomposition, identical in both.
            "float3 H = normalize(L + V);",
            "float shininess = exp2(10.0 * (1.0 - roughness) + 1.0);",
            "float NdotH = max(dot(N, H), 0.0);",
            "float3 diffuse  = diffuseColor * (NdotL * strength + ambient * ao);",
            "float3 specular = specColor * spec * NdotL * strength;",
            "float3 color = diffuse + specular + ambient * ao * albedo * metallic + emissive;",
            // #586 channels. AO scales the AMBIENT term only - if it ever
            // multiplies NdotL as well, every crevice reads as a hole. Emissive
            // is added pre-tonemap so it blooms through the same knee.
            // Soft-knee tonemap shoulder — identical in both twins (#427).
            "float3 shoulder = K + (1.0 - K) * (1.0 - exp(-(color - K) / (1.0 - K)));",
        ]
        for (const frag of sharedFragments) {
            expect(MATERIAL_LIT_SHADER_MSL).toContain(frag)
            expect(MATERIAL_LIT_SHADER_HLSL).toContain(frag)
        }
    })

    test("HLSL samples through SampleLevel(..., 0) — Sample is unavailable in compute", () => {
        // Compute shaders have no derivatives; .Sample() is a no-op silent
        // failure. The body samples through SAMPLE_INPUT_N, whose HLSL
        // expansion is SampleLevel; pin both so a rewrite to .Sample() is caught.
        expect(MATERIAL_LIT_SHADER_HLSL).toContain("SampleLevel(linearSampler, float2(_uv), 0)")
        expect(MATERIAL_LIT_SHADER_HLSL.includes(".Sample(")).toBe(false)
        // MSL has access::sample / sampler — different API entirely.
        expect(MATERIAL_LIT_SHADER_MSL).toContain(".sample(linearSampler, float2(_uv))")
        for (const src of [MATERIAL_LIT_SHADER_MSL, MATERIAL_LIT_SHADER_HLSL]) {
            expect(src).toContain("SAMPLE_INPUT_N(3, uv)")
            expect(src).toContain("SAMPLE_INPUT(uv)")
        }
    })

    test("both shaders apply the same gamma curve", () => {
        // One body, so the 1/2.2 exponent against the clamp is textually
        // identical in both dialects (the splat is spelled out: the scalar
        // form float3(1.0 / 2.2) is MSL-only).
        for (const src of [MATERIAL_LIT_SHADER_MSL, MATERIAL_LIT_SHADER_HLSL]) {
            expect(src).toContain("pow(clamp(color, 0.0, 1.0), float3(1.0 / 2.2, 1.0 / 2.2, 1.0 / 2.2))")
        }
    })
})

// LUMA_PRELUDE — Rec.601 coefficient drift guard (issue #193 Wave E #13)

describe("LUMA_PRELUDE_MSL", () => {
    test("pins Rec.601 coefficients — drift guard for the shared prelude", () => {
        // The shared luma prelude is the single source of truth for
        // grayscale conversion across ~9 shader files. A change here is
        // a deliberate convention shift (e.g. switching to Rec.709) —
        // pin the canonical values so it shows up as a reviewable diff,
        // not a silent regression that touches every consumer kernel.
        expect(LUMA_PRELUDE_MSL).toContain("float luma(float3 rgb)")
        expect(LUMA_PRELUDE_MSL).toContain("dot(rgb, float3(0.299, 0.587, 0.114))")
    })
})
