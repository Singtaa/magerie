// The frame target D2D draws into: a window's swap chain, or a headless
// host's offscreen texture (InitializeOffscreen, WindowsHeadlessHost.cpp).
// Split out of D2DRenderer.cpp, which is at its size cap.

#include "platform/windows/D2DRenderer.h"
#include <algorithm>
#include <cstdio>

namespace magerie {

bool D2DRenderer::InitializeOffscreen(int width, int height, float scale, bool cpuDevice) {
    _hwnd = nullptr;
    _offscreen = true;
    _cpuDevice = cpuDevice;
    _width = std::max(1, width);
    _height = std::max(1, height);
    _dpiScale = scale > 0.0f ? scale : 1.0f;
    return CreateFactoryAndDevice();
}

bool D2DRenderer::CreateSwapChain() {
    // Get DXGI adapter and factory
    ComPtr<IDXGIAdapter> adapter;
    HRESULT hr = _dxgiDevice->GetAdapter(adapter.GetAddressOf());
    if (FAILED(hr)) return false;

    ComPtr<IDXGIFactory2> factory;
    hr = adapter->GetParent(IID_PPV_ARGS(factory.GetAddressOf()));
    if (FAILED(hr)) return false;

    // Swap chain at physical pixel size
    DXGI_SWAP_CHAIN_DESC1 desc = {};
    desc.Width = static_cast<UINT>(_width);
    desc.Height = static_cast<UINT>(_height);
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.Stereo = FALSE;
    desc.SampleDesc.Count = 1;
    desc.SampleDesc.Quality = 0;
    desc.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    // 3 buffers (not 2) so Present(1,0) always has a free back buffer and
    // returns immediately; the FRAME_LATENCY_WAITABLE (max latency 1) then
    // does the vsync-pacing wait up in the frame loop, where the message pump
    // stays alive (input keeps draining). With only 2 buffers, one slow frame
    // (e.g. a zoom's React re-render) tips Present into doing the vsync wait
    // itself — pump dead, input piling up — and the tight 2-buffer queue keeps
    // it stuck there (the "drag lags after zoom" bug). Latency stays bounded
    // to 1 frame by SetMaximumFrameLatency(1).
    desc.BufferCount = 3;
    desc.Scaling = DXGI_SCALING_NONE;
    desc.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    desc.AlphaMode = DXGI_ALPHA_MODE_IGNORE;
    // FRAME_LATENCY_WAITABLE_OBJECT decouples the main loop's pace from
    // Present's vsync block: instead of Present(1, 0) blocking ~16 ms inside
    // DXGI (during which the message pump is dead and WM_MOUSEMOVE backlog
    // builds), the swap chain exposes a semaphore handle that the loop waits
    // on between renders. While waiting, the loop drains the pump every
    // ~1 ms — so paint samples reach the JS spline within a couple of ms of
    // arrival instead of waiting a full vsync period. See WindowsFrameLoop.cpp's
    // wait comment for the consumer side.
    desc.Flags = DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT;

    // Use HWND-based swap chain instead of composition
    hr = factory->CreateSwapChainForHwnd(
        _d3dDevice.Get(),
        _hwnd,
        &desc,
        nullptr,
        nullptr,
        _swapChain.GetAddressOf()
    );
    if (FAILED(hr)) return false;

    // Configure the latency semaphore + grab the wait handle. The QI to
    // IDXGISwapChain2 is required by the waitable API; it lives in
    // dxgi1_3.h. Setting max latency to 1 mirrors the previous device-level
    // setting — at most one frame ahead of the displayed image.
    ComPtr<IDXGISwapChain2> swapChain2;
    if (SUCCEEDED(_swapChain.As(&swapChain2))) {
        swapChain2->SetMaximumFrameLatency(1);
        _frameLatencyWaitable = swapChain2->GetFrameLatencyWaitableObject();
    }
    // If the QI failed or the OS predates IDXGISwapChain2, _frameLatencyWaitable
    // stays null — the main loop falls back to the unpaced path. Should not
    // happen on Windows 8.1+, which is well below our floor.
    return true;
}

// The headless frame target (InitializeOffscreen): what the swap chain's
// buffers are to a window, at the board's physical size. Shader-readable as
// well, so the target bitmap needs no CANNOT_DRAW.
bool D2DRenderer::CreateOffscreenTarget() {
    if (!_d3dDevice) return false;
    D3D11_TEXTURE2D_DESC desc = {};
    desc.Width = static_cast<UINT>(std::max(1, _width));
    desc.Height = static_cast<UINT>(std::max(1, _height));
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.SampleDesc.Count = 1;
    desc.Usage = D3D11_USAGE_DEFAULT;
    desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    _offscreenTexture.Reset();
    const HRESULT hr = _d3dDevice->CreateTexture2D(&desc, nullptr, _offscreenTexture.GetAddressOf());
    if (FAILED(hr)) {
        fprintf(stderr, "[D2DRenderer] offscreen target %ux%u failed (0x%08lX)\n", desc.Width, desc.Height,
                static_cast<unsigned long>(hr));
        return false;
    }
    return true;
}

} // namespace magerie
