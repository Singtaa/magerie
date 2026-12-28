// WindowsVideoShare.cpp - frames both D3D devices open (#1052 c).

#include "platform/windows/WindowsVideoShare.h"

namespace magerie {
namespace winvideo {

namespace {

constexpr size_t kMaxFrames = 16;

bool AdapterOf(ID3D11Device* d, LUID& out) {
    ComPtr<IDXGIDevice> dxgi;
    ComPtr<IDXGIAdapter> adapter;
    DXGI_ADAPTER_DESC desc;
    if (FAILED(d->QueryInterface(IID_PPV_ARGS(&dxgi))) || FAILED(dxgi->GetAdapter(&adapter)) ||
        FAILED(adapter->GetDesc(&desc))) return false;
    out = desc.AdapterLuid;
    return true;
}

std::mutex sRendererMx;
ID3D11Device* sRenderer = nullptr;   // leaked at exit: static COM doctrine

}  // namespace

bool SharedFrame::Acquire(Side s, bool write, DWORD ms) {
    IDXGIKeyedMutex* m = mutex[(int)s].Get();
    return m && m->AcquireSync(write ? 0 : 1, ms) == S_OK;
}

void SharedFrame::Release(Side s, bool wrote) {
    if (IDXGIKeyedMutex* m = mutex[(int)s].Get()) m->ReleaseSync(wrote ? 1 : 0);
}

std::shared_ptr<FramePool> FramePool::Create(ComPtr<ID3D11Device> video, ComPtr<ID3D11Device> renderer) {
    LUID a, b;
    if (!video || !renderer || !AdapterOf(video.Get(), a) || !AdapterOf(renderer.Get(), b) ||
        a.LowPart != b.LowPart || a.HighPart != b.HighPart) return nullptr;
    auto pool = std::make_shared<FramePool>();
    pool->_dev[(int)Side::Video] = std::move(video);
    pool->_dev[(int)Side::Renderer] = std::move(renderer);
    return pool;
}

std::shared_ptr<SharedFrame> FramePool::Take(int w, int h, DXGI_FORMAT format, Side writer) {
    if (w <= 0 || h <= 0) return nullptr;
    std::lock_guard<std::mutex> lk(_mx);
    // The free frame taken longest ago (#1052 b2): the one taken last has
    // usually just been read, and a draw into it waits on the GPU for that
    // read. Only the pool holds a free frame, so its count can't rise under
    // the lock.
    for (;;) {
        auto pick = _frames.end();
        uint64_t latest = 0;   // of this size and format, free or not
        for (auto it = _frames.begin(); it != _frames.end(); ++it) {
            const std::shared_ptr<SharedFrame>& f = *it;
            if (f->w != w || f->h != h || f->format != format) continue;
            latest = std::max(latest, f->taken);
            if (f.use_count() == 1 && (pick == _frames.end() || f->taken < (*pick)->taken)) pick = it;
        }
        if (pick == _frames.end()) break;
        // Only the frame taken last is free: a new one beside it, unless
        // the pool is full.
        if ((*pick)->taken == latest && _frames.size() < kMaxFrames) break;
        std::shared_ptr<SharedFrame> f = *pick;
        if (f->Acquire(writer, true, 0)) {
            f->taken = ++_takes;
            return f;
        }
        _frames.erase(pick);   // left on the reader's turn by a dropped request
    }
    if (_frames.size() >= kMaxFrames) {
        auto spare = std::find_if(_frames.begin(), _frames.end(), [](const auto& f) { return f.use_count() == 1; });
        if (spare == _frames.end()) return nullptr;
        _frames.erase(spare);
    }

    auto f = std::make_shared<SharedFrame>();
    D3D11_TEXTURE2D_DESC d = {};
    d.Width = (UINT)w;
    d.Height = (UINT)h;
    d.MipLevels = 1;
    d.ArraySize = 1;
    d.Format = format;
    d.SampleDesc.Count = 1;
    d.Usage = D3D11_USAGE_DEFAULT;
    d.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    d.MiscFlags = D3D11_RESOURCE_MISC_SHARED_NTHANDLE | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;
    ComPtr<IDXGIResource1> resource;
    ComPtr<ID3D11Device1> other;
    HANDLE handle = nullptr;
    if (FAILED(_dev[(int)Side::Video]->CreateTexture2D(&d, nullptr, &f->tex[(int)Side::Video])) ||
        FAILED(f->tex[(int)Side::Video].As(&resource)) ||
        FAILED(resource->CreateSharedHandle(nullptr, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE,
                                            nullptr, &handle))) return nullptr;
    const HRESULT opened = SUCCEEDED(_dev[(int)Side::Renderer].As(&other))
        ? other->OpenSharedResource1(handle, IID_PPV_ARGS(&f->tex[(int)Side::Renderer])) : E_NOINTERFACE;
    CloseHandle(handle);
    if (FAILED(opened) || FAILED(f->tex[(int)Side::Video].As(&f->mutex[(int)Side::Video])) ||
        FAILED(f->tex[(int)Side::Renderer].As(&f->mutex[(int)Side::Renderer]))) return nullptr;
    f->w = w;
    f->h = h;
    f->format = format;
    if (!f->Acquire(writer, true, 0)) return nullptr;
    f->taken = ++_takes;
    _frames.push_back(f);
    return f;
}

bool ShowShared(SharedFrame& f, D2DRenderer& renderer, ID2D1Bitmap1* bitmap) {
    ID3D11Texture2D* src = f.tex[(int)Side::Renderer].Get();
    if (!src) return false;
    ComPtr<ID3D11Device> owner;
    src->GetDevice(&owner);
    ComPtr<IDXGISurface> surface;
    ComPtr<ID3D11Texture2D> dst;
    D3D11_TEXTURE2D_DESC d = {};
    const bool fits = owner.Get() == renderer.GetD3DDevice() && bitmap && SUCCEEDED(bitmap->GetSurface(&surface)) &&
        SUCCEEDED(surface.As(&dst)) && (dst->GetDesc(&d), d.Format == f.format && d.SampleDesc.Count == 1 &&
                                        d.Width >= (UINT)f.w && d.Height >= (UINT)f.h);
    if (owner.Get() != renderer.GetD3DDevice()) SetShareRenderer(renderer.GetD3DDevice());
    const auto d3d = renderer.LockD3DContext();
    if (!f.Acquire(Side::Renderer, false, 50)) return false;
    // Tick runs between frames: EndDraw has handed every D2D draw that reads
    // the bitmap to this context already, so the copy lands after them.
    if (fits) {
        const D3D11_BOX box = { 0, 0, 0, (UINT)f.w, (UINT)f.h, 1 };
        d3d->CopySubresourceRegion(dst.Get(), 0, 0, 0, 0, src, 0, &box);
    }
    f.Release(Side::Renderer, false);
    // Submit the copy and the release now: the decode thread's next draw into
    // this frame waits on the GPU for them, and unflushed they would sit
    // until the next Present.
    d3d->Flush();
    return fits;
}

void SetShareRenderer(ComPtr<ID3D11Device> dev) {
    std::lock_guard<std::mutex> lk(sRendererMx);
    if (dev.Get() == sRenderer) return;
    if (sRenderer) sRenderer->Release();
    sRenderer = dev.Detach();
}

ComPtr<ID3D11Device> ShareRenderer() {
    std::lock_guard<std::mutex> lk(sRendererMx);
    return sRenderer;
}

}  // namespace winvideo
}  // namespace magerie
