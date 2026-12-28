#pragma once

// D2DRenderer's internals, shared by the files that define its members:
// D2DRenderer.cpp and one D2DRenderer+<Op>.cpp per op split out of it (#190,
// the shape in core/renderer/README.md). Not for use outside them.

#include <cstdint>
#include <d2d1_1.h>
#include <d3d11.h>
#include <wrl/client.h>

// Ordered dither (#574), spliced into a shader source by literal concatenation
// so there is ONE definition rather than a copy per shader string. Touches no
// resources, so it is valid ahead of the register declarations.
//
// Byte-identical twin of magerieDither8 in MetalRenderer.mm's unified source
// and DITHER_PRELUDE_HLSL in js/src/nodes/_dither.ts. Keep all three in sync;
// the kernel-parity fixture is what catches a drift.
#define MAGERIE_DITHER_HLSL R"hlsl(
float3 magerieDither8(float3 c, uint2 gid) {
    const float bayer4[16] = {
         0.0/16.0,  8.0/16.0,  2.0/16.0, 10.0/16.0,
        12.0/16.0,  4.0/16.0, 14.0/16.0,  6.0/16.0,
         3.0/16.0, 11.0/16.0,  1.0/16.0,  9.0/16.0,
        15.0/16.0,  7.0/16.0, 13.0/16.0,  5.0/16.0
    };
    uint idx = (gid.y & 3u) * 4u + (gid.x & 3u);
    float t = (bayer4[idx] - 0.5) / 255.0;
    return saturate(c + t);
}
)hlsl"

namespace magerie {

namespace d2d {

// A fresh BGRA target bitmap; the caller owns the reference. nullptr on failure.
ID2D1Bitmap1* AllocBitmap(ID2D1DeviceContext* ctx, int w, int h);
// Upload STRAIGHT rgba to `dst`, swapped and premultiplied for its format.
bool UploadRGBA(ID2D1Bitmap1* dst, const uint8_t* rgba, int w, int h);
// The D3D11 texture under a DXGI-surface bitmap (AllocComputeBitmap, a mipped
// image); null for a legacy D2D-only bitmap.
Microsoft::WRL::ComPtr<ID3D11Texture2D> GetBackingTexture(ID2D1Bitmap1* bitmap);
// A compute output's format for `input`: a float format kept, any other RGBA8.
DXGI_FORMAT ComputeFormatMatchingInput(ID2D1Bitmap1* input);
// Upload PREMULTIPLIED rgba to `dst` as is (BGRA-swapped for its format).
bool UploadPremulRGBA(ID2D1Bitmap1* dst, const uint8_t* premulRgba, int w, int h);

}  // namespace d2d

// Each split op's kernel source, named here so StartComputeShaderPrewarm
// (D2DRenderer.cpp) can list it.
extern const char* const kGenerateGradientHLSL;
// D2DRenderer+Mask.cpp: the R8 -> RGBA8 mask expand (#1100).
extern const char* const kExpandAlphaMaskHLSL;
// D2DRenderer+Scatter.cpp: the instance compositors (#1146).
extern const char* const kApplyScatterHLSL;
extern const char* const kScatterResolveAngleHLSL;
extern const char* const kScatterPlaceHLSL;
extern const char* const kScatterBoundsHLSL;
extern const char* const kApplyParticlesHLSL;
// D2DRenderer+BlurShaders.cpp: the separable Gaussian and a large-radius Blur's
// box down and B-spline up.
extern const char* const kSeparableBlurHLSL;
extern const char* const kBlurResampleHLSL;
extern const char* const kBlurTiledHLSL;
// Their cbuffers, as D2DRenderer.cpp uploads them.
struct SeparableBlurParams {
    int32_t direction;
    float sigma;
    int32_t kernelRadius;
    uint32_t width, height;
    int32_t originX, originY;
    int32_t regionW, regionH;
    int32_t wrap;   // the HLSL's Wrap
    uint32_t _pad1, _pad2;
};
static_assert(sizeof(SeparableBlurParams) % 16 == 0,
              "SeparableBlurParams must be 16-byte aligned for cbuffer upload");

struct BlurResampleParams {
    int32_t factor;
    int32_t pad;
    int32_t wrap;
    int32_t srcW, srcH;
    int32_t smallW, smallH;
    int32_t _pad1;
};
static_assert(sizeof(BlurResampleParams) % 16 == 0,
              "BlurResampleParams must be 16-byte aligned for cbuffer upload");

// D2DRenderer+Resize.cpp: ResizeTexture's kernel.
extern const char* const kResizeTextureHLSL;
// D2DRenderer+Histogram.cpp: the 256-bin histogram and its range (#508, #1305).
extern const char* const kComputeHistogramHLSL;
extern const char* const kHistogramRangeBinsHLSL;
extern const char* const kHistogramRangeStatsHLSL;
extern const char* const kHistogramMatchTableHLSL;
// D2DRenderer+Label.cpp: Flood Fill's region labels, union-find.
extern const char* const kLabelInitHLSL;
extern const char* const kLabelUniteHLSL;
extern const char* const kLabelWriteHLSL;
// D2DRenderer+KeyRegions.cpp: Flood Fill to Position / BBox Size / Gradient (#1306).
extern const char* const kKeyRegionsHLSL;
// D2DRenderer+MeshShaders.cpp: the mesh view pass's stages (D2DRenderer+Mesh.cpp).
extern const char* const kMeshViewHLSL;

}  // namespace magerie
