// The glow's distance field, split out of D2DRenderer.cpp (#601, the #190
// shape): MetalRenderer's sdfFragmentShader glow branch as a D3D11 VS+PS, drawn
// into the mesh path's offscreen texture and composited by D2D, under the
// interleaving contract (flush D2D before a direct D3D11 pass). FillRoundedRectGlow calls
// DrawGlowSDF and keeps its expanding-layer fallback for a missing pipeline.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <d3d11_1.h>  // ID3D11DeviceContext1::ClearView
#include <d3dcompiler.h>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>

namespace magerie {

namespace {

// The SDF glow (#601): MetalRenderer's sdfFragmentShader glow branch. The VS
// carries each corner's LOCAL position (local units x dpr, Metal's units) as
// a varying: the transform is affine, so it interpolates exactly and the PS
// needs no inverse matrix. Output is premultiplied for the (ONE,
// INV_SRC_ALPHA) mesh blend.
constexpr const char* kGlowHLSL = R"HLSL(
    cbuffer Glow : register(b0) {
        float2 viewportSize;
        float2 center;
        float2 halfSize;
        float cornerRadius;
        float glowRadius;
        float4 color;   // straight rgb; a = glow alpha * opacity
    };
    struct VSIn {
        float2 position : POSITION;
        float2 local    : TEXCOORD0;
    };
    struct VSOut {
        float4 position : SV_Position;
        float2 local    : TEXCOORD0;
    };
    VSOut VSMain(VSIn input) {
        VSOut o;
        float2 clip = (input.position / viewportSize) * 2.0 - 1.0;
        clip.y = -clip.y;
        o.position = float4(clip, 0.0, 1.0);
        o.local = input.local;
        return o;
    }
    float sdRoundedBox(float2 p, float2 c, float2 h, float r) {
        float2 d = abs(p - c) - h + r;
        return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - r;
    }
    float4 PSMain(VSOut input) : SV_Target {
        float dist = sdRoundedBox(input.local, center, halfSize, cornerRadius);
        float glowFalloff = 1.0 - smoothstep(0.0, glowRadius, dist);
        float insideMask = smoothstep(-1.0, 0.0, dist);
        float a = color.a * glowFalloff * insideMask;
        return float4(color.rgb * a, a);
    }
)HLSL";

struct GlowVertex {
    float x, y;            // physical pixels
    float localX, localY;  // local units x dpr
};

struct GlowUniforms {
    float viewportW, viewportH;
    float centerX, centerY;
    float halfW, halfH;
    float cornerRadius;
    float glowRadius;
    float r, g, b, a;
};
static_assert(sizeof(GlowUniforms) % 16 == 0, "cbuffer size must be a multiple of 16");

}  // namespace

bool D2DRenderer::EnsureGlowPipeline() {
    if (_glow.vs && _glow.ps && _glow.inputLayout && _glow.vertexBuffer && _glow.uniformBuffer) return true;
    if (!_d3dDevice || !EnsureMeshD3D11Pipeline()) return false;  // the blend and rasterizer states

    auto compile = [](const char* entry, const char* target, ComPtr<ID3DBlob>& blob) {
        ComPtr<ID3DBlob> err;
        HRESULT hr = D3DCompile(kGlowHLSL, strlen(kGlowHLSL), "glow.hlsl", nullptr, nullptr, entry, target,
                                0, 0, blob.GetAddressOf(), err.GetAddressOf());
        if (FAILED(hr) || !blob) {
            if (err) fprintf(stderr, "[glow-d3d11] %s compile failed: %s\n", entry, static_cast<const char*>(err->GetBufferPointer()));
            return false;
        }
        return true;
    };
    ComPtr<ID3DBlob> vsBlob, psBlob;
    if (!compile("VSMain", "vs_5_0", vsBlob) || !compile("PSMain", "ps_5_0", psBlob)) return false;
    if (FAILED(_d3dDevice->CreateVertexShader(vsBlob->GetBufferPointer(), vsBlob->GetBufferSize(), nullptr, _glow.vs.GetAddressOf()))) return false;
    if (FAILED(_d3dDevice->CreatePixelShader(psBlob->GetBufferPointer(), psBlob->GetBufferSize(), nullptr, _glow.ps.GetAddressOf()))) return false;

    D3D11_INPUT_ELEMENT_DESC layout[] = {
        { "POSITION", 0, DXGI_FORMAT_R32G32_FLOAT, 0, 0,                            D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 0, DXGI_FORMAT_R32G32_FLOAT, 0, D3D11_APPEND_ALIGNED_ELEMENT, D3D11_INPUT_PER_VERTEX_DATA, 0 },
    };
    if (FAILED(_d3dDevice->CreateInputLayout(layout, 2, vsBlob->GetBufferPointer(), vsBlob->GetBufferSize(),
                                             _glow.inputLayout.GetAddressOf()))) {
        return false;
    }

    D3D11_BUFFER_DESC vbd = {};
    vbd.ByteWidth = 4 * sizeof(GlowVertex);
    vbd.Usage = D3D11_USAGE_DYNAMIC;
    vbd.BindFlags = D3D11_BIND_VERTEX_BUFFER;
    vbd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    if (FAILED(_d3dDevice->CreateBuffer(&vbd, nullptr, _glow.vertexBuffer.GetAddressOf()))) return false;

    D3D11_BUFFER_DESC ubd = {};
    ubd.ByteWidth = sizeof(GlowUniforms);
    ubd.Usage = D3D11_USAGE_DYNAMIC;
    ubd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    ubd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    return SUCCEEDED(_d3dDevice->CreateBuffer(&ubd, nullptr, _glow.uniformBuffer.GetAddressOf()));
}

bool D2DRenderer::DrawGlowSDF(const Rect& rect, float radius, const Glow& glow) {
    // Raw D3D11 then a D2D composite, as FlushMeshBatch: under D2D's lock.
    const auto d3d = _d3dContext.Lock();
    const D2D1_SIZE_U pxSize = _targetBitmap ? _targetBitmap->GetPixelSize()
                                             : D2D1_SIZE_U{ (UINT)_width, (UINT)_height };
    if (pxSize.width == 0 || pxSize.height == 0) return false;
    if (!EnsureMeshOffscreenResources(pxSize.width, pxSize.height) || !EnsureGlowPipeline()) return false;

    // The quad: the rect grown by the glow's reach plus a pixel, in local
    // units, each corner through the full transform into physical pixels.
    // Exact under any affine transform, rotation included.
    const float reach = glow.radius + 1.0f;
    const float lx0 = rect.x - reach, ly0 = rect.y - reach;
    const float lx1 = rect.x + rect.width + reach, ly1 = rect.y + rect.height + reach;
    const D2D1::Matrix3x2F finalMatrix =
        *D2D1::Matrix3x2F::ReinterpretBaseType(&_currentTransform) * D2D1::Matrix3x2F::Scale(_dpiScale, _dpiScale);
    const float s = _dpiScale;
    GlowVertex v[4];
    const float corners[4][2] = { { lx0, ly0 }, { lx1, ly0 }, { lx0, ly1 }, { lx1, ly1 } };  // triangle strip
    float bMinX = std::numeric_limits<float>::infinity(), bMinY = bMinX;
    float bMaxX = -bMinX, bMaxY = -bMinX;
    for (int i = 0; i < 4; i++) {
        const D2D1_POINT_2F p = finalMatrix.TransformPoint(D2D1::Point2F(corners[i][0], corners[i][1]));
        v[i] = { p.x, p.y, corners[i][0] * s, corners[i][1] * s };
        bMinX = std::min(bMinX, p.x); bMinY = std::min(bMinY, p.y);
        bMaxX = std::max(bMaxX, p.x); bMaxY = std::max(bMaxY, p.y);
    }
    const float targetW = static_cast<float>(pxSize.width);
    const float targetH = static_cast<float>(pxSize.height);
    const float bx0 = std::max(0.0f,    std::floor(bMinX) - 1.0f);
    const float by0 = std::max(0.0f,    std::floor(bMinY) - 1.0f);
    const float bx1 = std::min(targetW, std::ceil (bMaxX) + 1.0f);
    const float by1 = std::min(targetH, std::ceil (bMaxY) + 1.0f);
    if (bx1 <= bx0 || by1 <= by0) return true;  // wholly off the target: nothing to draw

    // Metal's units: local x dpr for the box, the corner and the reach.
    const GlowUniforms u = {
        targetW, targetH,
        (rect.x + rect.width * 0.5f) * s, (rect.y + rect.height * 0.5f) * s,
        rect.width * 0.5f * s, rect.height * 0.5f * s,
        radius * s, glow.radius * s,
        glow.color.r, glow.color.g, glow.color.b, glow.color.a * _currentOpacity,
    };

    D3D11_MAPPED_SUBRESOURCE mapped;
    if (FAILED(d3d->Map(_glow.vertexBuffer.Get(), 0, D3D11_MAP_WRITE_DISCARD, 0, &mapped))) return false;
    memcpy(mapped.pData, v, sizeof(v));
    d3d->Unmap(_glow.vertexBuffer.Get(), 0);
    if (FAILED(d3d->Map(_glow.uniformBuffer.Get(), 0, D3D11_MAP_WRITE_DISCARD, 0, &mapped))) return false;
    memcpy(mapped.pData, &u, sizeof(u));
    d3d->Unmap(_glow.uniformBuffer.Get(), 0);

    // Contract: flush D2D
    // first, so its earlier draws and the last composite reading this texture
    // reach the GPU before we clear and draw into it.
    _d2dContext->Flush();

    ID3D11RenderTargetView* rtv = _meshRTV.Get();
    d3d->OMSetRenderTargets(1, &rtv, nullptr);
    const float clearColor[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
    ComPtr<ID3D11DeviceContext1> ctx1;
    if (SUCCEEDED(d3d->QueryInterface(IID_PPV_ARGS(ctx1.GetAddressOf())))) {
        const D3D11_RECT box = { static_cast<LONG>(bx0), static_cast<LONG>(by0),
                                 static_cast<LONG>(bx1), static_cast<LONG>(by1) };
        ctx1->ClearView(rtv, clearColor, &box, 1);
    } else {
        d3d->ClearRenderTargetView(rtv, clearColor);
    }

    D3D11_VIEWPORT vp = {};
    vp.Width = targetW;
    vp.Height = targetH;
    vp.MaxDepth = 1.0f;
    d3d->RSSetViewports(1, &vp);
    d3d->RSSetState(_meshRasterizerState.Get());
    const float blendFactor[4] = { 0, 0, 0, 0 };
    d3d->OMSetBlendState(_meshBlendState.Get(), blendFactor, 0xffffffff);
    d3d->IASetInputLayout(_glow.inputLayout.Get());
    d3d->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
    UINT stride = sizeof(GlowVertex);
    UINT offset = 0;
    ID3D11Buffer* vb = _glow.vertexBuffer.Get();
    d3d->IASetVertexBuffers(0, 1, &vb, &stride, &offset);
    ID3D11Buffer* cb = _glow.uniformBuffer.Get();
    d3d->VSSetShader(_glow.vs.Get(), nullptr, 0);
    d3d->VSSetConstantBuffers(0, 1, &cb);
    d3d->PSSetShader(_glow.ps.Get(), nullptr, 0);
    d3d->PSSetConstantBuffers(0, 1, &cb);
    d3d->Draw(4, 0);

    ID3D11RenderTargetView* nullRtv = nullptr;
    d3d->OMSetRenderTargets(1, &nullRtv, nullptr);

    // The texture is in physical pixels already: composite its box under an
    // identity transform, then put the transform back (contract item 5).
    D2D1_MATRIX_3X2_F prevTransform;
    _d2dContext->GetTransform(&prevTransform);
    _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
    const D2D1_RECT_F box = D2D1::RectF(bx0, by0, bx1, by1);
    _d2dContext->DrawBitmap(_meshBitmap.Get(), &box, 1.0f, D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR, &box);
    _d2dContext->SetTransform(prevTransform);
    return true;
}

}  // namespace magerie
