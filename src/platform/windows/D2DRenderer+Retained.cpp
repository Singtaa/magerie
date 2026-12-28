// Retained layers (#1116): IRenderer::CaptureRetainedLayer / DrawRetainedLayer.
// Twin of platform/apple/shared/MetalRenderer+Retained.mm, whose algorithm
// this follows. D2D antialiases per primitive into the single-sample back
// buffer, so a picture is that buffer's pixels under the box, copied out
// (the back buffer can be copied from, never drawn from) into a bitmap the
// size of the box, and drawn back nearest-sampled onto the same pixels.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <algorithm>
#include <cmath>

namespace magerie {

namespace {
// A picture no frame drew for this many rendered frames is released (Metal's
// kRetainedLayerIdleFrames).
constexpr uint64_t kRetainedLayerIdleFrames = 120;
}  // namespace

bool D2DRenderer::RetainedDeviceRect(const Rect& rect, int& x0, int& y0, int& x1, int& y1) const {
    if (!_inFrame || !_d2dContext || !_targetBitmap) return false;
    // Inside a layer (a rounded clip, a compositing or blend layer) the pixels
    // are not the back buffer's yet.
    if (!_layerStack.empty() || !_blendLayers.empty()) return false;
    if (_currentOpacity < 1.0f) return false;
    const D2D1_MATRIX_3X2_F& m = _currentTransform;
    if (m._11 != 1.0f || m._12 != 0.0f || m._21 != 0.0f || m._22 != 1.0f) return false;
    const float s = _dpiScale;
    const float l = (rect.x + m._31) * s, t = (rect.y + m._32) * s;
    const float r = (rect.x + rect.width + m._31) * s, b = (rect.y + rect.height + m._32) * s;
    // Device-aligned edges only, as on Metal: an edge pixel blended with what
    // lies under the box would keep that too.
    auto aligned = [](float v) { return std::fabs(v - std::round(v)) < 1e-3f; };
    if (!aligned(l) || !aligned(t) || !aligned(r) || !aligned(b)) return false;
    const D2D1_SIZE_U size = _targetBitmap->GetPixelSize();
    x0 = std::max(0, static_cast<int>(std::lround(l)));
    y0 = std::max(0, static_cast<int>(std::lround(t)));
    x1 = std::min(static_cast<int>(size.width), static_cast<int>(std::lround(r)));
    y1 = std::min(static_cast<int>(size.height), static_cast<int>(std::lround(b)));
    return x1 > x0 && y1 > y0;
}

bool D2DRenderer::CaptureRetainedLayer(uint64_t key, const Rect& rect) {
    int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
    if (!RetainedDeviceRect(rect, x0, y0, x1, y1)) return false;
    // The frame draws into the back buffer, not an offscreen target.
    ComPtr<ID2D1Image> target;
    _d2dContext->GetTarget(target.GetAddressOf());
    if (target.Get() != static_cast<ID2D1Image*>(_targetBitmap.Get())) return false;

    RetainedLayer& entry = _retainedLayers[key];
    const UINT w = static_cast<UINT>(x1 - x0), h = static_cast<UINT>(y1 - y0);
    if (!entry.bitmap || entry.bitmap->GetPixelSize().width != w || entry.bitmap->GetPixelSize().height != h) {
        entry.bitmap.Reset();
        D2D1_BITMAP_PROPERTIES1 props = {};
        props.pixelFormat = _targetBitmap->GetPixelFormat();
        props.dpiX = 96.0f;
        props.dpiY = 96.0f;
        // CopyFromBitmap writes a TARGET bitmap, and one can be drawn.
        props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;
        const D2D1_SIZE_U size = { w, h };
        if (FAILED(_d2dContext->CreateBitmap(size, nullptr, 0, props, entry.bitmap.GetAddressOf()))
            || !entry.bitmap) {
            _retainedLayers.erase(key);
            return false;
        }
    }
    // Contract 1: everything the subtree drew lands in the back buffer first.
    FlushMeshBatch();
    _d2dContext->Flush();
    const D2D1_POINT_2U destPoint = { 0, 0 };
    const D2D1_RECT_U srcRect = { static_cast<UINT>(x0), static_cast<UINT>(y0),
                                  static_cast<UINT>(x1), static_cast<UINT>(y1) };
    if (FAILED(entry.bitmap->CopyFromBitmap(&destPoint, _targetBitmap.Get(), &srcRect))) {
        _retainedLayers.erase(key);
        return false;
    }
    entry.x0 = x0; entry.y0 = y0; entry.x1 = x1; entry.y1 = y1;
    entry.hasClip = !_clipRectsPx.empty();
    entry.clip = entry.hasClip ? _clipRectsPx.back() : D2D1_RECT_F{};
    entry.lastFrame = _retainFrame;
    return true;
}

bool D2DRenderer::DrawRetainedLayer(uint64_t key, const Rect& rect) {
    auto it = _retainedLayers.find(key);
    if (it == _retainedLayers.end() || !it->second.bitmap) return false;
    int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
    if (!RetainedDeviceRect(rect, x0, y0, x1, y1)) return false;
    RetainedLayer& entry = it->second;
    if (x0 != entry.x0 || y0 != entry.y0 || x1 != entry.x1 || y1 != entry.y1) return false;
    // Pixels the clip hid when the picture was kept hold what lay under it.
    const bool hasClip = !_clipRectsPx.empty();
    if (hasClip != entry.hasClip) return false;
    if (hasClip) {
        const D2D1_RECT_F& c = _clipRectsPx.back();
        if (c.left != entry.clip.left || c.top != entry.clip.top
            || c.right != entry.clip.right || c.bottom != entry.clip.bottom) {
            return false;
        }
    }
    entry.lastFrame = _retainFrame;

    // Pending mesh triangles were drawn before the picture.
    FlushMeshBatch();
    // Contract 2 and 5: physical pixels under identity, restored after.
    D2D1_MATRIX_3X2_F savedTransform;
    _d2dContext->GetTransform(&savedTransform);
    const D2D1_ANTIALIAS_MODE savedAA = _d2dContext->GetAntialiasMode();
    _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
    _d2dContext->SetAntialiasMode(D2D1_ANTIALIAS_MODE_ALIASED);
    const D2D1_RECT_F dest = D2D1::RectF(static_cast<float>(x0), static_cast<float>(y0),
                                         static_cast<float>(x1), static_cast<float>(y1));
    _d2dContext->DrawBitmap(entry.bitmap.Get(), &dest, 1.0f,
                            D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR, nullptr);
    _d2dContext->SetAntialiasMode(savedAA);
    _d2dContext->SetTransform(savedTransform);
    return true;
}

void D2DRenderer::ReleaseRetainedLayer(uint64_t key) {
    _retainedLayers.erase(key);
}

size_t D2DRenderer::GetRetainedLayerBytes() const {
    size_t bytes = 0;
    for (const auto& [key, entry] : _retainedLayers) {
        if (!entry.bitmap) continue;
        const D2D1_SIZE_U s = entry.bitmap->GetPixelSize();
        bytes += static_cast<size_t>(s.width) * s.height * 4;
    }
    return bytes;
}

void D2DRenderer::PurgeRetainedLayers(bool all) {
    for (auto it = _retainedLayers.begin(); it != _retainedLayers.end();) {
        if (all || _retainFrame - it->second.lastFrame > kRetainedLayerIdleFrames) {
            it = _retainedLayers.erase(it);
        } else {
            ++it;
        }
    }
}

}  // namespace magerie
