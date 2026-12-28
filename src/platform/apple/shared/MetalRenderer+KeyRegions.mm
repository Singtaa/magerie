// ApplyKeyRegions: Flood Fill to Position, BBox Size and Gradient on the GPU
// (#1306). The D3D11 twin is platform/windows/D2DRenderer+KeyRegions.cpp;
// the contract is in IRenderer.h.
//
// Four dispatches in one encoder, serial, so each sees the last one's writes:
//   keyRegionsClear   empties the 65536-slot table (computeKeyStats' layout).
//   keyRegionsInsert  each keyed pixel adds itself to its key's slot (integer
//                     atomics: count, 64-bit sums, bounds). The claim of a
//                     region past KR_MAX_REGIONS (49152, three quarters of
//                     the table), or a key that finds no slot in KR_PROBES
//                     steps, sets the overflow flag.
//   keyRegionsValue   each slot's value: the centroid or the box size as
//                     bytes, rounded exactly as the JS did (integer
//                     arithmetic, half up), or Gradient's angle and span from
//                     the JS hash (mulberry32 over the same seed), in float.
//                     Slot 0 also writes the 1x1 verdict: R 1 on overflow.
//   keyRegionsWrite   each keyed pixel finds its slot and writes the value;
//                     background (alpha 0) and an unfound key write 0.
// Nothing is read back: the caller collects the verdict on a later frame.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>

namespace magerie {

// Appended to the unified compute library (CompileComputePipelines).
const char* const kKeyRegionsKernelsMSL = R"(
#define KR_SLOTS 65536u
#define KR_CELLS 10u
#define KR_PROBES 256u
#define KR_MAX_REGIONS 49152u   // three quarters of KR_SLOTS
#define KR_EMPTY 0xFFFFFFFFu

struct KeyRegionsParams {
    uint width;
    uint height;
    uint mode;   // 0 Position, 1 BBox Size, 2 Gradient
    uint seed;  // Gradient's seed term as the JS has it: (seed * 0xF3A1) >>> 0
    uint slots; // the table's slots, KR_SLOTS; 0 (the warm-up's zeroed
                // params, no table behind them) touches nothing
};

// A pixel's 24-bit key, KR_EMPTY for background.
static inline uint krKey(float4 c) {
    if (uint(round(c.a * 255.0)) == 0u) return KR_EMPTY;
    return (uint(round(c.r * 255.0)) << 16) | (uint(round(c.g * 255.0)) << 8) | uint(round(c.b * 255.0));
}

static inline uint krSlot(uint key) { return (key * 2654435761u) & (KR_SLOTS - 1u); }

kernel void keyRegionsClear(
    device uint* table [[buffer(0)]],
    constant KeyRegionsParams& p [[buffer(2)]],
    uint i [[thread_position_in_grid]]
) {
    if (i >= p.slots || i >= KR_SLOTS) return;
    if (i < 2u) table[i] = 0u;
    device uint* s = table + 2u + i * KR_CELLS;
    s[0] = KR_EMPTY;
    s[1] = 0u; s[2] = 0u; s[3] = 0u; s[4] = 0u; s[5] = 0u;
    s[6] = KR_EMPTY; s[7] = KR_EMPTY;
    s[8] = 0u; s[9] = 0u;
}

kernel void keyRegionsInsert(
    texture2d<float, access::read> keyMap [[texture(0)]],
    device atomic_uint* table [[buffer(0)]],
    constant KeyRegionsParams& p [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (gid.x >= p.width || gid.y >= p.height) return;
    const uint key = krKey(keyMap.read(gid));
    if (key == KR_EMPTY) return;
    uint slot = krSlot(key);
    for (uint probe = 0u; probe < KR_PROBES; probe++) {
        device atomic_uint* s = &table[2u + slot * KR_CELLS];
        uint existing = atomic_load_explicit(&s[0], memory_order_relaxed);
        // The weak compare-exchange can fail spuriously: retry the same slot
        // while it reads empty, so a key never claims two slots.
        while (existing == KR_EMPTY) {
            uint expected = KR_EMPTY;
            if (atomic_compare_exchange_weak_explicit(&s[0], &expected, key,
                    memory_order_relaxed, memory_order_relaxed)) {
                // Counted after the claim, so the cap is exact: the claim
                // that makes 49153 regions says so, however many race.
                if (atomic_fetch_add_explicit(&table[0], 1u, memory_order_relaxed) >= KR_MAX_REGIONS) {
                    atomic_store_explicit(&table[1], 1u, memory_order_relaxed);
                }
                existing = key;
            } else {
                existing = expected;
            }
        }
        if (existing == key) {
            atomic_fetch_add_explicit(&s[1], 1u, memory_order_relaxed);
            const uint oldX = atomic_fetch_add_explicit(&s[2], gid.x, memory_order_relaxed);
            if (oldX > 0xFFFFFFFFu - gid.x) atomic_fetch_add_explicit(&s[3], 1u, memory_order_relaxed);
            const uint oldY = atomic_fetch_add_explicit(&s[4], gid.y, memory_order_relaxed);
            if (oldY > 0xFFFFFFFFu - gid.y) atomic_fetch_add_explicit(&s[5], 1u, memory_order_relaxed);
            atomic_fetch_min_explicit(&s[6], gid.x, memory_order_relaxed);
            atomic_fetch_min_explicit(&s[7], gid.y, memory_order_relaxed);
            atomic_fetch_max_explicit(&s[8], gid.x, memory_order_relaxed);
            atomic_fetch_max_explicit(&s[9], gid.y, memory_order_relaxed);
            return;
        }
        slot = (slot + 1u) & (KR_SLOTS - 1u);
    }
    atomic_store_explicit(&table[1], 1u, memory_order_relaxed);
}

// round(255 * mean / (size - 1)) half up, exactly: the JS's
// Math.round(clamp((sum / count) / (size - 1)) * 255).
static inline uint krCentroid(ulong sum, uint count, uint size) {
    if (size <= 1u || count == 0u) return 0u;
    const ulong d = ulong(count) * ulong(size - 1u);
    return uint(min((510ul * sum + d) / (2ul * d), 255ul));
}

// round(255 * span / size) half up: Math.round(clamp(span / size) * 255).
static inline uint krBoxSize(uint span, uint size) {
    if (size == 0u) return 0u;
    return min((510u * span + size) / (2u * size), 255u);
}

// The low 32 bits of the double the JS forms for key * 0x9E3779B1: the exact
// product rounded to 53 significant bits (half to even), as ToInt32 sees it.
static inline uint krJsProductLow32(uint key, uint by) {
    ulong p = ulong(key) * ulong(by);
    const uint bits = 64u - clz(p);
    if (bits <= 53u) return uint(p);
    const uint shift = bits - 53u;
    const ulong tieRest = 1ul << (shift - 1u);
    const ulong rest = p & ((1ul << shift) - 1ul);
    ulong q = p >> shift;
    if (rest > tieRest || (rest == tieRest && (q & 1ul) != 0ul)) q += 1ul;
    return uint(q << shift);
}

// One mulberry32 step (js/src/utils/random.ts), on the state `s`.
static inline uint krMulberry(thread uint& s) {
    s += 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (s | 1u);
    t ^= t + (t ^ (t >> 7)) * (t | 61u);
    return t ^ (t >> 14);
}

kernel void keyRegionsValue(
    device const uint* table [[buffer(0)]],
    device uint4* payload [[buffer(1)]],
    constant KeyRegionsParams& p [[buffer(2)]],
    texture2d<float, access::write> verdict [[texture(0)]],
    uint i [[thread_position_in_grid]]
) {
    if (i >= p.slots || i >= KR_SLOTS) return;
    if (i == 0u) verdict.write(float4(table[1] != 0u ? 1.0 : 0.0, 0.0, 0.0, 1.0), uint2(0, 0));
    const device uint* s = table + 2u + i * KR_CELLS;
    if (s[0] == KR_EMPTY) return;
    if (p.mode == 0u) {
        const ulong sumX = (ulong(s[3]) << 32) | ulong(s[2]);
        const ulong sumY = (ulong(s[5]) << 32) | ulong(s[4]);
        payload[i] = uint4(krCentroid(sumX, s[1], p.width), krCentroid(sumY, s[1], p.height), 0u, 255u);
        return;
    }
    if (p.mode == 1u) {
        payload[i] = uint4(krBoxSize(s[8] - s[6] + 1u, p.width), krBoxSize(s[9] - s[7] + 1u, p.height), 0u, 255u);
        return;
    }
    // Gradient: the JS's mulberry32((seed * 0xF3A1) ^ (key * 0x9E3779B1)),
    // its second draw as the angle. p.seed is the left side already.
    uint state = p.seed ^ krJsProductLow32(s[0], 0x9E3779B1u);
    krMulberry(state);
    const float angle = float(krMulberry(state)) * 1.46291807926715968e-9;   // 2 pi / 2^32
    const float cosA = precise::cos(angle);
    const float sinA = precise::sin(angle);
    const float minX = float(s[6]), minY = float(s[7]), maxX = float(s[8]), maxY = float(s[9]);
    const float p0 = minX * cosA + minY * sinA;
    const float p1 = maxX * cosA + minY * sinA;
    const float p2 = minX * cosA + maxY * sinA;
    const float p3 = maxX * cosA + maxY * sinA;
    const float lo = min(min(p0, p1), min(p2, p3));
    const float hi = max(max(p0, p1), max(p2, p3));
    payload[i] = as_type<uint4>(float4(cosA, sinA, lo, max(1.0, hi - lo)));
}

kernel void keyRegionsWrite(
    texture2d<float, access::read> keyMap [[texture(0)]],
    texture2d<float, access::write> output [[texture(1)]],
    device const uint* table [[buffer(0)]],
    device const uint4* payload [[buffer(1)]],
    constant KeyRegionsParams& p [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (gid.x >= p.width || gid.y >= p.height) return;
    const uint key = krKey(keyMap.read(gid));
    if (key == KR_EMPTY) {
        output.write(float4(0.0), gid);
        return;
    }
    uint slot = krSlot(key);
    for (uint probe = 0u; probe < KR_PROBES; probe++) {
        const uint k = table[2u + slot * KR_CELLS];
        if (k == key) {
            const uint4 v = payload[slot];
            if (p.mode == 2u) {
                const float4 g = as_type<float4>(v);
                const float proj = float(gid.x) * g.x + float(gid.y) * g.y;
                const float t = clamp((proj - g.z) / g.w, 0.0, 1.0);
                output.write(float4(t, t, t, 1.0), gid);
            } else {
                output.write(float4(v) / 255.0, gid);
            }
            return;
        }
        if (k == KR_EMPTY) break;
        slot = (slot + 1u) & (KR_SLOTS - 1u);
    }
    output.write(float4(0.0), gid);
}
)";

void* MetalRenderer::ApplyKeyRegions(void* keyMap, int mode, uint32_t seed, void** verdictOut) {
    @autoreleasepool {
        if (verdictOut) *verdictOut = nullptr;
        if (!keyMap || !verdictOut || mode < 0 || mode > 2 || !_keyRegionsClearComputePipeline ||
            !_keyRegionsInsertComputePipeline || !_keyRegionsValueComputePipeline || !_keyRegionsWriteComputePipeline) return nullptr;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !queue) return nullptr;
        id<MTLTexture> input = (__bridge id<MTLTexture>)keyMap;
        const NSUInteger width = input.width, height = input.height;
        if (width == 0 || height == 0) return nullptr;

        constexpr NSUInteger kSlots = 65536, kCells = 10;
        id<MTLBuffer> table = [device newBufferWithLength:(2 + kSlots * kCells) * sizeof(uint32_t)
                                                  options:MTLResourceStorageModePrivate];
        id<MTLBuffer> payload = [device newBufferWithLength:kSlots * 4 * sizeof(uint32_t)
                                                    options:MTLResourceStorageModePrivate];
        if (!table || !payload) return nullptr;
        // A float chain stays float; an 8-bit input (RGBA8 or BGRA8) gets
        // RGBA8, as MageriePreserveFloatFormat gives every filter.
        const MTLPixelFormat format = (input.pixelFormat == MTLPixelFormatRGBA16Float ||
                                       input.pixelFormat == MTLPixelFormatRGBA32Float)
            ? input.pixelFormat : MTLPixelFormatRGBA8Unorm;
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:format width:width height:height mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> output = [device newTextureWithDescriptor:desc];
        MTLTextureDescriptor* vdesc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:1 height:1 mipmapped:NO];
        vdesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> verdict = [device newTextureWithDescriptor:vdesc];
        if (!output || !verdict) return nullptr;

        struct { uint32_t width, height, mode, seed, slots; } params = {
            (uint32_t)width, (uint32_t)height, (uint32_t)mode, seed, (uint32_t)kSlots };
        const MTLSize line = MTLSizeMake(256, 1, 1);
        const MTLSize slots = MTLSizeMake(kSlots / 256, 1, 1);
        const MTLSize group = MTLSizeMake(16, 16, 1);
        const MTLSize groups = MTLSizeMake((width + 15) / 16, (height + 15) / 16, 1);

        // Never waited on: the queue is in-order and hazard-tracked, and the
        // command buffer keeps the table and payload alive until it is done.
        bool batched = false;
        id<MTLCommandBuffer> cmdBuffer = OpCommandBuffer(queue, batched);
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_keyRegionsClearComputePipeline);
        pass.Buffer(table, 0, 0);
        pass.Bytes(&params, sizeof(params), 2);
        pass.Dispatch(slots, line);
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_keyRegionsInsertComputePipeline);
        [encoder setTexture:input atIndex:0];
        pass.Buffer(table, 0, 0);
        pass.Bytes(&params, sizeof(params), 2);
        pass.Dispatch(groups, group);
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_keyRegionsValueComputePipeline);
        pass.Buffer(table, 0, 0);
        pass.Buffer(payload, 0, 1);
        pass.Bytes(&params, sizeof(params), 2);
        [encoder setTexture:verdict atIndex:0];
        pass.Dispatch(slots, line);
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_keyRegionsWriteComputePipeline);
        [encoder setTexture:input atIndex:0];
        [encoder setTexture:output atIndex:1];
        pass.Buffer(table, 0, 0);
        pass.Buffer(payload, 0, 1);
        pass.Bytes(&params, sizeof(params), 2);
        pass.Dispatch(groups, group);
        [encoder endEncoding];
        if (!batched) CommitWithoutWait(cmdBuffer, "ApplyKeyRegions");
        *verdictOut = (__bridge_retained void*)verdict;
        return (__bridge_retained void*)output;
    }
}

} // namespace magerie
