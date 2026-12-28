// Single-source node kernels: write the per-pixel body ONCE, emit both the
// Metal (MSL) and D3D11 (HLSL) compute shader from it, so the dialects cannot
// drift ("fixed on Mac, not on Windows").
//
// NATIVE CONTRACT (both platforms; MetalRenderer::CompileAndRunShader and
// D2DRenderer::CompileAndRunShader hardcode all of it):
//   entry point      `shaderMain`
//   t0  inTex        the `inputTextureId` argument, point read
//   t1  inTexSampled the same texture, for linear sampling
//   u0  outTex       the output (MSL: texture(2), access::write)
//   b0  params       float4(paramsX, paramsY, paramsZ, paramsW)
//   b1  uniforms     `userUniforms` packed as float4 slots (always bound;
//                    zeroed when the caller passes none)
//   t3+ inTex3...    `additionalTextureIds`, in order (null = 1x1 transparent)
//   s0  linearSampler  linear filter, clamp-to-edge
//   s1  repeatSampler  linear filter, repeat (bound always; declared only by
//                    the wrap variant of an `edges` kernel, below)
//   HLSL threadgroup `[numthreads(8, 8, 1)]`; MSL is dispatched 16x16 by the
//   host. Out-of-range threads return before the body runs.
//
// BODY CONTRACT (the dialect-neutral subset a `body` may use):
//   Types      float / float2 / float3 / float4, int / int2..int4, uint /
//              uint2..uint4, bool, float2x2..float4x4. The GLSL names (vec2,
//              ivec3, mat3, mix, fract, mod, inversesqrt) work too, through the
//              compat defines below (KERNEL_COMPAT_DEFINES_*). Construct vectors with
//              every component spelled out (`float3(0.0, 0.0, 0.0)`); the
//              single-scalar form `float3(0.0)` is MSL-only.
//   Builtins   the intersection of MSL and HLSL: abs, floor, ceil, round,
//              clamp, saturate, min, max, pow, sqrt, rsqrt, exp, exp2, log,
//              log2, sin, cos, tan, asin, acos, dot, cross, length, normalize,
//              distance, step, smoothstep, sign, any, all. Two-argument
//              arctangent is `atan2(y, x)`. Use `lerp` or `mix`, `frac` or
//              `fract`, `fmod` or `mod`: all four spellings resolve.
//   Locals     `gid`      uint2 pixel coordinate of this thread
//              `params`   float4 (b0)
//              `uniforms[i]` float4 slot i of the b1 blob (declared when
//                         `uniforms` > 0 slots)
//              `OUT_W`, `OUT_H`  uint output size
//   Macros     READ_INPUT(g)            float4 point read of t0 at uint2 g
//              SAMPLE_INPUT(uv)         float4 linear sample of t1 at float2
//                                       uv in [0,1] (clamp-to-edge, mip 0)
//              READ_INPUT_N(n, g)       point read of extra input at slot n
//                                       (n is a literal >= 3, < 3 + extraInputs)
//              SAMPLE_INPUT_N(n, uv)    linear sample of the same
//              WRITE_OUTPUT(color)      store float4 color at gid
//              INPUT_SIZE(w, h)         assigns t0's width / height to two uint
//                                       locals, for kernels that render at a
//                                       size other than the input (resize)
//              INPUT_N_DIMS(n, w, h)    declares uint w, h = size of extra
//                                       input slot n (a statement: end it with `;`)
//              SELECT(a, b, cond)       component-wise pick: b where the bool
//                                       (vector) cond is true, else a
//              SELECT3(lo, hi, cond)    per-component float3 select on a bool3
//                                       (HLSL keeps the `lerp` spelling so its
//                                       text stays byte-identical)
//              MUL_COLS3(c0, c1, c2, v) column-major 3x3 * vector
//              LOOP                     prefix for a `for` whose trip count is
//                                       dynamic: `[loop]` on HLSL (FXC otherwise
//                                       tries to unroll the compile-time cap and
//                                       fails on the 65x65 blur bound), nothing
//                                       on MSL. `LOOP for (...) { ... }`
//   Prelude    `prelude` (optional): helper functions emitted at file scope
//              between the macros and the entry point, in the same subset
//              (no `inline` / `static`). Helpers see the macros but NOT the
//              textures / `gid` / `params` (MSL entry-point arguments): pass
//              values in, a texture as a TEX_READ_T parameter read with
//              READ_TEX(t, g). INOUT(T) is a by-reference parameter type.
//              `LUMA_HELPER` / `KERNEL_LUMA_PRELUDE` are the shared Rec.601
//              `luma(float3)`.
//   Edges      `edges: true` emits a second, WRAP variant beside the default
//              CLAMP one, for a kernel that reads its neighbours: pick it with
//              `forPlatform(wrap)` (resolveEdges in _edges.ts says which). In
//              the wrap variant SAMPLE_INPUT / SAMPLE_INPUT_N go through s1, so
//              a read past one edge lands on the other. Both variants define
//              EDGE_COORD(p, w, h): an int2 pixel coordinate brought inside
//              the w x h image, clamped or wrapped, for READ_INPUT /
//              READ_INPUT_N; and EDGE_WRAP, 0 or 1.
//   Not covered (write a hand-written MSL + HLSL pair): custom samplers,
//   atomics, threadgroup / groupshared memory, multiple outputs, texture
//   writes at a coordinate other than gid, integer texture formats, `discard`.
//
// Every emitted text is pinned byte for byte against the retired hand-written
// twins (js/tests/kernel-single-source.test.tsx, kernel-sweep-{a,b,c}).

import { isWindowsPlatform } from "../utils"
import { LUMA_PRELUDE_HLSL } from "./_luma"

/** GLSL type / builtin aliases for the Metal dialect, so a body may use
 *  either spelling. Pinned byte for byte by the kernel parity tests. */
const KERNEL_COMPAT_DEFINES_MSL = `
#define vec2 float2
#define vec3 float3
#define vec4 float4
#define ivec2 int2
#define ivec3 int3
#define ivec4 int4
#define mat2 float2x2
#define mat3 float3x3
#define mat4 float4x4
#define mod fmod
#define lerp mix
#define inversesqrt rsqrt
`

/** GLSL type / builtin aliases for the HLSL dialect. */
const KERNEL_COMPAT_DEFINES_HLSL = `
#define vec2 float2
#define vec3 float3
#define vec4 float4
#define ivec2 int2
#define ivec3 int3
#define ivec4 int4
#define mat2 float2x2
#define mat3 float3x3
#define mat4 float4x4
#define mix lerp
#define fract frac
#define mod fmod
#define inversesqrt rsqrt
`

// Both blocks define the same names. `gid` / `_outW` / `_outH` are entry-
// point locals the macros reference textually.
const KERNEL_MACROS_MSL = `
#define frac fract
#define OUT_W _outW
#define OUT_H _outH
#define READ_INPUT(_g) inTex.read(uint2(_g))
#define SAMPLE_INPUT(_uv) inTexSampled.sample(linearSampler, float2(_uv))
#define READ_INPUT_N(_n, _g) inTex##_n.read(uint2(_g))
#define SAMPLE_INPUT_N(_n, _uv) inTex##_n.sample(linearSampler, float2(_uv))
#define WRITE_OUTPUT(_c) outTex.write(float4(_c), gid)
`

const KERNEL_MACROS_HLSL = `
#define OUT_W _outW
#define OUT_H _outH
#define READ_INPUT(_g) inTex.Load(int3(int2(_g), 0))
#define SAMPLE_INPUT(_uv) inTexSampled.SampleLevel(linearSampler, float2(_uv), 0)
#define READ_INPUT_N(_n, _g) inTex##_n.Load(int3(int2(_g), 0))
#define SAMPLE_INPUT_N(_n, _uv) inTex##_n.SampleLevel(linearSampler, float2(_uv), 0)
#define WRITE_OUTPUT(_c) outTex[gid] = float4(_c)
`

// Contract extensions (documented in the header), emitted right after the
// base macros on both dialects.
const KERNEL_MACROS_EXT_MSL = `
#define LOOP
#define INPUT_SIZE(_w, _h) _w = inTex.get_width(); _h = inTex.get_height()
#define SELECT3(_lo, _hi, _cond) select(_lo, _hi, _cond)
#define MUL_COLS3(_c0, _c1, _c2, _v) (float3x3(_c0, _c1, _c2) * (_v))
`

const KERNEL_MACROS_EXT_HLSL = `
#define LOOP [loop]
#define INPUT_SIZE(_w, _h) inTex.GetDimensions(_w, _h)
#define SELECT3(_lo, _hi, _cond) lerp(_lo, _hi, (float3)(_cond))
float3 _kernelColMul(float3 c0, float3 c1, float3 c2, float3 v) {
    return c0 * v.x + c1 * v.y + c2 * v.z;
}
#define MUL_COLS3(_c0, _c1, _c2, _v) _kernelColMul(_c0, _c1, _c2, _v)
`

export interface FilterKernelSpec {
    /** For the source header and error messages. The native pipeline cache
     *  hashes the full source, so two kernels with the same body still cache
     *  separately. */
    name: string
    /** Runs once per in-range pixel with `gid` set; must end with
     *  WRITE_OUTPUT. */
    body: string
    /** Extra input textures at t3+ via `additionalTextureIds` (default 0). */
    extraInputs?: number
    /** float4 slots in the b1 `userUniforms` blob (default 0). Pass
     *  `4 * uniforms` floats to compileAndRunShader. */
    uniforms?: number
    /** File-scope helpers; see Prelude in the header. */
    prelude?: string
    /** Emit a wrap variant too; see Edges in the header. */
    edges?: boolean
}

export interface FilterKernel {
    readonly name: string
    readonly msl: string
    readonly hlsl: string
    /** The wrap variant of an `edges` kernel; undefined otherwise. */
    readonly wrap?: { readonly msl: string; readonly hlsl: string }
    /** Pass as the first argument of `compileAndRunShader`
     *  (scripts/check-shader-twins.mjs accepts it as the dialect pick).
     *  `wrap` picks an `edges` kernel's wrap variant; it throws on a
     *  kernel declared without `edges`. */
    forPlatform(wrap?: boolean): string
}

// The Edges blocks, emitted after the base macros of an `edges` kernel. The
// wrap index is a modulo that is right for negative coordinates too.
const EDGE_CLAMP_MACROS = `
#define EDGE_WRAP 0
#define EDGE_COORD(_p, _w, _h) clamp(int2(_p), int2(0, 0), int2(int(_w) - 1, int(_h) - 1))
`

const EDGE_WRAP_COORD = `
#define EDGE_WRAP 1
#define EDGE_COORD(_p, _w, _h) ((int2(_p) % int2(int(_w), int(_h)) + int2(int(_w), int(_h))) % int2(int(_w), int(_h)))
`

const EDGE_WRAP_MACROS_MSL = EDGE_WRAP_COORD + `#undef SAMPLE_INPUT
#define SAMPLE_INPUT(_uv) inTexSampled.sample(repeatSampler, float2(_uv))
#undef SAMPLE_INPUT_N
#define SAMPLE_INPUT_N(_n, _uv) inTex##_n.sample(repeatSampler, float2(_uv))
`

const EDGE_WRAP_MACROS_HLSL = EDGE_WRAP_COORD + `#undef SAMPLE_INPUT
#define SAMPLE_INPUT(_uv) inTexSampled.SampleLevel(repeatSampler, float2(_uv), 0)
#undef SAMPLE_INPUT_N
#define SAMPLE_INPUT_N(_n, _uv) inTex##_n.SampleLevel(repeatSampler, float2(_uv), 0)
`

type EdgeVariant = "none" | "clamp" | "wrap"

function emitMSL(spec: FilterKernelSpec, extraInputs: number, uniforms: number, edge: EdgeVariant): string {
    const params: string[] = [
        `    texture2d<float, access::read> inTex [[texture(0)]],`,
        `    texture2d<float, access::sample> inTexSampled [[texture(1)]],`,
        `    texture2d<float, access::write> outTex [[texture(2)]],`,
        `    constant float4& params [[buffer(0)]],`,
    ]
    if (uniforms > 0) params.push(`    constant float4* uniforms [[buffer(1)]],`)
    for (let i = 0; i < extraInputs; i++) {
        params.push(`    texture2d<float, access::sample> inTex${3 + i} [[texture(${3 + i})]],`)
    }
    params.push(`    sampler linearSampler [[sampler(0)]],`)
    if (edge === "wrap") params.push(`    sampler repeatSampler [[sampler(1)]],`)
    params.push(`    uint2 gid [[thread_position_in_grid]]`)
    return [
        `// Magerie node kernel "${spec.name}" (MSL, emitted by defineFilterKernel)`,
        `#include <metal_stdlib>`,
        `using namespace metal;`,
        KERNEL_COMPAT_DEFINES_MSL.trimEnd(),
        KERNEL_MACROS_MSL.trimEnd(),
        KERNEL_MACROS_EXT_MSL.trimEnd(),
        SWEEP_MACROS_MSL.trimEnd(),
        SWEEP_MACROS_B_MSL.trimEnd(),
        ...emitEdgeMacros(edge, EDGE_WRAP_MACROS_MSL),
        ...emitPrelude(spec),
        ``,
        `kernel void shaderMain(`,
        ...params,
        `) {`,
        `    uint _outW = outTex.get_width();`,
        `    uint _outH = outTex.get_height();`,
        `    if (gid.x >= _outW || gid.y >= _outH) return;`,
        `    // === KERNEL BODY ===`,
        spec.body.replace(/\s+$/, ""),
        `    // === END KERNEL BODY ===`,
        `}`,
        ``,
    ].join("\n")
}

function emitHLSL(spec: FilterKernelSpec, extraInputs: number, uniforms: number, edge: EdgeVariant): string {
    const decls: string[] = [
        `Texture2D<float4>   inTex        : register(t0);`,
        `Texture2D<float4>   inTexSampled : register(t1);`,
        `RWTexture2D<float4> outTex       : register(u0);`,
        `SamplerState        linearSampler : register(s0);`,
        `cbuffer Params : register(b0) { float4 params; };`,
    ]
    if (edge === "wrap") decls.splice(4, 0, `SamplerState        repeatSampler : register(s1);`)
    if (uniforms > 0) decls.push(`cbuffer Uniforms : register(b1) { float4 uniforms[${uniforms}]; };`)
    for (let i = 0; i < extraInputs; i++) {
        decls.push(`Texture2D<float4>   inTex${3 + i} : register(t${3 + i});`)
    }
    return [
        `// Magerie node kernel "${spec.name}" (HLSL, emitted by defineFilterKernel)`,
        ...decls,
        KERNEL_COMPAT_DEFINES_HLSL.trimEnd(),
        KERNEL_MACROS_HLSL.trimEnd(),
        KERNEL_MACROS_EXT_HLSL.trimEnd(),
        SWEEP_MACROS_HLSL.trimEnd(),
        SWEEP_MACROS_B_HLSL.trimEnd(),
        ...emitEdgeMacros(edge, EDGE_WRAP_MACROS_HLSL),
        ...emitPrelude(spec),
        ``,
        `[numthreads(8, 8, 1)]`,
        `void shaderMain(uint3 _gid3 : SV_DispatchThreadID) {`,
        `    uint2 gid = _gid3.xy;`,
        `    uint _outW, _outH;`,
        `    outTex.GetDimensions(_outW, _outH);`,
        `    if (gid.x >= _outW || gid.y >= _outH) return;`,
        `    // === KERNEL BODY ===`,
        spec.body.replace(/\s+$/, ""),
        `    // === END KERNEL BODY ===`,
        `}`,
        ``,
    ].join("\n")
}

/**
 * `context.gpu.compileAndRunShader(MY_KERNEL.forPlatform(), inputId, w, h, ...)`.
 * Sources are built once at module load; `forPlatform()` is a cheap lookup,
 * safe per execute.
 */
export function defineFilterKernel(spec: FilterKernelSpec): FilterKernel {
    const extraInputs = spec.extraInputs ?? 0
    const uniforms = spec.uniforms ?? 0
    if (!/\bWRITE_OUTPUT\s*\(/.test(spec.body)) {
        throw new Error(`defineFilterKernel("${spec.name}"): body never calls WRITE_OUTPUT`)
    }
    const base: EdgeVariant = spec.edges ? "clamp" : "none"
    const msl = emitMSL(spec, extraInputs, uniforms, base)
    const hlsl = emitHLSL(spec, extraInputs, uniforms, base)
    const wrap = spec.edges
        ? { msl: emitMSL(spec, extraInputs, uniforms, "wrap"), hlsl: emitHLSL(spec, extraInputs, uniforms, "wrap") }
        : undefined
    return {
        name: spec.name,
        msl,
        hlsl,
        wrap,
        forPlatform: (useWrap = false) => {
            if (!useWrap) return isWindowsPlatform() ? hlsl : msl
            if (!wrap) throw new Error(`kernel "${spec.name}" has no wrap variant: declare it with edges: true`)
            return isWindowsPlatform() ? wrap.hlsl : wrap.msl
        },
    }
}

function emitEdgeMacros(edge: EdgeVariant, wrapMacros: string): string[] {
    if (edge === "none") return []
    return [(edge === "wrap" ? wrapMacros : EDGE_CLAMP_MACROS).trimEnd()]
}

// Contract extensions (documented in the header): TEX_READ_T, READ_TEX,
// LOOP, INPUT_N_DIMS, KERNEL_LUMA_PRELUDE.

const SWEEP_MACROS_MSL = `
#define TEX_READ_T texture2d<float, access::read>
#define READ_TEX(_t, _g) _t.read(uint2(_g))
#define INPUT_N_DIMS(_n, _w, _h) uint _w = inTex##_n.get_width(); uint _h = inTex##_n.get_height()
`

const SWEEP_MACROS_HLSL = `
#define TEX_READ_T Texture2D<float4>
#define READ_TEX(_t, _g) _t.Load(int3(int2(_g), 0))
#define INPUT_N_DIMS(_n, _w, _h) uint _w, _h; inTex##_n.GetDimensions(_w, _h)
`

/** `LUMA_PRELUDE_HLSL` has no `inline`, so it is also legal MSL. */
export const KERNEL_LUMA_PRELUDE: string = LUMA_PRELUDE_HLSL

function emitPrelude(spec: FilterKernelSpec): string[] {
    if (!spec.prelude) return []
    return [``, `// === KERNEL PRELUDE ===`, spec.prelude.replace(/\s+$/, ""), `// === END KERNEL PRELUDE ===`]
}

// Contract extensions (documented in the header): SELECT, INOUT.

const SWEEP_MACROS_B_MSL = `
#define SELECT(_a, _b, _c) select((_a), (_b), (_c))
#define INOUT(_t) thread _t&
`

const SWEEP_MACROS_B_HLSL = `
#define SELECT(_a, _b, _c) ((_c) ? (_b) : (_a))
#define INOUT(_t) inout _t
`

/** Rec.601 `luma(rgb)` for `prelude`. `LUMA_PRELUDE_MSL` / `_HLSL` in
 *  _luma.ts stay for hand-written kernels. */
export const LUMA_HELPER = `\
float luma(float3 rgb) {
    return dot(rgb, float3(0.299, 0.587, 0.114));
}
`

/** `luma` plus `setLuma(s, l)`: straight colour `s` given luma `l`, keeping
 *  its hue and saturation as the Luminosity blend does, an out-of-range
 *  result pulled back toward grey (W3C SetLum + ClipColor). Match Histogram
 *  and Frequency Split's Luma mode. */
export const SET_LUMA_HELPER = `${LUMA_HELPER}
float3 setLuma(float3 s, float l) {
    float3 c = s + (l - luma(s));
    float n = min(c.r, min(c.g, c.b));
    float m = max(c.r, max(c.g, c.b));
    if (n < 0.0) c = l + (c - l) * (l / (l - n));
    if (m > 1.0) c = l + (c - l) * ((1.0 - l) / (m - l));
    return c;
}
`

