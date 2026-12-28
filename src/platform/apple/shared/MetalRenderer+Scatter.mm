// Scatter, split out of MetalRenderer.mm: the `applyScatter` compute kernel
// and ApplyScatter, which runs it (the Scatter and Splatter Circular nodes).
// Its D3D11 twin is platform/windows/D2DRenderer+Scatter.cpp; the contract
// is js/src/nodes/generators/scatter.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>
#include <algorithm>
#include <cstring>

namespace magerie {

// Appended to the unified compute library (CompileComputePipelines). The
// tile cull's sizes are Particles' too; an identical redefinition is legal.
const char* const kApplyScatterKernelMSL = R"(
#define SCATTER_TILE 16
#define SCATTER_THREADS 256
#define SCATTER_LIST 1024

struct ScatterInstance {
    float cx;
    float cy;
    float scale;     // scaleX (#432 P1b: per-axis scale)
    float rotation;  // radians
    float opacity;
    float r;         // ID color in [0,1]
    float g;
    float b;
    float scaleY;    // #432 P1b: per-axis scale (Y). scatter passes scaleY = scale.
    float tintR;     // #432 P1b: per-instance tint multiply. scatter passes 1,1,1.
    float tintG;
    float tintB;
    float softness;  // 0 = exact point read; >0 = mip-sampled blur (lod = softness * (maxLod - 2))
    float keepRand;  // 0..1: with a mask, dropped unless the mask's luma at the centre beats it
    float cell;      // the atlas cell this copy draws (ScatterAtlas), row by row; 0 with no atlas
    float _s3;       // pad to 16 floats (64-byte stride, twin of the HLSL struct)
};

struct ScatterParams {
    int   outWidth;
    int   outHeight;
    int   stampWidth;
    int   stampHeight;
    int   instanceCount;
    int   blendMode;   // 0 = over (default), 1 = max, 2 = add (#432)
    int   wrap;        // 1 = each pixel takes a copy's nearest periodic image
    int   hasMask;     // 1 = a keep mask (scatterBounds reads it); 2 = the mask placed the copies (no keep test)
    float bgR;
    float bgG;
    float bgB;
    float bgA;
    int   maskWidth, maskHeight, atlasCols, atlasRows;   // stampWidth / Height are one cell's
};

// The keep mask: the mask's luma at the copy's centre (wrapped into
// the canvas, scaled to the mask) beats the copy's keepRand.
bool scatterKeep(texture2d<float, access::read> mask, constant ScatterParams& params, float2 c, float keepRand) {
    float2 size = float2(params.outWidth, params.outHeight);
    float2 w = c - size * floor(c / size);
    int mx = clamp(int(w.x * float(params.maskWidth) / size.x), 0, params.maskWidth - 1);
    int my = clamp(int(w.y * float(params.maskHeight) / size.y), 0, params.maskHeight - 1);
    float3 m = mask.read(uint2(uint(mx), uint(my))).rgb;
    return dot(m, float3(0.2126, 0.7152, 0.0722)) > keepRand;
}

kernel void applyScatter(
    texture2d<float, access::read>   stamp     [[texture(0)]],
    texture2d<float, access::write>  outImage  [[texture(1)]],
    texture2d<float, access::write>  outId     [[texture(2)]],
    // Mipmapped copy of the stamp (the host builds it when any
    // instance has softness > 0; otherwise the stamp itself is
    // bound here and never sampled).
    texture2d<float, access::sample> stampMips [[texture(3)]],
    device const ScatterInstance* instances [[buffer(0)]],
    constant ScatterParams& params [[buffer(1)]],
    // Each copy's cull box from scatterBounds: centre, half extents; z < 0 dropped.
    device const float4* bounds [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]],
    uint2 tgid [[threadgroup_position_in_grid]],
    uint tindex [[thread_index_in_threadgroup]]
) {
    threadgroup uint list[SCATTER_LIST];
    // A chunk's hits as bits, two sets by chunk parity: one is filled while
    // the other, read in the chunk before, is cleared.
    threadgroup atomic_uint hitWords[2][SCATTER_THREADS / 32];

    // Every thread of the group takes part in the cull (barriers),
    // so out-of-bounds threads stay until the end and only skip
    // the shading and the write.
    const bool inBounds = gid.x < uint(params.outWidth) && gid.y < uint(params.outHeight);
    const float2 tileMin = float2(tgid) * float(SCATTER_TILE);
    const float2 tileMax = tileMin + float(SCATTER_TILE);

    // Background: params hold it straight. Over (mode 0) composites
    // premultiplied, as the stamp and every texture are (#1162); the height
    // modes keep it as it is.
    float3 outRGB = float3(params.bgR, params.bgG, params.bgB);
    float  outA   = params.bgA;
    if (params.blendMode == 0) outRGB *= outA;

    // ID buffer starts transparent black ("no component").
    float4 idColor = float4(0.0);

    float stampHalfW = float(params.stampWidth)  * 0.5;
    float stampHalfH = float(params.stampHeight) * 0.5;
    float px = float(gid.x) + 0.5;  // sample at pixel centre
    float py = float(gid.y) + 0.5;

    if (tindex < 2 * (SCATTER_THREADS / 32)) {
        atomic_store_explicit(&hitWords[tindex / (SCATTER_THREADS / 32)][tindex % (SCATTER_THREADS / 32)], 0u, memory_order_relaxed);
    }
    threadgroup_barrier(mem_flags::mem_threadgroup);

    // The list's length: every thread counts the same bits, so it stays uniform.
    uint listCount = 0;
    const uint word = tindex / 32, bit = tindex % 32;
    const int chunks = (params.instanceCount + SCATTER_THREADS - 1) / SCATTER_THREADS;
    for (int chunk = 0; chunk < chunks; chunk++) {
        // Cull: one copy per thread against this tile, by the box
        // scatterBounds made (the rotated box the per-pixel test below
        // rejects by, plus a pixel of margin).
        const int ci = chunk * SCATTER_THREADS + int(tindex);
        bool hit = false;
        if (ci < params.instanceCount) {
            const float4 b = bounds[ci];
            if (b.z >= 0.0) {
                if (params.wrap == 0) {
                    hit = b.x + b.z >= tileMin.x && b.x - b.z <= tileMax.x &&
                          b.y + b.w >= tileMin.y && b.y - b.w <= tileMax.y;
                } else {
                    // Wrap: the copy's image nearest the tile and its
                    // neighbours, as a pixel may take any of them.
                    float2 size = float2(params.outWidth, params.outHeight);
                    float2 c = b.xy;
                    c += size * floor(((tileMin + tileMax) * 0.5 - c) / size + 0.5);
                    for (int oy = -1; oy <= 1 && !hit; oy++) {
                        for (int ox = -1; ox <= 1 && !hit; ox++) {
                            float2 k = c + float2(ox, oy) * size;
                            hit = k.x + b.z >= tileMin.x && k.x - b.z <= tileMax.x &&
                                  k.y + b.w >= tileMin.y && k.y - b.w <= tileMax.y;
                        }
                    }
                }
            }
        }
        threadgroup atomic_uint* words = hitWords[chunk & 1];
        if (hit) atomic_fetch_or_explicit(&words[word], 1u << bit, memory_order_relaxed);
        threadgroup_barrier(mem_flags::mem_threadgroup);
        // Compaction in instance order (latest on top): a hit's slot is the
        // hits before it, counted from the bits.
        uint before = 0, total = 0;
        for (uint w = 0; w < SCATTER_THREADS / 32; w++) {
            const uint bits = atomic_load_explicit(&words[w], memory_order_relaxed);
            if (w < word) before += popcount(bits);
            if (w == word) before += popcount(bits & ((1u << bit) - 1u));
            total += popcount(bits);
        }
        if (hit) list[listCount + before] = uint(ci);
        // The other set was last read in the chunk before, by every thread.
        if (tindex < SCATTER_THREADS / 32) {
            atomic_store_explicit(&hitWords[(chunk + 1) & 1][tindex], 0u, memory_order_relaxed);
        }
        listCount += total;
        threadgroup_barrier(mem_flags::mem_threadgroup);
        const bool flush = (listCount > uint(SCATTER_LIST - SCATTER_THREADS)) || (chunk == chunks - 1);
        if (!flush) continue;
        const uint n = inBounds ? listCount : 0;
        for (uint li = 0; li < n; li++) {
            ScatterInstance inst = instances[list[li]];
            if (inst.opacity <= 0.0 || inst.scale <= 0.0) continue;

            float dx = px - inst.cx;
            float dy = py - inst.cy;
            if (params.wrap != 0) {
                // The copy's nearest periodic image.
                dx -= float(params.outWidth)  * floor(dx / float(params.outWidth)  + 0.5);
                dy -= float(params.outHeight) * floor(dy / float(params.outHeight) + 0.5);
            }

            // Rotated-AABB rejection (#432 P1b: per-axis scale).
            float sclX = inst.scale;
            float sclY = inst.scaleY;
            float halfW = float(params.stampWidth)  * sclX * 0.5;
            float halfH = float(params.stampHeight) * sclY * 0.5;
            float c = cos(inst.rotation);
            float s = sin(inst.rotation);
            float bbHalfW = halfW * abs(c) + halfH * abs(s);
            float bbHalfH = halfW * abs(s) + halfH * abs(c);
            if (abs(dx) > bbHalfW || abs(dy) > bbHalfH) continue;

            // Back-transform output -> stamp local. cos(-r)=cos(r), sin(-r)=-sin(r).
            float sx = (dx *  c + dy *  s) / sclX + stampHalfW;
            float sy = (dx * -s + dy *  c) / sclY + stampHalfH;
            int ix = int(floor(sx));
            int iy = int(floor(sy));
            if (ix < 0 || ix >= params.stampWidth || iy < 0 || iy >= params.stampHeight) continue;
            // The copy's cell of the atlas: its top left in the stamp texture.
            const int cols = max(params.atlasCols, 1);
            const int cells = cols * max(params.atlasRows, 1);
            const int cell = clamp(int(inst.cell + 0.5), 0, cells - 1);
            const int ox = (cell % cols) * params.stampWidth;
            const int oy = (cell / cols) * params.stampHeight;

            float4 sample;
            if (inst.softness > 0.0) {
                // Per-instance softness (2026-09): sample the mip chain
                // at a fractional LOD. Level N is the stamp box-averaged
                // 2^N times, so softness runs from the crisp stamp to a
                // soft blob. The top two levels are excluded: a 2x2 / 1x1
                // mip of a disc is its bounding SQUARE, not a blob.
                constexpr sampler softSampler(coord::normalized, address::clamp_to_edge,
                                              filter::linear, mip_filter::linear);
                float maxLod = max(log2(float(max(params.stampWidth, params.stampHeight))) - 2.0, 0.0);
                float2 uv = float2(sx / float(params.stampWidth), sy / float(params.stampHeight));
                float lod = inst.softness * maxLod;
                float2 auv = uv;
                if (cells > 1) {
                    // The cell's place in the atlas, held half a texel of the
                    // coarser mip level inside it, so the blur never reads
                    // the neighbouring cell.
                    float2 atlasSize = float2(stampMips.get_width(), stampMips.get_height());
                    float2 cellSize = float2(params.stampWidth, params.stampHeight);
                    float2 lo = float2(ox, oy);
                    float2 inset = min(float2(0.5 * exp2(ceil(lod))), cellSize * 0.5);
                    auv = clamp(lo + float2(sx, sy), lo + inset, lo + cellSize - inset) / atlasSize;
                }
                sample = stampMips.sample(softSampler, auv, level(lod));
                // The blur bleeds toward the stamp's edge and the
                // instance ends at its bounding box, so without a
                // fade a soft dot is a blob with a hard square rim.
                // Fade coverage to zero over the outer band, wider
                // with softness (0 at softness 0 = no change).
                float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
                float fade = smoothstep(0.0, 0.3 * inst.softness, edge);
                // Premultiplied, colour fades with coverage under over (#1162).
                if (params.blendMode == 0) sample.rgb *= fade;
                sample.a *= fade;
            } else {
                sample = stamp.read(uint2(uint(ix + ox), uint(iy + oy)));
            }
            sample.rgb *= float3(inst.tintR, inst.tintG, inst.tintB);   // #432 P1b tint
            float srcAraw = sample.a;
            float srcA    = srcAraw * inst.opacity;

            if (params.blendMode == 0) {
                // over (default), premultiplied in and out (#1162): the
                // stamp is premultiplied, so the copy is sample * opacity.
                if (srcA > 0.0) {
                    outRGB = sample.rgb * inst.opacity + outRGB * (1.0 - srcA);
                    outA   = srcA + outA * (1.0 - srcA);
                }
            } else if (srcAraw > 0.0) {
                // #432 height-domain blends: opacity dims the value, coverage
                // is the stamp's own alpha. max = tallest wins (the right
                // combine for overlapping height stamps); add = accumulate.
                float3 srcRGB = sample.rgb * inst.opacity;
                float cov = srcAraw * inst.opacity;
                if (params.blendMode == 1) {
                    outRGB = max(outRGB, srcRGB);
                    // #432: coverage UNION, not max - max under-counts where two
                    // AA edges overlap, darkening the seam between beads.
                    outA   = cov + outA * (1.0 - cov);
                } else {
                    outRGB = min(float3(1.0), outRGB + srcRGB);
                    outA   = min(1.0, outA + cov);
                }
            }
            // ID write: independent of per-instance opacity, gated on stamp coverage.
            if (srcAraw >= 0.5) {
                idColor = float4(inst.r, inst.g, inst.b, 1.0);
            }
        }
        // The next chunk writes the list only past its first barrier, which
        // every thread reaches once done reading it here.
        listCount = 0;
    }

    if (inBounds) {
        outImage.write(float4(outRGB, outA), gid);
        outId.write(idColor, gid);
    }
}

// Each copy's cull box, once, after the place and angle passes and before
// applyScatter: every tile tested every copy's keep (a mask read) and its
// rotated box (a 4096-copy forest at 4k: 213 ms, half of it mask reads). The centre and the box's
// half extents with a pixel of margin; z = -1 for a copy that draws nothing
// (no opacity, no size, or the mask's keep test drops it). Twin: csScatterBounds.
kernel void scatterBounds(
    texture2d<float, access::read> mask [[texture(0)]],
    device const ScatterInstance* instances [[buffer(0)]],
    constant ScatterParams& params [[buffer(1)]],
    device float4* bounds [[buffer(2)]],
    uint id [[thread_position_in_grid]]
) {
    if (id >= uint(params.instanceCount)) return;
    const ScatterInstance q = instances[id];
    float4 b = float4(q.cx, q.cy, -1.0, -1.0);
    if (q.opacity > 0.0 && q.scale > 0.0 &&
        (params.hasMask != 1 || scatterKeep(mask, params, float2(q.cx, q.cy), q.keepRand))) {
        const float hw = float(params.stampWidth)  * q.scale  * 0.5;
        const float hh = float(params.stampHeight) * q.scaleY * 0.5;
        const float qc = abs(cos(q.rotation)), qs = abs(sin(q.rotation));
        b.z = hw * qc + hh * qs + 1.0;
        b.w = hw * qs + hh * qc + 1.0;
    }
    bounds[id] = b;
}

// Each copy's angle from a map (#1396): one thread a copy, before
// applyScatter reads the list, so the cull and the composite see the final
// rotation. Mode 1 adds luma(map at the centre) * turn. Mode 2 adds the
// angle of the map's contour through the centre (atan2 of the gradient puts
// the stamp's up axis along the line). The gradient is a central difference
// over half the copy's size either side, at least a map texel, so it reads
// the slope under the copy; under 1/1024 a texel the map is flat there and
// the copy keeps its own angle. Twin: csScatterResolveAngle.
struct ScatterAngleParams {
    int   outWidth;
    int   outHeight;
    int   stampWidth;
    int   stampHeight;
    int   instanceCount;
    int   mode;        // 1 value, 2 along
    int   wrap;        // 1 = the map's reads wrap, as the copies do
    int   _a0;
    int   mapWidth;
    int   mapHeight;
    float turn;        // radians at white (mode 1)
    float _a1;
};

float scatterMapLuma(texture2d<float, access::read> map, constant ScatterAngleParams& p, float2 t) {
    int2 size = int2(p.mapWidth, p.mapHeight);
    int2 i = int2(floor(t));
    if (p.wrap != 0) i = i - size * int2(floor(float2(i) / float2(size)));
    i = clamp(i, int2(0), size - 1);
    return dot(map.read(uint2(i)).rgb, float3(0.2126, 0.7152, 0.0722));
}

kernel void scatterResolveAngle(
    texture2d<float, access::read> map [[texture(0)]],
    device ScatterInstance* instances [[buffer(0)]],
    constant ScatterAngleParams& p [[buffer(1)]],
    uint id [[thread_position_in_grid]]
) {
    if (id >= uint(p.instanceCount)) return;
    ScatterInstance q = instances[id];
    float2 size = float2(p.outWidth, p.outHeight);
    float2 toMap = float2(p.mapWidth, p.mapHeight) / size;
    float2 c = float2(q.cx, q.cy);
    // The centre wrapped into the canvas, in map texels (scatterKeep's read).
    float2 t = (c - size * floor(c / size)) * toMap;
    float add = 0.0;
    if (p.mode == 1) {
        add = scatterMapLuma(map, p, t) * p.turn;
    } else if (p.mode == 2) {
        float halfSize = 0.5 * max(float(p.stampWidth) * q.scale, float(p.stampHeight) * q.scaleY);
        float2 k = max(float2(1.0), halfSize * toMap);
        float gx = (scatterMapLuma(map, p, t + float2(k.x, 0.0)) - scatterMapLuma(map, p, t - float2(k.x, 0.0))) / (2.0 * k.x);
        float gy = (scatterMapLuma(map, p, t + float2(0.0, k.y)) - scatterMapLuma(map, p, t - float2(0.0, k.y))) / (2.0 * k.y);
        // Per map texel for the flat test; in canvas pixels for the angle.
        if (length(float2(gx, gy)) >= 1.0 / 1024.0) add = atan2(gy * toMap.y, gx * toMap.x);
    }
    instances[id].rotation = q.rotation + add;
}

// The Mask as where copies land (ScatterPlace), before the angle pass and
// the composite: each copy tries up to p.tries spots from its own hash
// stream and moves to the first where the mask's luma beats that try's own
// random; none found, it is dropped. Integer picks throughout (the pixel,
// the mask texel, the luma test), so both platforms agree bit for bit. Twin:
// csScatterPlace; JS twin: scatterPlaceCentre in core.ts.
struct ScatterPlaceParams {
    uint outWidth, outHeight, maskWidth, maskHeight;
    uint instanceCount, seed, tries, _p0;
};

// lowbias32 (Wellons): a full-avalanche 32-bit hash.
uint scatterHash(uint x) {
    x ^= x >> 16; x *= 0x7feb352du;
    x ^= x >> 15; x *= 0x846ca68bu;
    x ^= x >> 16;
    return x;
}

kernel void scatterPlace(
    texture2d<float, access::read> mask [[texture(0)]],
    device ScatterInstance* instances [[buffer(0)]],
    constant ScatterPlaceParams& p [[buffer(1)]],
    uint id [[thread_position_in_grid]]
) {
    if (id >= p.instanceCount) return;
    uint h = scatterHash(p.seed ^ scatterHash(id));
    for (uint k = 0; k < p.tries; k++) {
        uint a = scatterHash(h + 3u * k + 1u);
        uint b = scatterHash(h + 3u * k + 2u);
        uint c = scatterHash(h + 3u * k + 3u);
        // A pixel from the top 16 bits, a spot inside it from the low 16.
        uint px = ((a >> 16) * p.outWidth) >> 16;
        uint py = ((b >> 16) * p.outHeight) >> 16;
        float3 m = saturate(mask.read(uint2(px * p.maskWidth / p.outWidth, py * p.maskHeight / p.outHeight)).rgb);
        uint3 q = uint3(m * 255.0 + 0.5);
        // Rec. 709 luma in 1/65535ths (54 + 183 + 19 = 256; x 257 / 256).
        uint luma = ((54u * q.r + 183u * q.g + 19u * q.b) * 257u) >> 8;
        if (luma > (c >> 16)) {
            instances[id].cx = float(px) + float(a & 0xFFFFu) * (1.0 / 65536.0);
            instances[id].cy = float(py) + float(b & 0xFFFFu) * (1.0 / 65536.0);
            return;
        }
    }
    instances[id].opacity = 0.0;   // no spot found: dropped
}
)";

bool MetalRenderer::ApplyScatter(void* stampTexture,
                                  int outWidth, int outHeight,
                                  const float* instanceData, int instanceCount,
                                  const Color& bgColor, int blendMode,
                                  bool wrap, void* maskTexture,
                                  const ScatterAngleMap& angle,
                                  const ScatterAtlas& atlas,
                                  const ScatterPlace& place,
                                  void** imageOut, void** idOut) {
    @autoreleasepool {
        if (!imageOut || !idOut) return false;
        *imageOut = nullptr;
        *idOut    = nullptr;

        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !stampTexture || outWidth <= 0 || outHeight <= 0
            || !_scatterComputePipeline || !_scatterBoundsComputePipeline
            || (angle.texture && angle.mode != 0 && !_scatterAngleComputePipeline)
            || (place.on && maskTexture && !_scatterPlaceComputePipeline)) {
            return false;
        }
        if (instanceCount < 0 || !instanceData) instanceCount = 0;
        const int n = instanceCount;   // no cap (#1146): a buffer, culled per tile

        id<MTLTexture> stampTex = (__bridge id<MTLTexture>)stampTexture;
        const int stampWidth  = (int)stampTex.width;
        const int stampHeight = (int)stampTex.height;
        // One cell of the atlas is the stamp the kernels see (ScatterAtlas).
        const int atlasCols = std::max(1, atlas.cols);
        const int atlasRows = std::max(1, atlas.rows);
        const int cellWidth  = stampWidth  / atlasCols;
        const int cellHeight = stampHeight / atlasRows;
        if (cellWidth <= 0 || cellHeight <= 0) return false;

        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
            width:(NSUInteger)outWidth
            height:(NSUInteger)outHeight
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> imageTexture = [device newTextureWithDescriptor:desc];
        id<MTLTexture> idTexture    = [device newTextureWithDescriptor:desc];
        if (!imageTexture || !idTexture) return false;

        // Layout must match the shader's ScatterParams. The instances are
        // the shader's ScatterInstance (16 floats, 64 bytes: 12 of #432
        // P1b + softness + keepRand + 2 pad), which IS the flat input
        // layout, so they upload as-is.
        struct ScatterParams {
            int   outWidth;
            int   outHeight;
            int   stampWidth;
            int   stampHeight;
            int   instanceCount;
            int   blendMode, wrap, hasMask;
            float bgR, bgG, bgB, bgA;
            int   maskWidth, maskHeight, atlasCols, atlasRows;
        };
        id<MTLTexture> maskTex = (__bridge id<MTLTexture>)maskTexture;
        constexpr size_t kInstanceBytes = 16 * sizeof(float);
        const size_t bufLen = std::max<size_t>(1, (size_t)n) * kInstanceBytes;
        id<MTLBuffer> instanceBuf = n > 0
            ? [device newBufferWithBytes:instanceData length:bufLen options:MTLResourceStorageModeShared]
            : [device newBufferWithLength:bufLen options:MTLResourceStorageModeShared];
        if (!instanceBuf) return false;

        ScatterParams params;
        memset(&params, 0, sizeof(params));
        params.outWidth      = outWidth;
        params.outHeight     = outHeight;
        params.stampWidth    = cellWidth;
        params.stampHeight   = cellHeight;
        params.instanceCount = n;
        params.blendMode     = blendMode;
        params.bgR = bgColor.r;
        params.bgG = bgColor.g;
        params.bgB = bgColor.b;
        params.bgA = bgColor.a;
        params.wrap       = wrap ? 1 : 0;
        const bool placing = place.on && maskTex;
        params.hasMask    = placing ? 2 : maskTex ? 1 : 0;
        params.maskWidth  = maskTex ? (int)maskTex.width : 1;
        params.maskHeight = maskTex ? (int)maskTex.height : 1;
        params.atlasCols  = atlasCols;
        params.atlasRows  = atlasRows;

        bool needMips = false;
        for (int i = 0; i < n && !needMips; i++) {
            if (instanceData[i * 16 + 12] > 0.0f) needMips = true;   // softness
        }

        // Per-instance softness samples a MIPMAPPED copy of the stamp.
        // Built only when an instance asks for it; otherwise the stamp
        // itself is bound at index 3 and the kernel never samples it.
        id<MTLTexture> mipTex = nil;
        if (needMips) {
            MTLTextureDescriptor* mipDesc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:stampTex.pixelFormat
                width:(NSUInteger)stampWidth
                height:(NSUInteger)stampHeight
                mipmapped:YES];
            mipDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
            mipTex = [device newTextureWithDescriptor:mipDesc];
        }

        // The open compute batch or a buffer of its own (#945), never waited
        // on (#272): every Splatter run waited here for the whole queue,
        // 80 ms a run with a busy board (#1309). The buffer keeps the stamp,
        // the mask and the instance buffer alive until it completes.
        bool batched = false;
        id<MTLCommandBuffer> cmdBuffer = OpCommandBuffer(commandQueue, batched);
        if (mipTex) {
            id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
            [blit copyFromTexture:stampTex
                      sourceSlice:0
                      sourceLevel:0
                     sourceOrigin:MTLOriginMake(0, 0, 0)
                       sourceSize:MTLSizeMake((NSUInteger)stampWidth, (NSUInteger)stampHeight, 1)
                        toTexture:mipTex
                 destinationSlice:0
                 destinationLevel:0
                destinationOrigin:MTLOriginMake(0, 0, 0)];
            GenerateMipmaps(blit, mipTex);
            [blit endEncoding];
        }
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        // The Mask picks where each copy lands, in this call's own copy of
        // the list, before the angle pass and the composite read it.
        if (placing && n > 0) {
            struct ScatterPlaceParams {
                uint32_t outWidth, outHeight, maskWidth, maskHeight;
                uint32_t instanceCount, seed, tries, _p0;
            };
            static_assert(sizeof(ScatterPlaceParams) == 32, "the MSL ScatterPlaceParams layout");
            ScatterPlaceParams pp;
            memset(&pp, 0, sizeof(pp));
            pp.outWidth = (uint32_t)outWidth;
            pp.outHeight = (uint32_t)outHeight;
            pp.maskWidth = (uint32_t)maskTex.width;
            pp.maskHeight = (uint32_t)maskTex.height;
            pp.instanceCount = (uint32_t)n;
            pp.seed = place.seed;
            pp.tries = (uint32_t)kScatterPlaceTries;
            pass.Pipeline((__bridge id<MTLComputePipelineState>)_scatterPlaceComputePipeline);
            [encoder setTexture:maskTex atIndex:0];
            pass.Buffer(instanceBuf, 0, 0);
            pass.Bytes(&pp, sizeof(pp), 1);
            pass.Dispatch(MTLSizeMake(((NSUInteger)n + 63) / 64, 1, 1), MTLSizeMake(64, 1, 1));
            [encoder memoryBarrierWithScope:MTLBarrierScopeBuffers];
        }

        // #1396: the angle map rewrites each copy's rotation in the instance
        // buffer (this call's own copy of the list) before the composite reads it.
        id<MTLTexture> angleTex = (__bridge id<MTLTexture>)angle.texture;
        if (angleTex && (angle.mode == 1 || angle.mode == 2) && n > 0) {
            struct ScatterAngleParams {
                int   outWidth, outHeight, stampWidth, stampHeight;
                int   instanceCount, mode, wrap, _a0;
                int   mapWidth, mapHeight;
                float turn, _a1;
            };
            static_assert(sizeof(ScatterAngleParams) == 48, "the MSL ScatterAngleParams layout");
            ScatterAngleParams ap;
            memset(&ap, 0, sizeof(ap));
            ap.outWidth = outWidth;
            ap.outHeight = outHeight;
            ap.stampWidth = cellWidth;
            ap.stampHeight = cellHeight;
            ap.instanceCount = n;
            ap.mode = angle.mode;
            ap.wrap = wrap ? 1 : 0;
            ap.mapWidth = (int)angleTex.width;
            ap.mapHeight = (int)angleTex.height;
            ap.turn = angle.turn;
            pass.Pipeline((__bridge id<MTLComputePipelineState>)_scatterAngleComputePipeline);
            [encoder setTexture:angleTex atIndex:0];
            pass.Buffer(instanceBuf, 0, 0);
            pass.Bytes(&ap, sizeof(ap), 1);
            pass.Dispatch(MTLSizeMake(((NSUInteger)n + 63) / 64, 1, 1), MTLSizeMake(64, 1, 1));
            [encoder memoryBarrierWithScope:MTLBarrierScopeBuffers];
        }

        // Each copy's cull box and keep, once (scatterBounds), from the
        // final centres and rotations; the composite's tiles read only these.
        id<MTLBuffer> boundsBuf = [device newBufferWithLength:std::max<size_t>(1, (size_t)n) * 4 * sizeof(float)
                                                      options:MTLResourceStorageModePrivate];
        if (!boundsBuf) return false;
        if (n > 0) {
            pass.Pipeline((__bridge id<MTLComputePipelineState>)_scatterBoundsComputePipeline);
            [encoder setTexture:(maskTex ? maskTex : stampTex) atIndex:0];
            pass.Buffer(instanceBuf, 0, 0);
            pass.Bytes(&params, sizeof(params), 1);
            pass.Buffer(boundsBuf, 0, 2);
            pass.Dispatch(MTLSizeMake(((NSUInteger)n + 63) / 64, 1, 1), MTLSizeMake(64, 1, 1));
            [encoder memoryBarrierWithScope:MTLBarrierScopeBuffers];
        }

        id<MTLComputePipelineState> pipeline =
            (__bridge id<MTLComputePipelineState>)_scatterComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:stampTex    atIndex:0];
        [encoder setTexture:imageTexture atIndex:1];
        [encoder setTexture:idTexture    atIndex:2];
        [encoder setTexture:(mipTex ? mipTex : stampTex) atIndex:3];
        pass.Buffer(instanceBuf, 0, 0);
        pass.Bytes(&params, sizeof(params), 1);
        pass.Buffer(boundsBuf, 0, 2);

        // 16x16 = 256 threads: the kernel's cooperative cull assumes it.
        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (outWidth  + threadGroupSize.width  - 1) / threadGroupSize.width,
            (outHeight + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        if (!batched) CommitWithoutWait(cmdBuffer, "ApplyScatter");

        *imageOut = (__bridge_retained void*)imageTexture;
        *idOut    = (__bridge_retained void*)idTexture;
        return true;
    }
}

} // namespace magerie
