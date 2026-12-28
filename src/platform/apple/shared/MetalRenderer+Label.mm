// LabelComponents: Flood Fill's region labels. The D3D11
// twin is platform/windows/D2DRenderer+Label.cpp; the contract is in
// IRenderer.h.
//
// Union-find over one uint per pixel, the parent's raster index, with
// atomic-min hooking (Playne and Hawick's GPU union-find):
//   labelInit   each 16x16 group unites its own pixels in threadgroup
//               memory (the same union, on local indices), then writes each
//               foreground pixel's local root as a raster index; background
//               is kBG. A block's local order is its raster order, so the
//               local root is the smallest index of its piece.
//   labelUnite  each foreground pixel unites with its foreground neighbours
//               behind it (left, up, and up-left and up-right for 8): the
//               larger of the two roots hooks under the smaller with an
//               atomic min, retrying when another thread moved it first.
//               Only pixels with such a neighbour in another block: labelInit
//               united the rest, and the global atomics were the cost (a 4k
//               map's islands: 75 ms, one region over all of it: 150 ms).
//   labelWrite  each foreground pixel finds its root and writes root + 1.
// A parent is never larger than its child and only ever falls, so a find
// ends, and the root left is the region's smallest index: the label the
// one-pixel-a-pass propagation reached once it converged. Three dispatches
// at any size and shape, serial in one encoder, so each sees the last's
// writes.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>

namespace magerie {

// Appended to the unified compute library (CompileComputePipelines).
const char* const kLabelKernelsMSL = R"(
// ============================================================
// Region labels (LabelComponents, MetalRenderer+Label.mm).
#define LABEL_BG 0xFFFFFFFFu
#define LABEL_BLOCK 16u   // labelInit's group side; the host dispatches 16 x 16

struct LabelParams {
    uint width;
    uint height;
    float threshold;
    uint connectivity;   // 4 or 8
};

static uint labelFind(device atomic_uint* parent, uint x) {
    uint p = atomic_load_explicit(&parent[x], memory_order_relaxed);
    while (p != x) {
        x = p;
        p = atomic_load_explicit(&parent[x], memory_order_relaxed);
    }
    return x;
}

static void labelUnion(device atomic_uint* parent, uint a, uint b) {
    a = labelFind(parent, a);
    b = labelFind(parent, b);
    while (a != b) {
        if (a < b) { uint t = a; a = b; b = t; }   // a: the larger root
        const uint old = atomic_fetch_min_explicit(&parent[a], b, memory_order_relaxed);
        if (old == a) return;                      // a was a root: now under b
        // Another thread hooked a first: unite where it went with b.
        a = labelFind(parent, old);
        b = labelFind(parent, b);
    }
}

// labelFind and labelUnion on a group's threadgroup copy.
static uint labelFindLocal(threadgroup atomic_uint* parent, uint x) {
    uint p = atomic_load_explicit(&parent[x], memory_order_relaxed);
    while (p != x) {
        x = p;
        p = atomic_load_explicit(&parent[x], memory_order_relaxed);
    }
    return x;
}

static void labelUnionLocal(threadgroup atomic_uint* parent, uint a, uint b) {
    a = labelFindLocal(parent, a);
    b = labelFindLocal(parent, b);
    while (a != b) {
        if (a < b) { uint t = a; a = b; b = t; }
        const uint old = atomic_fetch_min_explicit(&parent[a], b, memory_order_relaxed);
        if (old == a) return;
        a = labelFindLocal(parent, old);
        b = labelFindLocal(parent, b);
    }
}

kernel void labelInit(
    texture2d<float, access::read> input [[texture(0)]],
    device atomic_uint* parent [[buffer(0)]],
    constant LabelParams& p [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]],
    uint2 lid [[thread_position_in_threadgroup]],
    uint2 tgid [[threadgroup_position_in_grid]]
) {
    threadgroup atomic_uint local[LABEL_BLOCK * LABEL_BLOCK];
    // Every thread reaches both barriers; one past the picture is background.
    const bool inside = gid.x < p.width && gid.y < p.height;
    const uint li = lid.y * LABEL_BLOCK + lid.x;
    bool fg = false;
    if (inside) fg = !(dot(input.read(gid).rgb, float3(0.299, 0.587, 0.114)) < p.threshold);
    atomic_store_explicit(&local[li], fg ? li : LABEL_BG, memory_order_relaxed);
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (fg) {
        // labelUnite's neighbours, those inside this block.
        if (lid.x > 0u && atomic_load_explicit(&local[li - 1u], memory_order_relaxed) != LABEL_BG)
            labelUnionLocal(local, li, li - 1u);
        if (lid.y > 0u) {
            const uint up = li - LABEL_BLOCK;
            if (atomic_load_explicit(&local[up], memory_order_relaxed) != LABEL_BG)
                labelUnionLocal(local, li, up);
            if (p.connectivity == 8u) {
                if (lid.x > 0u && atomic_load_explicit(&local[up - 1u], memory_order_relaxed) != LABEL_BG)
                    labelUnionLocal(local, li, up - 1u);
                if (lid.x + 1u < LABEL_BLOCK && atomic_load_explicit(&local[up + 1u], memory_order_relaxed) != LABEL_BG)
                    labelUnionLocal(local, li, up + 1u);
            }
        }
    }
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (!inside) return;
    uint v = LABEL_BG;
    if (fg) {
        const uint r = labelFindLocal(local, li);
        v = (tgid.y * LABEL_BLOCK + r / LABEL_BLOCK) * p.width + tgid.x * LABEL_BLOCK + r % LABEL_BLOCK;
    }
    atomic_store_explicit(&parent[gid.y * p.width + gid.x], v, memory_order_relaxed);
}

kernel void labelUnite(
    device atomic_uint* parent [[buffer(0)]],
    constant LabelParams& p [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (gid.x >= p.width || gid.y >= p.height) return;
    // Every neighbour behind it in its own block: labelInit united them.
    const uint2 l = gid % LABEL_BLOCK;
    if (l.x != 0u && l.y != 0u && (p.connectivity != 8u || l.x != LABEL_BLOCK - 1u)) return;
    const uint i = gid.y * p.width + gid.x;
    if (atomic_load_explicit(&parent[i], memory_order_relaxed) == LABEL_BG) return;
    // Background never changes, so a neighbour's value says which it is.
    if (gid.x > 0u && atomic_load_explicit(&parent[i - 1u], memory_order_relaxed) != LABEL_BG)
        labelUnion(parent, i, i - 1u);
    if (gid.y == 0u) return;
    const uint up = i - p.width;
    if (atomic_load_explicit(&parent[up], memory_order_relaxed) != LABEL_BG)
        labelUnion(parent, i, up);
    if (p.connectivity != 8u) return;
    if (gid.x > 0u && atomic_load_explicit(&parent[up - 1u], memory_order_relaxed) != LABEL_BG)
        labelUnion(parent, i, up - 1u);
    if (gid.x + 1u < p.width && atomic_load_explicit(&parent[up + 1u], memory_order_relaxed) != LABEL_BG)
        labelUnion(parent, i, up + 1u);
}

kernel void labelWrite(
    device atomic_uint* parent [[buffer(0)]],
    constant LabelParams& p [[buffer(1)]],
    texture2d<float, access::write> output [[texture(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (gid.x >= p.width || gid.y >= p.height) return;
    const uint i = gid.y * p.width + gid.x;
    if (atomic_load_explicit(&parent[i], memory_order_relaxed) == LABEL_BG) {
        output.write(float4(0.0), gid);
        return;
    }
    const uint label = labelFind(parent, i) + 1u;
    output.write(float4(float(label & 0xFFu), float((label >> 8) & 0xFFu),
                        float((label >> 16) & 0xFFu), float((label >> 24) & 0xFFu)) / 255.0, gid);
}
)";

void* MetalRenderer::LabelComponents(void* texture, float threshold, int connectivity) {
    @autoreleasepool {
        if (!texture || !_labelInitComputePipeline || !_labelUniteComputePipeline || !_labelWriteComputePipeline) return nullptr;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !queue) return nullptr;
        id<MTLTexture> input = (__bridge id<MTLTexture>)texture;
        const NSUInteger width = input.width;
        const NSUInteger height = input.height;
        // Raster indices and kBG must fit 32 bits.
        if (width == 0 || height == 0 || width * height >= 0xFFFFFFFFull) return nullptr;

        // GPU-only: labelInit writes every element before anything reads it.
        id<MTLBuffer> parent = [device newBufferWithLength:width * height * sizeof(uint32_t)
                                                   options:MTLResourceStorageModePrivate];
        if (!parent) return nullptr;
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:width height:height mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> output = [device newTextureWithDescriptor:desc];
        if (!output) return nullptr;

        struct { uint32_t width, height; float threshold; uint32_t connectivity; } params = {
            (uint32_t)width, (uint32_t)height, threshold, connectivity == 4 ? 4u : 8u };
        const MTLSize group = MTLSizeMake(16, 16, 1);   // labelInit's block (LABEL_BLOCK)
        const MTLSize groups = MTLSizeMake((width + 15) / 16, (height + 15) / 16, 1);

        // The open compute batch or a buffer of its own, never waited on:
        // the queue is in-order and hazard-tracked, so the colourise that
        // reads the labels sees them finished. The buffer keeps `parent`
        // alive until it completes.
        bool batched = false;
        id<MTLCommandBuffer> cmdBuffer = OpCommandBuffer(queue, batched);
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_labelInitComputePipeline);
        [encoder setTexture:input atIndex:0];
        pass.Buffer(parent, 0, 0);
        pass.Bytes(&params, sizeof(params), 1);
        pass.Dispatch(groups, group);
        // Serial dispatches in one encoder: each sees the last one's writes.
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_labelUniteComputePipeline);
        pass.Buffer(parent, 0, 0);
        pass.Bytes(&params, sizeof(params), 1);
        pass.Dispatch(groups, group);
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_labelWriteComputePipeline);
        pass.Buffer(parent, 0, 0);
        pass.Bytes(&params, sizeof(params), 1);
        [encoder setTexture:output atIndex:0];
        pass.Dispatch(groups, group);
        [encoder endEncoding];
        if (!batched) CommitWithoutWait(cmdBuffer, "LabelComponents");
        return (__bridge_retained void*)output;
    }
}

} // namespace magerie
