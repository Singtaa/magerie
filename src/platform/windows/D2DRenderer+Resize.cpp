// Resize (#162, #503, #891): ResizeTexture's bilinear / box kernel, its CPU
// fallback, and ResizeAndReadTexture (the Color Palette's small read). Split
// out of D2DRenderer.cpp at its size cap.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace magerie {

using d2d::AllocBitmap;
using d2d::ComputeFormatMatchingInput;
using d2d::UploadPremulRGBA;

// Bilinear downsample: the GPU twin of the CPU loop below, and of Mac's
// `resizeTexture` kernel. Mac binds a hardware linear sampler with
// clamp-to-edge; the explicit 4-tap here reproduces exactly that filter
// (uv = (gid+0.5)/outSize, then the standard floor/frac weights against
// the source grid) without needing a SamplerState, and stays deterministic
// across GPU vendors instead of inheriting each one's sampler precision.
const char* const kResizeTextureHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    uint SrcW;
    uint SrcH;
    uint DstW;
    uint DstH;
};

// Bilinear fetch with clamp-to-edge, in SOURCE TEXEL-CENTRE coordinates.
//
// This reproduces Metal's `input.sample(linearSampler, float2(sx / srcW, sy /
// srcH))` exactly: a normalized coordinate c addresses texel-space c*srcW-0.5,
// because texel i's centre sits at (i+0.5)/srcW. HLSL has no equivalent
// intrinsic on a Texture2D bound for Load, so the 2x2 lerp is open-coded and
// both the box taps and the magnification tap go through it - the whole point
// being that there is now ONE fetch shape on this side, matching the one
// Metal's sampler provides.
float4 sampleBilinearClamped(float sx, float sy, int sw, int sh) {
    float fxPos = sx - 0.5;
    float fyPos = sy - 0.5;
    int x0 = int(floor(fxPos));
    int y0 = int(floor(fyPos));
    float fx = fxPos - float(x0);
    float fy = fyPos - float(y0);
    int x1 = clamp(x0 + 1, 0, sw - 1);
    int y1 = clamp(y0 + 1, 0, sh - 1);
    x0 = clamp(x0, 0, sw - 1);
    y0 = clamp(y0, 0, sh - 1);

    float4 p00 = InTex.Load(int3(x0, y0, 0));
    float4 p10 = InTex.Load(int3(x1, y0, 0));
    float4 p01 = InTex.Load(int3(x0, y1, 0));
    float4 p11 = InTex.Load(int3(x1, y1, 0));

    return lerp(lerp(p00, p10, fx), lerp(p01, p11, fx), fy);
}

[numthreads(8, 8, 1)]
void csResizeTexture(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= DstW || gid.y >= DstH) return;

    int sw = int(SrcW);
    int sh = int(SrcH);

    float ratioX = float(sw) / float(DstW);
    float ratioY = float(sh) / float(DstH);

    // Premultiplied in, premultiplied out throughout: both bilinear and the
    // box mean are linear, so premultiplied is the correct space for
    // transparency (and the reason the CPU path below does NOT un-premultiply).
    if (ratioX > 1.0 || ratioY > 1.0) {
        // BOX filter on minification (#570), twin of the MSL note. A single
        // bilinear tap reads 2x2 texels at any ratio, so a 16x downscale threw
        // away 15/16 of the image and aliased at full range.
        const int kMaxTaps = 16;
        int tapsX = clamp(int(ceil(ratioX)), 1, kMaxTaps);
        int tapsY = clamp(int(ceil(ratioY)), 1, kMaxTaps);
        float x0f = float(gid.x) * ratioX;
        float y0f = float(gid.y) * ratioY;

        float4 sum = float4(0, 0, 0, 0);
        for (int ty = 0; ty < tapsY; ty++) {
            float sy = y0f + (float(ty) + 0.5) * (ratioY / float(tapsY));
            for (int tx = 0; tx < tapsX; tx++) {
                float sx = x0f + (float(tx) + 0.5) * (ratioX / float(tapsX));
                // Each tap is BILINEAR, matching Metal's
                // `input.sample(samp, float2(sx / srcW, sy / srcH))`. A point
                // Load here (the original twin) agrees only at integer ratios,
                // which is all the tests covered; at 3.33x it kept the aliasing
                // #570 set out to remove, and on a mixed minify/magnify resize
                // it turned the magnified axis into nearest-neighbour blocks.
                sum += sampleBilinearClamped(sx, sy, sw, sh);
            }
        }
        OutTex[gid.xy] = sum / float(tapsX * tapsY);
        return;
    }

    // Magnification: one bilinear tap at the output texel centre, matching the
    // MSL `input.sample(samp, (gid + 0.5) / out)` branch.
    float sx = (float(gid.x) + 0.5) / float(DstW) * float(sw);
    float sy = (float(gid.y) + 0.5) / float(DstH) * float(sh);
    OutTex[gid.xy] = sampleBilinearClamped(sx, sy, sw, sh);
}
)hlsl";

namespace {

struct ResizeTextureParams {
    uint32_t srcW, srcH;
    uint32_t dstW, dstH;
};
static_assert(sizeof(ResizeTextureParams) % 16 == 0, "ResizeTextureParams 16-byte aligned");

}  // namespace

bool D2DRenderer::TryComputeResizeTexture(ID2D1Bitmap1* output, ID2D1Bitmap1* input,
                                          int srcW, int srcH, int dstW, int dstH) {
    if (!output || !input || srcW <= 0 || srcH <= 0) return false;
    // RGBA8 or the float compute formats: the output is allocated at the
    // input's format (#574) and the kernel samples/stores float4, so a 16F
    // chain (Distance/Bevel -> Resize) resizes in place like Metal. BGRA8
    // (WIC decodes, createTextureFromRGBA) too: the source is only read
    // through its SRV, whose Load returns logical RGBA whatever the storage
    // order, into a fresh RGBA8 output, so no swap is needed (as for
    // ApplyScatter's stamps). BGRA8 used to fall to the CPU path, which reads
    // the whole source back (#891).
    const DXGI_FORMAT resizeSrcFormat = input->GetPixelFormat().format;
    if (resizeSrcFormat != DXGI_FORMAT_R8G8B8A8_UNORM &&
        resizeSrcFormat != DXGI_FORMAT_B8G8R8A8_UNORM &&
        resizeSrcFormat != DXGI_FORMAT_R16G16B16A16_FLOAT &&
        resizeSrcFormat != DXGI_FORMAT_R32G32B32A32_FLOAT) return false;

    // A BGRA8 source is a D2D bitmap that may still hold batched draws: land
    // them before the dispatch reads it (interleaving rule 1).
    FlushFrameDraws();
    const ResizeTextureParams params{ .srcW = uint32_t(srcW), .srcH = uint32_t(srcH),
                                      .dstW = uint32_t(dstW), .dstH = uint32_t(dstH) };
    return RunCompute({ .hlsl = kResizeTextureHLSL, .entry = "csResizeTexture", .out = { output }, .in = { input } },
                      params, dstW, dstH);
}

void* D2DRenderer::ResizeTexture(void* texture, int newWidth, int newHeight) {
    // Used by `updateLayerThumbnail` (downsamples layer textures to 64×64
    // thumbs) and any other path that hits the generic gpu.resizeTexture
    // binding. Mac dispatches a compute kernel with a hardware bilinear
    // sampler; the HLSL twin below reproduces that filter.
    if (!texture || newWidth <= 0 || newHeight <= 0) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int sw = static_cast<int>(size.width);
    const int sh = static_cast<int>(size.height);
    if (sw <= 0 || sh <= 0) return nullptr;

    // Compute path (#162 / #503). The CPU fallback below reads the FULL
    // source canvas back to the CPU, measured at 6.7 ms per call at 2048²,
    // and `updateLayerThumbnail` runs it on every stroke commit, per layer.
    // Cost is source-size-bound, so a smaller thumbnail would not have
    // helped. See WIN-P1-RESIZETEX.
    {
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            newWidth, newHeight, D2D1_ALPHA_MODE_PREMULTIPLIED,
            ComputeFormatMatchingInput(src));
        if (outCompute && TryComputeResizeTexture(outCompute, src, sw, sh, newWidth, newHeight)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    std::vector<uint8_t> srcRGBA(static_cast<size_t>(sw) * sh * 4);
    if (!ReadTextureData(texture, sw, sh, srcRGBA.data())) return nullptr;

    // Bilinear fetch in source texel-centre coordinates - the CPU twin of the
    // HLSL `sampleBilinearClamped` helper and of Metal's linear sampler.
    auto sampleBilinear = [&](float sx, float sy, float out[4]) {
        const float fxPos = sx - 0.5f;
        const float fyPos = sy - 0.5f;
        int x0 = static_cast<int>(std::floor(fxPos));
        int y0 = static_cast<int>(std::floor(fyPos));
        const float fx = fxPos - x0;
        const float fy = fyPos - y0;
        int x1 = std::max(0, std::min(sw - 1, x0 + 1));
        int y1 = std::max(0, std::min(sh - 1, y0 + 1));
        x0 = std::max(0, std::min(sw - 1, x0));
        y0 = std::max(0, std::min(sh - 1, y0));

        const int i00 = (y0 * sw + x0) * 4;
        const int i01 = (y0 * sw + x1) * 4;
        const int i10 = (y1 * sw + x0) * 4;
        const int i11 = (y1 * sw + x1) * 4;
        for (int k = 0; k < 4; ++k) {
            const float a = srcRGBA[i00 + k] * (1.0f - fx) + srcRGBA[i01 + k] * fx;
            const float b = srcRGBA[i10 + k] * (1.0f - fx) + srcRGBA[i11 + k] * fx;
            out[k] = a * (1.0f - fy) + b * fy;
        }
    };

    // BOX filter on minification, matching the GPU kernels (#570). This path
    // was left as a single bilinear tap when the GPU halves were fixed, and
    // every BGRA8 source (WIC decodes, AllocBitmap) used to come here, so
    // imported photos threw away 15/16 of the source and aliased (2026-08-22
    // review). The kernel reads BGRA8 since #891; this is now the path for a
    // source it cannot read at all (no SRV, another format).
    const float ratioX = static_cast<float>(sw) / static_cast<float>(newWidth);
    const float ratioY = static_cast<float>(sh) / static_cast<float>(newHeight);
    constexpr int kMaxTaps = 16;
    const int tapsX = std::max(1, std::min(kMaxTaps, static_cast<int>(std::ceil(ratioX))));
    const int tapsY = std::max(1, std::min(kMaxTaps, static_cast<int>(std::ceil(ratioY))));

    std::vector<uint8_t> outRGBA(static_cast<size_t>(newWidth) * newHeight * 4);
    for (int y = 0; y < newHeight; ++y) {
        for (int x = 0; x < newWidth; ++x) {
            float acc[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
            if (ratioX > 1.0f || ratioY > 1.0f) {
                const float x0f = x * ratioX;
                const float y0f = y * ratioY;
                for (int ty = 0; ty < tapsY; ++ty) {
                    const float sy = y0f + (ty + 0.5f) * (ratioY / tapsY);
                    for (int tx = 0; tx < tapsX; ++tx) {
                        const float sx = x0f + (tx + 0.5f) * (ratioX / tapsX);
                        float tap[4];
                        sampleBilinear(sx, sy, tap);
                        for (int k = 0; k < 4; ++k) acc[k] += tap[k];
                    }
                }
                const float inv = 1.0f / static_cast<float>(tapsX * tapsY);
                for (int k = 0; k < 4; ++k) acc[k] *= inv;
            } else {
                sampleBilinear((x + 0.5f) * ratioX, (y + 0.5f) * ratioY, acc);
            }

            const int dstIdx = (y * newWidth + x) * 4;
            for (int k = 0; k < 4; ++k) {
                const int iv = static_cast<int>(acc[k] + 0.5f);
                outRGBA[dstIdx + k] = static_cast<uint8_t>(iv < 0 ? 0 : iv > 255 ? 255 : iv);
            }
        }
    }
    ID2D1Bitmap1* out = AllocBitmap(_d2dContext.Get(), newWidth, newHeight);
    if (!out) return nullptr;
    // `outRGBA` holds PREMULTIPLIED bytes: ReadTextureData returns premul, and
    // both bilinear interpolation and the box mean are linear so it stays in
    // premul space (the correct space for filtering with transparency,
    // matching Mac's GPU sampler).
    // UploadRGBA expects STRAIGHT input and would double-premultiply, darkening
    // semi-transparent pixels on every resized canvas and layer thumbnail.
    if (!UploadPremulRGBA(out, outRGBA.data(), newWidth, newHeight)) {
        out->Release();
        return nullptr;
    }
    return out;
}

bool D2DRenderer::ResizeAndReadTexture(void* texture, int newWidth, int newHeight,
                                       uint8_t* pixelData) {
    // The Color Palette's downsample (#891): the compute resize (the HLSL twin
    // of Metal's kernel) into a small RGBA8 bitmap, then one readback of that
    // small bitmap, premultiplied RGBA as Metal returns it. It used to return
    // false, and the node read the whole image back and ran k-means in JS.
    if (!texture || !pixelData || newWidth <= 0 || newHeight <= 0) return false;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    const D2D1_SIZE_U size = src->GetPixelSize();
    const int sw = static_cast<int>(size.width);
    const int sh = static_cast<int>(size.height);
    if (sw <= 0 || sh <= 0) return false;

    // Not "small": rpcndr.h defines it as a macro for char.
    ID2D1Bitmap1* downsampled = AllocComputeBitmap(newWidth, newHeight, D2D1_ALPHA_MODE_PREMULTIPLIED,
                                                   DXGI_FORMAT_R8G8B8A8_UNORM);
    if (downsampled) {
        const bool ok = TryComputeResizeTexture(downsampled, src, sw, sh, newWidth, newHeight) &&
                        ReadTextureData(downsampled, newWidth, newHeight, pixelData);
        downsampled->Release();
        if (ok) return true;
    }
    // A source the kernel cannot read: ResizeTexture's own fallback.
    void* resized = ResizeTexture(texture, newWidth, newHeight);
    if (!resized) return false;
    const bool ok = ReadTextureData(resized, newWidth, newHeight, pixelData);
    static_cast<ID2D1Bitmap1*>(resized)->Release();
    return ok;
}

} // namespace magerie
