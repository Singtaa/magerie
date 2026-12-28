// Retained layers (#1116): IRenderer::CaptureRetainedLayer / DrawRetainedLayer.
// A picture is the frame target's own pixels, copied mid-frame into one
// single-sample texture the size of the target: an MSAA frame resolves into
// it (the frame's multisampled target is the only one; no second), a 1x frame
// copies. Drawn back with nearest sampling onto the same device pixels, so a
// picture reproduces what the subtree drew. Its D2D twin is
// platform/windows/D2DRenderer+Retained.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>
#include <cmath>

namespace magerie {

namespace {
// A picture no frame drew for this many rendered frames is released: its
// element went away, or stayed busy long enough that keeping the memory buys
// nothing.
constexpr uint64_t kRetainedLayerIdleFrames = 120;
}  // namespace

bool MetalRenderer::RetainedDeviceRect(const Rect& rect, int& x0, int& y0, int& x1, int& y1) const {
    if (!_msaaTexture || IsInCompositingLayer() || !_sdfClipStack.empty() || !_roundedClipStack.empty()) return false;
    if (_currentOpacity < 1.0f) return false;
    const Mat3& m = _currentTransform;
    if (m.m[0] != 1.0f || m.m[1] != 0.0f || m.m[3] != 0.0f || m.m[4] != 1.0f) return false;
    const float l = (rect.x + m.m[6]) * _scale, t = (rect.y + m.m[7]) * _scale;
    const float r = (rect.x + rect.width + m.m[6]) * _scale, b = (rect.y + rect.height + m.m[7]) * _scale;
    // Device-aligned edges only: a picture whose edge pixels blend with what
    // lies under the box would hold that too, and nothing under it marks it.
    auto aligned = [](float v) { return std::fabs(v - std::round(v)) < 1e-3f; };
    if (!aligned(l) || !aligned(t) || !aligned(r) || !aligned(b)) return false;
    id<MTLTexture> target = (__bridge id<MTLTexture>)_msaaTexture;
    x0 = std::max(0, static_cast<int>(std::lround(l)));
    y0 = std::max(0, static_cast<int>(std::lround(t)));
    x1 = std::min(static_cast<int>(target.width), static_cast<int>(std::lround(r)));
    y1 = std::min(static_cast<int>(target.height), static_cast<int>(std::lround(b)));
    return x1 > x0 && y1 > y0;
}

bool MetalRenderer::CaptureRetainedLayer(uint64_t key, const Rect& rect) {
    if (!_commandBuffer || !_frameCleared) return false;
    int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
    if (!RetainedDeviceRect(rect, x0, y0, x1, y1)) return false;
    id<MTLTexture> target = (__bridge id<MTLTexture>)_msaaTexture;
    // A 1x frame copies out of its drawable, which a framebuffer-only one forbids.
    if (target.sampleCount == 1 && target.framebufferOnly) return false;

    RetainedLayer& entry = _retainedLayers[key];
    id<MTLTexture> picture = (__bridge id<MTLTexture>)entry.texture;
    if (!picture || picture.width != target.width || picture.height != target.height) {
        if (entry.texture) CFRelease(entry.texture);
        entry.texture = nullptr;
        MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:target.pixelFormat
                                                                                        width:target.width
                                                                                       height:target.height
                                                                                    mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget;
        desc.storageMode = MTLStorageModePrivate;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        picture = [device newTextureWithDescriptor:desc];
        if (!picture) {
            _retainedLayers.erase(key);
            return false;
        }
        entry.texture = (__bridge_retained void*)picture;
    }

    // Everything the subtree queued lands in the target first.
    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();
    FlushTexturedBatch();
    EndRenderEncoder();
    id<MTLCommandBuffer> cb = (__bridge id<MTLCommandBuffer>)_commandBuffer;
    if (target.sampleCount > 1) {
        // Resolve the whole target into the picture and keep the target: the
        // frame goes on drawing into it.
        MTLRenderPassDescriptor* pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = target;
        pass.colorAttachments[0].loadAction = MTLLoadActionLoad;
        pass.colorAttachments[0].resolveTexture = picture;
        pass.colorAttachments[0].storeAction = MTLStoreActionStoreAndMultisampleResolve;
        [[cb renderCommandEncoderWithDescriptor:pass] endEncoding];
    } else {
        id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
        [blit copyFromTexture:target sourceSlice:0 sourceLevel:0
                 sourceOrigin:MTLOriginMake(x0, y0, 0)
                   sourceSize:MTLSizeMake(x1 - x0, y1 - y0, 1)
                    toTexture:picture destinationSlice:0 destinationLevel:0
            destinationOrigin:MTLOriginMake(x0, y0, 0)];
        [blit endEncoding];
    }
    entry.x0 = x0; entry.y0 = y0; entry.x1 = x1; entry.y1 = y1;
    entry.hasClip = _hasClip;
    entry.clip = _hasClip ? _currentClip : Rect();
    entry.lastFrame = _retainFrame;
    return true;
}

bool MetalRenderer::DrawRetainedLayer(uint64_t key, const Rect& rect) {
    auto it = _retainedLayers.find(key);
    if (it == _retainedLayers.end() || !it->second.texture) return false;
    int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
    if (!RetainedDeviceRect(rect, x0, y0, x1, y1)) return false;
    RetainedLayer& entry = it->second;
    id<MTLTexture> target = (__bridge id<MTLTexture>)_msaaTexture;
    id<MTLTexture> picture = (__bridge id<MTLTexture>)entry.texture;
    if (picture.width != target.width || picture.height != target.height) return false;
    if (x0 != entry.x0 || y0 != entry.y0 || x1 != entry.x1 || y1 != entry.y1) return false;
    // Pixels the clip hid when the picture was kept hold what lay under it.
    if (_hasClip != entry.hasClip) return false;
    if (_hasClip && !(_currentClip.x == entry.clip.x && _currentClip.y == entry.clip.y
                      && _currentClip.width == entry.clip.width && _currentClip.height == entry.clip.height)) {
        return false;
    }
    entry.lastFrame = _retainFrame;

    // One nearest-sampled quad on the picture's own device pixels: each pixel
    // reads its own texel back. The batch key and flush order follow
    // AddTexturedQuadUV.
    void* texture = entry.texture;
    if (texture != _currentBatchTexture || _currentBatchLuminanceAsAlpha || !_currentBatchNearest) {
        if (!_texturedVertices.empty()) {
            FlushBatch();
            FlushSDFBatch();
            FlushGradientBatch();
        }
        FlushTexturedBatch();
        _currentBatchTexture = texture;
        _currentBatchLuminanceAsAlpha = false;
        _currentBatchNearest = true;
    }
    const float w = static_cast<float>(picture.width), h = static_cast<float>(picture.height);
    const float px0 = static_cast<float>(x0), py0 = static_cast<float>(y0);
    const float px1 = static_cast<float>(x1), py1 = static_cast<float>(y1);
    const float u0 = px0 / w, v0 = py0 / h, u1 = px1 / w, v1 = py1 / h;
    uint32_t base = static_cast<uint32_t>(_texturedVertices.size());
    _texturedVertices.push_back({px0, py0, u0, v0, 1.0f, 1.0f, 1.0f, 1.0f});
    _texturedVertices.push_back({px1, py0, u1, v0, 1.0f, 1.0f, 1.0f, 1.0f});
    _texturedVertices.push_back({px1, py1, u1, v1, 1.0f, 1.0f, 1.0f, 1.0f});
    _texturedVertices.push_back({px0, py1, u0, v1, 1.0f, 1.0f, 1.0f, 1.0f});
    for (uint32_t i : {0u, 1u, 2u, 0u, 2u, 3u}) _texturedIndices.push_back(base + i);
    return true;
}

void MetalRenderer::ReleaseRetainedLayer(uint64_t key) {
    auto it = _retainedLayers.find(key);
    if (it == _retainedLayers.end()) return;
    // A command buffer still drawing the picture holds its own reference.
    if (it->second.texture) CFRelease(it->second.texture);
    _retainedLayers.erase(it);
}

size_t MetalRenderer::GetRetainedLayerBytes() const {
    size_t bytes = 0;
    for (const auto& [key, entry] : _retainedLayers) {
        if (!entry.texture) continue;
        id<MTLTexture> t = (__bridge id<MTLTexture>)entry.texture;
        bytes += static_cast<size_t>(t.width) * t.height * 4;
    }
    return bytes;
}

void MetalRenderer::PurgeRetainedLayers(bool all) {
    for (auto it = _retainedLayers.begin(); it != _retainedLayers.end();) {
        if (all || _retainFrame - it->second.lastFrame > kRetainedLayerIdleFrames) {
            if (it->second.texture) CFRelease(it->second.texture);
            it = _retainedLayers.erase(it);
        } else {
            ++it;
        }
    }
}

}  // namespace magerie
