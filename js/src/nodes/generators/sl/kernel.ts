// The Shader node's kernel: an SL program's body (sl/emitSLBody) inside a
// defineFilterKernel frame that defines the SL_* macros the body reads
// (docs/archive/design/sl-node-design.md section 3).
//
// Colour: the program's maths is linear, as a OneJS game's is. Magerie stores
// premultiplied gamma, so an image input is unpremultiplied and decoded to
// linear per texel, and the result is encoded back to sRGB and premultiplied
// on write.
//
// Sampling filters in linear light, as the game's sRGB textures do: the four
// texels are decoded, then blended (premultiplied, so a transparent texel
// adds no colour), then unpremultiplied. Hardware filtering of a gamma
// texture would blend before decoding and miss the game's picture at every
// edge.
//
// A Data input (its Data toggle on) is read as
// stored: no unpremultiply, no decode, no clamp, so a Bake Position map's
// metres and a Normal map's codes reach the program as numbers, negatives
// kept. Each slot's SL_RAW<n> says which; the filtering is the same.
//
// A read at a mip level (`tex2Dlod`) reads the input's MIP CHAIN, bound in a
// slot of its own after the plain inputs (SL_MIP<n>). The executor builds it
// only for the slots a program reads that way (mipChain.ts): linear light,
// premultiplied, RGBA16F, each level a box average of the one above, so the
// chain's levels are already what the four-texel blend above makes of level 0.
// The read is trilinear: a bilinear read at each of the two levels around
// `lod`, blended by its fraction, then unpremultiplied.
//
// A stepped program (onejs-sl 0.7.0, SL_NEXT 4) reads `frame` and
// `deltaTime` from params.z and params.w, and `previous` from a HISTORY
// texture bound after everything else (SL_PREVTEX): what the program returned
// last frame, RAW (linear, straight alpha, unclamped) in RGBA16F. So a program
// that reads `previous` writes its raw result (`writesRaw`) into that
// format, and SL_ENCODE_KERNEL makes the stored picture from it. The read is
// bilinear and clamped at one level, the same four-texel blend as a mip
// level's, with no decode: history is already linear.
//
// A Data output (#1394, the node's Output as Data) writes the same raw
// result, run at RGBA16F, and is the picture itself: a Data input
// downstream reads back exactly what the program returned.

import { defineFilterKernel } from "../../_kernel"
import type { FilterKernel } from "../../_kernel"
import { emitSLBody, SL_RESULT_LOCAL } from "../../../sl"
import type { SLProgram, SLReads } from "../../../sl"
import type { SLKernelResult } from "./types"

// Dialect-specific spellings live behind `__METAL_VERSION__` (defined by the
// Metal compiler only) so the prelude stays one text for both platforms.
const SL_PRELUDE = `
#ifdef __METAL_VERSION__
#define SLM_TEX texture2d<float, access::sample>
#define SLM_LOAD(_t, _x, _y) _t.read(uint2(uint(_x), uint(_y)))
#define SLM_DIMS(_t, _w, _h) _w = _t.get_width(); _h = _t.get_height()
#define SLM_LOAD_LOD(_t, _x, _y, _l) _t.read(uint2(uint(_x), uint(_y)), uint(_l))
#define SLM_DIMS_LOD(_t, _l, _w, _h) _w = _t.get_width(uint(_l)); _h = _t.get_height(uint(_l))
#define SLM_LEVELS(_t, _n) _n = _t.get_num_mip_levels()
#define SL_LOOP
#else
#define SLM_TEX Texture2D<float4>
#define SLM_LOAD(_t, _x, _y) _t.Load(int3(_x, _y, 0))
#define SLM_DIMS(_t, _w, _h) _t.GetDimensions(_w, _h)
#define SLM_LOAD_LOD(_t, _x, _y, _l) _t.Load(int3(_x, _y, _l))
#define SLM_DIMS_LOD(_t, _l, _w, _h) { uint slmLevels_; _t.GetDimensions(uint(_l), _w, _h, slmLevels_); }
#define SLM_LEVELS(_t, _n) { uint slmW_; uint slmH_; _t.GetDimensions(0, slmW_, slmH_, _n); }
#define SL_LOOP [loop]
#endif

#define SL_RES float2(float(OUT_W), float(OUT_H))
#define SL_UV float2((float(gid.x) + 0.5) / float(OUT_W), 1.0 - (float(gid.y) + 0.5) / float(OUT_H))
#define SL_FRAGCOORD (SL_UV * SL_RES)
#define SL_TIME params.x
#define SL_FRAME params.z
#define SL_DT params.w
#define SL_PREVIOUS(_uv) slm_filter(SL_PREVTEX, _uv, 0, true, SL_WRAP_CLAMP, SL_FILTER_LINEAR, false)
#define SL_ASPECT (float(OUT_W) / max(float(OUT_H), 1.0))
#define SL_U(_i) uniforms[_i]
#define SL_SAMPLE(_i, _uv) slm_sample_with(SL_TEX##_i, _uv, SL_WRAP_CLAMP, SL_FILTER_LINEAR, SL_RAW##_i)
#define SL_SAMPLE_LOD(_i, _uv, _lod) slm_sample_lod_with(SL_MIP##_i, _uv, _lod, SL_WRAP_CLAMP, SL_FILTER_LINEAR)

// A texture's own sampler, its size and one texel (onejs-sl IR 6). The wrap
// and the filter are constants at every call, so each call compiles to the
// one path it takes.
#define SL_WRAP_CLAMP 0
#define SL_WRAP_REPEAT 1
#define SL_WRAP_MIRROR 2
#define SL_FILTER_LINEAR 0
#define SL_FILTER_POINT 1
#define SL_SAMPLE_WITH(_i, _uv, _wrap, _filter) slm_sample_with(SL_TEX##_i, _uv, _wrap, _filter, SL_RAW##_i)
#define SL_SAMPLE_LOD_WITH(_i, _uv, _lod, _wrap, _filter) slm_sample_lod_with(SL_MIP##_i, _uv, _lod, _wrap, _filter)
#define SL_SIZE(_i) slm_size(SL_TEX##_i)
#define SL_FETCH(_i, _pixel) slm_fetch(SL_TEX##_i, _pixel, SL_RAW##_i)

float3 slm_decode(float3 c) {
    float3 s = max(c, float3(0.0, 0.0, 0.0));
    float3 hi = pow((s + float3(0.055, 0.055, 0.055)) / 1.055, float3(2.4, 2.4, 2.4));
    return lerp(s / 12.92, hi, step(float3(0.04045, 0.04045, 0.04045), s));
}

float3 slm_encode(float3 c) {
    float3 s = saturate(c);
    float3 hi = 1.055 * pow(s, float3(0.41666667, 0.41666667, 0.41666667)) - float3(0.055, 0.055, 0.055);
    return lerp(s * 12.92, hi, step(float3(0.0031308, 0.0031308, 0.0031308), s));
}

float4 slm_texel(SLM_TEX t, int x, int y, bool raw) {
    float4 p = SLM_LOAD(t, x, y);
    if (raw) return p;
    float3 straight = p.a > 0.0 ? p.rgb / p.a : float3(0.0, 0.0, 0.0);
    return float4(slm_decode(straight) * p.a, p.a);
}

float4 slm_straight(float4 c) {
    return c.a > 0.0 ? float4(c.rgb / c.a, c.a) : float4(0.0, 0.0, 0.0, 0.0);
}

// A texel index held inside 0..n-1 as the wrap says: clamp holds the edge,
// repeat tiles, mirror flips every other tile. Floor maths rather than %,
// which HLSL leaves undefined for a negative int; the two fix-ups take back a
// quotient a fast divide put one out.
int slm_wrap(int i, int n, int wrapMode) {
    if (wrapMode == SL_WRAP_CLAMP) return clamp(i, 0, n - 1);
    int period = max(wrapMode == SL_WRAP_MIRROR ? 2 * n : n, 1);
    int m = i - period * int(floor(float(i) / float(period)));
    if (m < 0) m += period;
    if (m >= period) m -= period;
    return m < n ? m : period - 1 - m;
}

// One texel, linear premultiplied: a chain's (and the history's) as stored,
// the plain input's decoded (a Data input's as stored).
float4 slm_read(SLM_TEX t, int x, int y, int l, bool chain, bool raw) {
    if (chain) return SLM_LOAD_LOD(t, x, y, l);
    return slm_texel(t, x, y, raw);
}

// Level l of t at uv: the four texels around it blended, or the one
// it falls in (point), each index wrapped. Linear premultiplied.
float4 slm_filter(SLM_TEX t, float2 uv, int l, bool chain, int wrapMode, int filterMode, bool raw) {
    uint w;
    uint h;
    SLM_DIMS_LOD(t, l, w, h);
    float2 p = float2(uv.x * float(w), (1.0 - uv.y) * float(h));
    if (filterMode == SL_FILTER_POINT) {
        return slm_read(t, slm_wrap(int(floor(p.x)), int(w), wrapMode), slm_wrap(int(floor(p.y)), int(h), wrapMode), l, chain, raw);
    }
    p -= float2(0.5, 0.5);
    float2 base = floor(p);
    float2 f = p - base;
    int x0 = slm_wrap(int(base.x), int(w), wrapMode);
    int x1 = slm_wrap(int(base.x) + 1, int(w), wrapMode);
    int y0 = slm_wrap(int(base.y), int(h), wrapMode);
    int y1 = slm_wrap(int(base.y) + 1, int(h), wrapMode);
    float4 top = lerp(slm_read(t, x0, y0, l, chain, raw), slm_read(t, x1, y0, l, chain, raw), f.x);
    float4 bottom = lerp(slm_read(t, x0, y1, l, chain, raw), slm_read(t, x1, y1, l, chain, raw), f.x);
    return lerp(top, bottom, f.y);
}

float4 slm_sample_with(SLM_TEX t, float2 uv, int wrapMode, int filterMode, bool raw) {
    return slm_straight(slm_filter(t, uv, 0, false, wrapMode, filterMode, raw));
}

float4 slm_sample_lod_with(SLM_TEX t, float2 uv, float lod, int wrapMode, int filterMode) {
    uint n;
    SLM_LEVELS(t, n);
    float l = clamp(lod, 0.0, float(max(int(n), 1) - 1));
    float l0 = floor(l);
    float f = l - l0;
    float4 c = slm_filter(t, uv, int(l0), true, wrapMode, filterMode, false);
    if (f > 0.0) c = lerp(c, slm_filter(t, uv, int(l0) + 1, true, wrapMode, filterMode, false), f);
    return slm_straight(c);
}

float2 slm_size(SLM_TEX t) {
    uint w;
    uint h;
    SLM_DIMS(t, w, h);
    return float2(float(w), float(h));
}

// Pixel (0, 0) is the texel uv (0, 0) reads, the bottom left, so rows count
// up. The body has floored the pixel and held it inside slm_size; the clamp
// keeps the load in bounds whatever it is handed.
float4 slm_fetch(SLM_TEX t, float2 pixel, bool raw) {
    uint w;
    uint h;
    SLM_DIMS(t, w, h);
    int x = clamp(int(pixel.x), 0, int(w) - 1);
    int y = clamp(int(h) - 1 - int(pixel.y), 0, int(h) - 1);
    return slm_straight(slm_texel(t, x, y, raw));
}

float4 slm_out(float4 c) {
    float a = saturate(c.a);
    return float4(slm_encode(c.rgb) * a, a);
}
`

/** `additionalTextureIds[0]` (_kernel.ts: t3+). */
const FIRST_EXTRA_SLOT = 3

const MAX_CACHED = 32
const cache = new Map<string, SLKernelResult>()

/** The kernel for a compiled program, cached by the program's hash, which
 *  slots are Data (`raw`, by texture slot; absent ones are colour) and
 *  whether the output is Data (`dataOut`): the body is a pure function of
 *  the three. */
export function slKernel(program: SLProgram, raw: readonly boolean[] = [], dataOut = false): SLKernelResult {
    const key = `${program.hash}:${program.textures.map((_, i) => (raw[i] ? 1 : 0)).join("")}${dataOut ? ":out" : ""}`
    const hit = cache.get(key)
    if (hit) {
        cache.delete(key)
        cache.set(key, hit)
        return hit
    }
    const built = buildSLKernel(program, raw, dataOut)
    cache.set(key, built)
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string)
    return built
}

function buildSLKernel(program: SLProgram, raw: readonly boolean[], dataOut: boolean): SLKernelResult {
    const emitted = emitSLBody(program)
    if (!emitted.ok) return { ok: false, error: emitted.error }
    const body = emitted.body
    const textures = program.textures.length
    const texDefines = Array.from({ length: textures }, (_, i) => `#define SL_TEX${i} inTex${FIRST_EXTRA_SLOT + i}\n#define SL_RAW${i} ${raw[i] ? "true" : "false"}`)
    const mipDefines = body.lodSlots.map((slot, k) => `#define SL_MIP${slot} inTex${FIRST_EXTRA_SLOT + textures + k}`)
    const writesRaw = body.reads.previous
    const extraInputs = textures + body.lodSlots.length + (writesRaw ? 1 : 0)
    const prevDefine = writesRaw ? [`#define SL_PREVTEX inTex${FIRST_EXTRA_SLOT + extraInputs - 1}`] : []
    const kernel = defineFilterKernel({
        name: `sl-${program.hash}${raw.some(Boolean) ? "-data" : ""}${dataOut ? "-out" : ""}`,
        prelude: [SL_PRELUDE.trim(), ...texDefines, ...mipDefines, ...prevDefine, body.library].filter(Boolean).join("\n"),
        body: [
            `    float4 ${SL_RESULT_LOCAL};`,
            body.text,
            writesRaw || dataOut ? `    WRITE_OUTPUT(${SL_RESULT_LOCAL});` : `    WRITE_OUTPUT(slm_out(${SL_RESULT_LOCAL}));`,
        ].join("\n"),
        extraInputs,
        uniforms: program.uniforms.length,
    })
    return { ok: true, kernel, lodSlots: body.lodSlots, reads: body.reads, writesRaw, writesData: writesRaw || dataOut }
}

/** A stepped program's picture from its raw result (RGBA16F history in
 *  inTex): encoded to sRGB and premultiplied, as every other program writes
 *  directly. Run at RGBA8. */
export const SL_ENCODE_KERNEL: FilterKernel = defineFilterKernel({
    name: "sl-encode",
    prelude: SL_PRELUDE.trim(),
    body: "    WRITE_OUTPUT(slm_out(READ_INPUT(gid)));",
})
