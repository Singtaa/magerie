// A float texture from floats in memory (CreateTextureFromRGBAFloats: the
// mesh's bake data, src/core/mesh/MeshBake.h), in a file of its own beside
// MetalRenderer.mm (the #190 shape). Its D3D11 twin is
// platform/windows/D2DRenderer+FloatUpload.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import <Metal/Metal.h>

namespace magerie {

void* MetalRenderer::CreateTextureFromRGBAFloats(const float* rgba, int width, int height) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        if (!device || !rgba || width <= 0 || height <= 0) return nullptr;
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA32Float
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
        if (!texture) return nullptr;
        MTLRegion region = MTLRegionMake2D(0, 0, (NSUInteger)width, (NSUInteger)height);
        [texture replaceRegion:region mipmapLevel:0
                     withBytes:rgba
                   bytesPerRow:(NSUInteger)width * 16u];
        return (__bridge_retained void*)texture;
    }
}

} // namespace magerie
