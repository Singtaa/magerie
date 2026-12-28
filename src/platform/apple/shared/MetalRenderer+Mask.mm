// The mask upload, split out of MetalRenderer.mm (#1100): the
// `expandAlphaMask` compute kernel and CreateTextureFromAlphaBytes, which
// uploads the alpha as R8 and runs it. Its D3D11 twin is
// platform/windows/D2DRenderer+Mask.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>
#include <memory>

namespace magerie {

// Appended to the unified compute library (CompileComputePipelines).
// Each R8 byte becomes the RGBA8 mask's (a, a, a, a).
const char* const kExpandAlphaMaskKernelMSL = R"(
kernel void expandAlphaMask(
    texture2d<float, access::read> alpha [[texture(0)]],
    texture2d<float, access::write> output [[texture(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (gid.x >= output.get_width() || gid.y >= output.get_height()) return;
    output.write(float4(alpha.read(gid).r), gid);
}
)";

void* MetalRenderer::CreateTextureFromAlphaBytes(const uint8_t* alphaBytes, int width, int height) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        if (!device || !alphaBytes || width <= 0 || height <= 0) return nullptr;

        // Encode as premultiplied opaque gray: RGBA = (alpha, alpha, alpha, alpha).
        // This makes the mask compatible with BOTH alpha-sampling shaders
        // (blendTexturesMasked, blitTextureMasked — read .a) AND luminance-
        // sampling shaders (applyMask — divides RGB by A then takes luma:
        // (a/a, a/a, a/a) → luma 1.0, multiplied back by .a → a). Without
        // the RGB replication, applyMask would see luma=0 and zero the mask.
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
        if (!texture) return nullptr;
        MTLRegion region = MTLRegionMake2D(0, 0, (NSUInteger)width, (NSUInteger)height);

        // The alpha goes up as R8 and a kernel writes the RGBA8 mask: a
        // quarter of the bytes cross, and no CPU pass over every pixel. A
        // canvas-sized clip mask at 3840x2160 took 5.5-6.3 ms the CPU way
        // (#1100).
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        id<MTLComputePipelineState> expand = (__bridge id<MTLComputePipelineState>)_expandAlphaMaskComputePipeline;
        if (expand && commandQueue) {
            MTLTextureDescriptor* alphaDesc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MTLPixelFormatR8Unorm
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            alphaDesc.usage = MTLTextureUsageShaderRead;
            id<MTLTexture> alpha = [device newTextureWithDescriptor:alphaDesc];
            if (alpha) {
                [alpha replaceRegion:region mipmapLevel:0 withBytes:alphaBytes bytesPerRow:(NSUInteger)width];
                void* batch = CurrentComputeBatch();
                const bool batchMode = (batch != nullptr);
                id<MTLCommandBuffer> cmdBuffer = batchMode
                    ? (__bridge id<MTLCommandBuffer>)batch
                    : [commandQueue commandBuffer];
                MetalComputePass pass(cmdBuffer, *_kernels);
                id<MTLComputeCommandEncoder> encoder = pass.encoder;
                pass.Pipeline(expand);
                [encoder setTexture:alpha atIndex:0];
                [encoder setTexture:texture atIndex:1];
                MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
                MTLSize threadGroups = MTLSizeMake(
                    ((NSUInteger)width + threadGroupSize.width - 1) / threadGroupSize.width,
                    ((NSUInteger)height + threadGroupSize.height - 1) / threadGroupSize.height,
                    1);
                pass.Dispatch(threadGroups, threadGroupSize);
                [encoder endEncoding];
                if (!batchMode) { [cmdBuffer commit]; [cmdBuffer waitUntilCompleted]; }
                return (__bridge_retained void*)texture;
            }
        }

        // No kernel: one store per pixel into an uninitialised buffer (#1077).
        const size_t n = (size_t)width * (size_t)height;
        std::unique_ptr<uint32_t[]> rgba(new uint32_t[n]);
        for (size_t i = 0; i < n; i++) rgba[i] = alphaBytes[i] * 0x01010101u;
        [texture replaceRegion:region mipmapLevel:0 withBytes:rgba.get() bytesPerRow:(NSUInteger)width * 4u];
        return (__bridge_retained void*)texture;
    }
}

} // namespace magerie
