// WindowsVideoGpu.cpp - the GPU compositor (#1052). Each lane's held frame
// becomes a texture on the video decode device (a DXVA surface copied on the
// GPU, a software frame uploaded) and one draw per lane composites it with
// BlitClipTransform's math. The decode device is MF's own, never the
// renderer's: the decode thread still touches no renderer state (#308). Live
// filters and transitions get and give frames both devices share (#1052 c).

#include "platform/windows/WindowsVideoGpu.h"
#include "platform/windows/WindowsVideoShare.h"
#include <d3dcompiler.h>

namespace magerie {
namespace winvideo {

struct GpuFrame {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11Texture2D> tex;
    ComPtr<ID3D11ShaderResourceView> srv;
    int w = 0, h = 0;
    DXGI_FORMAT format = DXGI_FORMAT_UNKNOWN;
    bool flipY = false;          // bottom-up software rows
    uint64_t serial = ~0ull;     // the cursor's heldSerial it holds
};

namespace {

// BlitClipTransform per output pixel: inverse-map through the user transform
// and fit, edge-coverage AA over one footprint, 4-tap supersample past 1.25,
// Rec.601 matte luma; the blend state does the premultiplied "over". A
// premultiplied lane (a live-filtered frame) keeps its own alpha.
const char kShader[] = R"(
Texture2D colorTex : register(t0);
Texture2D matteTex : register(t1);
SamplerState linearClamp : register(s0);
cbuffer Lane : register(b0) {
    float4 colorU; float4 colorV;   // rotation-baked index -> uv: uv.x = dot(colorU.xy, p) + colorU.z
    float4 matteU; float4 matteV;
    float2 fitScale; float2 fitOrigin;
    float2 center; float2 offCenter;
    float2 rotCosSin; float2 footprint;
    float2 frame; float2 matteScale;
    float userScale; float alpha; float supersample; float hasMatte;
    float premul; float3 lanePad;
};
float4 VS(uint id : SV_VertexID) : SV_Position {
    float2 p = float2((id << 1) & 2, id & 2);
    return float4(p * float2(2, -2) + float2(-1, 1), 0, 1);
}
float4 Color(float2 p) {
    return colorTex.SampleLevel(linearClamp, float2(dot(colorU.xy, p) + colorU.z, dot(colorV.xy, p) + colorV.z), 0);
}
float Luma(float2 p) {
    float2 m = p * matteScale;
    float3 c = matteTex.SampleLevel(linearClamp, float2(dot(matteU.xy, m) + matteU.z, dot(matteV.xy, m) + matteV.z), 0).rgb;
    return dot(c, float3(0.299, 0.587, 0.114));
}
float4 PS(float4 pos : SV_Position) : SV_Target {
    float2 rel = pos.xy - 0.5 - offCenter;
    float2 ur = float2(rotCosSin.x * rel.x + rotCosSin.y * rel.y, -rotCosSin.y * rel.x + rotCosSin.x * rel.y);
    float2 p = ((ur / userScale + center) - fitOrigin) / fitScale;
    if (any(p < -footprint) || any(p >= frame + footprint)) discard;
    float2 cov = smoothstep(-footprint, 0, p) * (1 - smoothstep(frame - footprint, frame, p));
    float4 col;
    float luma = 1;
    if (supersample > 0.5) {
        float2 a = footprint * 0.125, b = float2(-a.x, a.y);
        col = 0.25 * (Color(p + a) + Color(p - a) + Color(p + b) + Color(p - b));
        if (hasMatte > 0.5) luma = 0.25 * (Luma(p + a) + Luma(p - a) + Luma(p + b) + Luma(p - b));
    } else {
        col = Color(p);
        if (hasMatte > 0.5) luma = Luma(p);
    }
    float a = alpha * cov.x * cov.y * luma;
    if (a <= 0) discard;
    return premul > 0.5 ? col * a : float4(col.rgb, a);
}
// Texel for texel: a filter's source (opaque, top-down) or a served transition.
cbuffer Copy : register(b1) { float flipRows; float opaque; float2 copyPad; };
float4 PSCopy(float4 pos : SV_Position) : SV_Target {
    uint w, h;
    colorTex.GetDimensions(w, h);
    int2 p = int2(pos.xy);
    if (flipRows > 0.5) p.y = int(h) - 1 - p.y;
    float4 c = colorTex.Load(int3(p, 0));
    return opaque > 0.5 ? float4(c.rgb, 1) : c;
}
)";

struct LaneConstants {
    float colorU[4], colorV[4];
    float matteU[4], matteV[4];
    float fitScale[2], fitOrigin[2];
    float center[2], offCenter[2];
    float rotCosSin[2], footprint[2];
    float frame[2], matteScale[2];
    float userScale, alpha, supersample, hasMatte;
    float premul, lanePad[3];
};
static_assert(sizeof(LaneConstants) % 16 == 0, "cbuffer rows are 16 bytes");

// Compiled once per process (leaked: static COM doctrine).
ID3DBlob* CompiledStage(const char* entry, const char* target) {
    ID3DBlob* blob = nullptr;
    ComPtr<ID3DBlob> errors;
    if (FAILED(D3DCompile(kShader, sizeof(kShader) - 1, "WindowsVideoGpu", nullptr, nullptr, entry, target,
                          D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, &blob, &errors))) {
        fprintf(stderr, "[video] GPU compositor %s failed to compile: %s\n", entry,
                errors ? (const char*)errors->GetBufferPointer() : "?");
        return nullptr;
    }
    return blob;
}
ID3DBlob* VertexBlob() { static ID3DBlob* b = CompiledStage("VS", "vs_4_0"); return b; }
ID3DBlob* PixelBlob() { static ID3DBlob* b = CompiledStage("PS", "ps_4_0"); return b; }
ID3DBlob* CopyBlob() { static ID3DBlob* b = CompiledStage("PSCopy", "ps_4_0"); return b; }

// Rotation-baked index (px, py) to uv on a w x h texture holding the frame
// unrotated (Rotate4's inverse): uv = (A p + b + 0.5) / size.
void IndexToUv(int rotation, bool flipY, int w, int h, float u[4], float v[4]) {
    double a00 = 1, a01 = 0, b0 = 0, a10 = 0, a11 = 1, b1 = 0;
    if (rotation == 90)       { a00 = 0;  a01 = 1;  b0 = 0;     a10 = -1; a11 = 0;  b1 = h - 1; }
    else if (rotation == 180) { a00 = -1; a01 = 0;  b0 = w - 1; a10 = 0;  a11 = -1; b1 = h - 1; }
    else if (rotation == 270) { a00 = 0;  a01 = -1; b0 = w - 1; a10 = 1;  a11 = 0;  b1 = 0; }
    if (flipY) { a10 = -a10; a11 = -a11; b1 = h - 1 - b1; }
    u[0] = (float)(a00 / w); u[1] = (float)(a01 / w); u[2] = (float)((b0 + 0.5) / w); u[3] = 0;
    v[0] = (float)(a10 / h); v[1] = (float)(a11 / h); v[2] = (float)((b1 + 0.5) / h); v[3] = 0;
}

bool EnsureFrameTexture(GpuFrame& g, ID3D11Device* dev, int w, int h, DXGI_FORMAT format) {
    if (g.tex && g.w == w && g.h == h && g.format == format) return true;
    g.tex.Reset();
    g.srv.Reset();
    D3D11_TEXTURE2D_DESC d = {};
    d.Width = (UINT)w;
    d.Height = (UINT)h;
    d.MipLevels = 1;
    d.ArraySize = 1;
    d.Format = format;
    d.SampleDesc.Count = 1;
    d.Usage = D3D11_USAGE_DEFAULT;
    d.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    if (FAILED(dev->CreateTexture2D(&d, nullptr, &g.tex)) ||
        FAILED(dev->CreateShaderResourceView(g.tex.Get(), nullptr, &g.srv))) {
        g.tex.Reset();
        g.srv.Reset();
        return false;
    }
    g.w = w;
    g.h = h;
    g.format = format;
    return true;
}

// The decoder's own surface when it is a BGRA texture on `dev`.
ComPtr<ID3D11Texture2D> DecoderSurface(IMFSample* sample, ID3D11Device* dev, UINT& sub) {
    ComPtr<IMFMediaBuffer> buffer;
    ComPtr<IMFDXGIBuffer> dxgi;
    ComPtr<ID3D11Texture2D> tex;
    if (FAILED(sample->GetBufferByIndex(0, &buffer)) || FAILED(buffer.As(&dxgi)) ||
        FAILED(dxgi->GetResource(IID_PPV_ARGS(&tex))) || FAILED(dxgi->GetSubresourceIndex(&sub))) return nullptr;
    ComPtr<ID3D11Device> owner;
    tex->GetDevice(&owner);
    D3D11_TEXTURE2D_DESC d;
    tex->GetDesc(&d);
    const bool bgra = d.Format == DXGI_FORMAT_B8G8R8A8_UNORM || d.Format == DXGI_FORMAT_B8G8R8X8_UNORM;
    return owner.Get() == dev && bgra ? tex : nullptr;
}

// The cursor's held frame as a texture on `dev`, copied at most once per
// frame. A copy that fails keeps the last one.
GpuFrame* HeldTexture(DecodeCursor& c, ID3D11Device* dev, ID3D11DeviceContext* ctx) {
    if (!c.hasHeld || !c.heldSample) return nullptr;
    if (!c.gpu || c.gpu->device.Get() != dev) {
        c.gpu = std::make_shared<GpuFrame>();
        c.gpu->device = dev;
    }
    GpuFrame& g = *c.gpu;
    int w = 0, h = 0;
    LONG stride = 0;
    if (g.serial != c.heldSerial && ReaderFrameGeometry(c.reader.Get(), w, h, stride)) {
        g.serial = c.heldSerial;
        c.copies++;
        UINT sub = 0;
        if (ComPtr<ID3D11Texture2D> surface = DecoderSurface(c.heldSample.Get(), dev, sub)) {
            D3D11_TEXTURE2D_DESC d;
            surface->GetDesc(&d);
            w = std::min(w, (int)d.Width);
            h = std::min(h, (int)d.Height);
            if (EnsureFrameTexture(g, dev, w, h, d.Format)) {
                const D3D11_BOX box = { 0, 0, 0, (UINT)w, (UINT)h, 1 };
                ctx->CopySubresourceRegion(g.tex.Get(), 0, 0, 0, 0, surface.Get(), sub, &box);
                g.flipY = false;
            }
        } else {
            ComPtr<IMFMediaBuffer> buffer;
            BYTE* data = nullptr;
            DWORD maxLen = 0, curLen = 0;
            const LONG absStride = std::labs(stride);
            if (SUCCEEDED(c.heldSample->ConvertToContiguousBuffer(&buffer)) && buffer &&
                SUCCEEDED(buffer->Lock(&data, &maxLen, &curLen)) && data) {
                if ((DWORD)(absStride * h) <= curLen && absStride >= (LONG)w * 4 &&
                    EnsureFrameTexture(g, dev, w, h, DXGI_FORMAT_B8G8R8A8_UNORM)) {
                    ctx->UpdateSubresource(g.tex.Get(), 0, nullptr, data, (UINT)absStride, 0);
                    g.flipY = stride < 0;
                }
                buffer->Unlock();
            }
        }
    }
    return g.srv ? &g : nullptr;
}

struct Lane {
    int track;
    ClipDecoder* clip;
    CursorTotals before;
    LiveFrame live;        // a served filter's frame, or a served transition's answer
    bool over = false;     // `live` is the transition's, drawn over at this lane
    bool skip = false;     // inside a served transition
    bool reading = false;  // the video end's read turn of `live`, taken
};

}  // namespace

bool GpuDrawable(const std::vector<ClipDecoder>& decoders) {
    return !HasLiveClips(decoders) || ShareRenderer() != nullptr;
}

struct GpuCompositor::Impl {
    ComPtr<ID3D11Device> dev;
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<ID3D11Multithread> mt;
    ComPtr<ID3D11VertexShader> vs;
    ComPtr<ID3D11PixelShader> ps, psCopy;
    ComPtr<ID3D11Buffer> constants, copyConstants;
    ComPtr<ID3D11SamplerState> sampler;
    ComPtr<ID3D11BlendState> blend, over;   // straight colour x lane alpha; premultiplied
    ComPtr<ID3D11RasterizerState> raster;
    std::shared_ptr<FramePool> pool;
    std::vector<GpuFrame> uploads;   // answers that came back as bytes, by lane
    ComPtr<ID3D11Texture2D> target, staging;
    ComPtr<ID3D11RenderTargetView> rtv;
    std::vector<std::pair<ComPtr<ID3D11Texture2D>, ComPtr<ID3D11RenderTargetView>>> callerRtvs;  // export's slots
    int w = 0, h = 0;             // target's
    int rasterW = 0, rasterH = 0; // this composite's
    // Lane GPU times, read a composite or more later so no composite waits
    // for the GPU just to time itself: a ring of three in flight.
    struct Timing {
        ComPtr<ID3D11Query> disjoint;
        std::vector<ComPtr<ID3D11Query>> stamps;   // one before the lanes, one after each
        std::vector<int> tracks;                    // pending while not empty
    };
    Timing timings[3];
    int timingNext = 0;
    bool ready = false;

    bool Init(const ComPtr<ID3D11Device>& d) {
        dev = d;
        dev->GetImmediateContext(&ctx);
        ID3DBlob* vsb = VertexBlob();
        ID3DBlob* psb = PixelBlob();
        ID3DBlob* cpb = CopyBlob();
        if (!ctx || FAILED(ctx.As(&mt)) || !vsb || !psb || !cpb) return false;
        if (FAILED(dev->CreateVertexShader(vsb->GetBufferPointer(), vsb->GetBufferSize(), nullptr, &vs)) ||
            FAILED(dev->CreatePixelShader(psb->GetBufferPointer(), psb->GetBufferSize(), nullptr, &ps)) ||
            FAILED(dev->CreatePixelShader(cpb->GetBufferPointer(), cpb->GetBufferSize(), nullptr, &psCopy))) return false;
        D3D11_BUFFER_DESC cb = {};
        cb.ByteWidth = sizeof(LaneConstants);
        cb.Usage = D3D11_USAGE_DYNAMIC;
        cb.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
        cb.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
        D3D11_SAMPLER_DESC sd = {};
        sd.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
        sd.AddressU = sd.AddressV = sd.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
        sd.MaxLOD = D3D11_FLOAT32_MAX;
        D3D11_BLEND_DESC bd = {};
        auto& rt = bd.RenderTarget[0];
        rt.BlendEnable = TRUE;
        rt.SrcBlend = D3D11_BLEND_SRC_ALPHA;
        rt.DestBlend = D3D11_BLEND_INV_SRC_ALPHA;
        rt.BlendOp = D3D11_BLEND_OP_ADD;
        rt.SrcBlendAlpha = D3D11_BLEND_ONE;
        rt.DestBlendAlpha = D3D11_BLEND_INV_SRC_ALPHA;
        rt.BlendOpAlpha = D3D11_BLEND_OP_ADD;
        rt.RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
        D3D11_RASTERIZER_DESC rd = {};
        rd.FillMode = D3D11_FILL_SOLID;
        rd.CullMode = D3D11_CULL_NONE;
        rd.DepthClipEnable = TRUE;
        if (FAILED(dev->CreateBuffer(&cb, nullptr, &constants)) || FAILED(dev->CreateSamplerState(&sd, &sampler)) ||
            FAILED(dev->CreateBlendState(&bd, &blend)) || FAILED(dev->CreateRasterizerState(&rd, &raster))) return false;
        cb.ByteWidth = 16;
        rt.SrcBlend = D3D11_BLEND_ONE;
        return SUCCEEDED(dev->CreateBuffer(&cb, nullptr, &copyConstants)) && SUCCEEDED(dev->CreateBlendState(&bd, &over));
    }

    // Full-screen draws into `into` (vw x vh) with `pixel` and `blendState`.
    void Bind(ID3D11RenderTargetView* into, int vw, int vh, ID3D11PixelShader* pixel, ID3D11BlendState* blendState) {
        const D3D11_VIEWPORT vp = { 0, 0, (float)vw, (float)vh, 0, 1 };
        ID3D11Buffer* cbs[2] = { constants.Get(), copyConstants.Get() };
        ctx->IASetInputLayout(nullptr);
        ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ctx->VSSetShader(vs.Get(), nullptr, 0);
        ctx->GSSetShader(nullptr, nullptr, 0);
        ctx->HSSetShader(nullptr, nullptr, 0);
        ctx->DSSetShader(nullptr, nullptr, 0);
        ctx->PSSetShader(pixel, nullptr, 0);
        ctx->PSSetConstantBuffers(0, 2, cbs);
        ctx->PSSetSamplers(0, 1, sampler.GetAddressOf());
        ctx->RSSetState(raster.Get());
        ctx->RSSetViewports(1, &vp);
        ctx->OMSetBlendState(blendState, nullptr, 0xffffffff);
        ctx->OMSetDepthStencilState(nullptr, 0);
        ctx->OMSetRenderTargets(1, &into, nullptr);
    }

    void Unbind() {
        ID3D11ShaderResourceView* none[2] = {};
        ctx->PSSetShaderResources(0, 2, none);
        ctx->OMSetRenderTargets(0, nullptr, nullptr);
    }

    // `src` texel for texel through the bound target and PSCopy.
    void Copy(const GpuFrame& src, bool opaque) {
        const float k[4] = { src.flipY ? 1.0f : 0.0f, opaque ? 1.0f : 0.0f, 0, 0 };
        D3D11_MAPPED_SUBRESOURCE m;
        if (FAILED(ctx->Map(copyConstants.Get(), 0, D3D11_MAP_WRITE_DISCARD, 0, &m))) return;
        std::memcpy(m.pData, k, sizeof k);
        ctx->Unmap(copyConstants.Get(), 0);
        ID3D11ShaderResourceView* srv = src.srv.Get();
        ctx->PSSetShaderResources(0, 1, &srv);
        ctx->Draw(3, 0);
    }

    bool EnsurePool() {
        ComPtr<ID3D11Device> renderer = ShareRenderer();
        if (!pool || pool->Device(Side::Video) != dev.Get() || pool->Device(Side::Renderer) != renderer.Get())
            pool = FramePool::Create(dev, renderer);
        return pool != nullptr;
    }

    ID3D11RenderTargetView* Rtv(SharedFrame& f) {
        if (!f.videoRtv) dev->CreateRenderTargetView(f.tex[(int)Side::Video].Get(), nullptr, &f.videoRtv);
        return f.videoRtv.Get();
    }

    // The video end of a shared frame, as the shaders sample it.
    GpuFrame View(SharedFrame& f) {
        if (!f.videoSrv) dev->CreateShaderResourceView(f.tex[(int)Side::Video].Get(), nullptr, &f.videoSrv);
        GpuFrame g;
        g.device = dev;
        g.tex = f.tex[(int)Side::Video];
        g.srv = f.videoSrv;
        g.w = f.w;
        g.h = f.h;
        g.format = f.format;
        return g;
    }

    GpuFrame* Upload(size_t lane, const BgraFrame& f) {
        if (uploads.size() <= lane) uploads.resize(lane + 1);
        GpuFrame& g = uploads[lane];
        if (!EnsureFrameTexture(g, dev.Get(), f.w, f.h, DXGI_FORMAT_B8G8R8A8_UNORM)) return nullptr;
        ctx->UpdateSubresource(g.tex.Get(), 0, nullptr, f.bgra.data(), (UINT)f.w * 4, 0);
        g.flipY = false;
        return &g;
    }

    // Draws into a fresh shared frame, then hands it to the renderer to read.
    template <typename F>
    std::shared_ptr<SharedFrame> Shared(int fw, int fh, F&& draw) {
        mt->Enter();
        std::shared_ptr<SharedFrame> f = pool->Take(fw, fh, DXGI_FORMAT_B8G8R8A8_UNORM, Side::Video);
        ID3D11RenderTargetView* out = f ? Rtv(*f) : nullptr;
        const bool drew = out && draw(out);
        Unbind();
        if (f) {
            f->Release(Side::Video, true);
            ctx->Flush();
        }
        mt->Leave();
        return drew ? f : nullptr;
    }

    // The cursor's held frame, opaque and top-down: a filter's source.
    std::shared_ptr<SharedFrame> Source(DecodeCursor& cur) {
        mt->Enter();
        GpuFrame* held = HeldTexture(cur, dev.Get(), ctx.Get());
        const int fw = held ? held->w : 0, fh = held ? held->h : 0;
        mt->Leave();
        if (!held) return nullptr;
        return Shared(fw, fh, [&](ID3D11RenderTargetView* out) {
            Bind(out, fw, fh, psCopy.Get(), nullptr);
            Copy(*held, true);
            return true;
        });
    }

    // `d` alone at full alpha on a transparent raster: a transition's source.
    std::shared_ptr<SharedFrame> Conformed(ClipDecoder& d, double t) {
        return Shared(rasterW, rasterH, [&](ID3D11RenderTargetView* out) {
            const float clear[4] = { 0, 0, 0, 0 };
            ctx->ClearRenderTargetView(out, clear);
            Bind(out, rasterW, rasterH, ps.Get(), blend.Get());
            Draw(d, t, nullptr, true);
            return true;
        });
    }

    // The live frames this composite draws, asked before the draws so the
    // device lock is never held across a wait on the main thread. Transitions
    // first, then filters, as CompositeTracksAt asks. False: the clips need
    // live frames and this compositor has no way to ask for them.
    bool Serve(std::vector<Lane>& lanes, std::vector<ClipDecoder>& decoders, double t,
               LiveServe* live, ComposeCost* cost) {
        if (!HasLiveClips(decoders)) return true;
        if (!live || !EnsurePool()) return false;
        std::vector<std::pair<int, LiveFrame>> overByTail;
        std::vector<int> replaced;
        for (ClipDecoder& d : decoders) {
            ClipDecoder* incoming = TransitionIncoming(decoders, d, t);
            if (!incoming) continue;
            LiveAsk ask = TransitionAsk(d, t, rasterW, rasterH);
            if (!LiveDue(*live, ask, t)) continue;
            DecodeClipAt(d, d.spec.sourceIn + (t - d.spec.timelineStart) * d.spec.speed);
            DecodeClipAt(*incoming, incoming->spec.sourceIn + (t - incoming->spec.timelineStart) * incoming->spec.speed);
            if (!d.cursor->hasHeld || !incoming->cursor->hasHeld) continue;
            ask.src[0].shared = Conformed(d, t);
            ask.src[1].shared = Conformed(*incoming, t);
            if (!ask.src[0].shared || !ask.src[1].shared) continue;
            ask.pool = pool;
            LiveFrame served;
            if (ServeLive(*live, std::move(ask), t, served, cost)) {
                overByTail.push_back({ d.spec.clipId, std::move(served) });
                replaced.push_back(incoming->spec.clipId);
            }
        }
        for (Lane& l : lanes) {
            const ClipSpec& c = l.clip->spec;
            if (std::find(replaced.begin(), replaced.end(), c.clipId) != replaced.end()) {
                l.skip = true;
                continue;
            }
            auto tail = std::find_if(overByTail.begin(), overByTail.end(), [&](const auto& p) { return p.first == c.clipId; });
            if (tail != overByTail.end()) {
                l.live = std::move(tail->second);
                l.over = true;
                continue;
            }
            LiveAsk ask;
            ask.ref = c.liveFilter;
            if (c.liveFilter.empty() || !LiveDue(*live, ask, t)) continue;
            ask.src[0].shared = Source(*l.clip->cursor);
            if (!ask.src[0].shared) continue;
            ask.w = ask.src[0].shared->w;
            ask.h = ask.src[0].shared->h;
            ask.time = (t - c.timelineStart) * c.speed + c.sourceIn;
            ask.pool = pool;
            ServeLive(*live, std::move(ask), t, l.live, cost);   // a miss leaves it empty: unfiltered
        }
        return true;
    }

    // One lane of the bound composite. Inside a served transition: nothing; a
    // served transition: its answer over; a served filter: its frame in the
    // clip's place.
    void DrawLane(Lane& l, size_t i, double t) {
        if (l.skip) return;
        GpuFrame view;
        const GpuFrame* answer = nullptr;
        if (l.live.shared && l.live.shared->Acquire(Side::Video, false, 100)) {
            l.reading = true;
            view = View(*l.live.shared);
            if (view.srv) answer = &view;
        } else if (!l.live.bytes.bgra.empty()) {
            answer = Upload(i, l.live.bytes);
        }
        if (!l.over || !answer) {
            Draw(*l.clip, t, answer);
            return;
        }
        if (answer->w != rasterW || answer->h != rasterH) return;   // as OverlayFrameOnto
        ctx->PSSetShader(psCopy.Get(), nullptr, 0);
        ctx->OMSetBlendState(over.Get(), nullptr, 0xffffffff);
        Copy(*answer, false);
        ctx->PSSetShader(ps.Get(), nullptr, 0);
        ctx->OMSetBlendState(blend.Get(), nullptr, 0xffffffff);
    }

    bool EnsureTarget(int rw, int rh) {
        if (target && w == rw && h == rh) return true;
        target.Reset();
        staging.Reset();
        rtv.Reset();
        D3D11_TEXTURE2D_DESC d = {};
        d.Width = (UINT)rw;
        d.Height = (UINT)rh;
        d.MipLevels = 1;
        d.ArraySize = 1;
        d.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
        d.SampleDesc.Count = 1;
        d.Usage = D3D11_USAGE_DEFAULT;
        d.BindFlags = D3D11_BIND_RENDER_TARGET;
        if (FAILED(dev->CreateTexture2D(&d, nullptr, &target)) ||
            FAILED(dev->CreateRenderTargetView(target.Get(), nullptr, &rtv))) return false;
        d.Usage = D3D11_USAGE_STAGING;
        d.BindFlags = 0;
        d.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        if (FAILED(dev->CreateTexture2D(&d, nullptr, &staging))) return false;
        w = rw;
        h = rh;
        return true;
    }

    // A view on the caller's texture, kept while it is one of the last few.
    ID3D11RenderTargetView* CallerRtv(ID3D11Texture2D* tex) {
        for (auto& [t, v] : callerRtvs)
            if (t.Get() == tex) return v.Get();
        ComPtr<ID3D11RenderTargetView> v;
        if (FAILED(dev->CreateRenderTargetView(tex, nullptr, &v))) return nullptr;
        if (callerRtvs.size() >= 8) callerRtvs.erase(callerRtvs.begin());
        callerRtvs.emplace_back(tex, v);
        return v.Get();
    }

    // 	m with queries for lanes lanes.
    bool Queries(Timing& tm, size_t lanes) {
        if (!tm.disjoint) {
            D3D11_QUERY_DESC qd = { D3D11_QUERY_TIMESTAMP_DISJOINT, 0 };
            if (FAILED(dev->CreateQuery(&qd, &tm.disjoint))) return false;
        }
        while (tm.stamps.size() <= lanes) {
            D3D11_QUERY_DESC qd = { D3D11_QUERY_TIMESTAMP, 0 };
            ComPtr<ID3D11Query> q;
            if (FAILED(dev->CreateQuery(&qd, &q))) return false;
            tm.stamps.push_back(q);
        }
        return true;
    }

    // Adds a finished timing's lane ms to cost, then frees it. False while
    // the GPU is still on it, unless wait: then it waits (counted).
    bool Collect(Timing& tm, ComposeCost& cost, bool wait) {
        if (tm.tracks.empty()) return true;
        D3D11_QUERY_DATA_TIMESTAMP_DISJOINT dj = {};
        HRESULT r = ctx->GetData(tm.disjoint.Get(), &dj, sizeof dj, D3D11_ASYNC_GETDATA_DONOTFLUSH);
        if (r == S_FALSE) {
            if (!wait) return false;
            cost.gpuWaits = 1;
            while ((r = ctx->GetData(tm.disjoint.Get(), &dj, sizeof dj, 0)) == S_FALSE) std::this_thread::yield();
        }
        if (r == S_OK && !dj.Disjoint && dj.Frequency) {
            UINT64 prev = 0;
            for (size_t i = 0; i <= tm.tracks.size(); i++) {
                UINT64 at = 0;
                if (ctx->GetData(tm.stamps[i].Get(), &at, sizeof at, D3D11_ASYNC_GETDATA_DONOTFLUSH) != S_OK) break;
                if (i > 0) AddLaneCost(cost, tm.tracks[i - 1], {}, {}, (double)(at - prev) * 1000.0 / (double)dj.Frequency);
                prev = at;
            }
        }
        tm.tracks.clear();
        return true;
    }

    // The slot this composite's lanes time into: the finished ones read
    // into cost first, and the oldest waited for only if it is still
    // running (the GPU three composites behind).
    Timing* NextTiming(ComposeCost& cost, size_t lanes) {
        for (Timing& tm : timings) Collect(tm, cost, false);
        Timing& tm = timings[timingNext];
        timingNext = (timingNext + 1) % 3;
        Collect(tm, cost, true);
        return Queries(tm, lanes) ? &tm : nullptr;
    }


    // BlitActiveClip's choices: keyed transform and opacity, or the static
    // ones with the fade ramps. `filtered` stands in for the held frame;
    // `conform` draws ConformClipFrameToRaster's way (full alpha, no matte).
    // False: nothing to draw.
    bool Draw(ClipDecoder& d, double t, const GpuFrame* filtered = nullptr, bool conform = false) {
        const ClipSpec& c = d.spec;
        double xf[4] = { c.tx, c.ty, c.scale, c.rotation };
        double alpha = 0;
        if (!c.transformKeys.empty()) {
            double kv[5];
            KeyedTransformAt(c, t, kv);
            for (int i = 0; i < 4; i++) xf[i] = kv[i];
            alpha = kv[4] * (c.opacity > 1e-9 ? ClipOpacityAt(c, t) / c.opacity : 0.0);
        } else {
            alpha = ClipOpacityAt(c, t);
        }
        if (conform) alpha = 1.0;
        if (alpha <= 0.0 || std::abs(xf[2]) < 1e-6) return false;
        DecodeCursor& cur = *d.cursor;
        const GpuFrame* color = filtered ? filtered : HeldTexture(cur, dev.Get(), ctx.Get());
        if (!color) return false;
        const GpuFrame* matte = cur.matte && !conform ? HeldTexture(*cur.matte, dev.Get(), ctx.Get()) : nullptr;

        const bool swap = cur.rotation == 90 || cur.rotation == 270;
        const double rw = swap ? color->h : color->w, rh = swap ? color->w : color->h;
        const double w = rasterW, h = rasterH;
        double sfx = 1.0, sfy = 1.0;
        const double fx = w / rw, fy = h / rh;
        if (c.fit == "fill")         sfx = sfy = std::max(fx, fy);
        else if (c.fit == "stretch") { sfx = fx; sfy = fy; }
        else if (c.fit == "source")  sfx = sfy = 1.0;
        else                         sfx = sfy = std::min(fx, fy);
        const double rad = xf[3] * 3.14159265358979 / 180.0;
        const double fpx = 1.0 / (sfx * std::abs(xf[2])), fpy = 1.0 / (sfy * std::abs(xf[2]));

        LaneConstants k = {};
        IndexToUv(cur.rotation, color->flipY, color->w, color->h, k.colorU, k.colorV);
        k.fitScale[0] = (float)sfx;                       k.fitScale[1] = (float)sfy;
        k.fitOrigin[0] = (float)((w - rw * sfx) / 2.0);   k.fitOrigin[1] = (float)((h - rh * sfy) / 2.0);
        k.center[0] = (float)(w / 2.0);                   k.center[1] = (float)(h / 2.0);
        k.offCenter[0] = (float)(w / 2.0 + xf[0] * w);    k.offCenter[1] = (float)(h / 2.0 + xf[1] * h);
        k.rotCosSin[0] = (float)std::cos(rad);            k.rotCosSin[1] = (float)std::sin(rad);
        k.footprint[0] = (float)fpx;                      k.footprint[1] = (float)fpy;
        k.frame[0] = (float)rw;                           k.frame[1] = (float)rh;
        k.userScale = (float)xf[2];
        k.alpha = (float)std::min(1.0, alpha);
        k.supersample = std::max(fpx, fpy) > 1.25 ? 1.0f : 0.0f;
        const bool premul = filtered && !conform;
        k.premul = premul ? 1.0f : 0.0f;
        if (matte) {
            const bool mswap = cur.matte->rotation == 90 || cur.matte->rotation == 270;
            const double mw = mswap ? matte->h : matte->w, mh = mswap ? matte->w : matte->h;
            IndexToUv(cur.matte->rotation, matte->flipY, matte->w, matte->h, k.matteU, k.matteV);
            k.matteScale[0] = (float)(mw / rw);
            k.matteScale[1] = (float)(mh / rh);
            k.hasMatte = 1.0f;
        }
        D3D11_MAPPED_SUBRESOURCE m;
        if (FAILED(ctx->Map(constants.Get(), 0, D3D11_MAP_WRITE_DISCARD, 0, &m))) return false;
        std::memcpy(m.pData, &k, sizeof k);
        ctx->Unmap(constants.Get(), 0);
        ID3D11ShaderResourceView* srvs[2] = { color->srv.Get(), matte ? matte->srv.Get() : color->srv.Get() };
        ctx->PSSetShaderResources(0, 2, srvs);
        ctx->OMSetBlendState(premul ? over.Get() : blend.Get(), nullptr, 0xffffffff);
        ctx->Draw(3, 0);
        return true;
    }
};

GpuCompositor::GpuCompositor() : _impl(std::make_unique<Impl>()) {}
GpuCompositor::~GpuCompositor() = default;

bool GpuCompositor::ComposeAt(std::vector<uint8_t>& buf, int rasterW, int rasterH, bool transparent,
                              std::vector<ClipDecoder>& decoders, int trackCount, double t, LiveServe* live,
                              ComposeCost* cost) {
    return Compose(rasterW, rasterH, transparent, decoders, trackCount, t, live, cost, nullptr, nullptr, &buf);
}

std::shared_ptr<SharedFrame> GpuCompositor::ComposeShared(int rasterW, int rasterH, bool transparent,
                                                          std::vector<ClipDecoder>& decoders, int trackCount,
                                                          double t, LiveServe* live, ComposeCost* cost) {
    if (rasterW <= 0 || rasterH <= 0 || !Ready()) return nullptr;
    Impl& g = *_impl;
    if (!g.EnsurePool()) return nullptr;
    g.mt->Enter();
    std::shared_ptr<SharedFrame> f = g.pool->Take(rasterW, rasterH, DXGI_FORMAT_B8G8R8A8_UNORM, Side::Video);
    ID3D11RenderTargetView* rtv = f ? g.Rtv(*f) : nullptr;
    if (f && !rtv) f->Release(Side::Video, false);
    g.mt->Leave();
    if (!rtv) return nullptr;
    const bool drew = Compose(rasterW, rasterH, transparent, decoders, trackCount, t, live, cost,
                              f->tex[(int)Side::Video].Get(), rtv, nullptr);
    g.mt->Enter();
    f->Release(Side::Video, drew);   // drawn: the renderer's turn; else free again
    if (drew) g.ctx->Flush();
    g.mt->Leave();
    return drew ? f : nullptr;
}

void GpuCompositor::Reclaim(SharedFrame& f) {
    Impl& g = *_impl;
    if (!g.mt) return;
    g.mt->Enter();
    if (f.Acquire(Side::Video, false, 0)) f.Release(Side::Video, false);
    g.mt->Leave();
}

bool GpuCompositor::ComposeInto(ID3D11Texture2D* target, bool transparent,
                                std::vector<ClipDecoder>& decoders, int trackCount, double t, LiveServe* live,
                                ComposeCost* cost) {
    if (!target) return false;
    D3D11_TEXTURE2D_DESC d;
    target->GetDesc(&d);
    if (d.Format != DXGI_FORMAT_B8G8R8A8_UNORM || !(d.BindFlags & D3D11_BIND_RENDER_TARGET)) return false;
    return Compose((int)d.Width, (int)d.Height, transparent, decoders, trackCount, t, live, cost, target, nullptr, nullptr);
}

// Set up on the current video device (a new one starts over).
bool GpuCompositor::Ready() {
    ComPtr<ID3D11Device> dev = GetVideoD3DDevice();
    if (!dev) return false;
    Impl& g = *_impl;
    if (g.dev.Get() != dev.Get()) {
        g = Impl{};
        g.ready = g.Init(dev);
    }
    return g.ready;
}

bool GpuCompositor::Compose(int rasterW, int rasterH, bool transparent, std::vector<ClipDecoder>& decoders,
                            int trackCount, double t, LiveServe* live, ComposeCost* cost, ID3D11Texture2D* into,
                            ID3D11RenderTargetView* intoRtv, std::vector<uint8_t>* buf) {
    if (rasterW <= 0 || rasterH <= 0 || !Ready()) return false;
    Impl& g = *_impl;
    if (into) {
        ComPtr<ID3D11Device> owner;
        into->GetDevice(&owner);
        if (owner.Get() != g.dev.Get()) return false;
    }
    g.rasterW = rasterW;
    g.rasterH = rasterH;

    // Decode before taking the device lock: MF's decoder threads take it too.
    std::vector<Lane> lanes;
    for (int tr = 0; tr < trackCount; tr++) {
        ClipDecoder* active = ActiveClipAt(decoders, tr, t);
        if (!active) continue;
        lanes.push_back({ tr, active, TotalsOf(*active->cursor) });
        DecodeClipAt(*active, active->spec.sourceIn + (t - active->spec.timelineStart) * active->spec.speed);
    }
    if (!g.Serve(lanes, decoders, t, live, cost)) {
        fprintf(stderr, "[video] GPU compositor: no frames shared with the renderer for live filters; compositing on the CPU\n");
        return false;
    }

    bool ok = false;
    g.mt->Enter();
    ID3D11RenderTargetView* rtv = intoRtv ? intoRtv
        : into ? g.CallerRtv(into) : g.EnsureTarget(rasterW, rasterH) ? g.rtv.Get() : nullptr;
    if (rtv) {
        ID3D11DeviceContext* ctx = g.ctx.Get();
        const float clear[4] = { 0, 0, 0, transparent ? 0.0f : 1.0f };
        ctx->ClearRenderTargetView(rtv, clear);
        g.Bind(rtv, rasterW, rasterH, g.ps.Get(), g.blend.Get());

        Impl::Timing* tm = cost ? g.NextTiming(*cost, lanes.size()) : nullptr;
        if (tm) {
            ctx->Begin(tm->disjoint.Get());
            ctx->End(tm->stamps[0].Get());
        }
        for (size_t i = 0; i < lanes.size(); i++) {
            g.DrawLane(lanes[i], i, t);
            if (tm) ctx->End(tm->stamps[i + 1].Get());
        }
        if (tm) {
            ctx->End(tm->disjoint.Get());
            for (const Lane& l : lanes) tm->tracks.push_back(l.track);
        }

        g.Unbind();
        if (into) {
            ok = true;
        } else {
            ctx->CopyResource(g.staging.Get(), g.target.Get());
            D3D11_MAPPED_SUBRESOURCE m;
            if (SUCCEEDED(ctx->Map(g.staging.Get(), 0, D3D11_MAP_READ, 0, &m))) {
                buf->resize((size_t)rasterW * rasterH * 4);
                for (int y = 0; y < rasterH; y++)
                    std::memcpy(&(*buf)[(size_t)y * rasterW * 4], (const uint8_t*)m.pData + (size_t)y * m.RowPitch, (size_t)rasterW * 4);
                ctx->Unmap(g.staging.Get(), 0);
                ok = true;
            }
        }
    }
    for (Lane& l : lanes)
        if (l.reading) l.live.shared->Release(Side::Video, false);
    g.mt->Leave();
    if (!ok) {
        fprintf(stderr, "[video] GPU compositor: device refused a %dx%d frame; compositing on the CPU\n", rasterW, rasterH);
        g.ready = false;
        return false;
    }
    if (cost)
        for (size_t i = 0; i < lanes.size(); i++)
            AddLaneCost(*cost, lanes[i].track, lanes[i].before, TotalsOf(*lanes[i].clip->cursor), 0.0);   // GPU ms come later
    return true;
}

}  // namespace winvideo
}  // namespace magerie
