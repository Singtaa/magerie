// Blur, split out of MetalRenderer.mm: ApplyBlur, the separable Gaussian (#569)
// through the tiled pass, and past sigma 12 ApplyBlurReduced, which boxes the
// picture down, blurs it small and brings it back with a cubic B-spline
// (core/renderer/BlurPlan.h). The per-tap separable kernel stays in the unified
// library: the backdrop blur shares it, and ApplyBlur keeps it past kernel
// radius 64. Its D3D11 twin is platform/windows/D2DRenderer+BlurShaders.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>
#include <cmath>

namespace magerie {

// Appended to the unified compute library (CompileComputePipelines).
const char* const kBlurResampleKernelsMSL = R"(
// Large-radius Blur (ApplyBlur): box down by `factor` into a padded
// float picture, blur that, then a cubic B-spline back up. Cell i
// covers full-size pixels [(i - pad) * factor, (i - pad + 1) * factor);
// the pad cells read the edge rule (clamp or wrap) so the small blur
// sees the same picture the full-size one would.
struct BlurResampleParams {
    int factor;
    int pad;
    int wrap;       // down: Edges (0 clamps, 1 wraps)
    int srcW, srcH; // down: the full-size input
};

kernel void blurDownsample(
    texture2d<float, access::read> input [[texture(0)]],
    texture2d<float, access::write> output [[texture(1)]],
    constant BlurResampleParams& p [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]])
{
    if (p.factor <= 0 || gid.x >= output.get_width() || gid.y >= output.get_height()) return;
    int x0 = (int(gid.x) - p.pad) * p.factor;
    int y0 = (int(gid.y) - p.pad) * p.factor;
    float4 acc = float4(0.0f);
    for (int dy = 0; dy < p.factor; dy++) {
        int sy = y0 + dy;
        sy = p.wrap != 0 ? ((sy % p.srcH) + p.srcH) % p.srcH : clamp(sy, 0, p.srcH - 1);
        float4 row = float4(0.0f);
        for (int dx = 0; dx < p.factor; dx++) {
            int sx = x0 + dx;
            sx = p.wrap != 0 ? ((sx % p.srcW) + p.srcW) % p.srcW : clamp(sx, 0, p.srcW - 1);
            row += input.read(uint2(sx, sy));
        }
        acc += row;
    }
    output.write(acc / float(p.factor * p.factor), gid);
}

kernel void blurUpsample(
    texture2d<float, access::read> small [[texture(0)]],
    texture2d<float, access::write> output [[texture(1)]],
    constant BlurResampleParams& p [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]])
{
    if (p.factor <= 0 || gid.x >= output.get_width() || gid.y >= output.get_height()) return;
    int sw = int(small.get_width());
    int sh = int(small.get_height());
    // The pixel's centre in cell units, cell centres on whole numbers.
    float u = (float(gid.x) + 0.5f) / float(p.factor) + float(p.pad) - 0.5f;
    float v = (float(gid.y) + 0.5f) / float(p.factor) + float(p.pad) - 0.5f;
    float fu = floor(u), fv = floor(v);
    float tx = u - fu, ty = v - fv;
    // Cubic B-spline weights: positive, so no ring, and smooth
    // through the second derivative, so a lit height shows no grid.
    float4 wx = float4((1.0f - tx) * (1.0f - tx) * (1.0f - tx),
                       3.0f * tx * tx * tx - 6.0f * tx * tx + 4.0f,
                       -3.0f * tx * tx * tx + 3.0f * tx * tx + 3.0f * tx + 1.0f,
                       tx * tx * tx) / 6.0f;
    float4 wy = float4((1.0f - ty) * (1.0f - ty) * (1.0f - ty),
                       3.0f * ty * ty * ty - 6.0f * ty * ty + 4.0f,
                       -3.0f * ty * ty * ty + 3.0f * ty * ty + 3.0f * ty + 1.0f,
                       ty * ty * ty) / 6.0f;
    int bx = int(fu) - 1, by = int(fv) - 1;
    float4 acc = float4(0.0f);
    for (int j = 0; j < 4; j++) {
        int sy = clamp(by + j, 0, sh - 1);
        float4 row = float4(0.0f);
        for (int i = 0; i < 4; i++) {
            int sx = clamp(bx + i, 0, sw - 1);
            row += small.read(uint2(sx, sy)) * wx[i];
        }
        acc += row * wy[j];
    }
    output.write(acc, gid);
}

// The tiled separable pass (BlurPlan.h: kBlurTileAlong 64 threads writing
// kBlurTileOutputs 4 neighbours each, kBlurTileAcross 2, kBlurTileMaxRadius 64,
// BlurTileParams). Thread x runs along the pass's axis, y across it. The group
// stages its 256-cell strip plus `radius` cells each side (read through the
// edge rule) once; each thread then slides one window over 2 radius + 4 cells
// for its four outputs, a quarter of the threadgroup reads of one output a
// thread. Cell i sits at i + i / 4, so the lanes' reads (4 cells apart) spread
// over the banks. Weights come normalised from the CPU; past `radius` they
// are 0, so a window cell outside an output's reach adds nothing.
struct BlurTileParams {
    int direction;   // 0 along rows, 1 along columns
    int radius;      // 1..64
    int wrap;        // Edges: 0 clamps, 1 wraps round
    int _pad;
    float weights[68];
};

kernel void blurTiled(
    texture2d<float, access::read> input [[texture(0)]],
    texture2d<float, access::write> output [[texture(1)]],
    constant BlurTileParams& p [[buffer(0)]],
    uint2 group [[threadgroup_position_in_grid]],
    uint2 lid [[thread_position_in_threadgroup]])
{
    threadgroup float4 tile[2][(256 + 2 * 64) * 5 / 4];
    const bool rows = p.direction == 0;
    const int n = rows ? int(input.get_width()) : int(input.get_height());   // along
    const int m = rows ? int(input.get_height()) : int(input.get_width());  // across
    const int r = p.radius;
    const int start = int(group.x) * 256 - r;
    const int across = int(group.y) * 2 + int(lid.y);
    if (across < m) {
        for (int k = int(lid.x); k < 256 + 2 * r; k += 64) {
            int s = start + k;
            s = p.wrap != 0 ? ((s % n) + n) % n : clamp(s, 0, n - 1);
            tile[lid.y][k + (k >> 2)] = input.read(rows ? uint2(s, across) : uint2(across, s));
        }
    }
    threadgroup_barrier(mem_flags::mem_threadgroup);
    const int first = int(group.x) * 256 + int(lid.x) * 4;
    if (across >= m || first >= n) return;
    const int b = int(lid.x) * 4;
    float4 a0 = 0.0f, a1 = 0.0f, a2 = 0.0f, a3 = 0.0f;
    for (int k = 0; k < 2 * r + 4; k++) {
        const int i = b + k;
        const float4 v = tile[lid.y][i + (i >> 2)];
        a0 += v * p.weights[abs(k - r)];
        a1 += v * p.weights[abs(k - 1 - r)];
        a2 += v * p.weights[abs(k - 2 - r)];
        a3 += v * p.weights[abs(k - 3 - r)];
    }
    const float4 a[4] = { a0, a1, a2, a3 };
    for (int j = 0; j < 4 && first + j < n; j++) {
        output.write(a[j], rows ? uint2(first + j, across) : uint2(across, first + j));
    }
}

// The same pass in place, so ApplyBlur keeps no picture between its passes. A
// group owns two whole lines and walks them in 256-cell chunks: a chunk's
// cells are staged before any of its outputs are written, and the 2 radius
// cells the next chunk shares with it are carried over in threadgroup memory,
// so no cell is read after it is written. Clamping reads the last cell, which
// its own chunk stages before writing; wrapping round reads the line's first
// cells, written by then, so they are kept from the start (`head`). A cell
// past the line plus the reach feeds only outputs past the line.
kernel void blurTiledInPlace(
    texture2d<float, access::read_write> pic [[texture(0)]],
    constant BlurTileParams& p [[buffer(0)]],
    uint2 group [[threadgroup_position_in_grid]],
    uint2 lid [[thread_position_in_threadgroup]])
{
    threadgroup float4 tile[2][(256 + 2 * 64) * 5 / 4];
    threadgroup float4 head[2][64];
    const bool rows = p.direction == 0;
    const int n = rows ? int(pic.get_width()) : int(pic.get_height());   // along
    const int m = rows ? int(pic.get_height()) : int(pic.get_width());  // across
    const int r = p.radius;
    const int across = int(group.y) * 2 + int(lid.y);
    const bool live = across < m;
    const int line = live ? across : 0;
    const int x = int(lid.x);
    if (live && x < min(n, r)) head[lid.y][x] = pic.read(rows ? uint2(x, line) : uint2(line, x));
    float4 carry0 = 0.0f, carry1 = 0.0f;
    for (int c0 = 0; c0 < n; c0 += 256) {
        // Cells [c0 - r, c0 + 256 + r) sit at k = 0.. A later chunk carries
        // its first 2 r over from the last one and stages the rest.
        if (c0 > 0) {
            if (x < 2 * r) tile[lid.y][x + (x >> 2)] = carry0;
            const int x1 = x + 64;
            if (x1 < 2 * r) tile[lid.y][x1 + (x1 >> 2)] = carry1;
        }
        if (live) {
            for (int k = (c0 == 0 ? 0 : 2 * r) + x; k < 256 + 2 * r; k += 64) {
                const int v = c0 - r + k;
                float4 cell = 0.0f;
                if (p.wrap == 0) {
                    const int s = clamp(v, 0, n - 1);
                    cell = pic.read(rows ? uint2(s, line) : uint2(line, s));
                } else if (v < n + r) {
                    const int s = ((v % n) + n) % n;
                    cell = s >= c0 ? pic.read(rows ? uint2(s, line) : uint2(line, s)) : head[lid.y][s];
                }
                tile[lid.y][k + (k >> 2)] = cell;
            }
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
        const int b = x * 4;
        float4 a0 = 0.0f, a1 = 0.0f, a2 = 0.0f, a3 = 0.0f;
        for (int k = 0; k < 2 * r + 4; k++) {
            const int i = b + k;
            const float4 v = tile[lid.y][i + (i >> 2)];
            a0 += v * p.weights[abs(k - r)];
            a1 += v * p.weights[abs(k - 1 - r)];
            a2 += v * p.weights[abs(k - 2 - r)];
            a3 += v * p.weights[abs(k - 3 - r)];
        }
        const int c1 = 256 + x, c2 = 256 + x + 64;
        carry0 = tile[lid.y][c1 + (c1 >> 2)];
        carry1 = tile[lid.y][min(c2, 256 + 2 * 64 - 1) + (min(c2, 256 + 2 * 64 - 1) >> 2)];
        threadgroup_barrier(mem_flags::mem_threadgroup);
        const int first = c0 + b;
        const float4 a[4] = { a0, a1, a2, a3 };
        for (int j = 0; live && j < 4 && first + j < n; j++) {
            pic.write(a[j], rows ? uint2(first + j, line) : uint2(line, first + j));
        }
    }
}
)";

// Runs the tiled pass from `from` into `to` (the same size) on `cmdBuffer`.
static void EncodeBlurTiled(id<MTLCommandBuffer> cmdBuffer, MetalKernels& kernels, void* pipeline,
                            id<MTLTexture> from, id<MTLTexture> to, const BlurTileParams& params) {
    const int along = params.direction == 0 ? int(from.width) : int(from.height);
    const int across = params.direction == 0 ? int(from.height) : int(from.width);
    MetalComputePass pass(cmdBuffer, kernels);
    pass.Pipeline((__bridge id<MTLComputePipelineState>)pipeline);
    [pass.encoder setTexture:from atIndex:0];
    [pass.encoder setTexture:to atIndex:1];
    pass.Bytes(&params, sizeof(params), 0);
    pass.Dispatch(MTLSizeMake((along + kBlurTileSpan - 1) / kBlurTileSpan,
                              (across + kBlurTileAcross - 1) / kBlurTileAcross, 1),
                  MTLSizeMake(kBlurTileAlong, kBlurTileAcross, 1));
    [pass.encoder endEncoding];
}

// Runs the tiled pass on `pic` in place (blurTiledInPlace): one group a line pair.
static void EncodeBlurTiledInPlace(id<MTLCommandBuffer> cmdBuffer, MetalKernels& kernels, void* pipeline,
                                   id<MTLTexture> pic, const BlurTileParams& params) {
    const int across = params.direction == 0 ? int(pic.height) : int(pic.width);
    MetalComputePass pass(cmdBuffer, kernels);
    pass.Pipeline((__bridge id<MTLComputePipelineState>)pipeline);
    [pass.encoder setTexture:pic atIndex:0];
    pass.Bytes(&params, sizeof(params), 0);
    pass.Dispatch(MTLSizeMake(1, (across + kBlurTileAcross - 1) / kBlurTileAcross, 1),
                  MTLSizeMake(kBlurTileAlong, kBlurTileAcross, 1));
    [pass.encoder endEncoding];
}

// A shader may read and write a texture of this format in one pass (Metal's
// tier 2 read-write formats with four or one float channels).
static bool BlurInPlaceFormat(id<MTLDevice> device, MTLPixelFormat format) {
    if (device.readWriteTextureSupport != MTLReadWriteTextureTier2) return false;
    switch (format) {
        case MTLPixelFormatRGBA32Float:
        case MTLPixelFormatRGBA16Float:
        case MTLPixelFormatRGBA8Unorm:
        case MTLPixelFormatR32Float:
        case MTLPixelFormatR16Float:
        case MTLPixelFormatR8Unorm:
            return true;
        default:
            return false;
    }
}

void* MetalRenderer::ApplyBlur(void* texture, float radius, int quality, bool wrap) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !texture) {
            NSLog(@"ApplyBlur: Missing device, queue, or texture");
            return nullptr;
        }

        // SEPARABLE two-pass Gaussian (#569): two 1D passes are O(2r), 402 taps at
        // radius 100 against a 2D gather's 40401, so the full kernel is affordable at
        // every radius. A 2D gather has to stride the sample grid to afford it, which
        // point-samples the blur into plateaus (35-level jumps across an edge at
        // radius 40) at every quality tier. `quality` tuned that stride: it is
        // accepted and ignored, and the Blur node does not offer it.
        if (!_separableBlurComputePipeline) {
            NSLog(@"ApplyBlur: Separable blur pipeline not available");
            return nullptr;
        }

        id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
        int width = (int)inputTex.width;
        int height = (int)inputTex.height;

        // Same sigma/extent relationship the 2D kernel used, so an existing
        // graph's radius keeps meaning what it meant.
        const float r = fmax(0.0f, fmin(1000.0f, radius));
        const float sigma = fmax(r / 3.0f, 0.1f);

        // A large radius runs at a reduced size (BlurPlan.h).
        const BlurPlan plan = PlanBlur(width, height, sigma);
        if (plan.factor > 1 && _blurDownsampleComputePipeline && _blurUpsampleComputePipeline) {
            return ApplyBlurReduced((__bridge void*)inputTex, plan, wrap);
        }

        // #429: preserve the input pixel format so a 16F height chain
        // survives Blur instead of re-quantizing to 8-bit. The intermediate
        // matches for the same reason - an 8-bit hop between the two passes
        // would throw the precision away halfway.
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:inputTex.pixelFormat
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        // Kernel half-width. Capped well above the node's slider range; a
        // separable pass is linear in this, so the cap is about bounding a
        // pathological scripted value, not about affording the common case.
        const int kernelRadius = (int)fmin(fmax(ceilf(r), 1.0f), 512.0f);

        // The tiled pass covers every radius below the reduced size's (36):
        // along rows into the output, then down columns in place. A fresh
        // picture between the passes cost as much as both passes at 4096.
        if (kernelRadius <= kBlurTileMaxRadius && _blurTiledComputePipeline && _blurTiledInPlaceComputePipeline &&
            BlurInPlaceFormat(device, inputTex.pixelFormat)) {
            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) {
                NSLog(@"ApplyBlur: Failed to create textures");
                return nullptr;
            }
            bool batchMode = false;
            id<MTLCommandBuffer> cmdBuffer = OpCommandBuffer(commandQueue, batchMode);
            BlurTileParams params = PlanBlurTile(sigma, kernelRadius, wrap);
            EncodeBlurTiled(cmdBuffer, *_kernels, _blurTiledComputePipeline, inputTex, outputTexture, params);
            params.direction = 1;
            EncodeBlurTiledInPlace(cmdBuffer, *_kernels, _blurTiledInPlaceComputePipeline, outputTexture, params);
            if (!batchMode) CommitWithoutWait(cmdBuffer, "ApplyBlur");
            return (__bridge_retained void*)outputTexture;
        }

        id<MTLTexture> intermediate = [device newTextureWithDescriptor:desc];
        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
        if (!intermediate || !outputTexture) {
            NSLog(@"ApplyBlur: Failed to create textures");
            return nullptr;
        }

        if (kernelRadius <= kBlurTileMaxRadius && _blurTiledComputePipeline) {
            bool batchMode = false;
            id<MTLCommandBuffer> cmdBuffer = OpCommandBuffer(commandQueue, batchMode);
            BlurTileParams params = PlanBlurTile(sigma, kernelRadius, wrap);
            EncodeBlurTiled(cmdBuffer, *_kernels, _blurTiledComputePipeline, inputTex, intermediate, params);
            params.direction = 1;
            EncodeBlurTiled(cmdBuffer, *_kernels, _blurTiledComputePipeline, intermediate, outputTexture, params);
            if (!batchMode) CommitWithoutWait(cmdBuffer, "ApplyBlur");
            return (__bridge_retained void*)outputTexture;
        }

        struct SeparableBlurParams {
            int direction;
            float sigma;
            int kernelRadius;
            int originX, originY;
            int regionW, regionH;
            int wrap;
        };

        bool batchMode = false;
        id<MTLCommandBuffer> cmdBuffer = OpCommandBuffer(commandQueue, batchMode);
        id<MTLComputePipelineState> pipeline =
            (__bridge id<MTLComputePipelineState>)_separableBlurComputePipeline;

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (width + threadGroupSize.width - 1) / threadGroupSize.width,
            (height + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        // Pass 1 horizontal (input -> intermediate), pass 2 vertical
        // (intermediate -> output). Separate encoders so the second pass
        // observes the first's writes.
        for (int pass = 0; pass < 2; pass++) {
            SeparableBlurParams params;
            params.originX = 0;
            params.originY = 0;
            params.regionW = 0;
            params.regionH = 0;
            params.direction = pass;
            params.sigma = sigma;
            params.kernelRadius = kernelRadius;
            params.wrap = wrap ? 1 : 0;

            MetalComputePass blurPass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = blurPass.encoder;
            blurPass.Pipeline(pipeline);
            [encoder setTexture:(pass == 0 ? inputTex : intermediate) atIndex:0];
            [encoder setTexture:(pass == 0 ? intermediate : outputTexture) atIndex:1];
            blurPass.Bytes(&params, sizeof(params), 0);
            blurPass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];
        }

        if (!batchMode) CommitWithoutWait(cmdBuffer, "ApplyBlur");

        return (__bridge_retained void*)outputTexture;
    }
}

// ApplyBlur past sigma 12 (BlurPlan.h): box down into a padded RGBA32F
// picture, the separable blur there, a cubic B-spline back up into the
// input's format. Five small passes in one command buffer.
void* MetalRenderer::ApplyBlurReduced(void* input, const BlurPlan& plan, bool wrap) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        id<MTLTexture> inputTex = (__bridge id<MTLTexture>)input;
        const int width = (int)inputTex.width;
        const int height = (int)inputTex.height;

        MTLTextureDescriptor* smallDesc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA32Float
            width:(NSUInteger)plan.smallW
            height:(NSUInteger)plan.smallH
            mipmapped:NO];
        smallDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        smallDesc.storageMode = MTLStorageModePrivate;
        MTLTextureDescriptor* outDesc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:inputTex.pixelFormat
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        outDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        // The small blur runs in place when it can, so one small picture.
        const bool inPlace = plan.smallKernelRadius <= kBlurTileMaxRadius && _blurTiledInPlaceComputePipeline &&
                             BlurInPlaceFormat(device, MTLPixelFormatRGBA32Float);
        id<MTLTexture> smallA = [device newTextureWithDescriptor:smallDesc];
        id<MTLTexture> smallB = inPlace ? smallA : [device newTextureWithDescriptor:smallDesc];
        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:outDesc];
        if (!smallA || !smallB || !outputTexture) {
            NSLog(@"ApplyBlur: Failed to create textures");
            return nullptr;
        }

        struct BlurResampleParams {
            int factor;
            int pad;
            int wrap;
            int srcW, srcH;
        };
        const BlurResampleParams resample = { plan.factor, plan.pad, wrap ? 1 : 0, width, height };
        struct SeparableBlurParams {
            int direction;
            float sigma;
            int kernelRadius;
            int originX, originY;
            int regionW, regionH;
            int wrap;
        };

        bool batchMode = false;
        id<MTLCommandBuffer> cmdBuffer = OpCommandBuffer(commandQueue, batchMode);
        const MTLSize group = MTLSizeMake(16, 16, 1);
        auto groupsFor = [&](int w, int h) {
            return MTLSizeMake((w + 15) / 16, (h + 15) / 16, 1);
        };
        auto run = [&](void* pipelineRef, id<MTLTexture> from, id<MTLTexture> to,
                       const void* params, size_t size, int w, int h) {
            MetalComputePass pass(cmdBuffer, *_kernels);
            pass.Pipeline((__bridge id<MTLComputePipelineState>)pipelineRef);
            [pass.encoder setTexture:from atIndex:0];
            [pass.encoder setTexture:to atIndex:1];
            pass.Bytes(params, size, 0);
            pass.Dispatch(groupsFor(w, h), group);
            [pass.encoder endEncoding];
        };

        run(_blurDownsampleComputePipeline, inputTex, smallA, &resample, sizeof(resample),
            plan.smallW, plan.smallH);
        // The pad already holds the edge rule, so the small blur clamps.
        if (inPlace) {
            BlurTileParams params = PlanBlurTile(plan.smallSigma, plan.smallKernelRadius, false);
            EncodeBlurTiledInPlace(cmdBuffer, *_kernels, _blurTiledInPlaceComputePipeline, smallA, params);
            params.direction = 1;
            EncodeBlurTiledInPlace(cmdBuffer, *_kernels, _blurTiledInPlaceComputePipeline, smallA, params);
        } else if (plan.smallKernelRadius <= kBlurTileMaxRadius && _blurTiledComputePipeline) {
            BlurTileParams params = PlanBlurTile(plan.smallSigma, plan.smallKernelRadius, false);
            EncodeBlurTiled(cmdBuffer, *_kernels, _blurTiledComputePipeline, smallA, smallB, params);
            params.direction = 1;
            EncodeBlurTiled(cmdBuffer, *_kernels, _blurTiledComputePipeline, smallB, smallA, params);
        } else {
            for (int pass = 0; pass < 2; pass++) {
                const SeparableBlurParams params = { pass, plan.smallSigma, plan.smallKernelRadius,
                                                     0, 0, 0, 0, 0 };
                run(_separableBlurComputePipeline, pass == 0 ? smallA : smallB, pass == 0 ? smallB : smallA,
                    &params, sizeof(params), plan.smallW, plan.smallH);
            }
        }
        run(_blurUpsampleComputePipeline, smallA, outputTexture, &resample, sizeof(resample),
            width, height);

        if (!batchMode) CommitWithoutWait(cmdBuffer, "ApplyBlur");
        return (__bridge_retained void*)outputTexture;
    }
}

} // namespace magerie
