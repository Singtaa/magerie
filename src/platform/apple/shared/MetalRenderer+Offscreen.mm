// A headless renderer's frame target (docs/design/headless.md), split out of
// MetalRenderer.mm: a renderer made with no view draws each frame into a
// texture it owns, with the drawable's format and uses, so the MSAA resolve,
// exact rendering and the readback blit run as they do on a window. And a
// headless export's frame capture: the frame blitted on the GPU into the
// encoder's IOSurface buffer, no readback (record/OffscreenTakeVideo.h). And
// a part of the next frame read with no wait (ReadNextFrame).

#import "platform/apple/shared/MetalRenderer.h"
#import <CoreVideo/CoreVideo.h>
#import <Metal/Metal.h>
#include <algorithm>
#include <cmath>
#include <utility>

namespace magerie {

void* MetalRenderer::AcquireOffscreenTarget() {
    const NSUInteger w = static_cast<NSUInteger>(std::max(1.0f, std::round(static_cast<float>(_width) * _scale)));
    const NSUInteger h = static_cast<NSUInteger>(std::max(1.0f, std::round(static_cast<float>(_height) * _scale)));
    id<MTLTexture> existing = (__bridge id<MTLTexture>)_offscreenTarget;
    if (existing && existing.width == w && existing.height == h) return _offscreenTarget;
    ReleaseOffscreenTarget();
    // The drawable's format and uses: a render target the MSAA pass resolves
    // into (or exact rendering draws into), read by the readback blit.
    MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                    width:w
                                                                                   height:h
                                                                                mipmapped:NO];
    desc.storageMode = MTLStorageModePrivate;
    desc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    id<MTLTexture> made = [(__bridge id<MTLDevice>)_device newTextureWithDescriptor:desc];
    if (!made) return nullptr;
    made.label = @"headless frame target";
    _offscreenTarget = (__bridge_retained void*)made;
    return _offscreenTarget;
}

void MetalRenderer::ReleaseOffscreenTarget() {
    if (_offscreenTarget) CFRelease(_offscreenTarget);
    _offscreenTarget = nullptr;
}

bool MetalRenderer::CaptureNextFrame(void* pixelBuffer, FrameCaptureDone done) {
    if (!pixelBuffer || !done || _captureBuffer) return false;
    CVPixelBufferRef buffer = static_cast<CVPixelBufferRef>(pixelBuffer);
    if (CVPixelBufferGetPixelFormatType(buffer) != kCVPixelFormatType_32BGRA || !CVPixelBufferGetIOSurface(buffer)) return false;
    if (!_captureTextureCache) {
        CVMetalTextureCacheRef cache = nullptr;
        if (CVMetalTextureCacheCreate(kCFAllocatorDefault, nullptr, (__bridge id<MTLDevice>)_device, nullptr, &cache) != kCVReturnSuccess || !cache) return false;
        _captureTextureCache = cache;
    }
    CVPixelBufferRetain(buffer);
    _captureBuffer = buffer;
    _captureDone = std::move(done);
    return true;
}

bool MetalRenderer::DropFrameCapture() {
    if (!_captureBuffer) return false;
    CVPixelBufferRelease(static_cast<CVPixelBufferRef>(_captureBuffer));
    _captureBuffer = nullptr;
    FrameCaptureDone done = std::move(_captureDone);
    _captureDone = nullptr;
    if (done) done(false, 0, 0);
    return true;
}

void MetalRenderer::EncodeFrameCapture(void* commandBufferPtr, void* targetPtr) {
    CVPixelBufferRef buffer = static_cast<CVPixelBufferRef>(_captureBuffer);
    FrameCaptureDone done = std::move(_captureDone);
    _captureBuffer = nullptr;
    _captureDone = nullptr;
    id<MTLCommandBuffer> commandBuffer = (__bridge id<MTLCommandBuffer>)commandBufferPtr;
    id<MTLTexture> target = (__bridge id<MTLTexture>)targetPtr;
    const size_t bw = CVPixelBufferGetWidth(buffer), bh = CVPixelBufferGetHeight(buffer);
    CVMetalTextureRef wrapped = nullptr;
    const bool made = target && target.pixelFormat == MTLPixelFormatBGRA8Unorm &&
                      CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault, static_cast<CVMetalTextureCacheRef>(_captureTextureCache), buffer, nullptr,
                                                                MTLPixelFormatBGRA8Unorm, bw, bh, 0, &wrapped) == kCVReturnSuccess &&
                      wrapped;
    id<MTLTexture> dest = made ? CVMetalTextureGetTexture(wrapped) : nil;
    if (!dest) {
        if (wrapped) CFRelease(wrapped);
        CVPixelBufferRelease(buffer);
        if (done) done(false, 0, 0);
        return;
    }
    // The frame's top-left, as far as both reach: an odd last column or row
    // is left out (the buffer's sides are even).
    const int w = static_cast<int>(target.width), h = static_cast<int>(target.height);
    id<MTLBlitCommandEncoder> blit = [commandBuffer blitCommandEncoder];
    [blit copyFromTexture:target
              sourceSlice:0
              sourceLevel:0
             sourceOrigin:MTLOriginMake(0, 0, 0)
               sourceSize:MTLSizeMake(std::min<NSUInteger>(target.width, bw), std::min<NSUInteger>(target.height, bh), 1)
                toTexture:dest
         destinationSlice:0
         destinationLevel:0
        destinationOrigin:MTLOriginMake(0, 0, 0)];
    [blit endEncoding];
    // The wrapper and the buffer live until the GPU has copied.
    [commandBuffer addCompletedHandler:^(id<MTLCommandBuffer> cb) {
        const bool ok = cb.status == MTLCommandBufferStatusCompleted;
        CFRelease(wrapped);
        CVPixelBufferRelease(buffer);
        if (done) done(ok, w, h);
    }];
}

bool MetalRenderer::ReadNextFrame(int x, int y, int width, int height, FrameReadDone done) {
    if (!done || _frameReadDone) return false;
    _frameReadRect = {x, y, width, height};
    _frameReadDone = std::move(done);
    return true;
}

void MetalRenderer::DropFrameRead() {
    if (FrameReadDone done = std::exchange(_frameReadDone, nullptr)) done({});
}

void MetalRenderer::EncodeFrameRead(void* commandBufferPtr, void* targetPtr) {
    FrameReadDone done = std::exchange(_frameReadDone, nullptr);
    id<MTLCommandBuffer> commandBuffer = (__bridge id<MTLCommandBuffer>)commandBufferPtr;
    id<MTLTexture> target = (__bridge id<MTLTexture>)targetPtr;
    const auto& r = _frameReadRect;
    const int x0 = std::clamp(r.x, 0, static_cast<int>(target.width)), x1 = std::clamp(r.x + r.width, x0, static_cast<int>(target.width));
    const int y0 = std::clamp(r.y, 0, static_cast<int>(target.height)), y1 = std::clamp(r.y + r.height, y0, static_cast<int>(target.height));
    ReadbackView view;
    view.width = x1 - x0;
    view.height = y1 - y0;
    view.rowBytes = static_cast<size_t>(view.width) * 4;
    view.format = ReadbackFormat::BGRA8;
    const size_t bytes = view.rowBytes * static_cast<size_t>(view.height);
    id<MTLBuffer> buffer = bytes ? [(__bridge id<MTLDevice>)_device newBufferWithLength:bytes options:MTLResourceStorageModeShared] : nil;
    if (!buffer) {
        done({});
        return;
    }
    id<MTLBlitCommandEncoder> blit = [commandBuffer blitCommandEncoder];
    [blit copyFromTexture:target
                 sourceSlice:0
                 sourceLevel:0
                sourceOrigin:MTLOriginMake(static_cast<NSUInteger>(x0), static_cast<NSUInteger>(y0), 0)
                  sourceSize:MTLSizeMake(static_cast<NSUInteger>(view.width), static_cast<NSUInteger>(view.height), 1)
                    toBuffer:buffer
           destinationOffset:0
      destinationBytesPerRow:view.rowBytes
    destinationBytesPerImage:bytes];
    [blit endEncoding];
    view.data = static_cast<const uint8_t*>(buffer.contents);
    view.owner = std::shared_ptr<const void>((__bridge_retained const void*)buffer, [](const void* p) { CFRelease(p); });
    [commandBuffer addCompletedHandler:^(id<MTLCommandBuffer> cb) {
        done(cb.status == MTLCommandBufferStatusCompleted ? view : ReadbackView{});
    }];
}

}  // namespace magerie
