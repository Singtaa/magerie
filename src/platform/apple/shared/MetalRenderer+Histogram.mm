// Histograms, split out of MetalRenderer.mm: the `computeHistogram256`
// kernel and ComputeHistogram, which reads its 256 bins back (the Levels
// family's histogram strip, Circular Splatter's stamp alpha), BeginHistogram
// and PollHistogram, which deliver the same bins on a later frame (#1308;
// Metal's Begin still waits, measured beside it), and
// `histogramRangeBins` + `histogramRangeStats` and ComputeHistogramRange,
// which turn the same counts into Auto Levels' stats texture without a
// readback (#1305), and `histogramMatchTable` and ComputeHistogramMatch,
// Match Histogram's table from two such counts. The D3D11 twin is
// platform/windows/D2DRenderer+Histogram.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>
#include <algorithm>
#include <cstdio>
#include <cstring>
#include <unordered_map>

namespace magerie {

// Appended to the unified compute library (CompileComputePipelines).
const char* const kHistogramKernelsMSL = R"(
// ============================================================
// computeHistogram256 (#508): 256-bin histogram over a texture.
// channel: 0 = Rec.601 luma of the straight (unpremultiplied)
// color, 1/2/3 = straight R/G/B. Fully transparent pixels are
// skipped so an alpha-empty board doesn't spike bin 0.
// 4 = alpha, and it counts EVERY pixel, transparent ones in bin 0
// (#835): the one channel that does not skip them.
// Integer atomics only, so counts are platform-exact.
// Each 16x16 threadgroup counts a HISTOGRAM_TILE-pixel square into its own
// threadgroup bins, then adds the non-zero ones to the device bins: one
// device atomic per bin per group instead of one per pixel (#1308). On a
// picture whose values crowd a few bins, the per-pixel device atomics
// serialised and the pass held the GPU for most of a frame. Counts are
// integers, so the order does not change them.

#define HISTOGRAM_TILE 64u

kernel void computeHistogram256(
    texture2d<float, access::read> input [[texture(0)]],
    device atomic_uint* bins [[buffer(0)]],
    constant uint& channel [[buffer(1)]],
    uint2 group [[threadgroup_position_in_grid]],
    uint2 tid [[thread_position_in_threadgroup]],
    uint lid [[thread_index_in_threadgroup]]
) {
    threadgroup atomic_uint local[256];
    atomic_store_explicit(&local[lid], 0u, memory_order_relaxed);
    threadgroup_barrier(mem_flags::mem_threadgroup);
    const uint w = input.get_width(), h = input.get_height();
    const uint2 origin = group * HISTOGRAM_TILE;
    for (uint oy = 0u; oy < HISTOGRAM_TILE; oy += 16u) {
        for (uint ox = 0u; ox < HISTOGRAM_TILE; ox += 16u) {
            const uint2 p = origin + uint2(ox, oy) + tid;
            if (p.x >= w || p.y >= h) continue;
            float4 px = input.read(p);
            float v;
            if (channel == 4u) {
                v = px.a;
            } else {
                if (px.a < (0.5 / 255.0)) continue;
                float3 straight = px.rgb / max(px.a, 1e-5);
                if (channel == 1u) v = straight.r;
                else if (channel == 2u) v = straight.g;
                else if (channel == 3u) v = straight.b;
                else v = dot(straight, float3(0.299, 0.587, 0.114));
            }
            uint bin = uint(clamp(round(v * 255.0), 0.0, 255.0));
            atomic_fetch_add_explicit(&local[bin], 1u, memory_order_relaxed);
        }
    }
    threadgroup_barrier(mem_flags::mem_threadgroup);
    const uint n = atomic_load_explicit(&local[lid], memory_order_relaxed);
    if (n != 0u) atomic_fetch_add_explicit(&bins[lid], n, memory_order_relaxed);
}

// histogramRangeBins + histogramRangeStats (#1305): Auto Levels'
// 2x1 stats texture without a readback. tables is 1 (the bins
// counted as computeHistogram256 counts channel 0), 3 (channels
// 1-3, bins[c * 256 + bin]) or 4 (one table: alpha, every pixel, as
// channel 4 counts it; Circular Splatter's stamp verdict, #1309); the
// stats pass finds each table's first and last non-zero bin and
// writes bin / 255. tables == 0 (the warm-up's zeroed arguments)
// exits first: its buffer is 16 bytes.
kernel void histogramRangeBins(
    texture2d<float, access::read> input [[texture(0)]],
    device atomic_uint* bins [[buffer(0)]],
    constant uint& tables [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (tables == 0u) return;
    if (gid.x >= input.get_width() || gid.y >= input.get_height()) return;
    float4 px = input.read(gid);
    if (tables == 4u) {
        uint bin = uint(clamp(round(px.a * 255.0), 0.0, 255.0));
        atomic_fetch_add_explicit(&bins[bin], 1u, memory_order_relaxed);
        return;
    }
    if (px.a < (0.5 / 255.0)) return;
    float3 straight = px.rgb / max(px.a, 1e-5);
    if (tables == 1u) {
        float v = dot(straight, float3(0.299, 0.587, 0.114));
        uint bin = uint(clamp(round(v * 255.0), 0.0, 255.0));
        atomic_fetch_add_explicit(&bins[bin], 1u, memory_order_relaxed);
    } else {
        for (uint c = 0u; c < 3u; c++) {
            uint bin = uint(clamp(round(straight[c] * 255.0), 0.0, 255.0));
            atomic_fetch_add_explicit(&bins[c * 256u + bin], 1u, memory_order_relaxed);
        }
    }
}

kernel void histogramRangeStats(
    device const uint* bins [[buffer(0)]],
    constant uint& tables [[buffer(1)]],
    texture2d<float, access::write> output [[texture(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (tables == 0u) return;
    if (gid.x >= 2u || gid.y >= 1u) return;
    float3 o = float3(0.0);
    for (uint c = 0u; c < 3u; c++) {
        uint base = (tables == 3u ? c : 0u) * 256u;
        int lo = -1;
        int hi = -1;
        for (uint i = 0u; i < 256u; i++) {
            if (bins[base + i] > 0u) {
                hi = int(i);
                if (lo < 0) lo = int(i);
            }
        }
        int v = lo < 0 ? 0 : (gid.x == 0u ? lo : hi);
        o[c] = float(v) / 255.0;
    }
    output.write(float4(o, 1.0), gid);
}

// histogramMatchTable (Match Histogram): the 256x1 table from two sets of
// bins counted by histogramRangeBins (tables 1 or 3). Texel i places bin i
// at its midpoint quantile q in src, then takes the value at q in ref,
// interpolated within the bin it lands in (bin k spans k - 0.5 .. k + 0.5),
// or, with no reference, on the lines through (10%, low), (50%, mid) and
// (90%, high), and past the 10% and 90% points on in value at that side's
// slope. tables == 0 (the warm-up's zeroed arguments) exits first.
struct HistogramMatchParams {
    uint tables;
    uint useRef;
    float low;
    float mid;
    float high;
    float _pad0;
    float _pad1;
    float _pad2;
};

inline float histogramMatchTarget(float q, float low, float mid, float high) {
    float v = q <= 0.5 ? low + (q - 0.1) * (mid - low) / 0.4
                       : mid + (q - 0.5) * (high - mid) / 0.4;
    return clamp(v, 0.0, 1.0);
}

// A level's quantile with no reference: its share's middle, or the Mid, Low
// or High point its share holds (a few-valued picture's median plane lands
// on Mid itself). buildMatchTable's anchoredQuantile, matchHistogram/core.ts.
inline float histogramMatchAnchored(uint below, uint n, uint total) {
    const float lo = float(below) / float(total);
    const float hi = float(below + n) / float(total);
    if (n > 0u) {
        if (lo <= 0.5 && 0.5 <= hi) return 0.5;
        if (lo <= 0.1 && 0.1 <= hi) return 0.1;
        if (lo <= 0.9 && 0.9 <= hi) return 0.9;
    }
    return (float(below) + 0.5 * float(n)) / float(total);
}

// The value of the first level whose share of the pixels holds point pt.
// matchHistogram/core.ts levelAt.
inline float histogramMatchLevel(device const uint* bins, uint total, float pt) {
    uint acc = 0u;
    for (uint k = 0u; k < 256u; k++) {
        const uint n = bins[k];
        if (n > 0u && float(acc) / float(total) <= pt && pt <= float(acc + n) / float(total)) return float(k) / 255.0;
        acc += n;
    }
    return 1.0;
}

// A level at quantile q and value x with no reference: on the quantile lines
// between the 10% and 90% points; past them on in value, at that side's slope
// from the picture's own values there (at: its 10%, 50% and 90% values), so
// a tail keeps its spread instead of being squeezed into a tenth of the line.
// matchHistogram/core.ts targetValue.
inline float histogramMatchValue(float q, float x, float3 at, float low, float mid, float high) {
    if (q < 0.1 && at.y > at.x) return clamp(low - (at.x - x) * (mid - low) / (at.y - at.x), 0.0, 1.0);
    if (q > 0.9 && at.z > at.y) return clamp(high + (x - at.z) * (high - mid) / (at.z - at.y), 0.0, 1.0);
    return histogramMatchTarget(q, low, mid, high);
}

kernel void histogramMatchTable(
    device const uint* src [[buffer(0)]],
    device const uint* ref [[buffer(1)]],
    constant HistogramMatchParams& p [[buffer(2)]],
    texture2d<float, access::write> output [[texture(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (p.tables == 0u) return;
    if (gid.x >= 256u || gid.y >= 1u) return;
    const uint i = gid.x;
    float3 o = float3(float(i) / 255.0);
    for (uint c = 0u; c < 3u; c++) {
        const uint base = (p.tables == 3u ? c : 0u) * 256u;
        uint total = 0u;
        uint below = 0u;
        for (uint k = 0u; k < 256u; k++) {
            total += src[base + k];
            if (k < i) below += src[base + k];
        }
        if (total == 0u) continue;
        const float q = (float(below) + 0.5 * float(src[base + i])) / float(total);
        if (p.useRef == 0u) {
            const float3 at = float3(histogramMatchLevel(src + base, total, 0.1), histogramMatchLevel(src + base, total, 0.5),
                                     histogramMatchLevel(src + base, total, 0.9));
            o[c] = histogramMatchValue(histogramMatchAnchored(below, src[base + i], total), float(i) / 255.0, at, p.low, p.mid, p.high);
            continue;
        }
        uint rtotal = 0u;
        for (uint k = 0u; k < 256u; k++) rtotal += ref[base + k];
        if (rtotal == 0u) continue;
        const float target = q * float(rtotal);
        float v = 1.0;
        uint acc = 0u;
        for (uint k = 0u; k < 256u; k++) {
            const uint n = ref[base + k];
            if (n > 0u && float(acc + n) >= target) {
                const float f = (target - float(acc)) / float(n);
                v = (float(k) - 0.5 + f) / 255.0;
                break;
            }
            acc += n;
        }
        o[c] = clamp(v, 0.0, 1.0);
    }
    output.write(float4(o, 1.0), gid);
}
)";

void* MetalRenderer::ComputeHistogramRange(void* texture, int mode) {
    @autoreleasepool {
        if (!texture || !_histogramRangeBinsComputePipeline || !_histogramRangeStatsComputePipeline) return nullptr;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !queue) return nullptr;
        id<MTLTexture> input = (__bridge id<MTLTexture>)texture;
        const NSUInteger width = input.width;
        const NSUInteger height = input.height;
        if (width == 0 || height == 0) return nullptr;

        // Three 256-bin tables; modes 0 and 2 fill only the first.
        const size_t bufLen = 3 * 256 * sizeof(uint32_t);
        id<MTLBuffer> bins = [device newBufferWithLength:bufLen
                                                 options:MTLResourceStorageModeShared];
        if (!bins) return nullptr;
        memset(bins.contents, 0, bufLen);

        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:2 height:1 mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> output = [device newTextureWithDescriptor:desc];
        if (!output) return nullptr;

        const uint32_t m = mode == 0 ? 1u : mode == 2 ? 4u : 3u;   // tables
        id<MTLCommandBuffer> cmdBuffer = [queue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_histogramRangeBinsComputePipeline);
        [encoder setTexture:input atIndex:0];
        pass.Buffer(bins, 0, 0);
        pass.Bytes(&m, sizeof(m), 1);
        pass.Dispatch(MTLSizeMake((width + 15) / 16, (height + 15) / 16, 1), MTLSizeMake(16, 16, 1));
        // Serial dispatches: the stats pass sees every count.
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_histogramRangeStatsComputePipeline);
        pass.Buffer(bins, 0, 0);
        pass.Bytes(&m, sizeof(m), 1);
        [encoder setTexture:output atIndex:0];
        pass.Dispatch(MTLSizeMake(1, 1, 1), MTLSizeMake(2, 1, 1));
        [encoder endEncoding];
        // No waitUntilCompleted: the queue is in-order and hazard-tracked, so
        // the remap that reads this texture sees it finished (as
        // CompileAndRunShader, #503 P0-D). The point of this op is that the
        // CPU never waits on the histogram.
        [cmdBuffer addCompletedHandler:^(id<MTLCommandBuffer> cb) {
            if (cb.status == MTLCommandBufferStatusError) {
                fprintf(stderr, "[metal] ComputeHistogramRange async GPU error: %s\n",
                    cb.error ? [[cb.error localizedDescription] UTF8String] : "unknown");
            }
        }];
        [cmdBuffer commit];
        return (__bridge_retained void*)output;
    }
}

void* MetalRenderer::ComputeHistogramMatch(void* texture, void* reference, int mode,
                                           float low, float mid, float high) {
    @autoreleasepool {
        if (!texture || !_histogramRangeBinsComputePipeline || !_histogramMatchTableComputePipeline) return nullptr;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !queue) return nullptr;

        // Three 256-bin tables per picture; mode 0 fills only the first.
        const size_t bufLen = 3 * 256 * sizeof(uint32_t);
        id<MTLBuffer> srcBins = [device newBufferWithLength:bufLen options:MTLResourceStorageModeShared];
        id<MTLBuffer> refBins = [device newBufferWithLength:bufLen options:MTLResourceStorageModeShared];
        if (!srcBins || !refBins) return nullptr;
        memset(srcBins.contents, 0, bufLen);
        memset(refBins.contents, 0, bufLen);

        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA16Float width:256 height:1 mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> output = [device newTextureWithDescriptor:desc];
        if (!output) return nullptr;

        const uint32_t tables = mode == 1 ? 3u : 1u;
        struct {
            uint32_t tables, useRef;
            float low, mid, high, pad0, pad1, pad2;
        } params = { tables, reference ? 1u : 0u, low, mid, high, 0.0f, 0.0f, 0.0f };

        id<MTLCommandBuffer> cmdBuffer = [queue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        auto countBins = [&](id<MTLTexture> input, id<MTLBuffer> bins) {
            pass.Pipeline((__bridge id<MTLComputePipelineState>)_histogramRangeBinsComputePipeline);
            [encoder setTexture:input atIndex:0];
            pass.Buffer(bins, 0, 0);
            pass.Bytes(&tables, sizeof(tables), 1);
            pass.Dispatch(MTLSizeMake((input.width + 15) / 16, (input.height + 15) / 16, 1), MTLSizeMake(16, 16, 1));
        };
        countBins((__bridge id<MTLTexture>)texture, srcBins);
        if (reference) countBins((__bridge id<MTLTexture>)reference, refBins);
        // Serial dispatches: the table pass sees every count.
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_histogramMatchTableComputePipeline);
        pass.Buffer(srcBins, 0, 0);
        pass.Buffer(refBins, 0, 1);
        pass.Bytes(&params, sizeof(params), 2);
        [encoder setTexture:output atIndex:0];
        pass.Dispatch(MTLSizeMake(16, 1, 1), MTLSizeMake(16, 1, 1));
        [encoder endEncoding];
        // No wait: the queue is in-order, so the pass that reads the table
        // sees it finished (as ComputeHistogramRange).
        [cmdBuffer addCompletedHandler:^(id<MTLCommandBuffer> cb) {
            if (cb.status == MTLCommandBufferStatusError) {
                fprintf(stderr, "[metal] ComputeHistogramMatch async GPU error: %s\n",
                    cb.error ? [[cb.error localizedDescription] UTF8String] : "unknown");
            }
        }];
        [cmdBuffer commit];
        return (__bridge_retained void*)output;
    }
}

struct MetalRenderer::HistogramJob {
    id<MTLCommandBuffer> cmd;
    id<MTLBuffer> bins;
};

struct MetalRenderer::HistogramStore {
    std::unordered_map<uint64_t, HistogramJob> live;
    uint64_t next = 1;
};

bool MetalRenderer::CommitHistogramPass(void* texture, int width, int height, int channel, HistogramJob& out) {
    if (!texture || !_histogramComputePipeline || width <= 0 || height <= 0) return false;
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
    id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
    if (!device || !queue) return false;

    const size_t bufLen = 256 * sizeof(uint32_t);
    id<MTLBuffer> bins = [device newBufferWithLength:bufLen
                                             options:MTLResourceStorageModeShared];
    if (!bins) return false;
    memset(bins.contents, 0, bufLen);

    uint32_t ch = (uint32_t)std::max(0, std::min(4, channel));

    id<MTLCommandBuffer> cmdBuffer = [queue commandBuffer];
    MetalComputePass pass(cmdBuffer, *_kernels);
    id<MTLComputeCommandEncoder> encoder = pass.encoder;
    pass.Pipeline((__bridge id<MTLComputePipelineState>)_histogramComputePipeline);
    [encoder setTexture:(__bridge id<MTLTexture>)texture atIndex:0];
    pass.Buffer(bins, 0, 0);
    pass.Bytes(&ch, sizeof(ch), 1);
    // 16x16 threads per group (256: one per bin), each group a 64-pixel
    // square (HISTOGRAM_TILE in the kernel).
    const NSUInteger kTile = 64;
    MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
    MTLSize threadGroups = MTLSizeMake(
        ((NSUInteger)width + kTile - 1) / kTile, ((NSUInteger)height + kTile - 1) / kTile, 1);
    pass.Dispatch(threadGroups, threadGroupSize);
    [encoder endEncoding];
    // The command buffer retains the texture and the bins until it completes,
    // so the caller may release the texture at once.
    [cmdBuffer commit];
    out.cmd = cmdBuffer;
    out.bins = bins;
    return true;
}

bool MetalRenderer::ComputeHistogram(void* texture, int width, int height, int channel,
                                     std::vector<uint32_t>& outBins) {
    @autoreleasepool {
        HistogramJob job;
        if (!CommitHistogramPass(texture, width, height, channel, job)) return false;
        // 1 KB readback: the bins ARE the result. BeginHistogram is the form
        // that delivers through the registry (it waits too, see there).
        [job.cmd waitUntilCompleted];
        if (job.cmd.status == MTLCommandBufferStatusError) return false;
        const uint32_t* data = (const uint32_t*)job.bins.contents;
        outBins.assign(data, data + 256);
        return true;
    }
}

uint64_t MetalRenderer::BeginHistogram(void* texture, int width, int height, int channel) {
    @autoreleasepool {
        HistogramJob job;
        if (!CommitHistogramPass(texture, width, height, channel, job)) return 0;
        // The wait stays on Metal, on purpose (#1308, measured 22 Nov 2026,
        // M4 Pro). Without it the main thread never blocks on the GPU, and
        // macOS then keeps the GPU at a lower performance state: a Noise ->
        // Levels drag fell from 115-117 to 108-110 frames/s, each frame took
        // 4.3-4.7 ms on the GPU instead of 2.0-3.1, and WindowServer's own
        // passes, which overlap none of ours, ran about 45% longer (Metal
        // System Trace, both orders). It is the clock, not our work: a fence
        // that left the GPU idle before each frame gained nothing, and the
        // passes had already fallen to about 30 ms/s. So the pass is
        // committed and waited for here, and PollHistogram finds it done;
        // the registry's one-pass-per-key rule and the per-frame delivery are
        // unchanged. D3D11 does not wait (no such loss there). Revisit only
        // with the same A/B, on a machine used for painting.
        [job.cmd waitUntilCompleted];
        if (!_histogramStore) _histogramStore = std::make_shared<HistogramStore>();
        const uint64_t ticket = _histogramStore->next++;
        _histogramStore->live.emplace(ticket, std::move(job));
        return ticket;
    }
}

IRenderer::ReadbackState MetalRenderer::PollHistogram(uint64_t ticket, std::vector<uint32_t>& outBins) {
    @autoreleasepool {
        if (!_histogramStore) return ReadbackState::Failed;
        auto it = _histogramStore->live.find(ticket);
        if (it == _histogramStore->live.end()) return ReadbackState::Failed;
        const MTLCommandBufferStatus status = it->second.cmd.status;
        if (status != MTLCommandBufferStatusCompleted && status != MTLCommandBufferStatusError) {
            return ReadbackState::Pending;
        }
        HistogramJob job = std::move(it->second);
        _histogramStore->live.erase(it);
        if (status == MTLCommandBufferStatusError) {
            fprintf(stderr, "[metal] histogram pass failed: %s\n",
                job.cmd.error ? [[job.cmd.error localizedDescription] UTF8String] : "unknown");
            return ReadbackState::Failed;
        }
        const uint32_t* data = (const uint32_t*)job.bins.contents;
        outBins.assign(data, data + 256);
        return ReadbackState::Ready;
    }
}

void MetalRenderer::CancelHistogram(uint64_t ticket) {
    // The committed command buffer keeps what it uses until it completes.
    if (_histogramStore) _histogramStore->live.erase(ticket);
}

} // namespace magerie
