// The Windows parts of the streaming speech engine: the mic and its
// permission. The mic is an ordinary shared stream on the mic the person picked,
// else the default one: the app reads it, and never sets the device, its volume or its mute.

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include "platform/windows/WindowsSpeechEngine.h"

#include "os/WinString.h"
#include "platform/windows/WindowsSpeechDecoder.h"
#include "platform/windows/WindowsSpeechMics.h"
#include "voice/StreamingSpeechEngine.h"

#include <windows.h>
#include <audioclient.h>
#include <avrt.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>
#include <wrl/implements.h>

#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace magerie {

using Microsoft::WRL::ComPtr;
using os::Utf8ToWide;

namespace {

using Clock = std::chrono::steady_clock;

// Half a second kept by Windows, in 100 ns units: a starved thread loses none of it.
constexpr REFERENCE_TIME kKept = 5000000;
constexpr DWORD kLookMs = 200;   // a device that is gone sends no event

std::string MicError(HRESULT hr) {
    switch (hr) {
        case E_ACCESSDENIED:
            return "Magerie cannot hear the microphone. Turn it on in Settings, Privacy & security, Microphone.";
        case __HRESULT_FROM_WIN32(ERROR_NOT_FOUND):
            return "No microphone.";
        case AUDCLNT_E_DEVICE_IN_USE:
            return "Another app has the microphone to itself.";
        case AUDCLNT_E_DEVICE_INVALIDATED:
        case AUDCLNT_E_RESOURCES_INVALIDATED:
            return "The microphone was unplugged or changed.";
        case AUDCLNT_E_SERVICE_NOT_RUNNING:
            return "Windows' sound service is not running.";
        default: {
            char text[64];
            std::snprintf(text, sizeof text, "The microphone could not start (0x%08lX).", static_cast<unsigned long>(hr));
            return text;
        }
    }
}

// Sets an event when another mic becomes the default.
class DefaultMicWatch final : public Microsoft::WRL::RuntimeClass<Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>, IMMNotificationClient> {
public:
    explicit DefaultMicWatch(HANDLE changed) : _changed(changed) {}
    STDMETHODIMP OnDefaultDeviceChanged(EDataFlow flow, ERole role, LPCWSTR) override {
        if (flow == eCapture && role == eConsole) SetEvent(_changed);
        return S_OK;
    }
    STDMETHODIMP OnDeviceStateChanged(LPCWSTR, DWORD) override { return S_OK; }
    STDMETHODIMP OnDeviceAdded(LPCWSTR) override { return S_OK; }
    STDMETHODIMP OnDeviceRemoved(LPCWSTR) override { return S_OK; }
    STDMETHODIMP OnPropertyValueChanged(LPCWSTR, const PROPERTYKEY) override { return S_OK; }

private:
    const HANDLE _changed;
};

class WasapiMic final : public ISpeechMic {
public:
    // `id`: the mic picked; "": the default one, followed as it changes.
    WasapiMic(const std::string& id, SpeechMicSink sink) : _id(Utf8ToWide(id)), _sink(std::move(sink)) {}
    ~WasapiMic() override {
        if (_stop) SetEvent(_stop);
        if (_thread.joinable()) _thread.join();
        if (_stop) CloseHandle(_stop);
        if (_ready) CloseHandle(_ready);
        if (_changed) CloseHandle(_changed);
    }

    // Waits until sound flows, or it cannot.
    HRESULT Open() {
        _stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        _ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        _changed = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        if (!_stop || !_ready || !_changed) return E_OUTOFMEMORY;
        _thread = std::thread([this] { Run(); });
        std::unique_lock<std::mutex> lock(_mutex);
        _opened.wait(lock, [this] { return _open; });
        return _result;
    }

    // Once open.
    SpeechMicInfo Which() const override { return _which; }

private:
    void Opened(HRESULT hr) {
        std::lock_guard<std::mutex> lock(_mutex);
        _open = true;
        _result = hr;
        _opened.notify_all();
    }

    void Run() {
        const HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        DWORD task = 0;
        const HANDLE mmcss = AvSetMmThreadCharacteristicsW(L"Audio", &task);
        Listen();
        if (mmcss) AvRevertMmThreadCharacteristics(mmcss);
        if (SUCCEEDED(com)) CoUninitialize();
    }

    HRESULT Connect(IMMDeviceEnumerator* devices, ComPtr<IAudioClient>& client, ComPtr<IAudioCaptureClient>& capture) {
        ComPtr<IMMDevice> device;
        HRESULT hr = _id.empty() ? devices->GetDefaultAudioEndpoint(eCapture, eConsole, &device) : devices->GetDevice(_id.c_str(), &device);
        if (SUCCEEDED(hr)) hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(client.GetAddressOf()));
        if (FAILED(hr)) return hr;
        _which = WindowsMicName(device.Get());
        // Windows mixes the channels down and converts the rate.
        WAVEFORMATEX format = {};
        format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
        format.nChannels = 1;
        format.nSamplesPerSec = kSpeechMicRate;
        format.wBitsPerSample = 32;
        format.nBlockAlign = 4;
        format.nAvgBytesPerSec = kSpeechMicRate * 4;
        hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                                AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                                kKept, 0, &format, nullptr);
        if (SUCCEEDED(hr)) hr = client->SetEventHandle(_ready);
        if (SUCCEEDED(hr)) hr = client->GetService(IID_PPV_ARGS(&capture));
        if (SUCCEEDED(hr)) hr = client->Start();
        return hr;
    }

    void Listen() {
        ComPtr<IMMDeviceEnumerator> devices;
        HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&devices));
        if (FAILED(hr)) return Opened(hr);
        // Watched before the default is asked for, so no change is missed.
        // Without the watch the mic still works, on the device it began with.
        const auto watch = _id.empty() ? Microsoft::WRL::Make<DefaultMicWatch>(_changed) : nullptr;
        const bool watching = watch && SUCCEEDED(devices->RegisterEndpointNotificationCallback(watch.Get()));
        hr = Hear(devices.Get());
        if (watching) devices->UnregisterEndpointNotificationCallback(watch.Get());
        if (FAILED(hr)) _sink.lost(MicError(hr));
    }

    // Until the mic is closed: S_OK. An error once it was open: it is lost.
    HRESULT Hear(IMMDeviceEnumerator* devices) {
        ComPtr<IAudioClient> client;
        ComPtr<IAudioCaptureClient> capture;
        HRESULT hr = Connect(devices, client, capture);
        Opened(hr);
        if (FAILED(hr)) return S_OK;
        const HANDLE events[] = {_stop, _changed, _ready};
        while (SUCCEEDED(hr)) {
            const DWORD woke = WaitForMultipleObjects(3, events, FALSE, kLookMs);
            if (woke == WAIT_OBJECT_0) break;
            hr = Drain(capture.Get());
            if (SUCCEEDED(hr) && woke == WAIT_OBJECT_0 + 1) hr = AUDCLNT_E_DEVICE_INVALIDATED;
        }
        client->Stop();
        return hr;
    }

    HRESULT Drain(IAudioCaptureClient* capture) {
        UINT32 waiting = 0;
        HRESULT hr = S_OK;
        while (SUCCEEDED(hr = capture->GetNextPacketSize(&waiting)) && waiting > 0) {
            BYTE* data = nullptr;
            UINT32 frames = 0;
            DWORD flags = 0;
            UINT64 qpc = 0;
            hr = capture->GetBuffer(&data, &frames, &flags, nullptr, &qpc);
            if (FAILED(hr)) return hr;
            // The packet's time is QPC in 100 ns units: steady_clock's own epoch.
            const Clock::time_point at = (flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR)
                ? _next
                : Clock::time_point(std::chrono::duration_cast<Clock::duration>(std::chrono::nanoseconds(static_cast<int64_t>(qpc) * 100)));
            const bool silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) || !data;
            if (silent) _silence.assign(frames, 0.0f);
            _sink.audio(silent ? _silence.data() : reinterpret_cast<const float*>(data), frames, at);
            _next = at + std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double>(static_cast<double>(frames) / kSpeechMicRate));
            hr = capture->ReleaseBuffer(frames);
            if (FAILED(hr)) return hr;
        }
        return hr;
    }

    const std::wstring _id;
    const SpeechMicSink _sink;
    SpeechMicInfo _which;   // set before Opened
    HANDLE _stop = nullptr;
    HANDLE _ready = nullptr;
    HANDLE _changed = nullptr;   // another mic is the default
    std::thread _thread;
    std::mutex _mutex;
    std::condition_variable _opened;
    bool _open = false;
    HRESULT _result = E_FAIL;
    Clock::time_point _next = Clock::now();   // where the last packet ended
    std::vector<float> _silence;
};

std::unique_ptr<ISpeechMic> OpenMic(const std::string& id, SpeechMicSink sink, std::string& error) {
    auto mic = std::make_unique<WasapiMic>(id, std::move(sink));
    const HRESULT hr = mic->Open();
    if (SUCCEEDED(hr)) return mic;
    const bool gone = hr == __HRESULT_FROM_WIN32(ERROR_NOT_FOUND) || hr == AUDCLNT_E_DEVICE_INVALIDATED;
    error = gone && !id.empty() ? "The mic you picked is not connected. Pick another mic." : MicError(hr);
    return nullptr;
}

// Windows asks no desktop app's person: its privacy settings hold one switch
// for the computer, one for the account and one for its desktop apps.
std::string MicPermission() {
    constexpr const wchar_t* kStore = L"Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";
    const auto denied = [](HKEY root, const std::wstring& key) {
        wchar_t value[16] = {};
        DWORD size = sizeof value;
        return RegGetValueW(root, key.c_str(), L"Value", RRF_RT_REG_SZ, nullptr, value, &size) == ERROR_SUCCESS && std::wstring(value) == L"Deny";
    };
    const std::wstring store = kStore;
    const bool off = denied(HKEY_LOCAL_MACHINE, store) || denied(HKEY_CURRENT_USER, store) || denied(HKEY_CURRENT_USER, store + L"\\NonPackaged");
    return off ? "denied" : "granted";
}

} // namespace

std::unique_ptr<ISpeechEngine> MakeWindowsSpeechEngine() {
    SpeechEngineParts parts;
    parts.micPermission = &MicPermission;
    parts.mics = &WindowsSpeechMics;
    parts.openMic = &OpenMic;
    parts.loadDecoder = &LoadSherpaDecoder;
    parts.lateMs = kSherpaLateMs;
    return MakeStreamingSpeechEngine(std::move(parts));
}

} // namespace magerie
