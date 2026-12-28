#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include <windows.h>
// Before the audio headers: ks.h makes GUID_NULL a macro, which cguid.h cannot parse.
#include <cguid.h>

// The property keys are defined in this file.
#include <initguid.h>

#include "platform/windows/WindowsSpeechMics.h"

#include "os/WinString.h"

#include <endpointvolume.h>
#include <functiondiscoverykeys_devpkey.h>
#include <wrl/client.h>
#include <wrl/implements.h>

#include <atomic>
#include <string>
#include <string_view>

namespace magerie {

using Microsoft::WRL::ComPtr;
using os::WideToUtf8;

namespace {

std::string Text(IPropertyStore* props, const PROPERTYKEY& key) {
    PROPVARIANT value;
    PropVariantInit(&value);
    std::string out;
    if (SUCCEEDED(props->GetValue(key, &value)) && value.vt == VT_LPWSTR && value.pwszVal) out = WideToUtf8(value.pwszVal);
    PropVariantClear(&value);
    return out;
}

std::string Id(IMMDevice* device) {
    LPWSTR id = nullptr;
    if (FAILED(device->GetId(&id)) || !id) return "";
    std::string out = WideToUtf8(id);
    CoTaskMemFree(id);
    return out;
}

// Windows says how the device came to be there: a program's own is made at the
// root, no real one is. The names are for a program that hides behind another way.
bool IsVirtual(IPropertyStore* props, const std::string& name) {
    if (Text(props, PKEY_Device_EnumeratorName) == "ROOT") return true;
    for (const std::string_view known : {"Steam Streaming", "NVIDIA Broadcast", "CABLE Output", "VoiceMeeter", "Virtual"}) {
        if (name.find(known) != std::string::npos) return true;
    }
    return false;
}

// Windows calls these on a thread of its own.
class MicWatch final : public Microsoft::WRL::RuntimeClass<Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>, IMMNotificationClient, IAudioEndpointVolumeCallback> {
public:
    STDMETHODIMP OnDefaultDeviceChanged(EDataFlow, ERole, LPCWSTR) override { return Changed(); }
    STDMETHODIMP OnDeviceStateChanged(LPCWSTR, DWORD) override { return Changed(); }
    STDMETHODIMP OnDeviceAdded(LPCWSTR) override { return Changed(); }
    STDMETHODIMP OnDeviceRemoved(LPCWSTR) override { return Changed(); }
    STDMETHODIMP OnPropertyValueChanged(LPCWSTR, const PROPERTYKEY) override { return Changed(); }
    STDMETHODIMP OnNotify(PAUDIO_VOLUME_NOTIFICATION_DATA) override { return Changed(); }

    // Something changed since the last ask, or it is the first.
    bool Take() { return _changed.exchange(false); }

private:
    HRESULT Changed() {
        _changed = true;
        return S_OK;
    }
    std::atomic<bool> _changed{true};
};

class MicList {
public:
    const std::vector<SpeechMicInfo>& Now() {
        if (!_devices) {
            if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&_devices)))) return _mics;
            _watch = Microsoft::WRL::Make<MicWatch>();
            _watching = _watch && SUCCEEDED(_devices->RegisterEndpointNotificationCallback(_watch.Get()));
        }
        // Unwatched, every ask reads.
        if (!_watching || _watch->Take()) Read();
        return _mics;
    }

private:
    void Read() {
        for (const auto& volume : _volumes) volume->UnregisterControlChangeNotify(_watch.Get());
        _volumes.clear();
        _mics.clear();
        std::string byDefault;
        ComPtr<IMMDevice> device;
        if (SUCCEEDED(_devices->GetDefaultAudioEndpoint(eCapture, eConsole, &device))) byDefault = Id(device.Get());
        ComPtr<IMMDeviceCollection> all;
        UINT count = 0;
        if (FAILED(_devices->EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, &all)) || FAILED(all->GetCount(&count))) return;
        for (UINT i = 0; i < count; ++i) {
            if (FAILED(all->Item(i, device.ReleaseAndGetAddressOf()))) continue;
            SpeechMicInfo mic = WindowsMicName(device.Get());
            if (mic.id.empty()) continue;
            mic.isDefault = mic.id == byDefault;
            ComPtr<IPropertyStore> props;
            if (SUCCEEDED(device->OpenPropertyStore(STGM_READ, &props))) mic.isVirtual = IsVirtual(props.Get(), mic.name);
            ComPtr<IAudioEndpointVolume> volume;
            if (SUCCEEDED(device->Activate(__uuidof(IAudioEndpointVolume), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(volume.GetAddressOf())))) {
                // Read only: Magerie never sets a device's volume or mute.
                BOOL muted = FALSE;
                float level = 1;
                if (SUCCEEDED(volume->GetMute(&muted))) mic.muted = muted != FALSE;
                if (SUCCEEDED(volume->GetMasterVolumeLevelScalar(&level))) mic.volume = level;
                if (_watching && SUCCEEDED(volume->RegisterControlChangeNotify(_watch.Get()))) _volumes.push_back(std::move(volume));
            }
            _mics.push_back(std::move(mic));
        }
    }

    ComPtr<IMMDeviceEnumerator> _devices;
    ComPtr<MicWatch> _watch;
    bool _watching = false;
    std::vector<ComPtr<IAudioEndpointVolume>> _volumes;
    std::vector<SpeechMicInfo> _mics;
};

} // namespace

SpeechMicInfo WindowsMicName(IMMDevice* device) {
    SpeechMicInfo mic;
    mic.id = Id(device);
    ComPtr<IPropertyStore> props;
    if (SUCCEEDED(device->OpenPropertyStore(STGM_READ, &props))) mic.name = Text(props.Get(), PKEY_Device_FriendlyName);
    return mic;
}

std::vector<SpeechMicInfo> WindowsSpeechMics() {
    // Never freed: COM is gone by the time statics are.
    static MicList& list = *new MicList;
    return list.Now();
}

} // namespace magerie
