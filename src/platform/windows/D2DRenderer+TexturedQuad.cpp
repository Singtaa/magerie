// An Image's tint and luminanceAsAlpha, split out of D2DRenderer.cpp
// (#986, the #190 shape). MetalRenderer's textured shader is linear in the
// stored premultiplied channels, so a ColorMatrix in STRAIGHT mode (applied
// to the stored values as they are) reproduces it exactly: luminanceAsAlpha
// gives (tint.rgb * a * R, a * R), a tint (tex.rgb * tint.rgb * a, tex.a * a),
// where a = tint.a * opacity. DrawTexturedQuad calls it for a tinted or
// masked quad; a plain one keeps DrawBitmap.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <d2d1effects.h>  // CLSID_D2D1ColorMatrix

namespace magerie {

bool D2DRenderer::DrawTintedBitmap(ID2D1Bitmap* bitmap, const D2D1_RECT_F& destRect, const Color& tint,
                                   float opacity, bool luminanceAsAlpha, bool nearest) {
    if (!_imageTintEffect && FAILED(_d2dContext->CreateEffect(CLSID_D2D1ColorMatrix, _imageTintEffect.GetAddressOf()))) {
        return false;
    }
    const D2D1_SIZE_F size = bitmap->GetSize();
    if (size.width <= 0.0f || size.height <= 0.0f) return false;

    // Rows are the input channels (R, G, B, A, 1), columns the output.
    const float a = opacity;
    const D2D1_MATRIX_5X4_F m = luminanceAsAlpha
        ? D2D1_MATRIX_5X4_F{
            tint.r * a, tint.g * a, tint.b * a, a,
            0, 0, 0, 0,
            0, 0, 0, 0,
            0, 0, 0, 0,
            0, 0, 0, 0,
        }
        : D2D1_MATRIX_5X4_F{
            tint.r * a, 0, 0, 0,
            0, tint.g * a, 0, 0,
            0, 0, tint.b * a, 0,
            0, 0, 0, a,
            0, 0, 0, 0,
        };
    _imageTintEffect->SetInput(0, bitmap);
    _imageTintEffect->SetValue(D2D1_COLORMATRIX_PROP_COLOR_MATRIX, m);
    _imageTintEffect->SetValue(D2D1_COLORMATRIX_PROP_ALPHA_MODE, D2D1_COLORMATRIX_ALPHA_MODE_STRAIGHT);

    // DrawImage has no destination rect: scale the bitmap's DIP extent onto
    // destRect under the current transform, then put the transform back.
    D2D1::Matrix3x2F previous;
    _d2dContext->GetTransform(&previous);
    const D2D1::Matrix3x2F place =
        D2D1::Matrix3x2F::Scale((destRect.right - destRect.left) / size.width, (destRect.bottom - destRect.top) / size.height)
        * D2D1::Matrix3x2F::Translation(destRect.left, destRect.top);
    _d2dContext->SetTransform(place * previous);
    _d2dContext->DrawImage(_imageTintEffect.Get(), nullptr, nullptr,
                           nearest ? D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR : D2D1_INTERPOLATION_MODE_LINEAR);
    _d2dContext->SetTransform(previous);
    _imageTintEffect->SetInput(0, nullptr);  // hold no texture past the draw
    return true;
}

}  // namespace magerie
