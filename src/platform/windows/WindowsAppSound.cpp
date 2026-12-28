// AppSoundCapture: WASAPI process loopback (WindowsAppSound.h). One thread a
// capture, at MMCSS "Audio" as the video sound threads are (#776): it
// activates the loopback client, then copies each packet out as it comes,
// and fills in silence where the app played nothing.

// Process loopback's activation types are Windows 10 2004+ in the SDK headers;
// the project builds for Win7. Must precede every Windows header.
#ifdef _WIN32_WINNT
#undef _WIN32_WINNT
#endif
#define _WIN32_WINNT 0x0A00
#ifdef NTDDI_VERSION
#undef NTDDI_VERSION
#endif
#define NTDDI_VERSION 0x0A00000A
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include "platform/windows/WindowsAppSound.h"

#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <avrt.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>
#include <wrl/implements.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <mutex>
#include <thread>
#include <vector>

namespace magerie {

using Microsoft::WRL::ComPtr;

namespace {

// The activation's completion: an agile object (the free-threaded marshaler),
// as ActivateAudioInterfaceAsync asks.
class Activated final
    : public Microsoft::WRL::RuntimeClass<Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>, Microsoft::WRL::FtmBase,
                                          IActivateAudioInterfaceCompletionHandler> {
public:
    Activated() : _done(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {}
    ~Activated() override {
        if (_done) CloseHandle(_done);
    }
    STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation*) override {
        SetEvent(_done);
        return S_OK;
    }
    bool Wait(DWORD ms) const { return _done && WaitForSingleObject(_done, ms) == WAIT_OBJECT_0; }

private:
    HANDLE _done;
};

std::string Hex(HRESULT hr) {
    char buf[16];
    std::snprintf(buf, sizeof(buf), "0x%08lX", static_cast<unsigned long>(hr));
    return buf;
}

}  // namespace

struct AppSoundCapture::State {
    std::mutex mutex;
    std::condition_variable cv;
    bool ready = false;  // the thread said how the start went
    bool ok = false;
    std::string error;
    std::atomic<bool> stop{false};
    std::thread thread;
    Block block;

    void Ready(bool started, std::string why) {
        {
            std::lock_guard<std::mutex> lock(mutex);
            ready = true;
            ok = started;
            error = std::move(why);
        }
        cv.notify_all();
    }

    void Run() {
        const HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        DWORD task = 0;
        HANDLE mmcss = AvSetMmThreadCharacteristicsW(L"Audio", &task);
        Loop();
        if (mmcss) AvRevertMmThreadCharacteristics(mmcss);
        if (SUCCEEDED(com)) CoUninitialize();
    }

    void Loop() {
        AUDIOCLIENT_ACTIVATION_PARAMS params = {};
        params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
        params.ProcessLoopbackParams.TargetProcessId = GetCurrentProcessId();
        params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
        PROPVARIANT pv = {};
        pv.vt = VT_BLOB;
        pv.blob.cbSize = sizeof(params);
        pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);
        auto handler = Microsoft::WRL::Make<Activated>();
        ComPtr<IActivateAudioInterfaceAsyncOperation> op;
        HRESULT hr = handler ? ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &pv, handler.Get(), &op)
                             : E_OUTOFMEMORY;
        if (FAILED(hr) || !handler->Wait(5000)) {
            Ready(false, "The app's sound cannot be captured on this Windows (it needs Windows 11): " + Hex(FAILED(hr) ? hr : HRESULT_FROM_WIN32(WAIT_TIMEOUT)));
            return;
        }
        HRESULT activated = E_FAIL;
        ComPtr<IUnknown> unknown;
        ComPtr<IAudioClient> client;
        hr = op->GetActivateResult(&activated, &unknown);
        if (FAILED(hr) || FAILED(activated) || !unknown || FAILED(unknown.As(&client))) {
            Ready(false, "The app's sound cannot be captured on this Windows (it needs Windows 11): " + Hex(FAILED(hr) ? hr : activated));
            return;
        }
        WAVEFORMATEX format = {};
        format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
        format.nChannels = kChannels;
        format.nSamplesPerSec = static_cast<DWORD>(kRate);
        format.wBitsPerSample = 32;
        format.nBlockAlign = static_cast<WORD>(kChannels * 4);
        format.nAvgBytesPerSec = format.nSamplesPerSec * format.nBlockAlign;
        HANDLE ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        ComPtr<IAudioCaptureClient> capture;
        hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                                AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                                    AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                                200 * 10000, 0, &format, nullptr);
        if (SUCCEEDED(hr)) hr = ready ? client->SetEventHandle(ready) : E_OUTOFMEMORY;
        if (SUCCEEDED(hr)) hr = client->GetService(IID_PPV_ARGS(&capture));
        if (SUCCEEDED(hr)) hr = client->Start();
        if (FAILED(hr)) {
            if (ready) CloseHandle(ready);
            Ready(false, "The app's sound could not be captured: " + Hex(hr));
            return;
        }
        Ready(true, "");
        _nextNs = QpcNs();
        while (!stop.load()) {
            WaitForSingleObject(ready, 50);
            UINT32 packet = 0;
            while (!stop.load() && SUCCEEDED(capture->GetNextPacketSize(&packet)) && packet > 0) {
                BYTE* data = nullptr;
                UINT32 frames = 0;
                DWORD flags = 0;
                UINT64 qpc = 0;
                if (FAILED(capture->GetBuffer(&data, &frames, &flags, nullptr, &qpc))) break;
                const bool silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) || !data;
                // The packet's QPC time is in 100 ns units.
                Deliver(silent ? nullptr : reinterpret_cast<const float*>(data), frames, static_cast<int64_t>(qpc) * 100);
                capture->ReleaseBuffer(frames);
            }
            // No packets while the app is quiet: silence up to a moment ago.
            const int64_t upTo = QpcNs() - static_cast<int64_t>(kFillBehindMs) * 1000000;
            while (!stop.load() && upTo - _nextNs >= kFillStepNs) {
                const auto frames = static_cast<int64_t>(static_cast<double>(std::min(upTo - _nextNs, kFillChunkNs)) * kRate / 1e9);
                Deliver(nullptr, frames, _nextNs);
            }
        }
        client->Stop();
        CloseHandle(ready);
    }

    static constexpr int64_t kFillStepNs = 10000000;    // fill in 10 ms or more at a time
    static constexpr int64_t kFillChunkNs = 100000000;  // at most 100 ms a block
    int64_t _nextNs = 0;                                // where the last block ended
    std::vector<float> _silence;

    static int64_t QpcNs() {
        static const int64_t frequency = [] {
            LARGE_INTEGER f;
            QueryPerformanceFrequency(&f);
            return static_cast<int64_t>(f.QuadPart);
        }();
        LARGE_INTEGER now;
        QueryPerformanceCounter(&now);
        return static_cast<int64_t>(static_cast<double>(now.QuadPart) * 1e9 / static_cast<double>(frequency));
    }

    // A block to the caller, `samples` null for silence. A packet that starts
    // before the last block ended (later than the silence filled in for it)
    // loses its overlapping head, so the blocks never overlap.
    void Deliver(const float* samples, int64_t frames, int64_t hostNs) {
        if (frames <= 0) return;
        const int64_t skip = hostNs < _nextNs ? static_cast<int64_t>(std::ceil(static_cast<double>(_nextNs - hostNs) * kRate / 1e9)) : 0;
        const int64_t endNs = hostNs + static_cast<int64_t>(std::llround(static_cast<double>(frames) * 1e9 / kRate));
        if (skip >= frames) return;
        const int64_t count = frames - skip;
        const int64_t startNs = hostNs + static_cast<int64_t>(std::llround(static_cast<double>(skip) * 1e9 / kRate));
        if (!samples) {
            _silence.assign(static_cast<size_t>(count) * kChannels, 0.0f);
            samples = _silence.data();
        } else {
            samples += skip * kChannels;
        }
        if (block) block(samples, count, startNs);
        _nextNs = std::max(_nextNs, endNs);
    }
};

AppSoundCapture::AppSoundCapture() : _state(std::make_shared<State>()) {}

AppSoundCapture::~AppSoundCapture() {
    Stop();
}

bool AppSoundCapture::Start(Block block, std::string* error) {
    if (_state->thread.joinable()) {
        if (error) *error = "The app's sound is captured already";
        return false;
    }
    _state->block = std::move(block);
    _state->stop = false;
    _state->ready = false;
    std::shared_ptr<State> state = _state;
    _state->thread = std::thread([state] { state->Run(); });
    std::unique_lock<std::mutex> lock(_state->mutex);
    _state->cv.wait(lock, [this] { return _state->ready; });
    if (_state->ok) return true;
    if (error) *error = _state->error;
    lock.unlock();
    _state->thread.join();
    return false;
}

void AppSoundCapture::Stop() {
    _state->stop = true;
    if (_state->thread.joinable()) _state->thread.join();
}

}  // namespace magerie
