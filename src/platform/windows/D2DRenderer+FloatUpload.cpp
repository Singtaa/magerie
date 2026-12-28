// A float texture from floats in memory (CreateTextureFromRGBAFloats: the
// mesh's bake data, src/core/mesh/MeshBake.h), in a file of its own beside
// D2DRenderer.cpp (the #190 shape). Its Metal twin is
// platform/apple/shared/MetalRenderer+FloatUpload.mm.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"

namespace magerie {

void* D2DRenderer::CreateTextureFromRGBAFloats(const float* rgba, int width, int height) {
    if (!rgba || width <= 0 || height <= 0) return nullptr;
    ID2D1Bitmap1* out = AllocComputeBitmap(width, height, D2D1_ALPHA_MODE_PREMULTIPLIED, DXGI_FORMAT_R32G32B32A32_FLOAT);
    if (!out) return nullptr;
    D2D1_RECT_U rect = { 0, 0, static_cast<UINT32>(width), static_cast<UINT32>(height) };
    if (FAILED(out->CopyFromMemory(&rect, rgba, static_cast<UINT32>(width * 16)))) {
        out->Release();
        return nullptr;
    }
    return out;
}

} // namespace magerie
