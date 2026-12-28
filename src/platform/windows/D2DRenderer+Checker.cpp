// The checker fill, split out of D2DRenderer.cpp (#190 shape): FillCheckerRect,
// the transparency checker an Image element draws under its texture (#1274).
// It makes no texture of the rect's size: one 2x2 light/dark tile, wrapped and
// sampled nearest, so a pixel takes the cell its centre is in. Twin of
// platform/apple/shared/MetalRenderer+Checker.mm, whose shader computes the
// same cell with no tile.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace magerie {

namespace {

// Premultiplied RGBA8, what CreateTextureFromRGBABytes takes.
void PremulRGBA8(const Color& c, uint8_t* out) {
    const auto byte = [](float v) {
        return static_cast<uint8_t>(std::lround(std::clamp(v, 0.0f, 1.0f) * 255.0f));
    };
    const float a = std::clamp(c.a, 0.0f, 1.0f);
    out[0] = byte(c.r * a);
    out[1] = byte(c.g * a);
    out[2] = byte(c.b * a);
    out[3] = byte(a);
}

} // namespace

ID2D1BitmapBrush* D2DRenderer::CheckerTileBrush(const Color& light, const Color& dark) {
    if (_checkerBrush && _checkerLight == light && _checkerDark == dark) return _checkerBrush.Get();
    _checkerBrush.Reset();
    if (!_d2dContext) return nullptr;
    // Light at (0, 0) and (1, 1): the light cell is the rect's top-left one.
    // Made as the vector raster's gradient brush makes its ramp bitmap.
    uint8_t texels[16];
    PremulRGBA8(light, texels + 0);
    PremulRGBA8(dark, texels + 4);
    PremulRGBA8(dark, texels + 8);
    PremulRGBA8(light, texels + 12);
    ID2D1Bitmap1* tile = static_cast<ID2D1Bitmap1*>(CreateTextureFromRGBABytes(texels, 2, 2));
    if (!tile) return nullptr;
    const D2D1_BITMAP_BRUSH_PROPERTIES brushProps = D2D1::BitmapBrushProperties(
        D2D1_EXTEND_MODE_WRAP, D2D1_EXTEND_MODE_WRAP, D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR);
    _d2dContext->CreateBitmapBrush(tile, &brushProps, nullptr, _checkerBrush.GetAddressOf());
    tile->Release();
    if (!_checkerBrush) return nullptr;
    _checkerLight = light;
    _checkerDark = dark;
    return _checkerBrush.Get();
}

void D2DRenderer::FillCheckerRect(const Rect& rect, float cellWidth, float cellHeight,
                                  const Color& light, const Color& dark) {
    FlushMeshBatch();
    if (!(cellWidth > 0.0f) || !(cellHeight > 0.0f) || !(rect.width > 0.0f) || !(rect.height > 0.0f)) return;
    RecordDebugDraw(rect, BatchType::Gradient);
    ID2D1BitmapBrush* brush = CheckerTileBrush(light, dark);
    if (!brush) return;
    // One tile texel per cell, the tile's corner on the rect's, in the
    // geometry's own space: the world transform carries both.
    brush->SetTransform(D2D1::Matrix3x2F::Scale(cellWidth, cellHeight) *
                        D2D1::Matrix3x2F::Translation(rect.x, rect.y));
    brush->SetOpacity(_currentOpacity);
    _d2dContext->FillRectangle(D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height), brush);
    // Counted as the gradient fills count a quad (4 vertices, 6 indices),
    // as Metal counts this one in its gradient batch.
    _currentStats.drawCalls++;
    _currentStats.drawCallsGradient++;
    _currentStats.totalVertices += 4;
    _currentStats.verticesGradient += 4;
    _currentStats.totalIndices += 6;
    _currentStats.primitiveCount++;
}

} // namespace magerie
