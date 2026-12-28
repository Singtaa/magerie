// The mesh view pass (docs/design/3d-mesh.md, 7.1; the spec both backends
// follow is core/MeshView.h), the D3D11 twin of
// platform/apple/shared/MetalRenderer+Mesh.mm: surfaces with a D32_FLOAT depth
// target, overlay lines as butt-ended screen-space quads with round joins,
// all drawn single-sample at the supersample size and box-filtered into the
// output. Raw D3D11 on the immediate context under D2D's lock, into textures
// of its own: it never touches D2D's target or the mesh batch's offscreen
// texture. The shaders compile on a warm-up thread from device creation
// (StartMeshViewShaderPrewarm) and the D3D objects are made on first use, so
// a board without meshes pays only that background compile; their source is
// D2DRenderer+MeshShaders.cpp (kMeshViewHLSL).
//
// Orientation: Metal and D3D share the conventions this pass depends on
// (clip-space y up, depth 0..1, the target's row 0 at clip y = +1, pixel
// centres at .5, winding judged as the image appears), so the same matrices
// give the same image with row 0 the top row, and no flip is needed.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include "MeshSpriteFlame.h"
#include "MeshSpriteNoise.h"
#include <d3dcompiler.h>
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iterator>
#include <vector>

namespace magerie {

namespace {

// The cbuffer mirrors: MeshUniformsCPU in MetalRenderer+Mesh.mm, field for
// field, 74 registers.
struct MeshViewParams {
    float view[16];
    float projection[16];
    float surfaceColor[4];
    float selectedColor[4];
    float lineColor[4];
    float viewport[2];
    float lineHalfWidth;
    float selectedFaceMix;
    float lineDepthBias;
    float hoverFaceMix;
    float ortho;
    float pad;
    float inks[kMeshInkCount][4];
    float inkHalfWidths[12];
    int32_t shading;
    int32_t weightStops;
    int32_t shadingPad[2];
    float weightRamp[kMeshWeightRampStops][4];

    MeshLightBlock light;
};
static_assert(kMeshInkCount == 12, "the HLSL declares inks[12] and inkHalfWidths[3] (12 slots) and meshInk clamps to 11: grow them with it");
static_assert(sizeof(MeshViewParams) == 16 * 4 * 2 + 16 * 3 + 32 + 16 * 12 + 16 * 3 + 16 + 16 * kMeshWeightRampStops + sizeof(MeshLightBlock), "MeshUniforms layout");
static_assert(kMeshWeightRampStops == 8, "the HLSL declares weightRamp[8]: grow it with the table");
static_assert(sizeof(MeshViewParams) % 16 == 0, "cbuffer size must be a multiple of 16");

// SlotUniforms in the HLSL, b2 (Metal's SlotUniformsCPU).
struct MeshSlotParams {
    float color[4];
    float cutoff;
    uint32_t mode;
    uint32_t unlit;
    uint32_t ownColor;
    float glow[4];
    uint32_t painted;
    uint32_t coloured;
    uint32_t pad[2];
};
static_assert(sizeof(MeshSlotParams) == 64, "SlotUniforms layout");

struct MeshResolveParams {
    uint32_t factor;
    uint32_t glow;
    uint32_t pad[2];
};
static_assert(sizeof(MeshResolveParams) == 16, "ResolveCB layout");

// The pass's vertex and pixel stages, in kMeshViewStages' order.
enum MeshViewStage : size_t {
    kDepthFarVS, kSkyVS, kSkyPS, kSpriteVS, kSpritePS, kSurfaceVS, kSurfacePS, kSurfaceTexVS, kSurfaceTexPS,
    kSurfaceInstVS, kSurfaceTexInstVS, kLineVS, kLinePS, kJoinVS, kJoinPS, kResolveVS, kResolvePS, kMeshViewStageCount
};
struct MeshViewStageSource { const char* entry; const char* target; };
constexpr MeshViewStageSource kMeshViewStages[] = {
    { "meshDepthFarVS", "vs_5_0" }, { "meshSkyVS", "vs_5_0" }, { "meshSkyPS", "ps_5_0" },
    { "meshSpriteVS", "vs_5_0" }, { "meshSpritePS", "ps_5_0" },
    { "meshSurfaceVS", "vs_5_0" }, { "meshSurfacePS", "ps_5_0" },
    { "meshSurfaceTexVS", "vs_5_0" }, { "meshSurfaceTexPS", "ps_5_0" },
    { "meshSurfaceInstVS", "vs_5_0" }, { "meshSurfaceTexInstVS", "vs_5_0" },
    { "meshLineVS", "vs_5_0" }, { "meshLinePS", "ps_5_0" },
    { "meshJoinVS", "vs_5_0" }, { "meshJoinPS", "ps_5_0" },
    { "meshResolveVS", "vs_5_0" }, { "meshResolvePS", "ps_5_0" },
};
static_assert(std::size(kMeshViewStages) == kMeshViewStageCount, "one source per stage");

// Every stage's bytecode, or none when one fails (logged) or `cancel` is set.
// D3DCompile only: no device, so any thread may run it.
std::vector<ComPtr<ID3DBlob>> CompileMeshViewStages(const std::atomic<bool>* cancel) {
    std::vector<ComPtr<ID3DBlob>> blobs(kMeshViewStageCount);
    for (size_t i = 0; i < kMeshViewStageCount; ++i) {
        if (cancel && cancel->load()) return {};
        ComPtr<ID3DBlob> err;
        const HRESULT hr = D3DCompile(kMeshViewHLSL, strlen(kMeshViewHLSL), "meshview.hlsl", nullptr, nullptr, kMeshViewStages[i].entry,
                                      kMeshViewStages[i].target, D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, blobs[i].GetAddressOf(), err.GetAddressOf());
        if (FAILED(hr) || !blobs[i]) {
            fprintf(stderr, "[mesh] %s compile failed: %s\n", kMeshViewStages[i].entry,
                    err ? static_cast<const char*>(err->GetBufferPointer()) : "(no message)");
            return {};
        }
    }
    return blobs;
}

// An immutable buffer holding `bytes` of `data`; null on failure.
ComPtr<ID3D11Buffer> MakeImmutableBuffer(ID3D11Device* device, const void* data, size_t bytes, UINT bind) {
    ComPtr<ID3D11Buffer> buffer;
    if (!device || !data || bytes == 0 || bytes > 0xFFFFFFFFull) return buffer;
    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = static_cast<UINT>(bytes);
    bd.Usage = D3D11_USAGE_IMMUTABLE;
    bd.BindFlags = bind;
    D3D11_SUBRESOURCE_DATA init = {};
    init.pSysMem = data;
    if (FAILED(device->CreateBuffer(&bd, &init, buffer.GetAddressOf()))) buffer.Reset();
    return buffer;
}

ComPtr<ID3D11Buffer> MakeDynamicConstantBuffer(ID3D11Device* device, UINT bytes) {
    ComPtr<ID3D11Buffer> buffer;
    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = bytes;
    bd.Usage = D3D11_USAGE_DYNAMIC;
    bd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    bd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    if (FAILED(device->CreateBuffer(&bd, nullptr, buffer.GetAddressOf()))) buffer.Reset();
    return buffer;
}

bool WriteConstantBuffer(ID3D11DeviceContext* ctx, ID3D11Buffer* buffer, const void* data, size_t bytes) {
    D3D11_MAPPED_SUBRESOURCE mapped;
    if (FAILED(ctx->Map(buffer, 0, D3D11_MAP_WRITE_DISCARD, 0, &mapped))) return false;
    memcpy(mapped.pData, data, bytes);
    ctx->Unmap(buffer, 0);
    return true;
}

}  // namespace

// The pass's device objects, made on the first RenderMeshView and dropped
// with the device (ReleaseDeviceResources). Metal's MetalMeshPipelines.
struct D3DMeshViewPipelines {
    ComPtr<ID3D11VertexShader> surfaceVS, surfaceTexVS, surfaceInstVS, surfaceTexInstVS, lineVS, joinVS, resolveVS, depthFarVS, skyVS, spriteVS;
    ComPtr<ID3D11PixelShader> surfacePS, surfaceTexPS, linePS, joinPS, resolvePS, skyPS, spritePS;
    ComPtr<ID3D11InputLayout> surfaceLayout, surfaceTexLayout, surfaceInstLayout, surfaceTexInstLayout, lineLayout, joinLayout, spriteLayout;
    // Every instance of a pass's kept draws (12 floats each), written once a
    // pass and grown as needed: a dynamic vertex buffer read per instance.
    ComPtr<ID3D11Buffer> instances;
    size_t instanceCap = 0;                         // instances it holds
    ComPtr<ID3D11SamplerState> albedoSampler;       // bilinear, repeating (Metal's albedoSampler)
    ComPtr<ID3D11SamplerState> albedoNearest;       // nearest, repeating: MeshViewSpec::pixels
    // The sprites' built-in noise (MeshSpriteNoise.h), a white texel bound for
    // a picture slot with none, and their samplers (repeating, clamped): made
    // by the first pass with sprites (Metal's spriteNoise / spriteWhite). The
    // flame sheet (MeshSpriteFlame.h): by the first pass whose sprites draw it.
    ComPtr<ID3D11ShaderResourceView> spriteNoise, spriteWhite, spriteFlame;
    ComPtr<ID3D11SamplerState> spriteWrap, spriteClamp;
    ComPtr<ID3D11RasterizerState> cullBack;   // CCW front faces
    ComPtr<ID3D11RasterizerState> cullNone;
    ComPtr<ID3D11DepthStencilState> surfaceDepth;   // less, write
    ComPtr<ID3D11DepthStencilState> overlayDepth;   // less-equal, no write
    ComPtr<ID3D11DepthStencilState> noDepth;        // the ground (always, no write); joins: tested in their VS
    ComPtr<ID3D11BlendState> premulOver;            // lines and joins
    // X-ray (MeshView.h): the surfaces' depth first, with no colour, then
    // the far plane again for the lines and joins (Metal's prepass, farDepth).
    ComPtr<ID3D11BlendState> noColor;               // write mask 0
    ComPtr<ID3D11DepthStencilState> farDepth;       // always, write
    ComPtr<ID3D11Buffer> uniforms;                  // MeshViewParams, b0
    ComPtr<ID3D11Buffer> resolveUniforms;           // MeshResolveParams, b1
    ComPtr<ID3D11Buffer> slotUniforms;              // MeshSlotParams, b2
    bool failed = false;
    // The last pass's supersample and depth targets, kept for the next pass
    // at the same size (the editor's viewport renders every camera move).
    // Metal's MetalMeshPipelines::big / depth.
    ComPtr<ID3D11Texture2D> bigTex;
    ComPtr<ID3D11RenderTargetView> bigRTV;
    ComPtr<ID3D11ShaderResourceView> bigSRV;
    UINT bigW = 0, bigH = 0;
    ComPtr<ID3D11Texture2D> depthTex;
    ComPtr<ID3D11DepthStencilView> depthDSV;
    ComPtr<ID3D11ShaderResourceView> depthSRV;      // the joins' read of it
    UINT depthW = 0, depthH = 0;
    // The sprites' light (RGBA16 float, Metal's glow), made only by a pass
    // with sprites.
    ComPtr<ID3D11Texture2D> glowTex;
    ComPtr<ID3D11RenderTargetView> glowRTV;
    ComPtr<ID3D11ShaderResourceView> glowSRV;
    UINT glowW = 0, glowH = 0;
    // The frame each was last drawn into (#1279, Metal's bigUsed / depthUsed).
    uint64_t bigUsed = 0, depthUsed = 0, glowUsed = 0;
    // Whether the pass that last drew into each had more pixels than the
    // window, and the one trim for those, moved on by each such pass (Metal's
    // bigLarge / depthLarge / largeTrimAt).
    bool bigLarge = false, depthLarge = false, glowLarge = false;
    std::optional<std::chrono::steady_clock::time_point> largeTrimAt;
};

// MetalRenderer+Mesh.mm's rules: a target no pass drew into for 60 frames is
// freed at BeginFrame (MetalBufferPool's idle rule), and a large pass's a
// second after the last such pass.
constexpr uint64_t kMeshTargetIdleFrames = 60;
constexpr auto kMeshTargetLargeHold = std::chrono::seconds(1);

static void ResetMeshBig(D3DMeshViewPipelines& P) {
    P.bigTex.Reset();
    P.bigRTV.Reset();
    P.bigSRV.Reset();
    P.bigW = P.bigH = 0;
}

static void ResetMeshDepth(D3DMeshViewPipelines& P) {
    P.depthTex.Reset();
    P.depthDSV.Reset();
    P.depthSRV.Reset();
    P.depthW = P.depthH = 0;
}

static void ResetMeshGlow(D3DMeshViewPipelines& P) {
    P.glowTex.Reset();
    P.glowRTV.Reset();
    P.glowSRV.Reset();
    P.glowW = P.glowH = 0;
}

void D2DRenderer::TrimMeshTargets() {
    if (!_meshViewPipelines) return;
    D3DMeshViewPipelines& P = *_meshViewPipelines;
    if (P.bigTex && _retainFrame - P.bigUsed >= kMeshTargetIdleFrames) ResetMeshBig(P);
    if (P.depthTex && _retainFrame - P.depthUsed >= kMeshTargetIdleFrames) ResetMeshDepth(P);
    if (P.glowTex && _retainFrame - P.glowUsed >= kMeshTargetIdleFrames) ResetMeshGlow(P);
    ServiceDeadline();
}

std::optional<std::chrono::steady_clock::time_point> D2DRenderer::NextDeadline() const {
    if (!_meshViewPipelines) return std::nullopt;
    return _meshViewPipelines->largeTrimAt;
}

// Main thread, between passes, as Metal's: every pass runs on the main
// thread, and this runs only from BeginFrame (before BeginDraw) and
// App::Update / App::Service. No frame may follow it (a headless board, a
// script's renders), and the driver keeps what D3D11 destroys counted to this
// process: TrimReleased gives it back at once (D2DRenderer+Memory.cpp).
void D2DRenderer::ServiceDeadline() {
    if (!_meshViewPipelines) return;
    D3DMeshViewPipelines& P = *_meshViewPipelines;
    if (!P.largeTrimAt || std::chrono::steady_clock::now() < *P.largeTrimAt) return;
    P.largeTrimAt.reset();
    size_t freed = 0;
    if (P.depthLarge && P.depthTex) {
        freed += size_t(P.depthW) * P.depthH * 4;   // R32 depth
        ResetMeshDepth(P);
    }
    if (P.bigLarge && P.bigTex) {
        freed += size_t(P.bigW) * P.bigH * 4;       // RGBA8
        ResetMeshBig(P);
    }
    if (P.glowLarge && P.glowTex) {
        freed += size_t(P.glowW) * P.glowH * 8;     // RGBA16 float
        ResetMeshGlow(P);
    }
    P.bigLarge = P.depthLarge = P.glowLarge = false;
    if (freed) TrimReleased(freed);
}

// Tests: the kept targets' bytes, RGBA8 and R32 depth 4 a pixel, the glow's
// RGBA16 float 8 (Metal's).
double D2DRenderer::MeshTargetBytesForTests() const {
    if (!_meshViewPipelines) return 0;
    const D3DMeshViewPipelines& P = *_meshViewPipelines;
    double bytes = 0;
    if (P.bigTex) bytes += double(P.bigW) * P.bigH * 4;
    if (P.depthTex) bytes += double(P.depthW) * P.depthH * 4;
    if (P.glowTex) bytes += double(P.glowW) * P.glowH * 8;
    return bytes;
}

// The albedo's sampler for a pass: nearest under Pixels, else bilinear
// (Metal's SamplerFor).
static ID3D11SamplerState* SamplerFor(const D3DMeshViewPipelines& P, const MeshViewSpec& spec) {
    return spec.pixels ? P.albedoNearest.Get() : P.albedoSampler.Get();
}

void D2DRenderer::DestroyMeshViewPipelines(D3DMeshViewPipelines* p) {
    delete p;
}

void D2DRenderer::StartMeshViewShaderPrewarm() {
    std::lock_guard<std::mutex> lock(_meshViewPrewarmMutex);
    // Compiled already (the bytecode outlives a lost device), or compiling.
    if (_meshViewPrewarmThread.joinable() || !_meshViewBytecode.empty()) return;
    if (std::getenv("MAGERIE_NO_SHADER_PREWARM")) return;  // the A/B escape hatch, as the compute warm-up's
    _meshViewPrewarmCancel.store(false);
    _meshViewPrewarmThread = std::thread([this]() {
        const auto t0 = std::chrono::steady_clock::now();
        // Written here and read only after the join (MeshViewBytecode), so no lock.
        _meshViewBytecode = CompileMeshViewStages(&_meshViewPrewarmCancel);
        if (std::getenv("MAGERIE_SHADER_DIAG")) {
            fprintf(stderr, "[SHADER-PREWARM] mesh view: %zu stages in %.0fms (background)\n", _meshViewBytecode.size(),
                    std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
            fflush(stderr);
        }
    });
}

void D2DRenderer::StopMeshViewShaderPrewarm() {
    std::lock_guard<std::mutex> lock(_meshViewPrewarmMutex);
    _meshViewPrewarmCancel.store(true);
    if (_meshViewPrewarmThread.joinable()) _meshViewPrewarmThread.join();
}

std::vector<ComPtr<ID3DBlob>> D2DRenderer::MeshViewBytecode() {
    std::lock_guard<std::mutex> lock(_meshViewPrewarmMutex);
    // A first 3D view before the warm-up is done waits for it: never longer
    // than compiling here would take.
    if (_meshViewPrewarmThread.joinable()) {
        const auto t0 = std::chrono::steady_clock::now();
        _meshViewPrewarmThread.join();
        if (std::getenv("MAGERIE_SHADER_DIAG")) {
            fprintf(stderr, "[SHADER-PREWARM] mesh view: the first view waited %.1fms for the warm-up\n",
                    std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
            fflush(stderr);
        }
    }
    // No warm-up (MAGERIE_NO_SHADER_PREWARM), or it was cancelled: compile here.
    if (_meshViewBytecode.empty()) _meshViewBytecode = CompileMeshViewStages(nullptr);
    return _meshViewBytecode;
}

bool D2DRenderer::EnsureMeshViewPipelines() {
    if (_meshViewPipelines) return !_meshViewPipelines->failed;
    if (!_d3dDevice) return false;
    auto* p = new D3DMeshViewPipelines();
    _meshViewPipelines.reset(p);
    p->failed = true;
    ID3D11Device* device = _d3dDevice.Get();

    const std::vector<ComPtr<ID3DBlob>> blobs = MeshViewBytecode();
    if (blobs.size() != kMeshViewStageCount) return false;
    const ComPtr<ID3DBlob>& surfaceVS = blobs[kSurfaceVS], & surfacePS = blobs[kSurfacePS], & surfaceTexVS = blobs[kSurfaceTexVS],
        & surfaceTexPS = blobs[kSurfaceTexPS], & surfaceInstVS = blobs[kSurfaceInstVS], & surfaceTexInstVS = blobs[kSurfaceTexInstVS],
        & lineVS = blobs[kLineVS], & linePS = blobs[kLinePS], & joinVS = blobs[kJoinVS], & joinPS = blobs[kJoinPS],
        & resolveVS = blobs[kResolveVS], & resolvePS = blobs[kResolvePS], & depthFarVS = blobs[kDepthFarVS], & skyVS = blobs[kSkyVS],
        & skyPS = blobs[kSkyPS], & spriteVS = blobs[kSpriteVS], & spritePS = blobs[kSpritePS];
    auto vs = [device](ID3DBlob* blob, ComPtr<ID3D11VertexShader>& out) {
        return SUCCEEDED(device->CreateVertexShader(blob->GetBufferPointer(), blob->GetBufferSize(), nullptr, out.GetAddressOf()));
    };
    auto ps = [device](ID3DBlob* blob, ComPtr<ID3D11PixelShader>& out) {
        return SUCCEEDED(device->CreatePixelShader(blob->GetBufferPointer(), blob->GetBufferSize(), nullptr, out.GetAddressOf()));
    };
    if (!vs(surfaceVS.Get(), p->surfaceVS) || !ps(surfacePS.Get(), p->surfacePS) ||
        !vs(surfaceTexVS.Get(), p->surfaceTexVS) || !ps(surfaceTexPS.Get(), p->surfaceTexPS) ||
        !vs(surfaceInstVS.Get(), p->surfaceInstVS) || !vs(surfaceTexInstVS.Get(), p->surfaceTexInstVS) ||
        !vs(lineVS.Get(), p->lineVS) || !ps(linePS.Get(), p->linePS) ||
        !vs(joinVS.Get(), p->joinVS) || !ps(joinPS.Get(), p->joinPS) ||
        !vs(resolveVS.Get(), p->resolveVS) || !ps(resolvePS.Get(), p->resolvePS) || !vs(depthFarVS.Get(), p->depthFarVS) ||
        !vs(skyVS.Get(), p->skyVS) || !ps(skyPS.Get(), p->skyPS) ||
        !vs(spriteVS.Get(), p->spriteVS) || !ps(spritePS.Get(), p->spritePS)) {
        fprintf(stderr, "[mesh] shader object creation failed\n");
        return false;
    }

    // Surface corners: 8 floats, px py pz nx ny nz ink weight. Their painted
    // colours (4 floats each) from slot 3: unbound they read as zeros, which
    // the pixel shader drops unless the slot is `painted`.
    const D3D11_INPUT_ELEMENT_DESC surfaceLayout[] = {
        { "POSITION", 0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 0,  D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "NORMAL",   0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 12, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 0, DXGI_FORMAT_R32_FLOAT,       0, 24, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 2, DXGI_FORMAT_R32_FLOAT,       0, 28, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "COLOR",    0, DXGI_FORMAT_R32G32B32A32_FLOAT, 3, 0, D3D11_INPUT_PER_VERTEX_DATA, 0 },
    };
    // The textured surface: the same corners, and their UVs (2 floats each)
    // from a second buffer in slot 1.
    const D3D11_INPUT_ELEMENT_DESC surfaceTexLayout[] = {
        { "POSITION", 0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 0,  D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "NORMAL",   0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 12, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 0, DXGI_FORMAT_R32_FLOAT,       0, 24, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 1, DXGI_FORMAT_R32G32_FLOAT,    1, 0,  D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "COLOR",    0, DXGI_FORMAT_R32G32B32A32_FLOAT, 3, 0, D3D11_INPUT_PER_VERTEX_DATA, 0 },
    };
    // The instanced twins: the same corners (and UVs), and each instance's
    // three columns and translation from slot 2, 12 floats an instance.
    const D3D11_INPUT_ELEMENT_DESC surfaceInstLayout[] = {
        { "POSITION", 0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 0,  D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "NORMAL",   0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 12, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 0, DXGI_FORMAT_R32_FLOAT,       0, 24, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 2, DXGI_FORMAT_R32_FLOAT,       0, 28, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "COLOR",    0, DXGI_FORMAT_R32G32B32A32_FLOAT, 3, 0, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "INSTANCE", 0, DXGI_FORMAT_R32G32B32_FLOAT, 2, 0,  D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "INSTANCE", 1, DXGI_FORMAT_R32G32B32_FLOAT, 2, 12, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "INSTANCE", 2, DXGI_FORMAT_R32G32B32_FLOAT, 2, 24, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "INSTANCE", 3, DXGI_FORMAT_R32G32B32_FLOAT, 2, 36, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
    };
    const D3D11_INPUT_ELEMENT_DESC surfaceTexInstLayout[] = {
        { "POSITION", 0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 0,  D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "NORMAL",   0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 12, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 0, DXGI_FORMAT_R32_FLOAT,       0, 24, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 1, DXGI_FORMAT_R32G32_FLOAT,    1, 0,  D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "COLOR",    0, DXGI_FORMAT_R32G32B32A32_FLOAT, 3, 0, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "INSTANCE", 0, DXGI_FORMAT_R32G32B32_FLOAT, 2, 0,  D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "INSTANCE", 1, DXGI_FORMAT_R32G32B32_FLOAT, 2, 12, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "INSTANCE", 2, DXGI_FORMAT_R32G32B32_FLOAT, 2, 24, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "INSTANCE", 3, DXGI_FORMAT_R32G32B32_FLOAT, 2, 36, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
    };
    // Lines: 8 floats per instance, x0 y0 z0 x1 | y1 z1 ink opacity.
    const D3D11_INPUT_ELEMENT_DESC lineLayout[] = {
        { "TEXCOORD", 0, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 0,  D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "TEXCOORD", 1, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 16, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
    };
    // Joins: 4 floats per instance, x y z ink.
    const D3D11_INPUT_ELEMENT_DESC joinLayout[] = {
        { "TEXCOORD", 0, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 0, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
    };
    // Sprites: MeshSprite's 24 floats per instance.
    const D3D11_INPUT_ELEMENT_DESC spriteLayout[] = {
        { "SPRITE", 0, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 0,  D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "SPRITE", 1, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 16, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "SPRITE", 2, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 32, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "SPRITE", 3, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 48, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "SPRITE", 4, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 64, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
        { "SPRITE", 5, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 80, D3D11_INPUT_PER_INSTANCE_DATA, 1 },
    };
    if (FAILED(device->CreateInputLayout(surfaceLayout, 5, surfaceVS->GetBufferPointer(), surfaceVS->GetBufferSize(),
                                         p->surfaceLayout.GetAddressOf())) ||
        FAILED(device->CreateInputLayout(surfaceTexLayout, 5, surfaceTexVS->GetBufferPointer(), surfaceTexVS->GetBufferSize(),
                                         p->surfaceTexLayout.GetAddressOf())) ||
        FAILED(device->CreateInputLayout(surfaceInstLayout, 9, surfaceInstVS->GetBufferPointer(), surfaceInstVS->GetBufferSize(),
                                         p->surfaceInstLayout.GetAddressOf())) ||
        FAILED(device->CreateInputLayout(surfaceTexInstLayout, 9, surfaceTexInstVS->GetBufferPointer(),
                                         surfaceTexInstVS->GetBufferSize(), p->surfaceTexInstLayout.GetAddressOf())) ||
        FAILED(device->CreateInputLayout(lineLayout, 2, lineVS->GetBufferPointer(), lineVS->GetBufferSize(),
                                         p->lineLayout.GetAddressOf())) ||
        FAILED(device->CreateInputLayout(joinLayout, 1, joinVS->GetBufferPointer(), joinVS->GetBufferSize(),
                                         p->joinLayout.GetAddressOf())) ||
        FAILED(device->CreateInputLayout(spriteLayout, 6, spriteVS->GetBufferPointer(), spriteVS->GetBufferSize(),
                                         p->spriteLayout.GetAddressOf()))) {
        fprintf(stderr, "[mesh] input layout creation failed\n");
        return false;
    }

    // Back faces culled, counter-clockwise front faces (Metal's
    // MTLCullModeBack + MTLWindingCounterClockwise). Single-sample.
    D3D11_RASTERIZER_DESC rd = {};
    rd.FillMode = D3D11_FILL_SOLID;
    rd.CullMode = D3D11_CULL_BACK;
    rd.FrontCounterClockwise = TRUE;
    rd.DepthClipEnable = TRUE;
    rd.ScissorEnable = FALSE;
    rd.MultisampleEnable = FALSE;
    rd.AntialiasedLineEnable = FALSE;
    if (FAILED(device->CreateRasterizerState(&rd, p->cullBack.GetAddressOf()))) return false;
    rd.CullMode = D3D11_CULL_NONE;
    if (FAILED(device->CreateRasterizerState(&rd, p->cullNone.GetAddressOf()))) return false;

    D3D11_DEPTH_STENCIL_DESC dd = {};
    dd.DepthEnable = TRUE;
    dd.DepthWriteMask = D3D11_DEPTH_WRITE_MASK_ALL;
    dd.DepthFunc = D3D11_COMPARISON_LESS;
    dd.StencilEnable = FALSE;
    if (FAILED(device->CreateDepthStencilState(&dd, p->surfaceDepth.GetAddressOf()))) return false;
    dd.DepthWriteMask = D3D11_DEPTH_WRITE_MASK_ZERO;
    dd.DepthFunc = D3D11_COMPARISON_LESS_EQUAL;
    if (FAILED(device->CreateDepthStencilState(&dd, p->overlayDepth.GetAddressOf()))) return false;
    dd.DepthWriteMask = D3D11_DEPTH_WRITE_MASK_ALL;
    dd.DepthFunc = D3D11_COMPARISON_ALWAYS;
    if (FAILED(device->CreateDepthStencilState(&dd, p->farDepth.GetAddressOf()))) return false;
    dd.DepthWriteMask = D3D11_DEPTH_WRITE_MASK_ZERO;
    dd.DepthEnable = FALSE;
    dd.DepthFunc = D3D11_COMPARISON_ALWAYS;
    if (FAILED(device->CreateDepthStencilState(&dd, p->noDepth.GetAddressOf()))) return false;

    // Premultiplied source-over, Metal's (One, OneMinusSourceAlpha) on both.
    D3D11_BLEND_DESC bd = {};
    bd.RenderTarget[0].BlendEnable = TRUE;
    bd.RenderTarget[0].SrcBlend = D3D11_BLEND_ONE;
    bd.RenderTarget[0].DestBlend = D3D11_BLEND_INV_SRC_ALPHA;
    bd.RenderTarget[0].BlendOp = D3D11_BLEND_OP_ADD;
    bd.RenderTarget[0].SrcBlendAlpha = D3D11_BLEND_ONE;
    bd.RenderTarget[0].DestBlendAlpha = D3D11_BLEND_INV_SRC_ALPHA;
    bd.RenderTarget[0].BlendOpAlpha = D3D11_BLEND_OP_ADD;
    bd.RenderTarget[0].RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
    if (FAILED(device->CreateBlendState(&bd, p->premulOver.GetAddressOf()))) return false;
    D3D11_BLEND_DESC nb = {};
    nb.RenderTarget[0].BlendEnable = FALSE;
    nb.RenderTarget[0].RenderTargetWriteMask = 0;
    if (FAILED(device->CreateBlendState(&nb, p->noColor.GetAddressOf()))) return false;

    // The albedo's sampler: bilinear, repeating past 0..1, no mips (Metal's
    // linear min / mag with repeat on s and t).
    D3D11_SAMPLER_DESC sd = {};
    sd.Filter = D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT;
    sd.AddressU = D3D11_TEXTURE_ADDRESS_WRAP;
    sd.AddressV = D3D11_TEXTURE_ADDRESS_WRAP;
    sd.AddressW = D3D11_TEXTURE_ADDRESS_WRAP;
    sd.ComparisonFunc = D3D11_COMPARISON_NEVER;
    sd.MaxLOD = 0.0f;
    if (FAILED(device->CreateSamplerState(&sd, p->albedoSampler.GetAddressOf()))) return false;
    sd.Filter = D3D11_FILTER_MIN_MAG_MIP_POINT;
    if (FAILED(device->CreateSamplerState(&sd, p->albedoNearest.GetAddressOf()))) return false;

    p->uniforms = MakeDynamicConstantBuffer(device, sizeof(MeshViewParams));
    p->resolveUniforms = MakeDynamicConstantBuffer(device, sizeof(MeshResolveParams));
    p->slotUniforms = MakeDynamicConstantBuffer(device, sizeof(MeshSlotParams));
    if (!p->uniforms || !p->resolveUniforms || !p->slotUniforms) return false;

    p->failed = false;
    return true;
}

// A kept surface (Metal's MetalMeshSurface): its corners, triangles and,
// when every corner has one, UVs and painted colours in immutable buffers, written once. The
// device it was made on: a surface from a lost device is never drawn.
struct D3DMeshSurface {
    ComPtr<ID3D11Buffer> corners, triangles, uvs, colors;
    UINT indexCount = 0;
    ID3D11Device* device = nullptr;
    std::vector<MeshDrawRange> ranges;   // the list's, by slot
};

void* D2DRenderer::CreateMeshSurface(const MeshDrawList& list) {
    if (!_d3dDevice || list.triangles.empty() || list.surface.empty()) return nullptr;
    if (list.triangles.size() > 0xFFFFFFFFull) return nullptr;
    ID3D11Device* device = _d3dDevice.Get();
    auto* s = new D3DMeshSurface();
    s->device = device;
    s->corners = MakeImmutableBuffer(device, list.surface.data(), list.surface.size() * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
    s->triangles = MakeImmutableBuffer(device, list.triangles.data(), list.triangles.size() * sizeof(uint32_t), D3D11_BIND_INDEX_BUFFER);
    // Textured only when every corner has its UV (RenderMeshView's rule).
    if (list.uvs.size() == list.surface.size() / 4)
        s->uvs = MakeImmutableBuffer(device, list.uvs.data(), list.uvs.size() * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
    if (list.colors.size() == list.surface.size() / 2)
        s->colors = MakeImmutableBuffer(device, list.colors.data(), list.colors.size() * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
    s->indexCount = static_cast<UINT>(list.triangles.size());
    s->ranges = list.ranges;
    if (!s->corners || !s->triangles) {
        delete s;
        return nullptr;
    }
    return s;
}

void D2DRenderer::ReleaseMeshSurface(void* surface) {
    delete static_cast<D3DMeshSurface*>(surface);
}

void* D2DRenderer::RenderMeshView(const MeshDrawList& list, const MeshViewSpec& spec) {
    return RenderMeshPass(list, nullptr, 0, spec, nullptr);
}

void* D2DRenderer::RenderMeshViewReusing(const MeshDrawList& list, const MeshViewSpec& spec, void* reuse) {
    return RenderMeshPass(list, nullptr, 0, spec, reuse);
}

void* D2DRenderer::RenderMeshViewDraws(const MeshDrawList& overlay, const MeshSurfaceDraw* draws, size_t drawCount,
                                       const MeshViewSpec& spec, void* reuse) {
    return RenderMeshPass(overlay, draws, drawCount, spec, reuse);
}

// The one pass behind the three above (Metal's RenderMeshPass): `list` as
// RenderMeshViewReusing draws it, with `draws` (kept surfaces at their
// instances) after the ground and before the list's own surface.
void* D2DRenderer::RenderMeshPass(const MeshDrawList& list, const MeshSurfaceDraw* draws, size_t drawCount,
                                  const MeshViewSpec& spec, void* reuse) {
    if (spec.width <= 0 || spec.height <= 0 || spec.width > 8192 || spec.height > 8192) return nullptr;
    if (!_d3dDevice || !_d2dContext) return nullptr;
    if (!draws) drawCount = 0;
    // The albedo can be a bitmap D2D drew this frame: its draws reach the
    // texture before this pass reads it (contract item 1): every slot's, and
    // the kept draws' too.
    bool anyPicture = spec.albedo != nullptr;
    for (int i = 0; i < spec.slotCount && i < kMeshMaxSlots; ++i) anyPicture = anyPicture || spec.slots[i].albedo != nullptr || spec.slots[i].glowMap != nullptr;
    for (size_t i = 0; i < drawCount && !anyPicture; ++i) {
        anyPicture = draws[i].albedo != nullptr;
        for (int k = 0; draws[i].slots && k < draws[i].slotCount && k < kMeshMaxSlots; ++k) anyPicture = anyPicture || draws[i].slots[k].albedo != nullptr || draws[i].slots[k].glowMap != nullptr;
    }
    if (anyPicture) FlushFrameDraws();
    // Raw D3D11 on the immediate context: under D2D's lock (the pipeline's
    // workers draw too, #417). D2D rebinds its own state on its next call
    // (item 3).
    const auto d3d = _d3dContext.Lock();
    if (!d3d) return nullptr;
    if (!EnsureMeshViewPipelines()) return nullptr;
    D3DMeshViewPipelines& P = *_meshViewPipelines;
    ID3D11Device* device = _d3dDevice.Get();

    const int factor = spec.supersample >= 2 ? 2 : 1;
    const UINT bw = static_cast<UINT>(spec.width * factor);
    const UINT bh = static_cast<UINT>(spec.height * factor);
    // More pixels out than the window: no view on screen (Metal's rule, the
    // output and not the supersampled size).
    const bool large = uint64_t(spec.width) * uint64_t(spec.height) >
                       uint64_t(std::max(_width, 1)) * uint64_t(std::max(_height, 1));

    // The output: a compute-capable premultiplied RGBA8 bitmap, the handle
    // every Generate* / Render* op returns (+1, the caller registers it), or
    // `reuse` itself when it is a premultiplied RGBA8 bitmap of the spec's
    // size (still the caller's, no new reference).
    ID2D1Bitmap1* output = nullptr;
    if (reuse) {
        auto* old = static_cast<ID2D1Bitmap1*>(reuse);
        const D2D1_SIZE_U sz = old->GetPixelSize();
        const D2D1_PIXEL_FORMAT pf = old->GetPixelFormat();
        if (sz.width == static_cast<UINT32>(spec.width) && sz.height == static_cast<UINT32>(spec.height) &&
            pf.format == DXGI_FORMAT_R8G8B8A8_UNORM && pf.alphaMode == D2D1_ALPHA_MODE_PREMULTIPLIED) {
            output = old;
        }
    }
    const bool reused = output != nullptr;
    if (!output) output = AllocComputeBitmap(spec.width, spec.height);
    if (!output) return nullptr;
    auto fail = [output, reused]() -> void* {
        if (!reused) output->Release();
        return nullptr;
    };
    ComPtr<ID3D11Texture2D> outputTex = d2d::GetBackingTexture(output);
    ComPtr<ID3D11RenderTargetView> outputRTV;
    if (!outputTex || FAILED(device->CreateRenderTargetView(outputTex.Get(), nullptr, outputRTV.GetAddressOf()))) return fail();

    // The supersampled target, when there is one (kept from the last pass at
    // this size), or with sprites one at 1x, so the resolve can lay the glow
    // over it; else the output itself.
    const bool glowing = spec.sprites && spec.spriteCount > 0;
    const bool resolve = factor > 1 || glowing;
    ID3D11RenderTargetView* targetRTV = outputRTV.Get();
    if (resolve && !(P.bigTex && P.bigW == bw && P.bigH == bh)) {
        P.bigTex.Reset();
        P.bigRTV.Reset();
        P.bigSRV.Reset();
        P.bigW = P.bigH = 0;
        ComPtr<ID3D11Texture2D> bigTex;
        ComPtr<ID3D11RenderTargetView> bigRTV;
        ComPtr<ID3D11ShaderResourceView> bigSRV;
        D3D11_TEXTURE2D_DESC td = {};
        td.Width = bw;
        td.Height = bh;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(device->CreateTexture2D(&td, nullptr, bigTex.GetAddressOf())) ||
            FAILED(device->CreateRenderTargetView(bigTex.Get(), nullptr, bigRTV.GetAddressOf())) ||
            FAILED(device->CreateShaderResourceView(bigTex.Get(), nullptr, bigSRV.GetAddressOf()))) {
            return fail();
        }
        P.bigTex = bigTex;
        P.bigRTV = bigRTV;
        P.bigSRV = bigSRV;
        P.bigW = bw;
        P.bigH = bh;
    }
    if (resolve) targetRTV = P.bigRTV.Get();
    if (resolve) {
        P.bigUsed = _retainFrame;
        P.bigLarge = large;
    }
    if (glowing && !(P.glowTex && P.glowW == bw && P.glowH == bh)) {
        ResetMeshGlow(P);
        ComPtr<ID3D11Texture2D> glowTex;
        ComPtr<ID3D11RenderTargetView> glowRTV;
        ComPtr<ID3D11ShaderResourceView> glowSRV;
        D3D11_TEXTURE2D_DESC td = {};
        td.Width = bw;
        td.Height = bh;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_R16G16B16A16_FLOAT;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(device->CreateTexture2D(&td, nullptr, glowTex.GetAddressOf())) ||
            FAILED(device->CreateRenderTargetView(glowTex.Get(), nullptr, glowRTV.GetAddressOf())) ||
            FAILED(device->CreateShaderResourceView(glowTex.Get(), nullptr, glowSRV.GetAddressOf()))) {
            return fail();
        }
        P.glowTex = glowTex;
        P.glowRTV = glowRTV;
        P.glowSRV = glowSRV;
        P.glowW = bw;
        P.glowH = bh;
    }
    if (glowing) {
        P.glowUsed = _retainFrame;
        P.glowLarge = large;
    }

    // Typeless so the joins can read it: a D32_FLOAT depth view for the
    // surfaces and lines, an R32_FLOAT shader view for the join VS.
    if (!(P.depthTex && P.depthW == bw && P.depthH == bh)) {
        P.depthTex.Reset();
        P.depthDSV.Reset();
        P.depthSRV.Reset();
        P.depthW = P.depthH = 0;
        ComPtr<ID3D11Texture2D> depthTex;
        ComPtr<ID3D11DepthStencilView> depthDSV;
        ComPtr<ID3D11ShaderResourceView> depthSRV;
        D3D11_TEXTURE2D_DESC td = {};
        td.Width = bw;
        td.Height = bh;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_R32_TYPELESS;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_DEPTH_STENCIL | D3D11_BIND_SHADER_RESOURCE;
        D3D11_DEPTH_STENCIL_VIEW_DESC dsvd = {};
        dsvd.Format = DXGI_FORMAT_D32_FLOAT;
        dsvd.ViewDimension = D3D11_DSV_DIMENSION_TEXTURE2D;
        D3D11_SHADER_RESOURCE_VIEW_DESC srvd = {};
        srvd.Format = DXGI_FORMAT_R32_FLOAT;
        srvd.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D;
        srvd.Texture2D.MipLevels = 1;
        if (FAILED(device->CreateTexture2D(&td, nullptr, depthTex.GetAddressOf())) ||
            FAILED(device->CreateDepthStencilView(depthTex.Get(), &dsvd, depthDSV.GetAddressOf())) ||
            FAILED(device->CreateShaderResourceView(depthTex.Get(), &srvd, depthSRV.GetAddressOf()))) {
            return fail();
        }
        P.depthTex = depthTex;
        P.depthDSV = depthDSV;
        P.depthSRV = depthSRV;
        P.depthW = bw;
        P.depthH = bh;
    }
    P.depthUsed = _retainFrame;
    P.depthLarge = large;
    ID3D11DepthStencilView* depthDSV = P.depthDSV.Get();

    MeshViewParams u;
    std::memset(&u, 0, sizeof u);
    std::memcpy(u.view, spec.view, sizeof u.view);
    std::memcpy(u.projection, spec.projection, sizeof u.projection);
    std::memcpy(u.surfaceColor, spec.surfaceColor, sizeof u.surfaceColor);
    std::memcpy(u.selectedColor, spec.selectedColor, sizeof u.selectedColor);
    std::memcpy(u.lineColor, spec.lineColor, sizeof u.lineColor);
    u.viewport[0] = static_cast<float>(bw);
    u.viewport[1] = static_cast<float>(bh);
    u.lineHalfWidth = std::max(0.25f, spec.lineWidth) * 0.5f * static_cast<float>(factor);
    u.selectedFaceMix = spec.selectedFaceMix;
    u.lineDepthBias = spec.lineDepthBias;
    u.hoverFaceMix = spec.hoverFaceMix;
    u.ortho = spec.ortho ? 1.0f : 0.0f;
    u.shading = spec.shading;
    u.weightStops = MeshWeightRampOf(spec, u.weightRamp);
    FillMeshLightBlock(spec, u.light);
    std::memcpy(u.inks, spec.inks, sizeof u.inks);
    std::memcpy(u.inks[0], spec.lineColor, sizeof u.inks[0]);
    std::memcpy(u.inks[1], spec.selectedColor, sizeof u.inks[1]);
    for (int i = 0; i < kMeshInkCount; ++i) {
        const float w = i < 2 ? spec.lineWidth : spec.inkWidths[i];
        u.inkHalfWidths[i] = std::max(0.25f, w) * 0.5f * static_cast<float>(factor);
    }
    if (!WriteConstantBuffer(d3d.get(), P.uniforms.Get(), &u, sizeof u)) return fail();

    // Index and vertex data go up as fresh immutable buffers: a preview
    // re-renders only when its mesh or view changes.
    const bool drawSurface = !list.triangles.empty() && !list.surface.empty();
    const UINT lineCount = static_cast<UINT>(list.lines.size() / 8);
    const UINT joinCount = static_cast<UINT>(list.joins.size() / 4);
    const bool drawLines = spec.drawLines && lineCount > 0;
    const bool drawJoins = spec.drawLines && joinCount > 0;
    const UINT groundCount = static_cast<UINT>(list.ground.size() / 8);
    const bool drawGround = spec.drawLines && groundCount > 0;
    ComPtr<ID3D11Buffer> vb, ib, lb, jb, gb, uvb, colorb;
    const bool drawsColors = spec.vertexColors && spec.shading != kMeshShadingWeights;
    // The slots (MeshView.h): none set is one plain slot, `albedo` its picture.
    MeshSlotSpec plain;
    plain.albedo = spec.albedo;
    const int slotCount = spec.slotCount > 0 ? std::min(spec.slotCount, kMeshMaxSlots) : 1;
    const MeshSlotSpec* slots = spec.slotCount > 0 ? spec.slots : &plain;
    // Textured only when every corner has its UV (Metal's test), and the
    // picture can be read by a shader: as itself, or as a copy when its
    // texture has no shader binding.
    const auto readable = [&](void* picture) {
        ComPtr<ID3D11ShaderResourceView> srv;
        auto* bitmap = static_cast<ID2D1Bitmap1*>(picture);
        srv = CreateSRVForBitmap(bitmap);
        if (!srv) {
            ComPtr<ID3D11Texture2D> src = d2d::GetBackingTexture(bitmap);
            if (src) {
                D3D11_TEXTURE2D_DESC td;
                src->GetDesc(&td);
                td.Usage = D3D11_USAGE_DEFAULT;
                td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
                td.CPUAccessFlags = 0;
                td.MiscFlags = 0;
                ComPtr<ID3D11Texture2D> copy;
                if (SUCCEEDED(device->CreateTexture2D(&td, nullptr, copy.GetAddressOf()))) {
                    d3d->CopyResource(copy.Get(), src.Get());
                    device->CreateShaderResourceView(copy.Get(), nullptr, srv.GetAddressOf());
                }
            }
            if (!srv) fprintf(stderr, "[mesh] the albedo cannot be read by a shader; drawing the plain surface\n");
        }
        return srv;
    };
    ComPtr<ID3D11ShaderResourceView> slotSRVs[kMeshMaxSlots], slotGlows[kMeshMaxSlots];
    bool textured = false;
    if (drawSurface && list.uvs.size() == list.surface.size() / 4) {
        for (int i = 0; i < slotCount; ++i) {
            void* picture = slots[i].albedo ? slots[i].albedo : (i == 0 ? spec.albedo : nullptr);
            if (picture) slotSRVs[i] = readable(picture);
            if (slots[i].glowMap) slotGlows[i] = readable(slots[i].glowMap);
            textured = textured || slotSRVs[i] != nullptr || slotGlows[i] != nullptr;
        }
    }

    // The kept draws: each one's surface (made on this device), instance
    // count and albedo view, and every instance of the pass in one buffer,
    // each draw at its offset (a null instance list: one identity).
    struct KeptDraw {
        const D3DMeshSurface* surface;
        UINT count;
        UINT first;
        const MeshSlotSpec* slots;   // null: one plain slot
        int slotCount;
        ComPtr<ID3D11ShaderResourceView> pictures[kMeshMaxSlots];
        ComPtr<ID3D11ShaderResourceView> glows[kMeshMaxSlots];
    };
    std::vector<KeptDraw> kept;
    size_t instanceTotal = 0;
    for (size_t i = 0; i < drawCount; ++i) {
        const MeshSurfaceDraw& d = draws[i];
        const auto* s = static_cast<const D3DMeshSurface*>(d.surface);
        if (!s || s->indexCount == 0 || s->device != device) continue;
        if (d.instances && d.instanceCount == 0) continue;
        const UINT count = d.instances ? d.instanceCount : 1;
        const bool own = d.slots && d.slotCount > 0;
        KeptDraw k{ s, count, static_cast<UINT>(instanceTotal), own ? d.slots : nullptr, own ? std::min(d.slotCount, kMeshMaxSlots) : 1, {}, {} };
        for (int si = 0; si < k.slotCount && s->uvs; ++si) {
            void* picture = own && d.slots[si].albedo ? d.slots[si].albedo : (si == 0 ? d.albedo : nullptr);
            if (picture) k.pictures[si] = readable(picture);
            if (own && d.slots[si].glowMap) k.glows[si] = readable(d.slots[si].glowMap);
        }
        kept.push_back(std::move(k));
        instanceTotal += count;
    }
    if (instanceTotal > 0) {
        if (instanceTotal > 0xFFFFFFFFull / (kMeshInstanceFloats * sizeof(float))) return fail();
        if (!P.instances || P.instanceCap < instanceTotal) {
            size_t cap = std::max<size_t>(64, P.instanceCap);
            while (cap < instanceTotal) cap *= 2;
            P.instances.Reset();
            P.instanceCap = 0;
            D3D11_BUFFER_DESC ibd = {};
            ibd.ByteWidth = static_cast<UINT>(cap * kMeshInstanceFloats * sizeof(float));
            ibd.Usage = D3D11_USAGE_DYNAMIC;
            ibd.BindFlags = D3D11_BIND_VERTEX_BUFFER;
            ibd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
            if (FAILED(device->CreateBuffer(&ibd, nullptr, P.instances.GetAddressOf()))) return fail();
            P.instanceCap = cap;
        }
        D3D11_MAPPED_SUBRESOURCE mapped;
        if (FAILED(d3d->Map(P.instances.Get(), 0, D3D11_MAP_WRITE_DISCARD, 0, &mapped))) return fail();
        static const float kIdentity[kMeshInstanceFloats] = { 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0 };
        float* dst = static_cast<float*>(mapped.pData);
        size_t k = 0;
        for (size_t i = 0; i < drawCount; ++i) {
            const MeshSurfaceDraw& d = draws[i];
            const auto* s = static_cast<const D3DMeshSurface*>(d.surface);
            if (!s || s->indexCount == 0 || s->device != device) continue;
            if (d.instances && d.instanceCount == 0) continue;
            const KeptDraw& kd = kept[k++];
            float* at = dst + static_cast<size_t>(kd.first) * kMeshInstanceFloats;
            if (d.instances) std::memcpy(at, d.instances, static_cast<size_t>(kd.count) * kMeshInstanceFloats * sizeof(float));
            else std::memcpy(at, kIdentity, sizeof kIdentity);
        }
        d3d->Unmap(P.instances.Get(), 0);
    }
    if (drawGround) {
        gb = MakeImmutableBuffer(device, list.ground.data(), static_cast<size_t>(groundCount) * 8 * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
        if (!gb) return fail();
    }
    if (drawSurface) {
        vb = MakeImmutableBuffer(device, list.surface.data(), list.surface.size() * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
        ib = MakeImmutableBuffer(device, list.triangles.data(), list.triangles.size() * sizeof(uint32_t), D3D11_BIND_INDEX_BUFFER);
        if (!vb || !ib) return fail();
        if (textured) {
            uvb = MakeImmutableBuffer(device, list.uvs.data(), list.uvs.size() * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
            if (!uvb) return fail();
        }
        if (drawsColors && list.colors.size() == list.surface.size() / 2) {
            colorb = MakeImmutableBuffer(device, list.colors.data(), list.colors.size() * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
            if (!colorb) return fail();
        }
    }
    if (drawLines) {
        lb = MakeImmutableBuffer(device, list.lines.data(), static_cast<size_t>(lineCount) * 8 * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
        if (!lb) return fail();
    }
    if (drawJoins) {
        jb = MakeImmutableBuffer(device, list.joins.data(), static_cast<size_t>(joinCount) * 4 * sizeof(float), D3D11_BIND_VERTEX_BUFFER);
        if (!jb) return fail();
    }

    // Clear to the premultiplied background, depth to 1.
    const float ba = spec.background[3];
    const float clear[4] = { spec.background[0] * ba, spec.background[1] * ba, spec.background[2] * ba, ba };
    d3d->ClearRenderTargetView(targetRTV, clear);
    d3d->ClearDepthStencilView(depthDSV, D3D11_CLEAR_DEPTH, 1.0f, 0);

    // Nothing from another pass may stay bound to a stage we use.
    ID3D11ShaderResourceView* nullSRV = nullptr;
    d3d->PSSetShaderResources(0, 1, &nullSRV);
    d3d->VSSetShaderResources(1, 1, &nullSRV);   // the depth view is a DSV first
    d3d->GSSetShader(nullptr, nullptr, 0);
    d3d->HSSetShader(nullptr, nullptr, 0);
    d3d->DSSetShader(nullptr, nullptr, 0);

    d3d->OMSetRenderTargets(1, &targetRTV, depthDSV);
    D3D11_VIEWPORT vp = {};
    vp.TopLeftX = 0.0f;
    vp.TopLeftY = 0.0f;
    vp.Width = static_cast<float>(bw);
    vp.Height = static_cast<float>(bh);
    vp.MinDepth = 0.0f;
    vp.MaxDepth = 1.0f;
    d3d->RSSetViewports(1, &vp);
    d3d->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
    ID3D11Buffer* cb = P.uniforms.Get();
    const float blendFactor[4] = { 0.0f, 0.0f, 0.0f, 0.0f };

    // The sky behind it all (Metal's sky pipeline): no vertex buffer, no
    // depth test or write, no blend.
    if (spec.light.sky) {
        d3d->RSSetState(P.cullNone.Get());
        d3d->OMSetDepthStencilState(P.noDepth.Get(), 0);
        d3d->OMSetBlendState(nullptr, blendFactor, 0xffffffff);
        d3d->IASetInputLayout(nullptr);
        d3d->VSSetShader(P.skyVS.Get(), nullptr, 0);
        d3d->PSSetShader(P.skyPS.Get(), nullptr, 0);
        d3d->PSSetConstantBuffers(0, 1, &cb);
        d3d->Draw(3, 0);
    }

    // The ground (the editor's grid) first, with the line pipeline and no
    // depth test or write, so the surfaces cover it wherever it is, below the
    // ground too (Metal's groundDepth draw).
    if (drawGround) {
        d3d->RSSetState(P.cullNone.Get());
        d3d->OMSetDepthStencilState(P.noDepth.Get(), 0);
        d3d->OMSetBlendState(P.premulOver.Get(), blendFactor, 0xffffffff);
        d3d->IASetInputLayout(P.lineLayout.Get());
        ID3D11Buffer* gbs = gb.Get();
        const UINT stride = 8 * sizeof(float);
        const UINT offset = 0;
        d3d->IASetVertexBuffers(0, 1, &gbs, &stride, &offset);
        d3d->VSSetShader(P.lineVS.Get(), nullptr, 0);
        d3d->VSSetConstantBuffers(0, 1, &cb);
        d3d->PSSetShader(P.linePS.Get(), nullptr, 0);
        d3d->PSSetConstantBuffers(0, 1, &cb);
        d3d->DrawInstanced(6, groundCount, 0, 0);
    }

    // One source's triangles by its slots (Metal's drawSlots): opaque and
    // alphaTest, then alphaBlend, then additive, each range with its slot's
    // picture, mode, sides and light. Its corners, UVs and instances are bound.
    // `prepass`: x-ray's depth pre-pass, the opaque and alphaTest ranges'
    // depth only, through the same vertex shader the colour pass uses.
    // `painted`: the corners' colours, bound to slot 3 for this source's draws.
    ID3D11Buffer* scb = P.slotUniforms.Get();
    ID3D11SamplerState* smp = SamplerFor(P, spec);
    const auto drawSlots = [&](size_t indexCount, const std::vector<MeshDrawRange>& given, const MeshSlotSpec* slotsOf, int slotCountOf,
                               const ComPtr<ID3D11ShaderResourceView>* pictures, const ComPtr<ID3D11ShaderResourceView>* glows, ID3D11Buffer* painted, bool instanced, UINT instanceCount, UINT firstInstance,
                               bool prepass) {
        std::vector<MeshDrawRange> ranges = given;
        if (ranges.empty()) ranges.push_back({0, static_cast<uint32_t>(indexCount), 0});
        ID3D11Buffer* pscbs[3] = { cb, nullptr, scb };
        d3d->VSSetConstantBuffers(0, 1, &cb);
        d3d->PSSetConstantBuffers(0, 3, pscbs);
        d3d->PSSetSamplers(0, 1, &smp);
        const UINT colorStride = 4 * sizeof(float), colorOffset = 0;
        d3d->IASetVertexBuffers(3, 1, &painted, &colorStride, &colorOffset);
        for (int phase = 0; phase < (prepass ? 1 : 3); ++phase) {
            for (const MeshDrawRange& r : ranges) {
                const int si = r.slot < static_cast<uint32_t>(slotCountOf) ? static_cast<int>(r.slot) : 0;
                const MeshSlotSpec& slot = slotsOf[si];
                const int want = slot.mode == MeshSlotMode::Additive ? 2 : slot.mode == MeshSlotMode::AlphaBlend ? 1 : 0;
                if (want != phase || r.count == 0 || static_cast<size_t>(r.first) + r.count > indexCount) continue;
                ID3D11ShaderResourceView* srv = pictures[si].Get();
                ID3D11ShaderResourceView* glowMap = glows[si].Get();
                const bool bare = glowMap && !srv;   // only a glow picture
                if (bare) srv = glowMap;
                const bool blended = phase > 0;
                if (instanced) {
                    d3d->IASetInputLayout(srv ? P.surfaceTexInstLayout.Get() : P.surfaceInstLayout.Get());
                    d3d->VSSetShader(srv ? P.surfaceTexInstVS.Get() : P.surfaceInstVS.Get(), nullptr, 0);
                } else {
                    d3d->IASetInputLayout(srv ? P.surfaceTexLayout.Get() : P.surfaceLayout.Get());
                    d3d->VSSetShader(srv ? P.surfaceTexVS.Get() : P.surfaceVS.Get(), nullptr, 0);
                }
                if (prepass) {
                    d3d->PSSetShader(nullptr, nullptr, 0);
                    d3d->OMSetDepthStencilState(P.surfaceDepth.Get(), 0);
                    d3d->OMSetBlendState(P.noColor.Get(), blendFactor, 0xffffffff);
                    d3d->RSSetState(slot.twoSided ? P.cullNone.Get() : P.cullBack.Get());
                    if (instanced) d3d->DrawIndexedInstanced(r.count, instanceCount, r.first, 0, firstInstance);
                    else d3d->DrawIndexed(r.count, r.first, 0);
                    continue;
                }
                d3d->PSSetShader(srv ? P.surfaceTexPS.Get() : P.surfacePS.Get(), nullptr, 0);
                if (srv) d3d->PSSetShaderResources(2, 1, &srv);
                if (glowMap) d3d->PSSetShaderResources(14, 1, &glowMap);
                // X-ray, and every blended slot: tested, never written.
                d3d->OMSetDepthStencilState((spec.xray || blended) ? P.overlayDepth.Get() : P.surfaceDepth.Get(), 0);
                d3d->OMSetBlendState(blended ? P.premulOver.Get() : nullptr, blendFactor, 0xffffffff);
                d3d->RSSetState(slot.twoSided ? P.cullNone.Get() : P.cullBack.Get());
                MeshSlotParams su;
                std::memset(&su, 0, sizeof su);
                std::memcpy(su.color, slot.color, sizeof su.color);
                su.cutoff = slot.cutoff;
                su.mode = static_cast<uint32_t>(slot.mode);
                su.unlit = slot.unlit ? 1u : 0u;
                su.ownColor = slot.ownColor ? 1u : 0u;
                std::memcpy(su.glow, slot.glow, sizeof slot.glow);
                const bool isGlowing = slot.glow[0] > 0 || slot.glow[1] > 0 || slot.glow[2] > 0;
                su.painted = painted ? 1u : 0u;
                su.coloured = slot.coloured ? 1u : 0u;
                su.glow[3] = bare ? 3.0f : !isGlowing ? 0.0f : glowMap ? 2.0f : 1.0f;
                if (!WriteConstantBuffer(d3d.get(), scb, &su, sizeof su)) return false;
                if (instanced) d3d->DrawIndexedInstanced(r.count, instanceCount, r.first, 0, firstInstance);
                else d3d->DrawIndexed(r.count, r.first, 0);
            }
        }
        d3d->PSSetShaderResources(2, 1, &nullSRV);
        d3d->PSSetShaderResources(14, 1, &nullSRV);
        if (painted) {
            ID3D11Buffer* none = nullptr;
            const UINT zero = 0;
            d3d->IASetVertexBuffers(3, 1, &none, &zero, &zero);
        }
        return true;
    };

    // Every surface, the kept ones then the list's; `prepass`: depth only.
    const auto drawSurfaces = [&](bool prepass) {
    // The kept surfaces at their instances, after the ground and before the
    // list's own surface (Metal's RenderMeshPass): each range one instanced draw.
    if (!kept.empty()) {
        ID3D11Buffer* instanceBuffer = P.instances.Get();
        const UINT instanceStride = kMeshInstanceFloats * sizeof(float);
        const UINT zeroOffset = 0;
        d3d->IASetVertexBuffers(2, 1, &instanceBuffer, &instanceStride, &zeroOffset);
        for (const KeptDraw& k : kept) {
            const bool tex = k.surface->uvs != nullptr;
            ID3D11Buffer* vbs[2] = { k.surface->corners.Get(), k.surface->uvs.Get() };
            const UINT strides[2] = { 8 * sizeof(float), 2 * sizeof(float) };
            const UINT offsets[2] = { 0, 0 };
            d3d->IASetVertexBuffers(0, tex ? 2 : 1, vbs, strides, offsets);
            d3d->IASetIndexBuffer(k.surface->triangles.Get(), DXGI_FORMAT_R32_UINT, 0);
            MeshSlotSpec plainOf;
            if (!drawSlots(k.surface->indexCount, k.surface->ranges, k.slots ? k.slots : &plainOf, k.slotCount, k.pictures, k.glows,
                           drawsColors ? k.surface->colors.Get() : nullptr, true, k.count, k.first,
                           prepass))
                return false;
            if (tex) {
                ID3D11Buffer* none = nullptr;
                d3d->IASetVertexBuffers(1, 1, &none, &zeroOffset, &zeroOffset);
            }
        }
        ID3D11Buffer* none = nullptr;
        d3d->IASetVertexBuffers(2, 1, &none, &zeroOffset, &zeroOffset);
    }

    if (drawSurface) {
        ID3D11Buffer* vbs[2] = { vb.Get(), uvb.Get() };
        const UINT strides[2] = { 8 * sizeof(float), 2 * sizeof(float) };
        const UINT offsets[2] = { 0, 0 };
        d3d->IASetVertexBuffers(0, textured ? 2 : 1, vbs, strides, offsets);
        d3d->IASetIndexBuffer(ib.Get(), DXGI_FORMAT_R32_UINT, 0);
        if (!drawSlots(list.triangles.size(), list.ranges, slots, slotCount, slotSRVs, slotGlows, colorb.Get(), false, 1, 0, prepass)) return false;
        if (textured) {
            ID3D11Buffer* none = nullptr;
            const UINT zero = 0;
            d3d->IASetVertexBuffers(1, 1, &none, &zero, &zero);
        }
    }
    return true;
    };
    // X-ray: the surfaces' depth first, so each pixel shows the body's
    // nearest layer (tested, not written, as before), then the far plane
    // again, so every line and join still shows, the hidden ones too.
    if (spec.xray && !drawSurfaces(true)) return fail();
    if (!drawSurfaces(false)) return fail();
    if (spec.xray) {
        d3d->IASetInputLayout(nullptr);
        d3d->VSSetShader(P.depthFarVS.Get(), nullptr, 0);
        d3d->PSSetShader(nullptr, nullptr, 0);
        d3d->OMSetDepthStencilState(P.farDepth.Get(), 0);
        d3d->OMSetBlendState(P.noColor.Get(), blendFactor, 0xffffffff);
        d3d->RSSetState(P.cullNone.Get());
        d3d->Draw(3, 0);
    }
    ID3D11Buffer* noCB = nullptr;
    d3d->PSSetConstantBuffers(2, 1, &noCB);
    d3d->RSSetState(P.cullNone.Get());
    // The glow sprites into their own target, tested against the surfaces'
    // depth, writing none (Metal's sprite pass); the resolve lays them over.
    if (glowing && !P.spriteNoise) {
        // The built-in noise and the white texel, once (Metal makes them at
        // the same point).
        const std::vector<uint8_t> noise = MeshSpriteNoise();
        const uint8_t white[4] = { 255, 255, 255, 255 };
        const auto make = [&](const uint8_t* bytes, UINT size, ComPtr<ID3D11ShaderResourceView>& out) {
            D3D11_TEXTURE2D_DESC td = {};
            td.Width = td.Height = size;
            td.MipLevels = td.ArraySize = 1;
            td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
            td.SampleDesc.Count = 1;
            td.Usage = D3D11_USAGE_IMMUTABLE;
            td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
            D3D11_SUBRESOURCE_DATA init = { bytes, size * 4, 0 };
            ComPtr<ID3D11Texture2D> tex;
            if (SUCCEEDED(device->CreateTexture2D(&td, &init, tex.GetAddressOf())))
                device->CreateShaderResourceView(tex.Get(), nullptr, out.GetAddressOf());
        };
        make(noise.data(), kMeshSpriteNoiseSize, P.spriteNoise);
        make(white, 1, P.spriteWhite);
        D3D11_SAMPLER_DESC sd = {};
        sd.Filter = D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT;
        sd.AddressU = sd.AddressV = sd.AddressW = D3D11_TEXTURE_ADDRESS_WRAP;
        sd.ComparisonFunc = D3D11_COMPARISON_NEVER;
        sd.MaxLOD = 0.0f;
        device->CreateSamplerState(&sd, P.spriteWrap.GetAddressOf());
        sd.AddressU = sd.AddressV = sd.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
        device->CreateSamplerState(&sd, P.spriteClamp.GetAddressOf());
    }
    if (glowing) {
        ComPtr<ID3D11Buffer> sb = MakeImmutableBuffer(device, spec.sprites, size_t(spec.spriteCount) * sizeof(MeshSprite), D3D11_BIND_VERTEX_BUFFER);
        bool flames = false;
        for (uint32_t i = 0; i < spec.spriteCount && !flames; ++i) flames = int(spec.sprites[i].texture) == kMeshSpriteFlame;
        if (flames && !P.spriteFlame) {
            const std::vector<uint8_t> sheet = MeshSpriteFlame();
            D3D11_TEXTURE2D_DESC td = {};
            td.Width = kMeshSpriteFlameWidth;
            td.Height = kMeshSpriteFlameHeight;
            td.MipLevels = td.ArraySize = 1;
            td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
            td.SampleDesc.Count = 1;
            td.Usage = D3D11_USAGE_IMMUTABLE;
            td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
            D3D11_SUBRESOURCE_DATA init = { sheet.data(), kMeshSpriteFlameWidth * 4, 0 };
            ComPtr<ID3D11Texture2D> tex;
            if (SUCCEEDED(device->CreateTexture2D(&td, &init, tex.GetAddressOf())))
                device->CreateShaderResourceView(tex.Get(), nullptr, P.spriteFlame.GetAddressOf());
        }
        // The pictures: the noise at t4, the pass's sprite textures at t5 to
        // t12 (white where there is none or it cannot be read), the flame
        // sheet at t13; each slot's frames at b3.
        ComPtr<ID3D11ShaderResourceView> pictureSRVs[kMeshMaxSpriteTextures];
        ID3D11ShaderResourceView* spriteSRVs[2 + kMeshMaxSpriteTextures] = { P.spriteNoise.Get() };
        for (int k = 0; k < kMeshMaxSpriteTextures; ++k) {
            if (spec.spriteTextures[k]) pictureSRVs[k] = readable(spec.spriteTextures[k]);
            spriteSRVs[k + 1] = pictureSRVs[k] ? pictureSRVs[k].Get() : P.spriteWhite.Get();
        }
        spriteSRVs[kMeshSpriteFlame] = flames && P.spriteFlame ? P.spriteFlame.Get() : P.spriteWhite.Get();
        MeshSpriteSheet sheets[kMeshSpriteFlame + 1];
        for (int k = 0; k < kMeshMaxSpriteTextures; ++k) sheets[k + 1] = spec.spriteSheets[k];
        sheets[kMeshSpriteFlame] = { float(kMeshSpriteFlameColumns), float(kMeshSpriteFlameRows), float(kMeshSpriteFlameFrames), 0 };
        ComPtr<ID3D11Buffer> sheetCB = MakeImmutableBuffer(device, sheets, sizeof sheets, D3D11_BIND_CONSTANT_BUFFER);
        ID3D11SamplerState* spriteSamplers[2] = { P.spriteWrap.Get(), P.spriteClamp.Get() };
        ID3D11RenderTargetView* glowRTV = P.glowRTV.Get();
        const float none[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
        d3d->ClearRenderTargetView(glowRTV, none);
        d3d->OMSetRenderTargets(1, &glowRTV, depthDSV);
        if (sb) {
            d3d->OMSetDepthStencilState(P.overlayDepth.Get(), 0);
            d3d->OMSetBlendState(P.premulOver.Get(), blendFactor, 0xffffffff);
            d3d->IASetInputLayout(P.spriteLayout.Get());
            ID3D11Buffer* sbs = sb.Get();
            const UINT stride = sizeof(MeshSprite);
            const UINT offset = 0;
            d3d->IASetVertexBuffers(0, 1, &sbs, &stride, &offset);
            d3d->VSSetShader(P.spriteVS.Get(), nullptr, 0);
            d3d->VSSetConstantBuffers(0, 1, &cb);
            d3d->PSSetShader(P.spritePS.Get(), nullptr, 0);
            d3d->PSSetShaderResources(4, 2 + kMeshMaxSpriteTextures, spriteSRVs);
            ID3D11Buffer* scb = sheetCB.Get();
            d3d->PSSetConstantBuffers(3, 1, &scb);
            d3d->PSSetSamplers(1, 2, spriteSamplers);
            d3d->DrawInstanced(6, spec.spriteCount, 0, 0);
            ID3D11ShaderResourceView* noSRVs[2 + kMeshMaxSpriteTextures] = {};
            d3d->PSSetShaderResources(4, 2 + kMeshMaxSpriteTextures, noSRVs);
            ID3D11Buffer* noSheets = nullptr;
            d3d->PSSetConstantBuffers(3, 1, &noSheets);
        }
        d3d->OMSetRenderTargets(1, &targetRTV, depthDSV);
    }
    if (drawLines) {
        d3d->OMSetDepthStencilState(P.overlayDepth.Get(), 0);
        d3d->OMSetBlendState(P.premulOver.Get(), blendFactor, 0xffffffff);
        d3d->IASetInputLayout(P.lineLayout.Get());
        ID3D11Buffer* lbs = lb.Get();
        const UINT stride = 8 * sizeof(float);
        const UINT offset = 0;
        d3d->IASetVertexBuffers(0, 1, &lbs, &stride, &offset);
        d3d->VSSetShader(P.lineVS.Get(), nullptr, 0);
        d3d->VSSetConstantBuffers(0, 1, &cb);
        d3d->PSSetShader(P.linePS.Get(), nullptr, 0);
        d3d->PSSetConstantBuffers(0, 1, &cb);
        d3d->DrawInstanced(6, lineCount, 0, 0);
    }
    if (drawJoins) {
        // The joins over the same colour target with no depth target: each
        // reads the surface depth at its centre (meshJoinVS), so the depth
        // view leaves the output merger before its shader view is bound.
        d3d->OMSetRenderTargets(1, &targetRTV, nullptr);
        d3d->OMSetDepthStencilState(P.noDepth.Get(), 0);
        d3d->OMSetBlendState(P.premulOver.Get(), blendFactor, 0xffffffff);
        ID3D11ShaderResourceView* depthSRV = P.depthSRV.Get();
        d3d->VSSetShaderResources(1, 1, &depthSRV);
        d3d->IASetInputLayout(P.joinLayout.Get());
        ID3D11Buffer* jbs = jb.Get();
        const UINT stride = 4 * sizeof(float);
        const UINT offset = 0;
        d3d->IASetVertexBuffers(0, 1, &jbs, &stride, &offset);
        d3d->VSSetShader(P.joinVS.Get(), nullptr, 0);
        d3d->VSSetConstantBuffers(0, 1, &cb);
        d3d->PSSetShader(P.joinPS.Get(), nullptr, 0);
        d3d->PSSetConstantBuffers(0, 1, &cb);
        d3d->DrawInstanced(6, joinCount, 0, 0);
        d3d->VSSetShaderResources(1, 1, &nullSRV);
    }

    if (resolve) {
        // The box filter into the output (the glow laid over first): the big
        // and glow targets leave the output merger before they are bound as
        // shader resources.
        const MeshResolveParams rp = { static_cast<uint32_t>(factor), glowing ? 1u : 0u, { 0, 0 } };
        ID3D11RenderTargetView* outRTV = outputRTV.Get();
        d3d->OMSetRenderTargets(1, &outRTV, nullptr);
        if (WriteConstantBuffer(d3d.get(), P.resolveUniforms.Get(), &rp, sizeof rp)) {
            D3D11_VIEWPORT ovp = {};
            ovp.Width = static_cast<float>(spec.width);
            ovp.Height = static_cast<float>(spec.height);
            ovp.MaxDepth = 1.0f;
            d3d->RSSetViewports(1, &ovp);
            d3d->OMSetDepthStencilState(nullptr, 0);
            d3d->OMSetBlendState(nullptr, blendFactor, 0xffffffff);
            d3d->IASetInputLayout(nullptr);
            d3d->VSSetShader(P.resolveVS.Get(), nullptr, 0);
            d3d->PSSetShader(P.resolvePS.Get(), nullptr, 0);
            ID3D11Buffer* rcb = P.resolveUniforms.Get();
            d3d->PSSetConstantBuffers(1, 1, &rcb);
            ID3D11ShaderResourceView* srv = P.bigSRV.Get();
            d3d->PSSetShaderResources(0, 1, &srv);
            ID3D11ShaderResourceView* glowSRV = glowing ? P.glowSRV.Get() : nullptr;
            d3d->PSSetShaderResources(3, 1, &glowSRV);
            d3d->Draw(3, 0);
            d3d->PSSetShaderResources(0, 1, &nullSRV);
            d3d->PSSetShaderResources(3, 1, &nullSRV);
        } else {
            d3d->OMSetRenderTargets(0, nullptr, nullptr);
            return fail();
        }
    }

    // Leave nothing of this pass bound: the targets, the depth state (no
    // other raw D3D11 path in the renderer sets one), the culling state, the
    // per-call buffers.
    d3d->OMSetRenderTargets(0, nullptr, nullptr);
    d3d->OMSetDepthStencilState(nullptr, 0);
    d3d->OMSetBlendState(nullptr, blendFactor, 0xffffffff);
    d3d->RSSetState(nullptr);
    ID3D11Buffer* nullBuffer = nullptr;
    const UINT zero = 0;
    d3d->IASetVertexBuffers(0, 1, &nullBuffer, &zero, &zero);
    d3d->IASetIndexBuffer(nullptr, DXGI_FORMAT_R32_UINT, 0);
    d3d->IASetInputLayout(nullptr);
    // A large pass moves the one trim on (ServiceDeadline): no frame may run
    // after it, since an idle session renders none (#1279).
    if (large) P.largeTrimAt = std::chrono::steady_clock::now() + kMeshTargetLargeHold;
    // Same immediate context as D2D and every compute op: anything that
    // reads the texture later is ordered after this. A reused bitmap goes back
    // as itself (no new reference), a new one +1.
    return static_cast<void*>(output);
}

}  // namespace magerie
