// WindowVideoFrames: the capture's device, the BGRA -> NV12 video processor
// and the NV12 slots (WindowsWindowVideoFrames.h).

#ifdef _WIN32_WINNT
#undef _WIN32_WINNT
#endif
#define _WIN32_WINNT 0x0A00
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include "platform/windows/WindowsWindowVideoFrames.h"
#include "runtime/TestConfig.h"

#include <windows.h>
#include <d3d11_4.h>
#include <mfapi.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <mutex>
#include <vector>

namespace magerie {

using Microsoft::WRL::ComPtr;

namespace {

// Enough for the frames the take's clock holds (the newest and the few the
// notes have not reached) and a hardware encoder's lookahead. A 4K NV12 slot
// is 12 MB; they are made as they are needed.
constexpr int kMaxSlots = 8;

std::string Hex(HRESULT hr) {
    char buf[16];
    std::snprintf(buf, sizeof(buf), "0x%08lX", static_cast<unsigned long>(hr));
    return buf;
}

struct Slots {
    std::mutex mutex;
    std::vector<int> holds;  // the clock's and the samples' together
};

// Gives a sample's hold on its slot back when the encoder lets go of it.
class GiveBack final : public IMFAsyncCallback {
public:
    GiveBack(std::shared_ptr<Slots> slots, int slot) : _slots(std::move(slots)), _slot(slot) {}
    STDMETHODIMP QueryInterface(REFIID iid, void** out) override {
        if (!out) return E_POINTER;
        if (iid == __uuidof(IUnknown) || iid == __uuidof(IMFAsyncCallback)) {
            *out = static_cast<IMFAsyncCallback*>(this);
            AddRef();
            return S_OK;
        }
        *out = nullptr;
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() override { return ++_refs; }
    STDMETHODIMP_(ULONG) Release() override {
        const ULONG n = --_refs;
        if (n == 0) delete this;
        return n;
    }
    STDMETHODIMP GetParameters(DWORD*, DWORD*) override { return E_NOTIMPL; }
    STDMETHODIMP Invoke(IMFAsyncResult*) override {
        std::lock_guard<std::mutex> lock(_slots->mutex);
        if (_slots->holds[static_cast<size_t>(_slot)] > 0) _slots->holds[static_cast<size_t>(_slot)]--;
        return S_OK;
    }

private:
    std::shared_ptr<Slots> _slots;
    int _slot;
    std::atomic<ULONG> _refs{1};
};

}  // namespace

struct WindowVideoFrames::Impl {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11VideoDevice> videoDevice;
    ComPtr<ID3D11VideoContext> videoContext;
    ComPtr<IMFDXGIDeviceManager> manager;
    UINT resetToken = 0;
    // The processor for the current window size, and the frame's copy it reads.
    ComPtr<ID3D11VideoProcessorEnumerator> enumerator;
    ComPtr<ID3D11VideoProcessor> processor;
    ComPtr<ID3D11Texture2D> intake;
    ComPtr<ID3D11VideoProcessorInputView> intakeView;
    int intakeW = 0, intakeH = 0;
    std::vector<ComPtr<ID3D11Texture2D>> textures;
    std::vector<ComPtr<ID3D11VideoProcessorOutputView>> outViews;  // for `enumerator`
    std::shared_ptr<Slots> slots = std::make_shared<Slots>();
};

WindowVideoFrames::WindowVideoFrames() : _impl(std::make_unique<Impl>()) {}
WindowVideoFrames::~WindowVideoFrames() = default;

ID3D11Device* WindowVideoFrames::Device() const { return _impl->device.Get(); }
IMFDXGIDeviceManager* WindowVideoFrames::Manager() const { return _impl->manager.Get(); }

int WindowVideoFrames::SlotsMade() const {
    return static_cast<int>(_impl->textures.size());
}

bool WindowVideoFrames::Init(int width, int height, std::string* error) {
    auto fail = [&](const std::string& why) {
        if (error) *error = why;
        return false;
    };
    Impl& m = *_impl;
    _width = width;
    _height = height;
    if (magerie::g_testConfig.light) return fail("A --light run stays off the graphics card, and window capture needs it: run without --light.");
    const D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0};
    HRESULT hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                                   levels, ARRAYSIZE(levels), D3D11_SDK_VERSION, &m.device, nullptr, &m.context);
    if (FAILED(hr)) return fail("The window capture has no graphics device: " + Hex(hr));
    // Media Foundation's encoder uses the device from its own threads.
    ComPtr<ID3D11Multithread> mt;
    if (SUCCEEDED(m.device.As(&mt))) mt->SetMultithreadProtected(TRUE);
    if (FAILED(m.device.As(&m.videoDevice)) || FAILED(m.context.As(&m.videoContext))) return fail("The graphics device has no video processor");
    hr = MFCreateDXGIDeviceManager(&m.resetToken, &m.manager);
    if (SUCCEEDED(hr)) hr = m.manager->ResetDevice(m.device.Get(), m.resetToken);
    if (FAILED(hr)) return fail("The video encoder cannot share the graphics device: " + Hex(hr));
    return true;
}

namespace {

// The video processor for frames of w x h into the video, with its colour
// spaces and the frame fitted into the video's rect.
bool MakeProcessor(ID3D11VideoDevice* vd, ID3D11VideoContext* vc, int w, int h, int outW, int outH, ComPtr<ID3D11VideoProcessorEnumerator>* en,
                   ComPtr<ID3D11VideoProcessor>* proc) {
    D3D11_VIDEO_PROCESSOR_CONTENT_DESC cd = {};
    cd.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    cd.InputFrameRate = {60, 1};
    cd.InputWidth = static_cast<UINT>(w);
    cd.InputHeight = static_cast<UINT>(h);
    cd.OutputFrameRate = {60, 1};
    cd.OutputWidth = static_cast<UINT>(outW);
    cd.OutputHeight = static_cast<UINT>(outH);
    cd.Usage = D3D11_VIDEO_USAGE_OPTIMAL_QUALITY;
    if (FAILED(vd->CreateVideoProcessorEnumerator(&cd, en->ReleaseAndGetAddressOf()))) return false;
    if (FAILED(vd->CreateVideoProcessor(en->Get(), 0, proc->ReleaseAndGetAddressOf()))) return false;
    ID3D11VideoProcessor* p = proc->Get();
    vc->VideoProcessorSetStreamFrameFormat(p, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
    vc->VideoProcessorSetStreamAutoProcessingMode(p, 0, FALSE);
    // sRGB full range in, BT.709 studio range out (the Mac's video is 709 too).
    ComPtr<ID3D11VideoContext1> vc1;
    if (SUCCEEDED(vc->QueryInterface(IID_PPV_ARGS(&vc1)))) {
        vc1->VideoProcessorSetStreamColorSpace1(p, 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
        vc1->VideoProcessorSetOutputColorSpace1(p, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
    } else {
        D3D11_VIDEO_PROCESSOR_COLOR_SPACE in = {};
        in.RGB_Range = 0;  // full
        vc->VideoProcessorSetStreamColorSpace(p, 0, &in);
        D3D11_VIDEO_PROCESSOR_COLOR_SPACE out = {};
        out.YCbCr_Matrix = 1;  // BT.709
        out.Nominal_Range = D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_16_235;
        vc->VideoProcessorSetOutputColorSpace(p, &out);
    }
    // The window's shape kept: fitted, centred, black around it.
    const double fit = std::min(static_cast<double>(outW) / w, static_cast<double>(outH) / h);
    const LONG dw = std::min<LONG>(outW, std::lround(w * fit)), dh = std::min<LONG>(outH, std::lround(h * fit));
    const LONG dx = (outW - dw) / 2, dy = (outH - dh) / 2;
    const RECT src = {0, 0, w, h}, dst = {dx, dy, dx + dw, dy + dh}, target = {0, 0, outW, outH};
    vc->VideoProcessorSetStreamSourceRect(p, 0, TRUE, &src);
    vc->VideoProcessorSetStreamDestRect(p, 0, TRUE, &dst);
    vc->VideoProcessorSetOutputTargetRect(p, TRUE, &target);
    D3D11_VIDEO_COLOR black = {};
    black.RGBA = {0, 0, 0, 1};
    vc->VideoProcessorSetOutputBackgroundColor(p, FALSE, &black);
    return true;
}

}  // namespace

int WindowVideoFrames::Convert(ID3D11Texture2D* frame, int contentW, int contentH) {
    Impl& m = *_impl;
    if (!frame || !m.device) return -1;
    D3D11_TEXTURE2D_DESC fd = {};
    frame->GetDesc(&fd);
    const int cw = std::min<int>(contentW, static_cast<int>(fd.Width)), ch = std::min<int>(contentH, static_cast<int>(fd.Height));
    if (cw <= 0 || ch <= 0) return -1;

    // A new window size: its own copy texture and processor.
    if (!m.intake || cw != m.intakeW || ch != m.intakeH) {
        m.intakeView.Reset();
        m.outViews.assign(m.textures.size(), nullptr);
        D3D11_TEXTURE2D_DESC d = {};
        d.Width = static_cast<UINT>(cw);
        d.Height = static_cast<UINT>(ch);
        d.MipLevels = 1;
        d.ArraySize = 1;
        d.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
        d.SampleDesc.Count = 1;
        d.Usage = D3D11_USAGE_DEFAULT;
        d.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(m.device->CreateTexture2D(&d, nullptr, m.intake.ReleaseAndGetAddressOf()))) return -1;
        if (!MakeProcessor(m.videoDevice.Get(), m.videoContext.Get(), cw, ch, _width, _height, &m.enumerator, &m.processor)) return -1;
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC iv = {};
        iv.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
        if (FAILED(m.videoDevice->CreateVideoProcessorInputView(m.intake.Get(), m.enumerator.Get(), &iv, &m.intakeView))) return -1;
        m.intakeW = cw;
        m.intakeH = ch;
    }

    // A free slot, or a new one while there is room.
    int slot = -1;
    {
        std::lock_guard<std::mutex> lock(m.slots->mutex);
        for (size_t i = 0; i < m.slots->holds.size(); i++) {
            if (m.slots->holds[i] == 0) {
                slot = static_cast<int>(i);
                break;
            }
        }
    }
    if (slot < 0) {
        if (static_cast<int>(m.textures.size()) >= kMaxSlots) {
            _skipped++;
            return -1;
        }
        D3D11_TEXTURE2D_DESC d = {};
        d.Width = static_cast<UINT>(_width);
        d.Height = static_cast<UINT>(_height);
        d.MipLevels = 1;
        d.ArraySize = 1;
        d.Format = DXGI_FORMAT_NV12;
        d.SampleDesc.Count = 1;
        d.Usage = D3D11_USAGE_DEFAULT;
        d.BindFlags = D3D11_BIND_RENDER_TARGET;
        ComPtr<ID3D11Texture2D> tex;
        if (FAILED(m.device->CreateTexture2D(&d, nullptr, &tex))) return -1;
        m.textures.push_back(tex);
        m.outViews.push_back(nullptr);
        std::lock_guard<std::mutex> lock(m.slots->mutex);
        m.slots->holds.push_back(0);
        slot = static_cast<int>(m.textures.size()) - 1;
    }
    auto& view = m.outViews[static_cast<size_t>(slot)];
    if (!view) {
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ov = {};
        ov.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
        if (FAILED(m.videoDevice->CreateVideoProcessorOutputView(m.textures[static_cast<size_t>(slot)].Get(), m.enumerator.Get(), &ov, &view))) return -1;
    }

    // The frame's pixels into the processor's copy, then scaled and converted
    // into the slot: two GPU passes, nothing read back.
    const D3D11_BOX box = {0, 0, 0, static_cast<UINT>(cw), static_cast<UINT>(ch), 1};
    m.context->CopySubresourceRegion(m.intake.Get(), 0, 0, 0, 0, frame, 0, &box);
    D3D11_VIDEO_PROCESSOR_STREAM stream = {};
    stream.Enable = TRUE;
    stream.pInputSurface = m.intakeView.Get();
    if (FAILED(m.videoContext->VideoProcessorBlt(m.processor.Get(), view.Get(), 0, 1, &stream))) return -1;
    std::lock_guard<std::mutex> lock(m.slots->mutex);
    m.slots->holds[static_cast<size_t>(slot)] = 1;
    return slot;
}

void WindowVideoFrames::Hold(int slot) {
    std::lock_guard<std::mutex> lock(_impl->slots->mutex);
    if (slot >= 0 && slot < static_cast<int>(_impl->slots->holds.size())) _impl->slots->holds[static_cast<size_t>(slot)]++;
}

void WindowVideoFrames::Release(int slot) {
    std::lock_guard<std::mutex> lock(_impl->slots->mutex);
    if (slot >= 0 && slot < static_cast<int>(_impl->slots->holds.size()) && _impl->slots->holds[static_cast<size_t>(slot)] > 0) {
        _impl->slots->holds[static_cast<size_t>(slot)]--;
    }
}

ComPtr<IMFSample> WindowVideoFrames::Sample(int slot, int64_t ptsHns, int64_t durationHns) {
    Impl& m = *_impl;
    if (slot < 0 || slot >= static_cast<int>(m.textures.size())) return nullptr;
    ComPtr<IMFMediaBuffer> buffer;
    ComPtr<IMF2DBuffer> buffer2d;
    DWORD length = 0;
    ComPtr<IMFTrackedSample> tracked;
    ComPtr<IMFSample> sample;
    if (FAILED(MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), m.textures[static_cast<size_t>(slot)].Get(), 0, FALSE, &buffer)) ||
        FAILED(buffer.As(&buffer2d)) || FAILED(buffer2d->GetContiguousLength(&length)) || FAILED(MFCreateTrackedSample(&tracked)) ||
        FAILED(tracked.As(&sample))) {
        return nullptr;
    }
    buffer->SetCurrentLength(length);
    Hold(slot);
    ComPtr<IMFAsyncCallback> back;
    back.Attach(new GiveBack(m.slots, slot));
    if (FAILED(tracked->SetAllocator(back.Get(), nullptr))) {
        Release(slot);
        return nullptr;
    }
    sample->AddBuffer(buffer.Get());
    sample->SetSampleTime(ptsHns);
    sample->SetSampleDuration(durationHns);
    return sample;
}

}  // namespace magerie
