// Single-source node kernels (js/src/nodes/_kernel.ts): parity pins for the
// pilot conversions (posterize, channelClamp, premultiplyAlpha).
//
// Each node used to ship two hand-written string constants (MSL + HLSL).
// Those retired sources are kept VERBATIM below as the reference: the emitted
// `kernel.msl` must produce byte-identical pixels to the old MSL on Mac, and
// the emitted `kernel.hlsl` byte-identical pixels to the old HLSL on Windows
// (that block is platform-gated here and runs on the Windows box). A third,
// GPU-free block pins the dialect hygiene of the emitted text.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { isWindowsPlatform } from "../src/utils"
import type { FilterKernel } from "../src/nodes/_kernel"
import { POSTERIZE_KERNEL } from "../src/nodes/filters/posterize/definition"
import { CHANNEL_CLAMP_KERNEL } from "../src/nodes/filters/channelClamp/definition"
import { PREMUL_ALPHA_KERNEL } from "../src/nodes/filters/premultiplyAlpha/definition"

// Retired hand-written sources (verbatim from the definitions before the
// conversion). Do not edit: they are the reference the emitter is pinned to.

const OLD_POSTERIZE_MSL = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    float levels = params.x;

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float4 color = inTex.read(gid);
    float levelsM1 = levels - 1.0;
    color.rgb = round(color.rgb * levelsM1) / levelsM1;
    outTex.write(color, gid);
}
`

const OLD_POSTERIZE_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    float levels = params.x;
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float4 color = inTex.Load(int3(gid.xy, 0));
    float levelsM1 = levels - 1.0;
    color.rgb = round(color.rgb * levelsM1) / levelsM1;
    outTex[gid.xy] = color;
}
`

const OLD_CHANNEL_CLAMP_MSL = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& mins [[buffer(0)]],
    constant float4* maxs [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.read(gid);
    outTex.write(clamp(px, mins, maxs[0]), gid);
}
`

const OLD_CHANNEL_CLAMP_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 mins; };
cbuffer Maxs   : register(b1) { float4 maxs0; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float4 px = inTex.Load(int3(gid.xy, 0));
    outTex[gid.xy] = clamp(px, mins, maxs0);
}
`

const OLD_PREMUL_ALPHA_MSL = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.read(gid);
    bool unpremul = params.x > 0.5;

    if (unpremul) {
        float3 c = px.a > 0.0 ? clamp(px.rgb / px.a, 0.0, 1.0) : float3(0.0);
        outTex.write(float4(c, px.a), gid);
    } else {
        outTex.write(float4(px.rgb * px.a, px.a), gid);
    }
}
`

const OLD_PREMUL_ALPHA_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.Load(int3(gid.xy, 0));
    bool unpremul = params.x > 0.5;
    if (unpremul) {
        float3 c = px.a > 0.0 ? clamp(px.rgb / px.a, 0.0, 1.0) : float3(0.0, 0.0, 0.0);
        outTex[gid.xy] = float4(c, px.a);
    } else {
        outTex[gid.xy] = float4(px.rgb * px.a, px.a);
    }
}
`

// Cases: one row per (kernel, params) the parity harness runs.

interface ParityCase {
    label: string
    kernel: FilterKernel
    oldMSL: string
    oldHLSL: string
    params: [number, number, number, number]
    uniforms?: number[]
}

const CASES: ParityCase[] = [
    { label: "posterize levels=4", kernel: POSTERIZE_KERNEL, oldMSL: OLD_POSTERIZE_MSL, oldHLSL: OLD_POSTERIZE_HLSL, params: [4, 0, 0, 0] },
    { label: "posterize levels=7", kernel: POSTERIZE_KERNEL, oldMSL: OLD_POSTERIZE_MSL, oldHLSL: OLD_POSTERIZE_HLSL, params: [7, 0, 0, 0] },
    {
        label: "channelClamp asymmetric range",
        kernel: CHANNEL_CLAMP_KERNEL, oldMSL: OLD_CHANNEL_CLAMP_MSL, oldHLSL: OLD_CHANNEL_CLAMP_HLSL,
        params: [0.1, 0.2, 0.05, 0.3], uniforms: [0.9, 0.8, 0.7, 0.6],
    },
    { label: "premultiplyAlpha premultiply", kernel: PREMUL_ALPHA_KERNEL, oldMSL: OLD_PREMUL_ALPHA_MSL, oldHLSL: OLD_PREMUL_ALPHA_HLSL, params: [0, 0, 0, 0] },
    { label: "premultiplyAlpha unpremultiply", kernel: PREMUL_ALPHA_KERNEL, oldMSL: OLD_PREMUL_ALPHA_MSL, oldHLSL: OLD_PREMUL_ALPHA_HLSL, params: [1, 0, 0, 0] },
]

const W = 32, H = 32

function gpu(): NonNullable<typeof magerie.gpu> {
    if (!magerie.gpu) throw new Error("magerie.gpu unavailable inside a GPU-gated suite")
    return magerie.gpu
}

/** Deterministic RGBA gradient with a full alpha ramp (alpha 0 at the origin
 *  so the unpremultiply divide-by-zero branch is exercised). */
function gradientInput(): Uint8Array {
    const bytes = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            bytes[i] = (x * 8 + 3) & 255
            bytes[i + 1] = (y * 8 + 1) & 255
            bytes[i + 2] = ((x + y) * 4) & 255
            bytes[i + 3] = (x * 4 + y * 4) & 255
        }
    }
    return bytes
}

function runKernel(source: string, inputId: string, c: ParityCase): Uint8Array {
    const res = gpu().compileAndRunShader!(
        source, inputId, W, H,
        c.params[0], c.params[1], c.params[2], c.params[3],
        undefined, c.uniforms,
    )
    if (!res || !res.textureId) throw new Error(`${c.label}: shader failed: ${res?.error ?? "no result"}`)
    const rb = readTexture(res.textureId)
    gpu().releaseTexture(res.textureId)
    return rb.data
}

function expectByteIdentical(label: string, a: Uint8Array, b: Uint8Array): void {
    // Liveness: both readbacks are real pixels, not an empty or all-zero buffer.
    expect(a.length).toBe(W * H * 4)
    expect(b.length).toBe(W * H * 4)
    expect(a.some(v => v !== 0)).toBe(true)
    expect(b.some(v => v !== 0)).toBe(true)
    let firstDiff = -1
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) { firstDiff = i; break }
    }
    if (firstDiff >= 0) {
        const px = Math.floor(firstDiff / 4)
        throw new Error(
            `${label}: readbacks differ at byte ${firstDiff} (pixel ${px % W},${Math.floor(px / W)} ` +
            `channel ${firstDiff % 4}): old=${a[firstDiff]} new=${b[firstDiff]}`,
        )
    }
    expect(firstDiff).toBe(-1)
}

function runParity(dialect: "msl" | "hlsl"): void {
    for (const c of CASES) {
        test(`${c.label}: emitted ${dialect} is byte-identical to the retired source`, () => {
            const inputId = gpu().createTextureFromRGBA(gradientInput(), W, H)
            expect(inputId.length).toBeGreaterThan(0)
            try {
                const oldSrc = dialect === "msl" ? c.oldMSL : c.oldHLSL
                const newSrc = dialect === "msl" ? c.kernel.msl : c.kernel.hlsl
                expect(newSrc).not.toBe(oldSrc)
                const a = runKernel(oldSrc, inputId, c)
                const b = runKernel(newSrc, inputId, c)
                expectByteIdentical(c.label, a, b)
            } finally {
                gpu().releaseTexture(inputId)
            }
        })
    }
}

// Mac: old MSL vs emitted MSL

describeIf(!isWindowsPlatform() && isGPUAvailable(), "single-source kernels: MSL parity with the retired sources", () => {
    runParity("msl")
}, { platformGated: magerie.platform !== "macos" })

// Windows: old HLSL vs emitted HLSL (runs on the Windows box)

describeIf(isWindowsPlatform() && isGPUAvailable(), "single-source kernels: HLSL parity with the retired sources", () => {
    runParity("hlsl")
}, { platformGated: magerie.platform !== "windows" })

// Dialect hygiene of the emitted text (no GPU needed)

describe("single-source kernels: emitted text keeps the native contract", () => {
    const KERNELS = [POSTERIZE_KERNEL, CHANNEL_CLAMP_KERNEL, PREMUL_ALPHA_KERNEL]

    test("hlsl has the D3D11 entry point, threadgroup and output slot", () => {
        for (const k of KERNELS) {
            expect(k.hlsl).toContain("[numthreads(8, 8, 1)]")
            expect(k.hlsl).toContain("void shaderMain(")
            expect(k.hlsl).toContain("register(u0)")
            expect(k.hlsl).toContain("register(t0)")
            expect(k.hlsl).toContain("register(b0)")
            expect(k.hlsl).toContain("SV_DispatchThreadID")
        }
    })

    test("hlsl contains no MSL-only tokens", () => {
        for (const k of KERNELS) {
            for (const tok of ["[[", "metal_stdlib", ".read(", "get_width", "kernel void"]) {
                expect(k.hlsl.includes(tok)).toBe(false)
            }
        }
    })

    test("msl has the Metal entry point and slots", () => {
        for (const k of KERNELS) {
            expect(k.msl).toContain("kernel void shaderMain(")
            expect(k.msl).toContain("[[texture(0)]]")
            expect(k.msl).toContain("[[texture(2)]]")
            expect(k.msl).toContain("[[buffer(0)]]")
            expect(k.msl).toContain("[[thread_position_in_grid]]")
        }
    })

    test("msl contains no HLSL-only tokens", () => {
        for (const k of KERNELS) {
            for (const tok of ["register(", "numthreads", "SV_DispatchThreadID", "GetDimensions", ".Load("]) {
                expect(k.msl.includes(tok)).toBe(false)
            }
        }
    })

    test("both dialects carry the bounds check and the body markers", () => {
        for (const k of KERNELS) {
            for (const src of [k.msl, k.hlsl]) {
                expect(src).toContain("if (gid.x >= _outW || gid.y >= _outH) return;")
                expect(src).toContain("// === KERNEL BODY ===")
                expect(src).toContain("WRITE_OUTPUT(")
            }
        }
    })

    test("uniforms slot is declared only when requested", () => {
        expect(CHANNEL_CLAMP_KERNEL.msl).toContain("[[buffer(1)]]")
        expect(CHANNEL_CLAMP_KERNEL.hlsl).toContain("register(b1)")
        expect(POSTERIZE_KERNEL.msl.includes("[[buffer(1)]]")).toBe(false)
        expect(POSTERIZE_KERNEL.hlsl.includes("register(b1)")).toBe(false)
    })

    test("forPlatform() picks the running platform's dialect", () => {
        for (const k of KERNELS) {
            expect(k.forPlatform()).toBe(isWindowsPlatform() ? k.hlsl : k.msl)
        }
    })
})
