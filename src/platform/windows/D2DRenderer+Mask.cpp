// The mask upload, split out of D2DRenderer.cpp (#1100): the
// `csExpandAlphaMask` compute kernel and CreateTextureFromAlphaBytes, which
// uploads the alpha as an R8 texture and runs it, with its CPU fallback.
// Twin of platform/apple/shared/MetalRenderer+Mask.mm.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <memory>

namespace magerie {

// Each R8 byte becomes the RGBA8 mask's (a, a, a, a). An R8 sample is k/255
// exactly enough that the UNORM store gives k back: no rounding helper.
const char* const kExpandAlphaMaskHLSL = R"hlsl(
Texture2D<float>     AlphaTex : register(t0);
RWTexture2D<float4>  OutTex   : register(u0);
cbuffer Params : register(b0) {
    uint Width;
    uint Height;
    uint _pad0;
    uint _pad1;
};
[numthreads(8, 8, 1)]
void csExpandAlphaMask(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    OutTex[gid.xy] = AlphaTex.Load(int3(gid.xy, 0)).xxxx;
}
)hlsl";

namespace {
struct ExpandAlphaMaskParams {
    uint32_t width;
    uint32_t height;
    uint32_t _pad0;
    uint32_t _pad1;
};
} // namespace

void* D2DRenderer::CreateTextureFromAlphaBytes(const uint8_t* alphaBytes, int width, int height) {
    // Mirrors MetalRenderer::CreateTextureFromAlphaBytes — store as gray
    // (a, a, a, a) so the texture works with both alpha-sampling shaders
    // (read .a) and luminance-sampling shaders (RGB → luma a).
    //
    // Why RGBA8 + IGNORE: mask textures are semantically NOT premultiplied
    // (each byte is an opacity sample, not RGB scaled by alpha). The IGNORE
    // mode communicates that and matches MetalRenderer's RGBA8Unorm choice.
    // RGBA8 + UAV/SRV/RT bind flags let BlitTextureMasked SRV-bind the mask
    // in its HLSL compute kernel (#162); a bitmap without the
    // SHADER_RESOURCE bind flag sends every mask-binding op to the CPU.
    if (!alphaBytes || width <= 0 || height <= 0) return nullptr;
    // ALPHA_MODE_IGNORE rather than STRAIGHT: D2D's CreateBitmapFromDxgiSurface
    // rejects RGBA8 + STRAIGHT (only PREMULTIPLIED / IGNORE are accepted for
    // RGBA8). The alpha mode does not affect readback (ReadTextureData
    // returns the raw stored bytes, #206); IGNORE is for the semantic fit
    // above.
    ID2D1Bitmap1* out = AllocComputeBitmap(width, height, D2D1_ALPHA_MODE_IGNORE);
    if (!out) return nullptr;

    // The alpha goes up as an R8 texture and a kernel writes the RGBA8 mask:
    // a quarter of the bytes cross, and no CPU pass over every pixel (#1100).
    if (_d3dDevice) {
        D3D11_TEXTURE2D_DESC td{};
        td.Width = static_cast<UINT>(width);
        td.Height = static_cast<UINT>(height);
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_R8_UNORM;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_IMMUTABLE;
        td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        D3D11_SUBRESOURCE_DATA init{ alphaBytes, static_cast<UINT>(width), 0 };
        ComPtr<ID3D11Texture2D> alphaTex;
        ComPtr<ID3D11ShaderResourceView> alphaView;
        if (SUCCEEDED(_d3dDevice->CreateTexture2D(&td, &init, &alphaTex))
            && SUCCEEDED(_d3dDevice->CreateShaderResourceView(alphaTex.Get(), nullptr, &alphaView))) {
            const ExpandAlphaMaskParams params{ .width = uint32_t(width), .height = uint32_t(height) };
            if (RunCompute({ .hlsl = kExpandAlphaMaskHLSL, .entry = "csExpandAlphaMask",
                             .out = { out }, .views = { alphaView.Get() } }, params, width, height)) {
                return out;
            }
        }
    }

    // No compute: one store per pixel into an uninitialised buffer (#1077).
    const size_t n = static_cast<size_t>(width) * height;
    std::unique_ptr<uint32_t[]> rgba(new uint32_t[n]);
    for (size_t i = 0; i < n; ++i) rgba[i] = alphaBytes[i] * 0x01010101u;
    D2D1_RECT_U rect = { 0, 0, static_cast<UINT32>(width), static_cast<UINT32>(height) };
    if (FAILED(out->CopyFromMemory(&rect, rgba.get(), static_cast<UINT32>(width * 4)))) {
        out->Release();
        return nullptr;
    }
    return out;
}

} // namespace magerie
